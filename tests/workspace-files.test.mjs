import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

const built = await build({
  stdin: {
    contents: `export { registerWorkspaceFiles } from './plugins/extensions/univer/workspace-files';
      export { default as perspective } from './plugins/extensions/perspective/extension';
      export { default as sculta } from './plugins/extensions/sculta/extension';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: [
    {
      name: 'sdk-test-boundary',
      setup(builder) {
        builder.onResolve({ filter: /^openclaw\/plugin-sdk\// }, args => ({
          path: args.path,
          namespace: 'sdk',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'sdk' }, () => ({
          contents: `
      export const root = (...a) => globalThis.fileSdk.root(...a);
      export const readRegularFileSync = (...a) => globalThis.fileSdk.readRegularFileSync(...a);
      export const getSessionEntry = (...a) => globalThis.fileSdk.getSessionEntry(...a);
      export const dispatchGatewayMethod = (...a) => globalThis.fileSdk.dispatchGatewayMethod(...a);
      export const getAgentWorkspaceAccess = (...a) => globalThis.fileSdk.getAgentWorkspaceAccess(...a);
      export const loadAgentHarnessMcpConfig = (...a) => globalThis.fileSdk.loadAgentHarnessMcpConfig(...a);
      export const resolveAgentDir = () => { throw new Error('Unexpected App history request'); };
      export const getPluginToolMeta = resolveAgentDir;
      export const materializeStaticMcpToolsForHarnessRun = resolveAgentDir;
      export const captureSessionEntryCurrentCheckAsync = resolveAgentDir;
      export const getSessionEntryAsync = resolveAgentDir;
      export const readVisibleSessionTranscriptMessageEntries = resolveAgentDir;
    `,
        }));
      },
    },
  ],
});
const { registerWorkspaceFiles, perspective, sculta } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text + '\n//# sourceURL=workspace-file-fixture.mjs').toString('base64')}`
);

function fixture(kind = 'univer') {
  const entry = {
    sessionId: 'incarnation',
    lifecycleRevision: 'life-7',
    spawnedCwd: resolve('workspace'),
    modelOverride: 'model-a',
  };
  const pluginId = kind;
  const pluginRoot = resolve('plugins/extensions', kind);
  const pluginConfig = { dataDirectory: resolve('managed-data', pluginId) };
  const server = { command: 'node', args: [join(pluginRoot, 'dist', 'server.cjs')], cwd: pluginRoot, env: { PLUGIN_DATA: pluginConfig.dataDirectory } };
  const config = { mcp: { apps: { enabled: true }, servers: { [kind]: server } }, plugins: { entries: { [pluginId]: { config: {} } } } };
  const calls = [];
  const handlers = new Map(),
    backups = new Map();
  const sessionListeners = new Set();
  const connection = new AbortController();
  const client = { connId: 'file-client', connectionSignal: connection.signal };
  let response,
    content = Buffer.from('spreadsheet'),
    sourceSize;
  const access = { opened: 0, closed: 0, read: 0 };
  const writes = [];
  globalThis.fileSdk = {
    readRegularFileSync: () => ({ buffer: Buffer.from(content) }),
    root: async directory =>
      directory === pluginConfig.dataDirectory
        ? {
            write: async (name, bytes, options) => {
              options.assertBeforeMutation?.();
              backups.set(name, Buffer.from(bytes));
            },
          }
        : {
            open: async () => {
              access.opened++;
              return {
                stat: { size: sourceSize ?? content.length },
                handle: { close: async () => { access.closed++; } },
              };
            },
            read: async () => {
              access.read++;
              return { buffer: Buffer.from(content) };
            },
            write: async (name, bytes, options) => {
              options.assertBeforeMutation?.();
              writes.push(name);
              content = Buffer.from(bytes);
            },
          },
    getSessionEntry: () => structuredClone(entry),
    getAgentWorkspaceAccess: () => undefined,
    loadAgentHarnessMcpConfig: async () => ({ pluginIdsByServer: {}, requesterScopedServerNames: [], config: { mcpServers: { [kind]: config.mcp.servers[kind] } } }),
    dispatchGatewayMethod: async (method, params) => {
      calls.push({ method, params });
      if (method === 'sessions.describe')
        return { ok: true, payload: { session: { sessionId: entry.sessionId } } };
      if (method === 'sessions.files.list')
        return { ok: true, payload: { root: resolve('workspace') } };
      if (method === 'mcp.app.launch')
        return { ok: true, payload: { viewId: 'mcp-app-file', preview: {} } };
      if (method === 'mcp.app.view') return { ok: true, payload: { messageSupported: true } };
      if (method === 'mcp.app.callTool')
        return { ok: true, payload: { structuredContent: { authorized: true } } };
      throw new Error(`Unexpected method: ${method}`);
    },
  };
  const register = { univer: registerWorkspaceFiles, perspective: perspective.register, sculta: sculta.register }[kind];
  register({
    id: pluginId,
    rootDir: pluginRoot,
    pluginConfig: {},
    runtime: {
      config: { current: () => config },
      gateway: {
        subscribeSessionChanges(listener) {
          sessionListeners.add(listener);
          return () => sessionListeners.delete(listener);
        },
      },
    },
    registerGatewayMethod(method, fn) {
      handlers.set(method, fn);
    },
  });
  // Simulate live host projection after registration, without a new native API.
  config.plugins.entries[pluginId].config = pluginConfig;
  return {
    entry,
    config,
    pluginConfig,
    calls,
    backups,
    writes,
    access,
    handlers,
    sessionListeners,
    connection,
    notifySession() {
      for (const listener of sessionListeners)
        listener({ agentId: 'main', sessionKey: 'agent:main:test' });
    },
    get content() {
      return content;
    },
    set content(value) {
      content = Buffer.from(value);
    },
    set sourceSize(value) {
      sourceSize = value;
    },
    async resource(overrides = {}, authority = () => true, caller = client) {
      const stage = calls.find(call => call.method === 'mcp.app.callTool');
      let resourceResponse;
      await handlers.get('mcp-app-files.resource.univer')({
        params: {
          sessionKey: 'agent:main:test',
          sessionId: 'incarnation',
          agentId: 'main',
          viewId: 'mcp-app-file',
          action: 'read',
          uri: `app-file://${stage?.params.arguments.token}`,
          ...overrides,
        },
        respond: (...result) => {
          resourceResponse = result;
        },
        client: caller,
        hasCurrentClientAuthority: authority,
      });
      return resourceResponse;
    },
    async run(overrides = {}, authority = () => true) {
      await handlers.get(`mcp-app-files.open.${kind}`)({
        params: {
          sessionKey: 'agent:main:test',
          sessionId: 'incarnation',
          agentId: 'main',
          filePath: resolve('workspace', { univer: 'budget.xlsx', perspective: 'records.ndjson', sculta: 'sample.sculta' }[kind]),
          serverName: kind,
          toolName: 'preview_file',
          entrypointType: 'file',
          ...overrides,
        },
        respond: (...result) => {
          response = result;
        },
        hasCurrentClientAuthority: authority,
      });
      return response;
    },
  };
}

test('Sculta opens long scripts read-only under the common workspace file budget', async () => {
  const f = fixture('sculta');
  const maxBytes = 64 * 1024 * 1024;
  f.content = `shape = box(40, 30, 12)\n# ${'x'.repeat(30 * 1024)}`;
  const [ok, result] = await f.run();
  assert.equal(ok, true);
  assert.equal(result.openedFile.maxBytes, maxBytes);
  assert.equal(f.handlers.has('mcp-app-files.resource.sculta'), false);
  f.sourceSize = maxBytes + 1;
  const [oversized, , error] = await f.run();
  assert.equal(oversized, false);
  assert.deepEqual(error.details, { type: 'mcp_app_file_too_large', maxBytes });
  assert.equal((await f.run({ filePath: resolve('elsewhere', 'sample.sculta') }))[0], false);
  assert.equal(f.calls.filter(item => item.method === 'mcp.app.launch').length, 1);
  assert.deepEqual(f.access, { opened: 2, closed: 2, read: 0 });
});

test('Sculta opens large GLB and STL files read-only under the common workspace file budget', async () => {
  const f = fixture('sculta');
  const maxBytes = 64 * 1024 * 1024;
  f.sourceSize = 3 * 1024 * 1024 + 1;
  for (const name of ['model.glb', 'model.STL']) {
    const [ok, result] = await f.run({ filePath: resolve('workspace', name) });
    assert.equal(ok, true);
    assert.equal(result.openedFile.maxBytes, maxBytes);
  }
  f.sourceSize = maxBytes + 1;
  const [oversized, , error] = await f.run({ filePath: resolve('workspace', 'model.glb') });
  assert.equal(oversized, false);
  assert.deepEqual(error.details, { type: 'mcp_app_file_too_large', maxBytes });
  assert.equal((await f.run({ filePath: resolve('elsewhere', 'model.stl') }))[0], false);
  assert.equal((await f.run({ filePath: resolve('workspace', 'model.obj') }))[0], false);
  assert.equal(f.calls.filter(item => item.method === 'mcp.app.launch').length, 2);
  assert.equal(f.calls.some(item => item.method === 'mcp.app.callTool'), false);
  assert.deepEqual(f.access, { opened: 3, closed: 3, read: 0 });
});

test('Univer authorizes the opened file and stages only its writeback descriptor', async () => {
  const f = fixture();
  const [ok, result] = await f.run();
  assert.equal(ok, true);
  assert.equal(result.viewId, 'mcp-app-file');
  assert.deepEqual(result.openedFile, {
    version: 1, maxBytes: 64 * 1024 * 1024, lifecycleRevision: 'life-7',
    workspace: { sessionRoot: null, spawnedCwd: resolve('workspace'), spawnedWorkspaceDir: null, worktreeId: null, sandboxMode: null },
  });
  const launch = f.calls.find(call => call.method === 'mcp.app.launch');
  const staged = f.calls.find(call => call.method === 'mcp.app.callTool');
  assert.equal(launch.params.entrypointType, 'global');
  assert.match(launch.params.deepLink, /^\/workspace-file\/[a-f0-9]{64}$/);
  assert.equal(staged.params.viewId, result.viewId);
  assert.deepEqual(staged.params.arguments, { token: launch.params.deepLink.split('/').at(-1), name: 'budget.xlsx' });
  assert.deepEqual(f.access, { opened: 1, closed: 1, read: 0 });
});

test('Perspective returns the authorized workspace identity without a staging or write method', async () => {
  const f = fixture('perspective');
  Object.assign(f.entry, { lifecycleRevision: undefined, sessionRoot: resolve('workspace'),
    spawnedWorkspaceDir: resolve('workspace/copied'), worktree: { id: 'tree-2' }, sandboxMode: 'off' });
  const [ok, result] = await f.run();
  assert.equal(ok, true);
  assert.deepEqual(result.openedFile, {
    version: 1, maxBytes: 64 * 1024 * 1024, lifecycleRevision: null,
    workspace: { sessionRoot: resolve('workspace'), spawnedCwd: resolve('workspace'),
      spawnedWorkspaceDir: resolve('workspace/copied'), worktreeId: 'tree-2', sandboxMode: 'off' },
  });
  assert.deepEqual([...f.handlers.keys()], ['mcp-app-files.open.perspective', 'mcp-app-history.read.perspective']);
  assert.equal(f.calls.some(call => call.method === 'mcp.app.callTool'), false);
  assert.deepEqual(f.access, { opened: 1, closed: 1, read: 0 });
});

test('native open exposes a structured file size error before launching the view', async () => {
  const f = fixture('perspective');
  f.sourceSize = 64 * 1024 * 1024 + 1;
  const [ok, , error] = await f.run();
  assert.equal(ok, false);
  assert.equal(error.code, 'INVALID_REQUEST');
  assert.deepEqual(error.details, { type: 'mcp_app_file_too_large', maxBytes: 64 * 1024 * 1024 });
  assert.equal(f.calls.some(call => call.method === 'mcp.app.launch'), false);
  assert.deepEqual(f.access, { opened: 1, closed: 1, read: 0 });
});

test('file opener reports an empty file before launching a view', async () => {
  const f = fixture();
  f.content = '';
  const [ok, , failure] = await f.run({ filePath: resolve('workspace/empty.csv') });
  assert.equal(ok, false);
  assert.match(failure.message, /spreadsheet file is empty/);
  assert.ok(!f.calls.some(call => call.method.startsWith('mcp.app.')));
});

test('file opener explains a filesystem permission error without returning the absolute path', async () => {
  const f = fixture();
  globalThis.fileSdk.root = async () => ({
    open: async () => {
      throw Object.assign(new Error('Cannot open private/absolute/budget.xlsx'), { code: 'EACCES' });
    },
  });
  const [ok, , failure] = await f.run();
  assert.equal(ok, false);
  assert.match(failure.message, /access.*denied/i);
  assert.doesNotMatch(failure.message, /private\/absolute/);
});

test('file opener refuses stale identity, outside paths, remote workspaces and inconsistent SDK bindings', async () => {
  for (const scenario of [
    'identity',
    'outside',
    'remote',
    'override',
    'binding',
    'standalone-binding',
    'missing-data',
    'disabled',
    'authority',
  ]) {
    const f = fixture();
    let params = {};
    if (scenario === 'identity') params.sessionId = 'old';
    if (scenario === 'outside') params.filePath = resolve('outside.xlsx');
    if (scenario === 'remote') f.entry.execNode = 'remote';
    if (scenario === 'override')
      f.config.mcp.servers = { univer: { url: 'https://example.invalid/mcp' } };
    if (scenario === 'binding') f.config.mcp.servers.univer.env.PLUGIN_DATA = resolve('different-library');
    if (scenario === 'standalone-binding')
      f.config.mcp.servers.univer.env = { MCP_APP_DATA_DIR: f.pluginConfig.dataDirectory };
    if (scenario === 'missing-data') delete f.pluginConfig.dataDirectory;
    if (scenario === 'disabled') f.config.plugins.entries.univer = { enabled: false };
    const [ok] = await f.run(params, () => scenario !== 'authority');
    assert.equal(ok, false, scenario);
    assert.ok(!f.calls.some(call => call.method.startsWith('mcp.app.')), scenario);
  }
});

test('file opener drops admission when the native lifecycle rotates during file verification', async () => {
  const f = fixture();
  globalThis.fileSdk.root = async () => ({
    open: async () => {
      f.entry.lifecycleRevision = 'life-8';
      return { stat: { size: 1 }, handle: { close: async () => {} } };
    },
  });
  assert.equal((await f.run())[0], false);
  assert.ok(!f.calls.some(call => call.method === 'mcp.app.callTool'));
});

test('file opener never retries a tool with an unknown completion', async () => {
  const f = fixture();
  const dispatch = globalThis.fileSdk.dispatchGatewayMethod;
  let stages = 0;
  globalThis.fileSdk.dispatchGatewayMethod = async (method, params) => {
    if (method === 'mcp.app.callTool') {
      stages++;
      throw new Error('request timeout');
    }
    return dispatch(method, params);
  };
  assert.equal((await f.run())[0], false);
  assert.equal(stages, 1);
});

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
test('staged source bytes are scoped to their connection and saved by one final approved request', async () => {
  const f = fixture();
  await f.run();
  const [, description] = await f.resource({ action: 'describe' });
  assert.equal(description.writeChunkBytes, 3 * 1024 * 1024);
  const bytes = Buffer.alloc(description.writeChunkBytes + 7, 'x');
  const ifMatch = digest(f.content);
  const stage = { action: 'stage-write', ifMatch, size: bytes.length };
  const [staged, first] = await f.resource({
    ...stage, offset: 0, blob: bytes.subarray(0, description.writeChunkBytes).toString('base64'),
  });
  assert.equal(staged, true);
  assert.equal(first.offset, description.writeChunkBytes);
  const final = { action: 'write', ifMatch, uploadId: first.uploadId };
  const chunk = { ...stage, uploadId: first.uploadId, offset: first.offset,
    blob: bytes.subarray(first.offset).toString('base64') };
  assert.deepEqual(await f.resource(final), [true, { outcome: 'not-written' }]);
  assert.equal((await f.resource(chunk, () => true, { connId: 'other' }))[0], false);
  assert.equal((await f.resource({ ...chunk, ifMatch: digest('other version') }))[0], false);
  assert.deepEqual(await f.resource(chunk), [true, { uploadId: first.uploadId, offset: bytes.length }]);
  assert.deepEqual(await f.resource(final, () => true, { connId: 'other' }), [true, { outcome: 'not-written' }]);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(await f.resource(final), [true, { outcome: 'saved', etag: digest(bytes) }]);
  assert.deepEqual(f.content, bytes);
  assert.deepEqual(await f.resource(final), [true, { outcome: 'not-written' }]);
  const approvals = f.calls.filter(call => call.params.toolName === 'authorize_workspace_file_save');
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].params.arguments.byteLength, bytes.length);
  assert.equal(approvals[0].params.arguments.contentDigest, digest(bytes));
  assert.equal(approvals[0].params.arguments.blob, undefined);
  assert.equal(f.writes.length, 1);
  assert.equal(f.sessionListeners.size, 0);
});

