import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `export { registerHistoryDocument } from './shared/native-history-document';
      export { DocumentStore } from './shared/store';
      export { createWorkbook, DOCUMENT_CHUNK_BYTES } from './shared/contracts';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: [{
    name: 'history-sdk-fixture',
    setup(builder) {
      builder.onResolve({ filter: /^openclaw\/plugin-sdk\// }, args => ({ path: args.path, namespace: 'sdk' }));
      builder.onLoad({ filter: /.*/, namespace: 'sdk' }, () => ({
        contents: [
          'getPluginToolMeta', 'loadAgentHarnessMcpConfig', 'resolveAgentDir',
          'materializeStaticMcpToolsForHarnessRun', 'dispatchGatewayMethod',
          'captureSessionEntryCurrentCheckAsync', 'getSessionEntryAsync', 'getSessionEntry',
          'readVisibleSessionTranscriptMessageEntries', 'getAgentWorkspaceAccess', 'root',
        ].map(method => `export const ${method} = (...args) => globalThis.historySdk.${method}(...args);`).join('\n'),
      }));
    },
  }],
});
const { registerHistoryDocument, DocumentStore, createWorkbook, DOCUMENT_CHUNK_BYTES } =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

function fixture(t, kind) {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-app-history-'));
  const databasePath = join(directory, 'documents.sqlite');
  const store = new DocumentStore(databasePath, kind);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const serverRoot = resolve('plugins/extensions', kind);
  const pluginId = `${kind}-app`;
  const config = {
    mcp: { apps: { enabled: true }, servers: {
      [kind]: { command: 'node', args: [join(serverRoot, 'dist/server.cjs')], env: { PLUGIN_DATA: directory } },
    } },
    plugins: { entries: { [pluginId]: { config: { dataDirectory: directory } } } },
  };
  const entry = { sessionId: 'incarnation', lifecycleRevision: 'revision', spawnedCwd: serverRoot };
  const scope = { sessionKey: 'agent:main:sample', sessionId: entry.sessionId, agentId: 'main' };
  const viewId = 'mcp-app-original';
  const callId = 'original-call';
  const toolName = kind === 'univer' ? 'create_spreadsheet' : 'analyze_data';
  const modelToolName = `${kind}__${toolName}`;
  const authorization = new AbortController();
  let messages = [];
  let allowRead = true;
  let onTranscript;
  let calls = 0;
  let leases = 0;
  globalThis.historySdk = {
    getPluginToolMeta: tool => tool.meta,
    loadAgentHarnessMcpConfig: async () => ({ requesterScopedServerNames: [], config: { mcpServers: config.mcp.servers } }),
    resolveAgentDir: () => serverRoot,
    async materializeStaticMcpToolsForHarnessRun(input) {
      assert.equal(input.requestInteractiveCodexApproval, undefined);
      leases++;
      return {
        tools: allowRead ? [{
          meta: { mcp: { serverName: kind, toolName: 'read_document', operation: 'tool' } },
          execute() { calls++; throw new Error('Live tools must never be executed.'); },
        }] : [],
        async dispose() { leases--; },
      };
    },
    async dispatchGatewayMethod(name) {
      assert.ok(['sessions.describe', 'sessions.files.list'].includes(name));
      return { ok: true, payload: name === 'sessions.describe' ? { session: entry } : { root: serverRoot } };
    },
    async captureSessionEntryCurrentCheckAsync({ isActive }) {
      leases++;
      return { entry: structuredClone(entry), source: isActive, release() { leases--; } };
    },
    async getSessionEntryAsync() { return structuredClone(entry); },
    async readVisibleSessionTranscriptMessageEntries(request) {
      assert.deepEqual(request, scope);
      onTranscript?.();
      return messages.map(message => ({ message }));
    },
  };
  let handle;
  registerHistoryDocument({
    id: pluginId,
    rootDir: serverRoot,
    runtime: { config: { current: () => config } },
    registerGatewayMethod(name, handler, { scope: declaredScope }) {
      assert.equal(name, `mcp-app-history.read.${kind}`);
      assert.equal(declaredScope, 'operator.admin');
      handle = handler;
    },
  }, kind);
  return {
    store, config, authorization, databasePath,
    set allowRead(value) { allowRead = value; },
    set onTranscript(value) { onTranscript = value; },
    get messages() { return messages; },
    set messages(value) { messages = value; },
    origin(document, nested = false) {
      const { data: _data, ...reference } = document;
      const details = {
        mcpServer: kind,
        mcpTool: toolName,
        mcpAppPreview: { mcpApp: {
          viewId, serverName: kind, toolName, toolCallId: callId,
          originSessionKey: scope.sessionKey, uiResourceUri: `ui://${kind}/app.html`,
        } },
        structuredContent: reference,
      };
      const result = { content: [{ type: 'text', text: JSON.stringify(reference) }], details };
      messages = nested ? [{
        role: 'custom', customType: 'openclaw.nested-tool.v1', display: true, excludeFromContext: true,
        details: { runId: 'run', parentToolCallId: 'parent', toolCallId: callId,
          toolName: modelToolName, isError: false, input: {}, result },
      }] : [
        { role: 'assistant', content: [{ type: 'toolCall', id: callId, name: modelToolName }] },
        { role: 'toolResult', toolName: modelToolName, toolCallId: callId, isError: false, ...result },
      ];
      return details;
    },
    async read(input = {}) {
      let outcome;
      await handle({
        params: { ...scope, viewId, mode: 'original', ...input },
        respond(...args) { outcome = args; },
        hasCurrentClientAuthority: () => !authorization.signal.aborted,
      });
      assert.equal(calls, 0);
      assert.equal(leases, 0);
      assert.ok(outcome, 'the native handler returns an outcome');
      return outcome;
    },
  };
}

