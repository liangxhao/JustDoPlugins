import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, type BigIntStats } from 'node:fs';
import path from 'node:path';

import type { AnyAgentTool, OpenClawConfig, OpenClawPluginApi, OpenClawPluginToolContext } from 'openclaw/plugin-sdk/core';
import { getAgentWorkspaceAccess } from 'openclaw/plugin-sdk/agent-workspace-runtime';
import { loadAgentHarnessMcpConfig } from 'openclaw/plugin-sdk/agent-harness-runtime';
import { assertNoSymlinkParentsSync, readRegularFileSync, root } from 'openclaw/plugin-sdk/file-access-runtime';
import { getSessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';
import { z } from 'zod';

import { NativeAppDataBindingError, resolveNativeAppDataDirectory } from '../../../shared/native-data-directory';
import { KnowledgeError, LIMITS, idSchema, operationIdSchema, sourceImportSchema, titleSchema } from './contracts';
import { prepareKnowledgeDataDirectory } from './data-directory';
import { KnowledgeRepository } from './repository';

export const KNOWLEDGE_DOWNLOAD_TOOL = 'knowledge_import_download';
export const KNOWLEDGE_SOURCE_FILE_TOOL = 'knowledge_source_file';
const SERVER = 'knowledge-wiki';
const schema = z.object({
  operationId: operationIdSchema,
  libraryId: sourceImportSchema.shape.libraryId,
  path: z.string().min(1).max(2048),
  sourceId: sourceImportSchema.shape.sourceId,
  deduplicate: sourceImportSchema.shape.deduplicate,
  folder: sourceImportSchema.shape.folder,
  title: titleSchema.optional(),
  mimeType: sourceImportSchema.shape.mimeType,
  url: sourceImportSchema.shape.url,
}).strict().refine(value => value.sourceId === undefined || value.folder === undefined, 'Updating a logical source cannot change its folder.');
type Context = OpenClawPluginToolContext<2>;
type Entry = NonNullable<ReturnType<typeof getSessionEntry>>;
const sourceFileSchema = z.object({
  libraryId: idSchema,
  sourceVersionId: idSchema,
  expectedExtractionId: idSchema.nullable(),
}).strict();
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fingerprint = (value: unknown) => sha256(Buffer.from(JSON.stringify(value)));
function reject(message: string): never { throw new KnowledgeError('INVALID_INPUT', message); }
const inside = (directory: string, file: string) => {
  const relative = path.relative(directory, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
};
const sessionState = (entry: Entry) => fingerprint({
  sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision,
  spawnedCwd: entry.spawnedCwd, sessionRoot: entry.sessionRoot, execNode: entry.execNode,
  repositoryWorkspaceId: entry.repositoryWorkspaceId, permissionMode: entry.permissionMode,
  sandboxMode: entry.sandboxMode, toolOverrides: entry.toolOverrides,
});
const configState = (cfg: OpenClawConfig) => fingerprint({ plugins: cfg.plugins, tools: cfg.tools, agents: cfg.agents, mcp: cfg.mcp });
const identity = (stat: BigIntStats) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

function relativeFile(value: string): string {
  // Reject alternate path namespaces on every platform, not only the current OS.
  if (value.includes('\0') || value.includes(':') || value.startsWith('/') || value.startsWith('\\') || path.isAbsolute(value)) reject('Choose a file relative to the current workspace.');
  const parts = value.split(/[\\/]/);
  if (parts.some(part => !part || part === '.' || part === '..')) reject('Choose a normalized file relative to the current workspace.');
  return parts.join(path.sep);
}

function currentContext(api: OpenClawPluginApi, context: Context, signal?: AbortSignal) {
  signal?.throwIfAborted();
  context.assertInvocationCurrent();
  if (!context.sessionKey || !context.sessionId || !context.agentId || !context.workspaceDir || !path.isAbsolute(context.workspaceDir)) reject('An admitted current workspace session is required.');
  if (context.sandboxed !== false || getAgentWorkspaceAccess(context.workspaceDir)) reject('This import currently supports a local unsandboxed workspace only.');
  if (!context.fsPolicy || typeof context.fsPolicy.workspaceOnly !== 'boolean') reject('The host did not provide a current filesystem policy.');
  const workspace = path.resolve(context.workspaceDir);
  const policy = fingerprint(context.fsPolicy);
  if (context.fsPolicy.root && (!path.isAbsolute(context.fsPolicy.root) || !inside(context.fsPolicy.root, workspace))) reject('The workspace is outside the current filesystem policy.');
  const sessionKey = context.sessionKey, sessionId = context.sessionId, agentId = context.agentId;
  const entry = () => getSessionEntry({ sessionKey, agentId, readConsistency: 'latest' });
  const initial = entry();
  if (!initial || initial.sessionId !== sessionId || initial.execNode) reject('The current local session is unavailable.');
  if (initial.spawnedCwd && path.resolve(initial.spawnedCwd) !== workspace) reject('The workspace does not match the admitted session.');
  const initialSession = sessionState(initial);
  const config = () => (context.getRuntimeConfig?.() ?? api.runtime.config.current()) as OpenClawConfig;
  const initialConfig = configState(config());
  const currentDataDirectory = () => api.runtime.config.current().plugins?.entries?.[api.id]?.config?.dataDirectory;
  const initialDataDirectory = currentDataDirectory();
  const rootStat = lstatSync(workspace, { bigint: true });
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) reject('A real local workspace directory is required.');
  const rootIdentity = [rootStat.dev, rootStat.ino].join(':');
  const canonicalWorkspace = realpathSync.native(workspace);
  const assertCurrent = () => {
    signal?.throwIfAborted();
    context.assertInvocationCurrent();
    if (currentDataDirectory() !== initialDataDirectory) reject('The native knowledge data directory changed before import.');
    const latest = entry();
    if (!latest || latest.sessionId !== sessionId || sessionState(latest) !== initialSession || context.sandboxed !== false || getAgentWorkspaceAccess(workspace) || !context.workspaceDir || path.resolve(context.workspaceDir) !== workspace || fingerprint(context.fsPolicy) !== policy || configState(config()) !== initialConfig) reject('Workspace, session or permissions changed before import.');
    const stat = lstatSync(workspace, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || [stat.dev, stat.ino].join(':') !== rootIdentity || realpathSync.native(workspace) !== canonicalWorkspace) reject('The workspace directory changed before import.');
  };
  assertCurrent();
  return { workspace, canonicalWorkspace, initial, config, assertCurrent };
}

async function boundDataDirectory(api: OpenClawPluginApi, context: ReturnType<typeof currentContext>, prepare = false) {
  context.assertCurrent();
  const loaded = await loadAgentHarnessMcpConfig({ workspaceDir: context.workspace, cfg: structuredClone(context.config()), toolOverrides: context.initial.toolOverrides });
  context.assertCurrent();
  const directory = resolveNativeAppDataDirectory(api, SERVER, loaded);
  if (prepare) {
    const prepared = await prepareKnowledgeDataDirectory({ PLUGIN_DATA: directory }, context.assertCurrent);
    context.assertCurrent();
    if (prepared !== directory) reject('The knowledge library binding changed before import.');
  }
  return directory;
}

function result(value: Record<string, unknown>, isError = false) {
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: value };
}