test('model selection changes and connection retirement discard pending source writes without approval', async () => {
  const f = fixture();
  await f.run();
  const ifMatch = digest(f.content);
  const stage = { action: 'stage-write', ifMatch, size: 6, offset: 0, blob: Buffer.from('edited').toString('base64') };
  const [, old] = await f.resource(stage);
  f.entry.modelOverride = 'model-b';
  f.notifySession();
  f.entry.modelOverride = 'model-a';
  f.notifySession();
  assert.deepEqual(await f.resource({ action: 'write', ifMatch, uploadId: old.uploadId }),
    [true, { outcome: 'not-written' }]);
  const [, next] = await f.resource(stage);
  assert.equal(f.sessionListeners.size, 1);
  f.connection.abort();
  assert.equal(f.sessionListeners.size, 0);
  assert.deepEqual(await f.resource({ action: 'write', ifMatch, uploadId: next.uploadId }, () => true, { connId: 'other' }),
    [true, { outcome: 'not-written' }]);
  assert.equal(f.calls.filter(call => call.params.toolName === 'authorize_workspace_file_save').length, 0);
  assert.equal(f.writes.length, 0);
});

test('a live native view remains writable over time and retirement after approval prevents writes', async t => {
  const f = fixture();
  const openedAt = Date.now();
  await f.run();
  t.mock.method(Date, 'now', () => openedAt + 11 * 60 * 1000);
  const write = { action: 'write', ifMatch: digest(f.content), blob: Buffer.from('edited').toString('base64') };
  assert.deepEqual(await f.resource(write), [true, { outcome: 'saved', etag: digest('edited') }]);
  const backups = f.backups.size;
  let interactive = true;
  const dispatch = globalThis.fileSdk.dispatchGatewayMethod;
  globalThis.fileSdk.dispatchGatewayMethod = async (method, params) => {
    if (method === 'mcp.app.view' && !interactive) return { ok: true, payload: { messageSupported: false } };
    if (params.toolName === 'authorize_workspace_file_save') interactive = false;
    return await dispatch(method, params);
  };
  const next = { action: 'write', ifMatch: digest(f.content), blob: Buffer.from('after retirement').toString('base64') };
  assert.deepEqual(await f.resource(next), [true, { outcome: 'not-written' }]);
  assert.equal(f.content.toString(), 'edited');
  assert.equal(f.backups.size, backups);
  assert.equal(f.writes.length, 1);
});

