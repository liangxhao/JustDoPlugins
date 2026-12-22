import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { readRegularFileSync, root } from 'openclaw/plugin-sdk/file-access-runtime';

import {
  AUTHORIZE_FILE_SAVE_TOOL,
  FILE_OPEN_METHOD_PREFIX,
  FILE_RESOURCE_METHOD_PREFIX,
  FILE_RESOURCE_PREFIX,
  MAX_FILE_BYTES,
  STAGE_FILE_TOOL,
  WORKSPACE_FILE_WRITE_CHUNK_BYTES,
} from '../../../shared/file-contracts';
import {
  accessWorkspaceFile, openWorkspaceFile, readWorkspaceFileEntry, registerWorkspaceFileMethod,
  workspaceFileScope, type WorkspaceFileEntry, type WorkspaceFileScope,
} from '../../../shared/native-workspace-files';
import { MAX_FILE_GRANTS } from './file-grants';
import { isFileRevision, readWriteChunk, WorkspaceWriteUploads } from './workspace-write-uploads';

const SERVER = 'univer';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
class SourceFileConflict extends Error {}
class SourceFileSelectionChanged extends Error {}
interface Grant {
  scope: WorkspaceFileScope;
  entry: WorkspaceFileEntry;
  directory: string;
  relative: string;
  name: string;
  token: string;
  viewId: string;
}
type SourceWrite = {
  ifMatch: string;
  bytes: Buffer;
  blob?: string;
  selection: ReturnType<typeof watchSaveSelection>;
  release?: () => void;
};