function createDownloadTool(api: OpenClawPluginApi, context: Context): AnyAgentTool {
  return {
    name: KNOWLEDGE_DOWNLOAD_TOOL,
    label: 'Import downloaded knowledge source',
    description: 'Archive one already downloaded file from the authorized local workspace. Supply the confirmed relative path, expected libraryId and operationId; bytes stay outside model context. Set deduplicate to reuse a matching name, MIME type, SHA-256 and folder. A sourceId update keeps its folder. Does not fetch URLs or extract documents. Resolve an uncertain result with knowledge_changes.',
    parameters: z.toJSONSchema(schema, { target: 'draft-7' }) as AnyAgentTool['parameters'],
    async execute(_toolCallId, value, signal) {
      let repository: KnowledgeRepository | undefined;
      let attempted = false;
      let operationId: string | undefined;
      try {
        const input = schema.parse(value); operationId = input.operationId;
        const relative = relativeFile(input.path);
        const scope = currentContext(api, context, signal);
        const absolute = path.join(scope.workspace, relative);
        if (!inside(scope.workspace, absolute) || absolute === scope.workspace) reject('Choose a file inside the current workspace.');
        const dataDirectory = await boundDataDirectory(api, scope, true);
        const boundary = await root(scope.workspace, { maxBytes: LIMITS.sourceBytes, hardlinks: 'reject', symlinks: 'reject' });
        scope.assertCurrent();
        const before = lstatSync(absolute, { bigint: true });
        if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size < 1n || before.size > BigInt(LIMITS.sourceBytes)) reject('The selected source must be a regular 1-byte to 32-MiB file without links.');
        const captured = await boundary.read(relative);
        scope.assertCurrent();
        if (!Buffer.isBuffer(captured.buffer) || !inside(scope.canonicalWorkspace, captured.realPath)) reject('The source did not resolve inside the current workspace.');
        const bytes = captured.buffer as Buffer, hash = sha256(bytes), expectedIdentity = identity(before);
        const assertFileCurrent = () => {
          scope.assertCurrent();
          const assertPath = () => {
            assertNoSymlinkParentsSync({ rootDir: path.parse(absolute).root, targetPath: absolute, allowMissing: false });
            const current = lstatSync(absolute, { bigint: true });
            if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1n || identity(current) !== expectedIdentity || !inside(scope.canonicalWorkspace, realpathSync.native(absolute))) throw new KnowledgeError('CONFLICT', 'The downloaded file changed before import.');
          };
          assertPath();
          // This public SDK read caps raced growth and verifies the opened file identity.
          const latest = readRegularFileSync({ filePath: absolute, maxBytes: LIMITS.sourceBytes });
          assertPath();
          if (sha256(latest.buffer) !== hash) throw new KnowledgeError('CONFLICT', 'The downloaded file changed before import.');
          scope.assertCurrent();
        };
        assertFileCurrent();
        if (await boundDataDirectory(api, scope) !== dataDirectory) reject('The knowledge library binding changed before import.');
        assertFileCurrent();
        context.assertInputCommitAllowed?.();
        repository = new KnowledgeRepository(dataDirectory);
        if (input.libraryId && repository.library().id !== input.libraryId)
          throw new KnowledgeError('CONFLICT', 'The requested library is no longer active. Reopen it before writing.');
        assertFileCurrent();
        const name = path.basename(relative);
        const request = {
          operationId: input.operationId,
          ...(input.libraryId ? { libraryId: input.libraryId } : {}),
          ...(input.sourceId ? { sourceId: input.sourceId } : {}),
          ...(input.deduplicate === undefined ? {} : { deduplicate: input.deduplicate }),
          ...(input.folder === undefined ? {} : { folder: input.folder }),
          title: input.title ?? name.slice(0, 160), name, mimeType: input.mimeType,
          ...(input.url ? { url: input.url } : {}),
        };
        attempted = true;
        const source = repository.importBytes(request, bytes, () => { assertFileCurrent(); context.assertInputCommitAllowed?.(); });
        const library = repository.library();
        repository.close(); repository = undefined;
        return result({ ok: true, operationId, library, type: 'source', data: source });
      } catch (error) {
        const known = error instanceof KnowledgeError;
        const cancelled = signal?.aborted || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));
        return result({ ok: false, state: attempted && !known ? 'unknown' : 'rejected', ...(operationId ? { operationId } : {}), error: { code: known ? error.code : cancelled ? 'CANCELLED' : error instanceof z.ZodError ? 'INVALID_INPUT' : 'UNAVAILABLE', message: known || error instanceof NativeAppDataBindingError ? error.message : attempted ? 'Import could not be confirmed. Query knowledge_changes with this operationId before another write.' : 'The current authorized workspace file could not be imported.' } }, true);
      } finally {
        try { repository?.close(); } catch { /* The response already reports an unconfirmed attempt. */ }
      }
    },
  };
}