test('source save uses native write approval, backs up original bytes and returns a new revision', async () => {
  const f = fixture();
  await f.run();
  f.entry.modelOverride = 'model-b';
  const [ok, read] = await f.resource();
  assert.equal(ok, true);
  assert.equal(read.contents[0].blob, '');
  assert.deepEqual(read.contents[0]._meta['openai/resource'], { writable: true });
  assert.equal(f.access.read, 0);
  assert.equal(f.sessionListeners.size, 0);
  const root = globalThis.fileSdk.root;
  globalThis.fileSdk.root = async directory => {
    const boundary = await root(directory);
    if (directory === resolve('managed-data/univer')) {
      const write = boundary.write;
      boundary.write = async (...args) => {
        f.entry.inputTokens = 10;
        f.entry.model = 'last-run-model';
        f.entry.label = 'Renamed conversation';
        f.notifySession();
        return await write(...args);
      };
    }
    return boundary;
  };
  const etag = digest(f.content);
  const [saved, result] = await f.resource({
    action: 'write',
    ifMatch: etag,
    blob: Buffer.from('edited').toString('base64'),
  });
  assert.equal(saved, true);
  assert.deepEqual(result, { outcome: 'saved', etag: digest('edited') });
  assert.equal(f.content.toString(), 'edited');
  assert.equal(f.writes.length, 1);
  assert.ok([...f.backups.values()].some(value => value.toString() === 'spreadsheet'));
  assert.ok([...f.backups.keys()].every(value => value.startsWith('backups/')));
  const approval = f.calls.find(call => call.params.toolName === 'authorize_workspace_file_save');
  assert.equal(approval.params.arguments.ifMatch, etag);
  assert.equal(approval.params.arguments.blob, Buffer.from('edited').toString('base64'));
  assert.equal(approval.params.viewId, 'mcp-app-file');
  assert.equal((await f.resource())[1].contents[0].blob, '');
  assert.equal(f.sessionListeners.size, 0);
});

