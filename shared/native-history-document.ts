import { lstatSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { getPluginToolMeta, loadAgentHarnessMcpConfig } from 'openclaw/plugin-sdk/agent-harness-runtime';
import { resolveAgentDir } from 'openclaw/plugin-sdk/agent-scope-runtime';
import { materializeStaticMcpToolsForHarnessRun } from 'openclaw/plugin-sdk/codex-mcp-projection';
import type { OpenClawConfig, OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';
import { captureSessionEntryCurrentCheckAsync } from 'openclaw/plugin-sdk/session-binding-runtime';
import { getSessionEntryAsync } from 'openclaw/plugin-sdk/session-store-runtime';
import { readVisibleSessionTranscriptMessageEntries } from 'openclaw/plugin-sdk/session-transcript-runtime';
import { z } from 'zod';

import { DOCUMENT_CHUNK_BYTES, type Kind } from './contracts';
import {
  HISTORY_DOCUMENT_GATEWAY_PREFIX,
  historyDocumentIdentitySchema,
  historyDocumentReferenceSchema,
  historyDocumentRequestSchema,
  historyDocumentSizeSchema,
  historySnapshotReferenceSchema,
  type HistoryDocumentReference,
  type HistorySnapshotReference,
} from './history-document-contract';
import { resolveNativeAppDataDirectory } from './native-data-directory';
import { workspaceFileScope } from './native-workspace-files';

const savedResultTools = {
  univer: new Set(['create_spreadsheet', 'edit_spreadsheet', 'update_cells', 'open_document', 'new_document']),
  perspective: new Set([
    'analyze_data', 'import_analysis', 'replace_data', 'configure_analysis', 'configure_workspace',
    'append_data', 'open_document',
  ]),
  sculta: new Set(['create_model', 'open_document', 'new_document']),
} satisfies Record<Kind, ReadonlySet<string>>;

type HistoryDocumentIdentity = z.infer<typeof historyDocumentIdentitySchema>;
const libraryDocumentSchema = historyDocumentReferenceSchema.extend({ dataBytes: historyDocumentSizeSchema });
const unavailable = { status: 'unavailable' } as const;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

function hasEarlierToolCall(messages: readonly unknown[], before: number, id: string, name: string) {
  for (let index = before - 1; index >= 0; index--) {
    const message = record(messages[index]);
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const value of message.content) {
      const block = record(value);
      if (typeof block?.type !== 'string' ||
          !['toolcall', 'tool_call', 'tooluse', 'tool_use'].includes(block.type.toLowerCase()) ||
          (block.id ?? block.toolCallId) !== id) continue;
      return (block.name ?? block.toolName ?? block.tool_name) === name;
    }
  }
  return false;
}

/** Select the persisted plugin result. Model text and tool input cannot provide a document ID. */
function savedDocument(messages: readonly unknown[], kind: Kind, sessionKey: string, viewId: string) {
  let reference: Record<string, unknown> | undefined;
  for (const [index, raw] of messages.entries()) {
    const message = record(raw);
    const nested = message?.role === 'custom' && message.customType === 'openclaw.nested-tool.v1';
    const activity = nested ? record(message?.details) : undefined;
    const result = nested ? record(activity?.result) : message?.role === 'toolResult' ? message : undefined;
    const details = record(result?.details);
    const descriptor = record(record(details?.mcpAppPreview)?.mcpApp);
    if (descriptor?.viewId !== viewId) continue;
    const callId = descriptor.toolCallId;
    const toolName = descriptor.toolName;
    if (
      reference || typeof callId !== 'string' || !callId || callId.length > 512 ||
      typeof toolName !== 'string' || !savedResultTools[kind].has(toolName) ||
      descriptor.serverName !== kind || descriptor.originSessionKey !== sessionKey ||
      descriptor.uiResourceUri !== `ui://${kind}/app.html` || descriptor.resultMetaState !== undefined ||
      details?.mcpServer !== kind || details.mcpTool !== toolName ||
      !Array.isArray(result?.content) || result.isError === true || details.isError === true ||
      (details.status !== undefined && details.status !== 'success' && details.status !== 'ok')
    ) return;
    const modelToolName = `${kind}__${toolName}`;
    if (nested) {
      // Native history may omit oversized inputs while retaining the exact result.
      if (message?.display !== true || message.excludeFromContext !== true ||
          activity?.isError !== false ||
          typeof activity.runId !== 'string' || !activity.runId ||
          typeof activity.parentToolCallId !== 'string' || !activity.parentToolCallId ||
          activity.toolCallId !== callId || activity.toolName !== modelToolName) return;
    } else if (message?.toolCallId !== callId || (message.toolName ?? message.tool_name) !== modelToolName ||
        !hasEarlierToolCall(messages, index, callId, modelToolName)) return;

    const structured = record(details.structuredContent);
    if (structured?.kind !== kind ||
        structured.file !== undefined || structured.sourceFile !== undefined || structured.library !== undefined)
      return;
    reference = structured;
  }
  return reference;
}

function readLibraryDocument(
  directory: string,
  reference: HistoryDocumentIdentity | HistoryDocumentReference | HistorySnapshotReference,
  input: z.infer<typeof historyDocumentRequestSchema>,
) {
  const databasePath = path.join(directory, 'documents.sqlite');
  try {
    if (!lstatSync(databasePath).isFile()) throw new Error('Invalid App document library.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return unavailable;
    throw error;
  }
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const snapshot = 'historySnapshot' in reference;
    const table = snapshot ? 'document_history_snapshots' : 'documents';
    if (snapshot && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table))
      return unavailable;
    const revisionFilter = snapshot ? ' AND revision = ?' : '';
    const revisionBinding = snapshot ? [reference.revision] : [];
    const row = db.prepare(`SELECT id, kind, title, revision, updated_at AS updatedAt,
      octet_length(data) AS dataBytes FROM ${table} WHERE id = ? AND kind = ?${revisionFilter}`)
      .get(reference.id, reference.kind, ...revisionBinding);
    if (!row) return unavailable;
    const document = libraryDocumentSchema.parse(row);
    if ('revision' in reference) {
      if (document.revision > reference.revision) return { status: 'changed' } as const;
      if (document.revision !== reference.revision || document.title !== reference.title ||
          document.updatedAt !== reference.updatedAt)
        throw new Error('The original App document revision could not be matched.');
    }
    if (!('offset' in input)) return { status: 'available', document } as const;
    if (input.revision !== document.revision || input.offset >= document.dataBytes)
      throw new Error('Historical App document changed.');
    const length = Math.min(DOCUMENT_CHUNK_BYTES, document.dataBytes - input.offset);
    const chunk = db.prepare(`SELECT substr(CAST(data AS BLOB), ?, ?) AS bytes FROM ${table}
      WHERE id = ? AND kind = ? AND revision = ? AND title = ? AND updated_at = ? AND octet_length(data) = ?`)
      .get(input.offset + 1, length, document.id, document.kind, document.revision,
        document.title, document.updatedAt, document.dataBytes);
    if (!(chunk?.bytes instanceof Uint8Array) || chunk.bytes.length !== length)
      throw new Error('Historical App document changed.');
    return { offset: input.offset, blob: Buffer.from(chunk.bytes.buffer, chunk.bytes.byteOffset, length).toString('base64') };
  } finally {
    db.close();
  }
}