test('reads a large original Univer workbook in bounded chunks using exact top-level history', async t => {
  const f = fixture(t, 'univer');
  const rows = Array.from({ length: 110 }, () => ['这是一个非 ASCII 测试。'.repeat(1200)]);
  const original = await f.store.create('Workbook', { workbook: createWorkbook('Workbook', ['Value'], rows) });
  f.origin(original);
  const [ok, desc] = await f.read();
  assert.equal(ok, true);
  assert.equal(desc.status, 'available');
  const { data, ...reference } = original;
  const bytes = Buffer.from(JSON.stringify(data));
  assert.ok(bytes.length > DOCUMENT_CHUNK_BYTES);
  assert.deepEqual(desc.document, { ...reference, dataBytes: bytes.length });
  const [firstOk, first] = await f.read({ offset: 0, revision: 1 });
  const [secondOk, second] = await f.read({ offset: DOCUMENT_CHUNK_BYTES, revision: 1 });
  assert.equal(firstOk, true);
  assert.equal(secondOk, true);
  assert.equal(first.offset, 0);
  assert.equal(second.offset, DOCUMENT_CHUNK_BYTES);
  assert.equal(Buffer.from(first.blob, 'base64').length, DOCUMENT_CHUNK_BYTES);
  assert.deepEqual(Buffer.concat([Buffer.from(first.blob, 'base64'), Buffer.from(second.blob, 'base64')]), bytes);
});

test('uses native nested results and distinguishes the original revision from the latest saved Perspective result', async t => {
  const f = fixture(t, 'perspective');
  const original = await f.store.create('Analysis', { rows: [{ city: 'London' }], config: {} });
  f.origin(original, true);
  const [ok, desc] = await f.read();
  assert.equal(ok, true);
  assert.equal(desc.document.revision, 1);
  const latest = await f.store.save(original.id, 1, 'Updated', { rows: [{ city: 'Paris' }], config: {} });
  assert.deepEqual(await f.read(), [true, { status: 'changed' }]);
  assert.equal((await f.read({ offset: 0, revision: 1 }))[0], false);
  const [latestOk, description] = await f.read({ mode: 'latest' });
  assert.equal(latestOk, true);
  assert.equal(description.document.title, 'Updated');
  assert.equal(description.document.revision, 2);
  const [chunkOk, chunk] = await f.read({ mode: 'latest', offset: 0, revision: 2 });
  assert.equal(chunkOk, true);
  assert.deepEqual(JSON.parse(Buffer.from(chunk.blob, 'base64').toString()), latest.data);
});