test('a selection change during access preparation stops the save before native approval', async () => {
  const f = fixture();
  await f.run();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const dispatch = globalThis.fileSdk.dispatchGatewayMethod;
  globalThis.fileSdk.dispatchGatewayMethod = async (method, params) => {
    if (method === 'sessions.describe') {
      entered.resolve();
      await release.promise;
    }
    return await dispatch(method, params);
  };
  const pending = f.resource({
    action: 'write',
    ifMatch: digest('spreadsheet'),
    blob: Buffer.from('edited').toString('base64'),
  });
  await entered.promise;
  try {
    assert.equal(f.sessionListeners.size, 1);
    f.entry.modelOverride = 'model-b';
    f.notifySession();
  } finally {
    release.resolve();
  }
  assert.deepEqual(await pending, [true, { outcome: 'not-written' }]);
  assert.ok(!f.calls.some(call => call.method === 'mcp.app.view'));
  assert.ok(!f.calls.some(call => call.params.toolName === 'authorize_workspace_file_save'));
  assert.equal(f.sessionListeners.size, 0);
});

test('a new explicit source save obtains fresh approval after the model changed during approval', async () => {
  const f = fixture();
  await f.run();
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  const dispatch = globalThis.fileSdk.dispatchGatewayMethod;
  const approvedModels = [];
  globalThis.fileSdk.dispatchGatewayMethod = async (method, params) => {
    if (params.toolName === 'authorize_workspace_file_save') {
      approvedModels.push(f.entry.modelOverride);
      if (approvedModels.length === 1) {
        requested.resolve();
        await release.promise;
      }
    }
    return await dispatch(method, params);
  };
  const input = {
    action: 'write',
    ifMatch: digest('spreadsheet'),
    blob: Buffer.from('edited').toString('base64'),
  };
  const pending = f.resource(input);
  await requested.promise;
  try {
    f.entry.modelOverride = 'model-b';
    f.notifySession();
  } finally {
    release.resolve();
  }
  assert.deepEqual(await pending, [true, { outcome: 'not-written' }]);
  assert.deepEqual(approvedModels, ['model-a']);
  assert.equal(f.content.toString(), 'spreadsheet');
  assert.equal(f.backups.size, 0);
  assert.equal(f.writes.length, 0);
  assert.equal(f.sessionListeners.size, 0);

  assert.deepEqual(await f.resource(input), [true, { outcome: 'saved', etag: digest('edited') }]);
  assert.deepEqual(approvedModels, ['model-a', 'model-b']);
  assert.equal(f.content.toString(), 'edited');
  assert.equal(f.writes.length, 1);
  assert.equal(f.sessionListeners.size, 0);
});