export function registerKnowledgeDownloadImport(api: OpenClawPluginApi): void {
  api.registerTool({ contextVersion: 2, create: context => createDownloadTool(api, context) }, { name: KNOWLEDGE_DOWNLOAD_TOOL });
}

function createSourceFileTool(api: OpenClawPluginApi, context: Context): AnyAgentTool {
  return {
    name: KNOWLEDGE_SOURCE_FILE_TOOL,
    label: 'Prepare archived source for extraction',
    description: 'For a user-requested extraction that needs an authorized file tool, prepare the exact archived source version as a working file in the current writable local workspace. Supply the library ID, source version ID and current extraction ID (null if absent) from knowledge_read. The returned relative path is for the parser; it is not a new source to import. Reuse the same verified working file if it already exists. The source bytes and private library path are not returned.',
    parameters: z.toJSONSchema(sourceFileSchema, { target: 'draft-7' }) as AnyAgentTool['parameters'],
    async execute(_toolCallId, value, signal) {
      let attempted = false;
      try {
        const input = sourceFileSchema.parse(value);
        const scope = currentContext(api, context, signal);
        if (scope.initial.permissionMode === 'read-only') reject('The current workspace session must allow writes.');
        const directory = await boundDataDirectory(api, scope);
        const workspace = await root(scope.workspace, { maxBytes: LIMITS.sourceBytes, hardlinks: 'reject', symlinks: 'reject', mutationSymlinks: 'reject' });
        const prepared = await boundDataDirectory(api, scope);
        if (prepared !== directory) reject('The knowledge library binding changed before preparing the file.');
        scope.assertCurrent();
        const repository = new KnowledgeRepository(directory);
        try {
          const library = repository.library();
          if (library.id !== input.libraryId) throw new KnowledgeError('CONFLICT', 'The requested library is no longer active.');
          const { source, bytes } = repository.readOriginal(input.sourceVersionId);
          const assertExtraction = () => {
            scope.assertCurrent();
            if ((repository.source(source.id).extraction?.id ?? null) !== input.expectedExtractionId)
              throw new KnowledgeError('CONFLICT', 'A newer extraction is already saved for this original.');
          };
          assertExtraction();
          if (bytes.length !== source.byteLength || sha256(bytes) !== source.sha256) throw new KnowledgeError('INTEGRITY', 'The archived original failed its integrity check.');
          const extension = /\.[a-z0-9]{1,16}$/i.exec(source.name)?.[0].toLowerCase() ?? '';
          const relative = `knowledge-wiki-extraction/${source.id}${extension}`;
          try {
            attempted = true;
            await workspace.create(relative, Buffer.from(bytes), { atomic: true, mkdir: true, mode: 0o600, assertBeforeMutation: assertExtraction });
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'already-exists')) throw error;
            attempted = false;
          }
          assertExtraction();
          const working = await workspace.read(relative);
          assertExtraction();
          if (!inside(scope.canonicalWorkspace, working.realPath) || working.buffer.byteLength !== bytes.byteLength || sha256(working.buffer) !== source.sha256)
            throw new KnowledgeError('CONFLICT', 'The workspace processing file differs from the archived original.');
          return result({ ok: true, library, type: 'source_file', data: { path: relative, sourceVersionId: source.id, expectedExtractionId: input.expectedExtractionId, mimeType: source.mimeType, sha256: source.sha256 } });
        } finally {
          repository.close();
        }
      } catch (error) {
        const known = error instanceof KnowledgeError;
        const cancelled = signal?.aborted || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));
        return result({ ok: false, state: attempted ? 'unknown' : 'rejected', error: { code: known ? error.code : cancelled ? 'CANCELLED' : error instanceof z.ZodError ? 'INVALID_INPUT' : 'UNAVAILABLE', message: known || error instanceof NativeAppDataBindingError ? error.message : attempted ? 'Preparing the workspace file could not be confirmed. Check the workspace before trying again.' : 'The archived original could not be prepared in the current authorized workspace.' } }, true);
      }
    },
  };
}

export function registerKnowledgeSourceFile(api: OpenClawPluginApi): void {
  api.registerTool({ contextVersion: 2, create: context => createSourceFileTool(api, context) }, { name: KNOWLEDGE_SOURCE_FILE_TOOL });
}