function policyFingerprint(cfg: OpenClawConfig) {
  return JSON.stringify([cfg.plugins, cfg.mcp, cfg.tools, cfg.agents, cfg.gateway?.roles]);
}

export function registerHistoryDocument(api: OpenClawPluginApi, kind: Kind) {
  api.registerGatewayMethod(`${HISTORY_DOCUMENT_GATEWAY_PREFIX}${kind}`, async request => {
    let releaseSource: (() => void) | undefined;
    try {
      const { sessionKey, sessionId, agentId, viewId, ...fields } = request.params;
      const scope = workspaceFileScope(request.params);
      if (typeof viewId !== 'string' || !/^mcp-app-[a-z0-9-]{1,100}$/i.test(viewId))
        throw new Error('Invalid historical App identity.');
      const input = historyDocumentRequestSchema.parse(fields);
      const config = structuredClone(api.runtime.config.current()) as OpenClawConfig;
      const policy = policyFingerprint(config);
      const assertRequest = () => {
        const current = api.runtime.config.current() as OpenClawConfig;
        if (api.lifecycle?.signal?.aborted || request.signal?.aborted ||
            request.client?.connectionSignal?.aborted || request.hasCurrentClientAuthority?.() === false ||
            current.plugins?.enabled === false || current.plugins?.entries?.[api.id]?.enabled === false ||
            current.mcp?.apps?.enabled !== true || policyFingerprint(current) !== policy)
          throw new Error('Historical App authorization changed.');
      };
      assertRequest();
      const source = await captureSessionEntryCurrentCheckAsync({
        sessionKey: scope.sessionKey,
        agentId: scope.agentId,
        config,
        fields: ['sessionRoot', 'permissionMode', 'sandboxMode', 'toolOverrides'],
        isActive: () => { assertRequest(); return true; },
      });
      releaseSource = source.release;
      const initial = source.entry;
      if (initial?.sessionId !== scope.sessionId || initial.execNode || initial.repositoryWorkspaceId)
        throw new Error('Historical App session changed.');
      const assertCurrent = () => { assertRequest(); source.source(); };
      const dispatch = async (method: string, params: Record<string, unknown>) => {
        assertCurrent();
        const result = await dispatchGatewayMethod(method, params);
        assertCurrent();
        if (!result.ok) throw new Error('Historical App session is unavailable.');
        return record(result.payload);
      };
      const identity = await dispatch('sessions.describe', { key: scope.sessionKey, agentId: scope.agentId });
      if (record(identity?.session)?.sessionId !== scope.sessionId)
        throw new Error('Historical App session is unavailable.');
      const files = await dispatch('sessions.files.list', { sessionKey: scope.sessionKey, agentId: scope.agentId, path: '.' });
      const workspaceDir = files?.root;
      if (typeof workspaceDir !== 'string' || !path.isAbsolute(workspaceDir))
        throw new Error('Historical App workspace is unavailable.');
      const assertWorkspace = async () => {
        const entry = await getSessionEntryAsync({ sessionKey: scope.sessionKey, agentId: scope.agentId, readConsistency: 'latest' });
        assertCurrent();
        if (!entry || entry.sessionId !== initial.sessionId || entry.lifecycleRevision !== initial.lifecycleRevision ||
            entry.spawnedCwd !== initial.spawnedCwd || entry.spawnedWorkspaceDir !== initial.spawnedWorkspaceDir ||
            entry.worktree?.id !== initial.worktree?.id || entry.execNode || entry.repositoryWorkspaceId ||
            entry.model !== initial.model || entry.modelProvider !== initial.modelProvider)
          throw new Error('Historical App workspace or model changed.');
      };
      const entries = await readVisibleSessionTranscriptMessageEntries(scope);
      await assertWorkspace();
      const receipt = savedDocument(entries.map((entry: { message: unknown }) => entry.message), kind, scope.sessionKey, viewId);
      const snapshot = kind === 'sculta' && receipt && Object.hasOwn(receipt, 'historySnapshot');
      if (snapshot && input.mode !== 'original') throw new Error('Historical App view is pinned to its original revision.');
      const referenceSchema = snapshot ? historySnapshotReferenceSchema : input.mode === 'original'
        ? historyDocumentReferenceSchema : historyDocumentIdentitySchema;
      const reference = referenceSchema.parse(receipt);
      const loaded = await loadAgentHarnessMcpConfig({ workspaceDir, cfg: config, toolOverrides: initial.toolOverrides });
      assertCurrent();
      const dataDirectory = resolveNativeAppDataDirectory(api, kind, loaded);
      const tools = await materializeStaticMcpToolsForHarnessRun({
        ...scope,
        cfg: config,
        workspaceDir,
        agentDir: resolveAgentDir(config, scope.agentId),
        toolOverrides: initial.toolOverrides,
        policyContext: {
          config,
          ...scope,
          workspaceDir,
          preparedSessionEntry: initial,
          modelProvider: initial.modelProvider,
          modelId: initial.model,
        },
      });
      try {
        // This is a new library read. A tool that would need approval is absent
        // from the projection without an interactive approval callback.
        if (!tools.tools.some((tool: Parameters<typeof getPluginToolMeta>[0]) => {
          const meta = getPluginToolMeta(tool);
          return meta?.mcp?.serverName === kind && meta.mcp.toolName === 'read_document' &&
            meta.mcp.operation === 'tool' && !meta.mcp.deniedBySession && !meta.ownerUnverified;
        })) throw new Error('Historical App document reading is not allowed.');
      } finally {
        await tools.dispose();
      }
      await assertWorkspace();
      const document = readLibraryDocument(dataDirectory, reference, input);
      await assertWorkspace();
      if ('offset' in input && !('blob' in document)) throw new Error('Historical App document changed.');
      request.respond(true, document);
    } catch {
      request.respond(false, undefined, { code: 'UNAVAILABLE', message: 'Historical App document is unavailable.' });
    } finally {
      releaseSource?.();
    }
  }, { scope: 'operator.admin' });
}