function sourceWriteInput(params: Record<string, unknown>) {
  const { ifMatch, blob } = params;
  if (!isFileRevision(ifMatch) || typeof blob !== 'string')
    throw new Error('A matching file revision and file content are required.');
  const tooLarge = `Spreadsheet file exceeds ${MAX_FILE_BYTES / 1024 / 1024} MiB.`;
  if (blob.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new Error(tooLarge);
  const bytes = Buffer.from(blob, 'base64');
  if (bytes.length > MAX_FILE_BYTES) throw new Error(tooLarge);
  if (!bytes.length || bytes.toString('base64') !== blob)
    throw new Error('Invalid spreadsheet file encoding or empty content.');
  return { ifMatch, blob, bytes };
}

function watchSaveSelection(api: OpenClawPluginApi, scope: WorkspaceFileScope) {
  const readSelection = () => {
    const entry = readWorkspaceFileEntry(scope);
    if (!entry || entry.sessionId !== scope.sessionId)
      throw new Error('Spreadsheet session changed.');
    return JSON.stringify([
      entry.lifecycleRevision,
      entry.providerOverride,
      entry.modelOverride,
      entry.modelOverrideSource,
      entry.modelOverrideRouteResolution,
      entry.modelOverrideFallbackOriginProvider,
      entry.modelOverrideFallbackOriginModel,
      entry.agentRuntimeOverride,
      entry.modelSelectionLocked,
      entry.modelSelectionLocked ? entry.agentHarnessId : undefined,
      entry.authProfileOverride,
      entry.authProfileOverrideSource,
    ]);
  };
  const selection = readSelection();
  let changed = false;
  const assertCurrent = () => {
    if (changed || readSelection() !== selection) {
      changed = true;
      throw new SourceFileSelectionChanged('Spreadsheet model selection changed before saving.');
    }
  };
  const unsubscribe = api.runtime.gateway.subscribeSessionChanges(({ agentId, sessionKey }) => {
    if (agentId !== scope.agentId || sessionKey !== scope.sessionKey || changed) return;
    try {
      assertCurrent();
    } catch {
      // A return to the original selection cannot renew an observed stale save.
      changed = true;
    }
  });
  return { assertCurrent, unsubscribe };
}

export function registerWorkspaceFiles(api: OpenClawPluginApi) {
  const grants = new Map<string, Grant>();
  const uploads = new WorkspaceWriteUploads();
  const retireGrant = (id: string) => {
    grants.delete(id);
    uploads.retire(id);
  };
  api.lifecycle?.signal?.addEventListener('abort', () => {
    grants.clear();
    uploads.close();
  }, { once: true });
  // Serialize saves across views and aliases. Unknown writes are never replayed.
  let saving: Promise<unknown> = Promise.resolve();
  registerWorkspaceFileMethod(api, `${FILE_OPEN_METHOD_PREFIX}${SERVER}`, async request => {
    api.lifecycle?.signal?.throwIfAborted();
    const { ctx, scope, relative, name, token, receipt } = await openWorkspaceFile(api, request, SERVER, ['.xlsx', '.csv', '.tsv']);
    const staged = await ctx.dispatch('mcp.app.callTool', {
      sessionKey: scope.sessionKey,
      agentId: scope.agentId,
      viewId: receipt.viewId,
      toolName: STAGE_FILE_TOOL,
      arguments: { token, name },
    });
    if (staged.isError) throw new Error('Could not prepare the spreadsheet.');
    await ctx.assertWorkspace();
    ctx.assertCurrent();
    api.lifecycle?.signal?.throwIfAborted();
    if (grants.size >= MAX_FILE_GRANTS) retireGrant(grants.keys().next().value!);
    grants.set(receipt.viewId, {
      scope,
      entry: structuredClone(ctx.initial),
      directory: ctx.directory,
      relative,
      name,
      token,
      viewId: receipt.viewId,
    });
    return receipt;
  });

  registerWorkspaceFileMethod(api, `${FILE_RESOURCE_METHOD_PREFIX}${SERVER}`, async request => {
    const { params } = request,
      scope = workspaceFileScope(params);
    const grant = typeof params.viewId === 'string' ? grants.get(params.viewId) : undefined;
    if (
      !grant ||
      JSON.stringify(grant.scope) !== JSON.stringify(scope)
    )
      throw new Error('Spreadsheet access expired. Close this tab and open the file again.');
    const uri = `${FILE_RESOURCE_PREFIX}${grant.token}`;
    const action = params.action;
    if (
      (action !== 'describe' && action !== 'read' && action !== 'write' && action !== 'stage-write') ||
      (action !== 'describe' && params.uri !== uri)
    )
      throw new Error('Invalid spreadsheet resource.');
    const assertGrantCurrent = () => {
      api.lifecycle?.signal?.throwIfAborted();
      if (grants.get(grant.viewId) !== grant)
        throw new Error('Spreadsheet access expired.');
    };
    assertGrantCurrent();
    const clientId = request.client?.connId;
    const chunk = action === 'stage-write' ? readWriteChunk(params) : undefined;
    const stagedWrite = action === 'write' && params.uploadId !== undefined;
    let save: SourceWrite | undefined =
      action === 'write' && !stagedWrite
        ? { ...sourceWriteInput(params), selection: watchSaveSelection(api, scope) }
        : undefined;
    let firstChunkSelection = chunk && chunk.uploadId === undefined ? watchSaveSelection(api, scope) : undefined;
    let assertRequestCurrent: (() => void) | undefined;
    let sourceWriteStarted = false;
    try {
      const ctx = await accessWorkspaceFile(api, request, SERVER, scope, grant.entry);
      assertRequestCurrent = ctx.assertCurrent;
      save?.selection.assertCurrent();
      if (ctx.directory !== grant.directory) throw new Error('Spreadsheet workspace changed.');
      const interactive = async () => {
        // Native validates requester ownership and current interaction authority.
        const view = await ctx.dispatch('mcp.app.view', {
          sessionKey: scope.sessionKey,
          agentId: scope.agentId,
          viewId: grant.viewId,
        });
        return view.messageSupported === true;
      };
      if (!await interactive()) throw new Error('Spreadsheet is no longer interactive.');
      assertGrantCurrent();
      if (stagedWrite) {
        if (params.blob !== undefined) return { outcome: 'not-written' };
        save = uploads.take(grant.viewId, params.uploadId, clientId, params.ifMatch);
        if (!save) return { outcome: 'not-written' };
      }
      if (!save) {
        if (chunk) {
          if (!clientId) throw new Error('Spreadsheet transfer requires a current connection.');
          const result = uploads.stage(grant.viewId, chunk,
            { id: clientId, signal: request.client?.connectionSignal }, firstChunkSelection);
          firstChunkSelection = undefined;
          return result;
        }
        if (action === 'describe') return { uri, name: grant.name, writable: true,
          writeChunkBytes: WORKSPACE_FILE_WRITE_CHUNK_BYTES };
        return {
          contents: [
            {
              uri,
              mimeType: 'application/octet-stream',
              blob: '',
              _meta: { 'openai/resource': { writable: true } },
            },
          ],
        };
      }
      const { selection, ifMatch, bytes, blob } = save;
      const assertWritable = () => {
        ctx.assertCurrent();
        selection.assertCurrent();
        assertGrantCurrent();
      };
      assertWritable();
      const etag = hash(bytes);
      // A read grant alone cannot write: native MCP approval covers this exact intent.
      let authorized;
      try {
        authorized = await ctx.dispatch('mcp.app.callTool', {
          sessionKey: scope.sessionKey,
          agentId: scope.agentId,
          viewId: grant.viewId,
          toolName: AUTHORIZE_FILE_SAVE_TOOL,
          arguments: {
            token: grant.token,
            name: grant.name,
            ifMatch,
            ...(blob === undefined ? { byteLength: bytes.length, contentDigest: etag } : { blob }),
          },
        });
      } catch {
        assertWritable();
        // Approval has no file side effects. Only this request can reach the write below.
        return { outcome: 'not-written' };
      }
      assertWritable();
      if (
        authorized.isError ||
        (authorized.structuredContent as { authorized?: boolean })?.authorized !== true
      )
        return { outcome: 'not-written' };
      const write = async () => {
        assertWritable();
        await ctx.assertBinding();
        await ctx.assertWorkspace();
        try {
          if (!await interactive()) return { outcome: 'not-written' };
        } catch {
          assertWritable();
          return { outcome: 'not-written' };
        }
        const before = await ctx.boundary.read(grant.relative);
        assertWritable();
        if (hash(before.buffer) !== ifMatch) return { outcome: 'conflict' };
        const state = await root(ctx.dataDirectory);
        const backup = `backups/${randomUUID()}/${grant.name}`;
        await state.write(backup, before.buffer, {
          mkdir: true,
          overwrite: false,
          mode: 0o600,
          assertBeforeMutation: assertWritable,
        });
        await state.write(
          `${backup}.json`,
          JSON.stringify({ file: path.join(grant.directory, grant.relative), etag: ifMatch }),
          { overwrite: false, mode: 0o600, assertBeforeMutation: assertWritable },
        );
        const latest = await ctx.boundary.read(grant.relative);
        assertWritable();
        if (hash(latest.buffer) !== ifMatch) return { outcome: 'conflict' };
        try {
          sourceWriteStarted = true;
          await ctx.boundary.write(grant.relative, bytes, {
            renameIdentity: 'strict',
            assertBeforeMutation: () => {
              assertWritable();
              // Root checks ancestry and identity around this synchronous fence.
              // Recheck bytes immediately before staging/publication, not only
              // before asynchronous backup and write preparation.
              const current = readRegularFileSync({
                filePath: path.join(grant.directory, grant.relative),
                maxBytes: MAX_FILE_BYTES,
              });
              if (hash(current.buffer) !== ifMatch) throw new SourceFileConflict();
            },
            ...(before.stat ? { mode: before.stat.mode & 0o777 } : {}),
          });
        } catch (error) {
          if (!(error instanceof SourceFileConflict)) throw error;
          assertWritable();
          return { outcome: 'conflict' };
        }
        return { outcome: 'saved', etag };
      };
      const pending = saving.then(write, write);
      saving = pending.catch(() => undefined);
      return await pending;
    } catch (error) {
      if (!save || sourceWriteStarted || !(error instanceof SourceFileSelectionChanged) || !assertRequestCurrent)
        throw error;
      assertRequestCurrent();
      assertGrantCurrent();
      // A new request must obtain approval under the current model and recheck the revision.
      return { outcome: 'not-written' };
    } finally {
      firstChunkSelection?.unsubscribe();
      if (save?.release) save.release();
      else save?.selection.unsubscribe();
    }
  });
}