test('latest resolves the same saved document after a library restore or with an ID-only historical reference', async t => {
  const f = fixture(t, 'perspective');
  const saved = await f.store.create('Earlier title', { rows: [{ count: 1 }], config: {} });
  const historical = { ...saved, title: 'Title before restore', revision: saved.revision + 1 };
  const details = f.origin(historical, true);
  assert.equal((await f.read())[0], false);
  const { data, ...reference } = saved;
  const description = [true, {
    status: 'available',
    document: { ...reference, dataBytes: Buffer.byteLength(JSON.stringify(data)) },
  }];
  assert.deepEqual(await f.read({ mode: 'latest' }), description);

  details.structuredContent = { id: saved.id, kind: saved.kind };
  assert.deepEqual(await f.read({ mode: 'latest' }), description);
  const [ok, chunk] = await f.read({ mode: 'latest', offset: 0, revision: saved.revision });
  assert.equal(ok, true);
  assert.deepEqual(JSON.parse(Buffer.from(chunk.blob, 'base64').toString()), data);
});

test('reports a missing saved result only when its row or managed database is absent', async t => {
  const f = fixture(t, 'perspective');
  const saved = await f.store.create('Analysis', { rows: [{ count: 1 }], config: {} });
  const latest = { mode: 'latest' };
  f.origin({ ...saved, id: randomUUID() }, true);
  assert.deepEqual(await f.read(latest), [true, { status: 'unavailable' }]);

  f.origin(saved, true);
  f.store.close();
  rmSync(f.databasePath);
  assert.deepEqual(await f.read(latest), [true, { status: 'unavailable' }]);

  mkdirSync(f.databasePath);
  assert.equal((await f.read(latest))[0], false);
  rmdirSync(f.databasePath);
  writeFileSync(f.databasePath, 'Unreadable SQLite library fixture.');
  assert.equal((await f.read(latest))[0], false);
});

test('requires trusted native evidence before deriving the document identity', async t => {
  const f = fixture(t, 'univer');
  const original = await f.store.create('Workbook', { workbook: createWorkbook('Workbook', [], []) });
  const details = f.origin(original);
  const [assistant, result] = f.messages;
  const latest = { mode: 'latest' };
  f.messages = [result];
  assert.equal((await f.read(latest))[0], false);
  f.messages = [assistant, { ...result, role: 'assistant' }];
  assert.equal((await f.read(latest))[0], false);
  f.messages = [assistant, result];
  details.structuredContent = undefined;
  assert.equal((await f.read(latest))[0], false);
  f.origin(original, true);
  f.messages[0].details.isError = true;
  assert.equal((await f.read(latest))[0], false);
  assert.equal((await f.read({ documentId: original.id }))[0], false);
});

test('rechecks current session, read policy and effective MCP data binding', async t => {
  const f = fixture(t, 'perspective');
  const original = await f.store.create('Analysis', { rows: [{ count: 1 }], config: {} });
  f.origin(original);
  assert.equal((await f.read({ sessionId: 'different' }))[0], false);
  f.allowRead = false;
  assert.equal((await f.read())[0], false);
  f.allowRead = true;
  const server = f.config.mcp.servers.perspective;
  f.config.mcp.servers.perspective = { ...server, args: [resolve('unrelated-server.cjs')] };
  assert.equal((await f.read())[0], false);
  f.config.mcp.servers.perspective = server;
  f.onTranscript = () => f.authorization.abort();
  assert.equal((await f.read())[0], false);
});