test('a model change cannot turn an unauthorized source save into a recoverable response', async () => {
  const f = fixture();
  await f.run();
  const dispatch = globalThis.fileSdk.dispatchGatewayMethod;
  let connected = true;
  globalThis.fileSdk.dispatchGatewayMethod = async (method, params) => {
    if (params.toolName === 'authorize_workspace_file_save') {
      connected = false;
      f.entry.modelOverride = 'model-b';
      f.notifySession();
    }
    return await dispatch(method, params);
  };
  const [ok, , failure] = await f.resource({
    action: 'write',
    ifMatch: digest('spreadsheet'),
    blob: Buffer.from('edited').toString('base64'),
  }, () => connected);
  assert.equal(ok, false);
  assert.match(failure.message, /workspace file access is unavailable/i);
  assert.equal(f.backups.size, 0);
  assert.equal(f.writes.length, 0);
  assert.equal(f.sessionListeners.size, 0);
});

test('an in-flight source save stops if newer file views displace its grant', async () => {
  const f = fixture();
  await f.run();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const root = globalThis.fileSdk.root;
  const dispatch = globalThis.fileSdk.dispatchGatewayMethod;
  let nextView = 0;
  globalThis.fileSdk.dispatchGatewayMethod = async (method, params) => {
    if (method === 'mcp.app.launch')
      return { ok: true, payload: { viewId: `mcp-app-file-${++nextView}`, preview: {} } };
    return await dispatch(method, params);
  };
  globalThis.fileSdk.root = async directory => {
    const boundary = await root(directory);
    if (directory === resolve('managed-data/univer')) {
      const write = boundary.write;
      boundary.write = async (...args) => {
        entered.resolve();
        await release.promise;
        return await write(...args);
      };
    }
    return boundary;
  };
  const pending = f.resource({
    action: 'write',
    ifMatch: digest('spreadsheet'),
    blob: Buffer.from('edited').toString('base64'),
  });
  await entered.promise;
  try {
    for (let index = 0; index < 64; index++) {
      const [opened] = await f.run({ filePath: resolve('workspace', `other-${index}.xlsx`) });
      assert.equal(opened, true);
    }
  } finally {
    release.resolve();
  }
  const [ok, , failure] = await pending;
  assert.equal(ok, false);
  assert.match(failure.message, /access expired/);
  assert.equal(f.backups.size, 0);
  assert.equal(f.content.toString(), 'spreadsheet');
  assert.equal(f.writes.length, 0);
  assert.equal(f.sessionListeners.size, 0);
});

