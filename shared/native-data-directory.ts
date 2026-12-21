import path from 'node:path';

import type { loadAgentHarnessMcpConfig } from 'openclaw/plugin-sdk/agent-harness-runtime';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import { type AppDataKind, resolveAppDataDirectory } from './data-directory';

type McpBinding = Pick<Awaited<ReturnType<typeof loadAgentHarnessMcpConfig>>, 'config' | 'requesterScopedServerNames'>;

export class NativeAppDataBindingError extends Error {}

/** SDK configuration owns the library. The effective MCP process must bind to that same library. */
export function resolveNativeAppDataDirectory(api: OpenClawPluginApi, kind: AppDataKind, loaded: McpBinding): string {
  // pluginConfig is a registration-time snapshot. Read the current SDK config
  // so a live directory projection does not require restarting the Gateway.
  const configured = api.runtime.config.current().plugins?.entries?.[api.id]?.config?.dataDirectory;
  if (typeof configured !== 'string' || configured.length === 0)
    throw new NativeAppDataBindingError('The host must provide this extension a persistent dataDirectory.');
  const directory = resolveAppDataDirectory(kind, { PLUGIN_DATA: configured });
  const server = loaded.config.mcpServers[kind];
  if (loaded.requesterScopedServerNames.includes(kind) || !server || server.enabled === false || !api.rootDir ||
      (server.transport !== undefined && server.transport !== 'stdio') || server.command !== 'node' ||
      server.url !== undefined || server.headers !== undefined || server.workingDirectory !== undefined ||
      (server.cwd !== undefined && (typeof server.cwd !== 'string' || path.resolve(server.cwd) !== path.resolve(api.rootDir))) ||
      !Array.isArray(server.args) || server.args.length !== 1 ||
      path.resolve(String(server.args[0])) !== path.join(path.resolve(api.rootDir), 'dist', 'server.cjs'))
    throw new NativeAppDataBindingError('The extension MCP service definition is unavailable or overridden.');
  const environment = server.env ?? {};
  if (!environment || typeof environment !== 'object' || Array.isArray(environment))
    throw new NativeAppDataBindingError('The extension MCP environment is invalid.');
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(environment)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (typeof value !== 'string' || !['MCP_APP_DATA_DIR', 'PLUGIN_ROOT', 'PLUGIN_DATA'].includes(name))
      throw new NativeAppDataBindingError('The extension MCP environment is not a supported local library binding.');
    if (name === 'PLUGIN_DATA') values[key] = value;
  }
  // An MCP name or native plugin ID is not a substitute for the SDK directory binding.
  if (resolveAppDataDirectory(kind, values) !== directory)
    throw new NativeAppDataBindingError('The native extension and MCP service must use the same persistent data directory.');
  return directory;
}
