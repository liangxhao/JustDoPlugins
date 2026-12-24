import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
  const pluginId = kind;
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
  const toolName = { univer: 'create_spreadsheet', perspective: 'analyze_data', sculta: 'create_model' }[kind];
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
    origin(document, nested = false, originTool = toolName) {
      const { data: _data, ...reference } = document;
      const modelToolName = `${kind}__${originTool}`;
      const details = {
        mcpServer: kind,
        mcpTool: originTool,
        mcpAppPreview: { mcpApp: {
          viewId, serverName: kind, toolName: originTool, toolCallId: callId,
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

test('Sculta history reads a saved model script using the native creation receipt', async t => {
  const f = fixture(t, 'sculta');
  const data = { code: 'shape = box(40, 30, 12)' };
  const saved = await f.store.create('Test model', data);
  f.origin(saved, true);
  const [ok, description] = await f.read();
  assert.equal(ok, true);
  assert.equal(description.status, 'available');
  assert.equal(description.document.kind, 'sculta');
  const [readOk, payload] = await f.read({ revision: saved.revision, offset: 0 });
  assert.equal(readOk, true);
  assert.deepEqual(JSON.parse(Buffer.from(payload.blob, 'base64').toString('utf8')), data);
});

test('Sculta pins creation and open receipts to immutable script revisions', async t => {
  const f = fixture(t, 'sculta');
  const data = { code: 'shape = box(40, 30, 12)\n' + '# 示例脚本\n'.repeat(600) };
  const created = await f.store.create('Model at creation', data, undefined, true);
  const edited = await f.store.save(created.id, 1, 'Model at first open', { code: 'shape = box(48, 30, 12)' });
  const opened = f.store.openHistory(created.id);
  assert.equal(opened.historySnapshot, 1);
  assert.deepEqual(f.store.openHistory(created.id), opened);
  assert.deepEqual(opened.data, edited.data);
  await f.store.save(created.id, 2, 'Current model', { code: 'shape = box(64, 30, 12)' });

  for (const receipt of [created, opened]) {
    f.origin(receipt, true, receipt === opened ? 'open_document' : 'create_model');
    if (receipt === created) f.messages[0].details.input = '[Nested tool input omitted: exceeds display limit]';
    const { data: original, historySnapshot, ...reference } = receipt;
    assert.equal(historySnapshot, 1);
    const bytes = Buffer.from(JSON.stringify(original));
    assert.deepEqual(await f.read(), [true, { status: 'available', document: { ...reference, dataBytes: bytes.length } }]);
    assert.deepEqual(await f.read({ revision: receipt.revision, offset: 0 }), [true, { offset: 0, blob: bytes.toString('base64') }]);
    assert.equal((await f.read({ mode: 'latest' }))[0], false);
    assert.equal((await f.read({ revision: 3, offset: 0 }))[0], false);
  }
  f.allowRead = false;
  assert.equal((await f.read())[0], false, 'An open receipt alone cannot authorize reading the saved script');
  f.allowRead = true;

  const db = new DatabaseSync(f.databasePath);
  try {
    const stored = db.prepare('SELECT revision FROM document_history_snapshots ORDER BY revision').all();
    assert.deepEqual(stored.map(row => row.revision), [1, 2], 'Repeated opens reuse the same snapshot and saving alone does not pin');
    db.prepare('DELETE FROM document_history_snapshots WHERE id = ? AND revision = 1').run(created.id);
  } finally { db.close(); }
  f.origin(created);
  assert.deepEqual(await f.read(), [true, { status: 'unavailable' }]);
  assert.equal((await f.read({ mode: 'latest' }))[0], false);
  assert.equal(f.store.get(created.id).revision, 3);
});

test('Sculta rolls back creation when the immutable history copy cannot be written', async t => {
  const f = fixture(t, 'sculta');
  const db = new DatabaseSync(f.databasePath);
  try {
    db.exec(`CREATE TRIGGER reject_history_snapshot BEFORE INSERT ON document_history_snapshots
      BEGIN SELECT RAISE(ABORT, 'History storage unavailable.'); END`);
  } finally { db.close(); }
  await assert.rejects(f.store.create('Failed creation', { code: 'shape = box(4, 3, 2)' }, undefined, true), /History storage unavailable/);
  assert.deepEqual(f.store.list(), []);
});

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

test('restores the latest Perspective revision from native nested history even when the original input was omitted', async t => {
  const f = fixture(t, 'perspective');
  const original = await f.store.create('Analysis', { rows: [{ city: 'London' }], config: {} });
  f.origin(original, true);
  f.messages[0].details.input = '[Nested tool input omitted: exceeds display limit]';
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