test('source save rejects a selection change after approval before returning a conflict or starting a backup', async () => {
  const f = fixture();
  await f.run();
  const root = globalThis.fileSdk.root;
  globalThis.fileSdk.root = async directory => {
    const boundary = await root(directory);
    if (directory === resolve('workspace')) {
      boundary.read = async () => {
        assert.ok(f.calls.some(call => call.params.toolName === 'authorize_workspace_file_save'));
        f.entry.modelOverride = 'model-b';
        return { buffer: Buffer.from('external edit') };
      };
    }
    return boundary;
  };
  assert.deepEqual(
    await f.resource({
      action: 'write',
      ifMatch: digest('spreadsheet'),
      blob: Buffer.from('edited').toString('base64'),
    }),
    [true, { outcome: 'not-written' }],
  );
  assert.equal(f.backups.size, 0);
  assert.equal(f.writes.length, 0);
  assert.equal(f.sessionListeners.size, 0);
});

test('returning to an observed previous model does not renew its approved source write', async () => {
  const f = fixture();
  await f.run();
  const root = globalThis.fileSdk.root;
  globalThis.fileSdk.root = async directory => {
    const boundary = await root(directory);
    if (directory === resolve('workspace')) {
      const write = boundary.write;
      boundary.write = async (...args) => {
        f.entry.modelOverride = 'model-b';
        f.notifySession();
        f.entry.modelOverride = 'model-a';
        f.notifySession();
        return await write(...args);
      };
    }
    return boundary;
  };
  const [ok, , failure] = await f.resource({
    action: 'write',
    ifMatch: digest('spreadsheet'),
    blob: Buffer.from('edited').toString('base64'),
  });
  assert.equal(ok, false);
  assert.match(failure.message, /model selection changed/);
  assert.equal(f.backups.size, 2);
  assert.equal(f.content.toString(), 'spreadsheet');
  assert.equal(f.writes.length, 0);
  assert.equal(f.sessionListeners.size, 0);
});

