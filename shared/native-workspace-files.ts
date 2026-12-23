import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { loadAgentHarnessMcpConfig } from 'openclaw/plugin-sdk/agent-harness-runtime';
import { getAgentWorkspaceAccess } from 'openclaw/plugin-sdk/agent-workspace-runtime';
import type { OpenClawConfig, OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { root } from 'openclaw/plugin-sdk/file-access-runtime';
import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime';
import { getSessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';

import type { AppDataKind } from './data-directory';
import { FILE_DEEP_LINK_PREFIX, MAX_FILE_BYTES } from './file-contracts';
import { resolveNativeAppDataDirectory } from './native-data-directory';

type Handler = Parameters<OpenClawPluginApi['registerGatewayMethod']>[1];
type Request = Parameters<Handler>[0];
export type WorkspaceFileEntry = NonNullable<ReturnType<typeof getSessionEntry>>;
export interface WorkspaceFileScope {
  sessionKey: string;
  sessionId: string;
  agentId: string;
}

class WorkspaceFileTooLarge extends Error {
  constructor(readonly maxBytes: number) {
    const limit = maxBytes < 1024 * 1024 ? `${maxBytes / 1024} KiB` : `${maxBytes / (1024 * 1024)} MiB`;
    super(`File exceeds ${limit}.`);
  }
}

function workspaceFacts(entry: WorkspaceFileEntry) {
  return {
    sessionRoot: entry.sessionRoot ?? null,
    spawnedCwd: entry.spawnedCwd ?? null,
    spawnedWorkspaceDir: entry.spawnedWorkspaceDir ?? null,
    worktreeId: entry.worktree?.id ?? null,
    sandboxMode: entry.sandboxMode ?? null,
  };
}

export function workspaceFileScope(params: Record<string, unknown>): WorkspaceFileScope {
  const { sessionKey, sessionId, agentId } = params;
  if (
    typeof sessionKey !== 'string' ||
    sessionKey.length > 512 ||
    typeof sessionId !== 'string' ||
    !sessionId ||
    sessionId.length > 128 ||
    typeof agentId !== 'string' ||
    !/^[a-z0-9_-]{1,64}$/i.test(agentId) ||
    !sessionKey.startsWith(`agent:${agentId}:`)
  )
    throw new Error('Invalid session for the workspace file.');
  return { sessionKey, sessionId, agentId };
}

export function readWorkspaceFileEntry(scope: WorkspaceFileScope) {
  return getSessionEntry({
    sessionKey: scope.sessionKey,
    agentId: scope.agentId,
    readConsistency: 'latest',
    hydrateSkillPromptRefs: false,
  });
}

export function registerWorkspaceFileMethod(
  api: OpenClawPluginApi,
  name: string,
  operation: (request: Request) => Promise<unknown>,
) {
  api.registerGatewayMethod(name, async request => {
    try {
      request.respond(true, await operation(request));
    } catch (error) {
      if (error instanceof WorkspaceFileTooLarge) {
        request.respond(false, undefined, {
          code: 'INVALID_REQUEST', message: error.message,
          details: { type: 'mcp_app_file_too_large', maxBytes: error.maxBytes },
        });
        return;
      }
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      request.respond(false, undefined, {
        code: 'UNAVAILABLE',
        message: code === 'EACCES' || code === 'EPERM' ? 'Access to the file or its workspace was denied.'
          : error instanceof Error ? error.message : 'Workspace file operation failed.',
      });
    }
  }, { scope: 'operator.admin' });
}

export async function accessWorkspaceFile(
  api: OpenClawPluginApi, request: Request, kind: AppDataKind, scope: WorkspaceFileScope,
  expected?: WorkspaceFileEntry,
) {
  const initial = expected ?? readWorkspaceFileEntry(scope);
  if (!initial || initial.sessionId !== scope.sessionId)
    throw new Error('Workspace file session changed.');
  const permissionState = () => {
    const cfg = api.runtime.config.current();
    return JSON.stringify({
      server: cfg.mcp?.servers?.[kind],
      plugins: cfg.plugins,
      tools: cfg.tools,
      agents: cfg.agents,
    });
  };
  const initialPermissionState = permissionState();
  const initialToolOverrides = JSON.stringify(initial.toolOverrides);
  const workspaceIdentity = JSON.stringify(workspaceFacts(initial));
  let boundDirectory: string | undefined;
  const assertCurrent = () => {
    const cfg = api.runtime.config.current(),
      entry = readWorkspaceFileEntry(scope);
    if (
      request.signal?.aborted ||
      request.client?.connectionSignal?.aborted ||
      request.hasCurrentClientAuthority?.() === false ||
      (boundDirectory && getAgentWorkspaceAccess(boundDirectory)) ||
      cfg.mcp?.apps?.enabled !== true ||
      cfg.plugins?.enabled === false ||
      cfg.plugins?.entries?.[api.id]?.enabled === false ||
      cfg.mcp?.servers?.[kind]?.enabled === false ||
      entry?.sessionId !== scope.sessionId ||
      entry.lifecycleRevision !== initial.lifecycleRevision ||
      JSON.stringify(workspaceFacts(entry)) !== workspaceIdentity ||
      entry.execNode ||
      entry.repositoryWorkspaceId ||
      entry.permissionMode !== initial.permissionMode ||
      JSON.stringify(entry.toolOverrides) !== initialToolOverrides ||
      permissionState() !== initialPermissionState
    )
      throw new Error('Workspace file access is unavailable or changed.');
  };
  const dispatch = async (method: string, input: Record<string, unknown>) => {
    assertCurrent();
    const result = await dispatchGatewayMethod(method, input);
    assertCurrent();
    if (!result.ok) throw new Error(result.error?.message || 'Workspace file operation failed.');
    return result.payload as Record<string, unknown>;
  };
  const identity = await dispatch('sessions.describe', {
    key: scope.sessionKey,
    agentId: scope.agentId,
  });
  if ((identity.session as { sessionId?: string } | null)?.sessionId !== scope.sessionId)
    throw new Error('Workspace file session is unavailable.');
  const workspace = async () => {
    const files = await dispatch('sessions.files.list', {
      sessionKey: scope.sessionKey,
      agentId: scope.agentId,
      path: '.',
    });
    if (
      typeof files.root !== 'string' ||
      !path.isAbsolute(files.root) ||
      getAgentWorkspaceAccess(files.root)
    )
      throw new Error('A local session workspace is required.');
    return files.root;
  };
  const directory = await workspace();
  boundDirectory = directory;
  const assertWorkspace = async () => {
    if (await workspace() !== directory) throw new Error('The session workspace changed.');
  };
  let dataDirectory: string | undefined;
  const assertBinding = async () => {
    const loaded = await loadAgentHarnessMcpConfig({
      workspaceDir: directory,
      cfg: structuredClone(api.runtime.config.current()) as OpenClawConfig,
      toolOverrides: initial.toolOverrides,
    });
    assertCurrent();
    const currentDataDirectory = resolveNativeAppDataDirectory(api, kind, loaded);
    if (dataDirectory && currentDataDirectory !== dataDirectory)
      throw new Error('Workspace file library binding changed.');
    dataDirectory = currentDataDirectory;
  };
  await assertBinding();
  const boundary = await root(directory, {
    maxBytes: MAX_FILE_BYTES,
    hardlinks: 'reject',
    symlinks: 'reject',
  });
  assertCurrent();
  return { initial, directory, boundary, dispatch, assertCurrent, assertBinding, assertWorkspace,
    dataDirectory: dataDirectory! };
}

export async function openWorkspaceFile(
  api: OpenClawPluginApi, request: Request, kind: AppDataKind, extensions: readonly string[],
  maxBytes = MAX_FILE_BYTES,
) {
  const { params } = request;
  const scope = workspaceFileScope(params);
  const filePath = params.filePath;
  if (
    typeof filePath !== 'string' || !filePath || filePath.length > 4096 || filePath.includes('\0') ||
    !extensions.includes(path.extname(filePath).toLowerCase()) ||
    params.serverName !== kind || params.toolName !== 'preview_file' || params.entrypointType !== 'file'
  )
    throw new Error('Invalid workspace file request.');
  const ctx = await accessWorkspaceFile(api, request, kind, scope);
  const relative = path.relative(ctx.directory, path.resolve(ctx.directory, filePath));
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`))
    throw new Error('The file must be inside the session workspace.');
  const opened = await ctx.boundary.open(relative);
  const size = opened.stat.size;
  await opened.handle.close();
  await ctx.assertWorkspace();
  if (size > maxBytes) throw new WorkspaceFileTooLarge(maxBytes);
  if (kind === 'univer' && size === 0) throw new Error('The spreadsheet file is empty.');
  const token = randomBytes(32).toString('hex');
  const launch = await ctx.dispatch('mcp.app.launch', {
    sessionKey: scope.sessionKey,
    agentId: scope.agentId,
    serverName: kind,
    toolName: 'open_editor',
    entrypointType: 'global',
    deepLink: `${FILE_DEEP_LINK_PREFIX}${token}`,
  });
  if (typeof launch.viewId !== 'string') throw new Error('Workspace file view is unavailable.');
  await ctx.assertBinding();
  const receipt = {
    ...launch,
    viewId: launch.viewId,
    openedFile: {
      version: 1,
      maxBytes,
      lifecycleRevision: ctx.initial.lifecycleRevision ?? null,
      workspace: workspaceFacts(ctx.initial),
    },
  };
  return { ctx, scope, relative, name: path.basename(filePath), token, receipt };
}