test('source save rejects outside modifications, foreign views and revoked permissions', async () => {
  for (const scenario of [
    'conflict',
    'action',
    'view',
    'session',
    'permission',
    'binding',
    'authority',
    'backup',
  ]) {
    const f = fixture();
    await f.run();
    const input = {
      action: 'write',
      ifMatch: digest('spreadsheet'),
      blob: Buffer.from('edited').toString('base64'),
    };
    if (scenario === 'conflict') f.content = 'external edit';
    if (scenario === 'action') input.action = ['write'];
    if (scenario === 'view') input.viewId = 'foreign-view';
    if (scenario === 'session') input.sessionId = 'new-incarnation';
    if (scenario === 'permission') f.entry.permissionMode = 'guarded';
    if (scenario === 'binding') f.config.mcp.servers.univer.env.PLUGIN_DATA = resolve('different-library');
    if (scenario === 'backup') {
      const root = globalThis.fileSdk.root;
      globalThis.fileSdk.root = directory =>
        directory === resolve('managed-data/univer')
          ? {
              write: async () => {
                throw new Error('disk full');
              },
            }
          : root(directory);
    }
    const response = await f.resource(input, () => scenario !== 'authority');
    if (scenario === 'conflict') assert.deepEqual(response, [true, { outcome: 'conflict' }]);
    else assert.equal(response[0], false, scenario);
    assert.equal(f.writes.length, 0, scenario);
  }
});

test('a failed approval confirms no source write and allows a new explicit save', async () => {
  const f = fixture();
  await f.run();
  const input = {
    action: 'write',
    ifMatch: digest('spreadsheet'),
    blob: Buffer.from('edited').toString('base64'),
  };
  const dispatch = globalThis.fileSdk.dispatchGatewayMethod;
  const failures = [
    { ok: false, error: { code: 'UNAVAILABLE', message: 'Approval did not complete' } },
    { ok: true, payload: { isError: true } },
  ];
  let approvals = 0;
  globalThis.fileSdk.dispatchGatewayMethod = (method, params) => {
    if (params.toolName === 'authorize_workspace_file_save') {
      approvals++;
      if (failures.length) return failures.shift();
    }
    return dispatch(method, params);
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await f.resource(input), [true, { outcome: 'not-written' }]);
    assert.equal(f.writes.length, 0);
    assert.equal(f.backups.size, 0);
    assert.equal(f.sessionListeners.size, 0);
    assert.equal(approvals, attempt + 1);
  }
  assert.equal((await f.resource(input))[1].outcome, 'saved');
  assert.equal(f.content.toString(), 'edited');
  assert.equal(f.writes.length, 1);
  assert.equal(approvals, 3);
});

test('a failed or uncertain source write is never automatically retried', async () => {
  const f = fixture();
  await f.run();
  const root = globalThis.fileSdk.root;
  let attempts = 0;
  globalThis.fileSdk.root = async directory => {
    const boundary = await root(directory);
    if (directory !== resolve('managed-data/univer'))
      boundary.write = async () => {
        attempts++;
        throw new Error('commit result unknown');
      };
    return boundary;
  };
  assert.equal(
    (
      await f.resource({
        action: 'write',
        ifMatch: digest('spreadsheet'),
        blob: Buffer.from('edited').toString('base64'),
      })
    )[0],
    false,
  );
  assert.equal(attempts, 1);
});

test('source writes reject an external edit during atomic write preparation', async () => {
  const f = fixture();
  await f.run();
  const root = globalThis.fileSdk.root;
  globalThis.fileSdk.root = async directory => {
    const boundary = await root(directory);
    if (directory !== resolve('managed-data/univer')) {
      const write = boundary.write;
      boundary.write = async (...args) => {
        f.content = 'changed after last async read';
        return write(...args);
      };
    }
    return boundary;
  };
  assert.deepEqual(
    await f.resource({
      action: 'write',
      ifMatch: digest('spreadsheet'),
      blob: Buffer.from('edited').toString('base64'),
    }),
    [true, { outcome: 'conflict' }],
  );
  assert.equal(f.content.toString(), 'changed after last async read');
  assert.equal(f.writes.length, 0);
});

test('save admission is retired when tool permissions or policy changes during backup', async () => {
  for (const scenario of ['tool-overrides', 'configuration', 'plugin-denied', 'workspace-owner', 'sdk-binding']) {
    const f = fixture();
    await f.run();
    const root = globalThis.fileSdk.root;
    globalThis.fileSdk.root = async directory => {
      const boundary = await root(directory);
      if (directory === resolve('managed-data/univer')) {
        const write = boundary.write;
        boundary.write = async (...args) => {
          await write(...args);
          if (scenario === 'tool-overrides')
            f.entry.toolOverrides = { mcpServers: { univer: false } };
          else if (scenario === 'configuration') f.config.tools = { deny: ['mcp'] };
          else if (scenario === 'plugin-denied') f.config.plugins.deny = ['univer'];
          else if (scenario === 'sdk-binding') f.pluginConfig.dataDirectory = resolve('replacement-library');
          else globalThis.fileSdk.getAgentWorkspaceAccess = () => ({ bridge: {} });
        };
      }
      return boundary;
    };
    assert.equal(
      (
        await f.resource({
          action: 'write',
          ifMatch: digest('spreadsheet'),
          blob: Buffer.from('edited').toString('base64'),
        })
      )[0],
      false,
      scenario,
    );
    assert.equal(f.writes.length, 0, scenario);
    assert.equal(f.content.toString(), 'spreadsheet', scenario);
  }
});
