import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { assertFreshAppBuild } from '../scripts/apps.mjs';

const bundled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { KnowledgeRepository } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const op = () => randomUUID();
const sourceInput = (fields = {}) => ({ operationId: op(), title: 'Source title', name: 'source.txt', mimeType: 'text/plain', text: 'Original evidence.', ...fields });
const mutation = (fields = {}) => ({ id: op(), expectedRevision: 0, title: 'Saved article', markdown: 'Original body.', tags: ['retained'], citationIds: [], ...fields });
const commit = (repo, pages, relations = []) => {
  const candidate = repo.stage({ operationId: op(), baseRevision: repo.library().revision, payload: { pages, relations } });
  return repo.apply({ operationId: op(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
};
async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-collections-'));
  const repo = new KnowledgeRepository(directory);
  try { await run(repo, directory); }
  finally {
    repo.close();
    if (dirname(directory) !== tmpdir() || !basename(directory).startsWith('wiki-collections-')) throw new Error('Unexpected test directory.');
    await rm(directory, { recursive: true, force: true });
  }
}

test('knowledge collections: every saved item is reachable beyond the overview, with stable ties and bounded metadata', async () => fixture(repo => {
  for (let index = 0; index < 47; index++) repo.importSource(sourceInput({ name: `source-${String(index).padStart(2, '0')}.txt` }));
  for (let index = 0; index < 106; index += 20) commit(repo, Array.from({ length: Math.min(20, 106 - index) }, (_, item) => mutation({ title: `Article ${String(index + item).padStart(3, '0')}`, markdown: 'Body must never enter directory results.' })));
  assert.equal(repo.overview().sources.length, 20);
  assert.equal(repo.overview().pages.length, 100);
  for (const [kind, count] of [['source', 47], ['page', 106], ['candidate', 6]]) {
    const ids = [];
    for (let offset = 0; ; ) {
      const result = repo.list({ kind, offset, limit: 19, sort: 'name', order: 'asc' });
      assert.equal(result.total, count); assert.equal(result.offset, offset);
      assert.ok(result.items.length <= 19);
      assert.ok(result.items.every(item => !('markdown' in item) && !('payload' in item) && !('blocks' in item)));
      ids.push(...result.items.map(item => item.id));
      if (!result.hasMore) break;
      assert.ok(result.items.length); offset += result.items.length;
    }
    assert.equal(new Set(ids).size, count);
    assert.equal(ids.length, count);
    assert.deepEqual(repo.list({ kind, offset: count + 9 }), { kind, items: [], total: count, offset: count + 9, hasMore: false });
  }
  const candidates = repo.list({ kind: 'candidate' });
  assert.ok(candidates.items.every(item => item.status === 'committed' && item.titles.length));
}));

test('knowledge collections: literal metadata filters, renamed labels and source formats work across the entire directory', async () => fixture(repo => {
  const original = repo.importSource(sourceInput({ name: 'Budget_%[1].pdf', mimeType: 'application/octet-stream', text: 'Not parsed in this test.' }));
  repo.rename({ kind: 'source', id: original.id, operationId: op(), expectedNameRevision: 0, name: '报告.pdf' });
  repo.importSource(sourceInput({ name: 'slides.pptx' }));
  repo.importSource(sourceInput({ name: 'table.tsv' }));
  repo.importSource(sourceInput({ name: 'page.htm' }));
  repo.importSource(sourceInput({ name: 'text.md' }));
  for (const [sourceType, name] of [['pdf', 'Budget_%[1].pdf'], ['presentation', 'slides.pptx'], ['spreadsheet', 'table.tsv'], ['html', 'page.htm'], ['other', 'text.md']]) {
    const result = repo.list({ kind: 'source', sourceType });
    assert.equal(result.total, 1); assert.equal(result.items[0].name, name);
  }
  assert.equal(repo.list({ kind: 'source', query: '_%[1]' }).total, 1);
  assert.equal(repo.list({ kind: 'source', query: '报告' }).items[0].displayName, '报告.pdf');
  assert.equal(repo.list({ kind: 'source', query: 'BUDGET' }).items[0].id, original.id);
  assert.equal(repo.list({ kind: 'source', query: 'Original evidence' }).total, 0, 'Directory query does not inspect bodies.');
  const input = mutation({ title: 'Needle title', tags: ['tag-filter'], markdown: 'Hidden body token.' });
  commit(repo, [input]);
  assert.equal(repo.list({ kind: 'page', query: 'tag-filter' }).items[0].id, input.id);
  assert.equal(repo.list({ kind: 'page', query: 'Hidden body' }).total, 0);
  assert.throws(() => repo.list({ kind: 'page', sourceType: 'pdf' }));
  for (const extra of [{ limit: 41 }, { offset: -1 }, { order: 'desc; DELETE FROM pages' }, { query: 'a'.repeat(201) }, { arbitrary: true }]) assert.throws(() => repo.list({ kind: 'source', ...extra }));
}));

test('knowledge collections: large candidate title summaries retain a forward-progressing bounded page', async () => fixture(repo => {
  for (let index = 0; index < 24; index++) repo.stage({ operationId: op(), baseRevision: 0, payload: { pages: Array.from({ length: 20 }, () => mutation({ title: '界'.repeat(160), markdown: 'x' })), relations: [] } });
  const ids = [];
  for (let offset = 0; ; ) {
    const result = repo.list({ kind: 'candidate', offset, limit: 40 });
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 96 * 1024);
    assert.ok(Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result })) < 256 * 1024);
    assert.ok(result.items.length); ids.push(...result.items.map(item => item.id));
    if (!result.hasMore) break;
    offset += result.items.length;
  }
  assert.equal(new Set(ids).size, 24);
}));

test('knowledge import deduplication: explicitly reuse exact archive identity atomically and preserve existing extraction and labels', async () => fixture((repo, directory) => {
  const first = repo.importSource(sourceInput());
  repo.extract({ operationId: op(), sourceVersionId: first.id, action: 'run' });
  repo.rename({ kind: 'source', operationId: op(), id: first.id, expectedNameRevision: 0, name: 'Visible name.txt' });
  const before = repo.library();
  const request = sourceInput({ deduplicate: true, title: 'Later supplied title is not archive identity' });
  const reused = repo.importSource(request);
  assert.equal(reused.id, first.id); assert.equal(reused.displayName, 'Visible name.txt'); assert.ok(reused.extraction);
  assert.equal(reused.title, first.title); assert.deepEqual(repo.library(), before);
  assert.deepEqual(repo.changes({ operationId: request.operationId }).operation.result, reused);
  assert.deepEqual(repo.importSource(request), reused);
  const other = new KnowledgeRepository(directory);
  try { assert.equal(other.importSource(sourceInput({ deduplicate: true })).id, first.id); }
  finally { other.close(); }
  assert.notEqual(repo.importSource(sourceInput({ deduplicate: true, name: 'other.txt' })).id, first.id);
  assert.notEqual(repo.importSource(sourceInput({ deduplicate: true, mimeType: 'text/markdown' })).id, first.id);
  assert.notEqual(repo.importSource(sourceInput()).id, first.id, 'Imports without opt-in retain their explicit new-source semantics.');
  const different = repo.importSource(sourceInput({ text: 'New original.' }));
  const targetVersion = repo.importSource(sourceInput({ deduplicate: true, sourceId: different.sourceId }));
  assert.equal(targetVersion.sourceId, different.sourceId); assert.equal(targetVersion.revision, 2); assert.notEqual(targetVersion.id, first.id);
  const native = repo.importBytes({ operationId: op(), title: first.title, name: first.name, mimeType: first.mimeType, deduplicate: true }, new TextEncoder().encode('Original evidence.'));
  assert.equal(native.id, first.id);
  const revoked = sourceInput({ deduplicate: true }); let checks = 0;
  assert.throws(() => repo.importSource(revoked, () => { if (++checks === 3) throw new Error('revoked'); }), /revoked/);
  assert.equal(repo.changes({ operationId: revoked.operationId }).operation.found, false);
}));

test('knowledge edit and history: preserve fixed citations, metadata, packs and old revisions while exposing current search text', async () => fixture(repo => {
  const source = repo.importSource(sourceInput()); repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'run' });
  const anchor = repo.read({ kind: 'source', id: source.id }).anchors[0];
  const initial = mutation({ citationIds: [anchor.id] }); commit(repo, [initial]);
  const old = repo.read({ kind: 'page', id: initial.id });
  const pack = repo.evidence({ action: 'create', operationId: op(), pageRefs: [{ id: initial.id, revision: 1 }] });
  const before = repo.library();
  const request = { operationId: op(), id: initial.id, expectedRevision: 1, markdown: '# Revised\n\nA unique updatedphrase.' };
  const edited = repo.edit(request);
  assert.equal(edited.page.revision, 2); assert.equal(edited.page.markdown, request.markdown);
  for (const key of ['id', 'title', 'tags', 'citationIds']) assert.deepEqual(edited.page[key], old.page[key]);
  assert.deepEqual(edited.anchors, old.anchors); assert.deepEqual(edited.sources, old.sources);
  assert.deepEqual(repo.read({ kind: 'page', id: initial.id, revision: 1 }), old);
  assert.deepEqual(repo.read({ kind: 'pack', id: pack.id }), pack);
  assert.equal(repo.library().revision, before.revision + 1); assert.equal(repo.library().changeSequence, before.changeSequence + 1);
  assert.equal(repo.search({ query: 'updatedphrase', kinds: ['page'] }).hits[0].id, initial.id);
  assert.equal(repo.search({ query: 'Original body', kinds: ['page'] }).hits.length, 0);
  repo.rename({ kind: 'page', operationId: op(), id: initial.id, expectedRevision: 2, name: 'Renamed article' });
  const history = repo.history({ id: initial.id, limit: 2 });
  assert.deepEqual(history.items.map(item => item.revision), [3, 2]); assert.equal(history.total, 3); assert.equal(history.hasMore, true);
  assert.ok(history.items.every(item => !('markdown' in item) && !('citationIds' in item)));
  assert.deepEqual(repo.history({ id: initial.id, offset: 2 }).items.map(item => item.revision), [1]);
  assert.deepEqual(repo.edit(request), edited, 'Confirmed operation replay returns the original immutable page detail.');
  assert.deepEqual(repo.changes({ operationId: request.operationId }).operation.result, edited);
}));

test('knowledge edit: concurrent CAS, unchanged text, strict limits and revoked writes leave no new revision or receipt', async () => fixture((repo, directory) => {
  const page = mutation(); commit(repo, [page]);
  const other = new KnowledgeRepository(directory);
  try {
    const request = { operationId: op(), id: page.id, expectedRevision: 1, markdown: 'New body.' };
    repo.edit(request);
    const before = repo.library();
    assert.throws(() => other.edit({ ...request, operationId: op(), markdown: 'Stale body.' }), error => error.code === 'CONFLICT' && error.currentRevision === 2);
    assert.throws(() => repo.edit({ ...request, operationId: op(), expectedRevision: 2 }), error => error.code === 'INVALID_INPUT');
    assert.throws(() => repo.edit({ ...request, markdown: 'Reused operation for another body.' }), error => error.code === 'CONFLICT');
    for (const extra of [{ markdown: '' }, { markdown: '界'.repeat(17000) }, { title: 'Forbidden title' }, { citationIds: [] }]) assert.throws(() => repo.edit({ ...request, operationId: op(), expectedRevision: 2, ...extra }));
    let checks = 0;
    const cancelled = { ...request, operationId: op(), expectedRevision: 2, markdown: 'Cancelled body.' };
    assert.throws(() => repo.edit(cancelled, () => { if (++checks === 3) throw new Error('revoked'); }), /revoked/);
    assert.deepEqual(repo.library(), before); assert.equal(repo.history({ id: page.id }).total, 2);
    assert.equal(repo.changes({ operationId: cancelled.operationId }).operation.found, false);
    assert.throws(() => repo.history({ id: op() }), error => error.code === 'NOT_FOUND');
    assert.throws(() => repo.history({ id: page.id, limit: 41 }));
  } finally { other.close(); }
}));

test('knowledge edit: escaped bodies roll back before commit and exact receipts remain recoverable with a full change backlog', async () => fixture(repo => {
  const page = mutation(); commit(repo, [page]);
  const before = repo.library(), original = repo.read({ kind: 'page', id: page.id });
  const wireBytes = (type, data, library = repo.library()) => {
    const payload = { ok: true, library, type, data };
    return Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload }));
  };
  const assertRejected = request => {
    assert.throws(() => repo.edit(request), error => error.code === 'LIMIT_EXCEEDED');
    assert.deepEqual(repo.library(), before);
    assert.deepEqual(repo.read({ kind: 'page', id: page.id }), original);
    assert.equal(repo.history({ id: page.id }).total, 1);
    assert.equal(repo.changes({ operationId: request.operationId }).operation.found, false);
  };
  for (const markdown of ['\u0001'.repeat(24000), '\\'.repeat(45000)]) {
    assert.ok(Buffer.byteLength(markdown) < 48 * 1024);
    assertRejected({ operationId: op(), id: page.id, expectedRevision: 1, markdown });
  }
  // Exercise the receipt wrapper's own boundary, independently of the direct
  // page response, including the maximum permitted operation ID length.
  const operationId = 'edge'.padEnd(128, 'x');
  const after = { ...before, revision: before.revision + 1, changeSequence: before.changeSequence + 1 };
  const template = { ...original, page: { ...original.page, revision: 2, markdown: '' } };
  const headroomBudget = 256 * 1024 - 4096;
  const base = wireBytes('page', template, after);
  const unit = wireBytes('page', { ...template, page: { ...template.page, markdown: '\u0001' } }, after) - base;
  const edgeBody = '\u0001'.repeat(Math.floor((headroomBudget - base) / unit));
  const edgeDetail = { ...template, page: { ...template.page, markdown: edgeBody } };
  assert.ok(wireBytes('page', edgeDetail, after) <= headroomBudget);
  assert.ok(wireBytes('changes', { changes: [], hasMore: false, operation: { id: operationId, found: true, result: edgeDetail } }, after) > headroomBudget);
  assertRejected({ operationId, id: page.id, expectedRevision: 1, markdown: edgeBody });

  const request = { operationId: 'accepted'.padEnd(128, 'x'), id: page.id, expectedRevision: 1, markdown: '\u0001'.repeat(18000) };
  const edited = repo.edit(request);
  assert.ok(wireBytes('page', edited) < 256 * 1024);
  for (let index = 0; index < 100; index++) repo.importSource(sourceInput({ name: `Backlog-${index}.txt` }));
  const recovery = repo.changes({ operationId: request.operationId, limit: 100 });
  assert.deepEqual(recovery.operation.result, edited);
  assert.ok(wireBytes('changes', recovery) < 256 * 1024);
  assert.ok(recovery.changes.length < 100); assert.equal(recovery.hasMore, true);
  assert.equal(repo.changes({ limit: 100 }).changes.length, 100, 'The remaining history is available independently of receipt recovery.');
  assert.deepEqual(repo.edit(request), edited);
}));

test('knowledge edit: reserved metadata space remains available when recovering an old receipt after a larger library rename', async () => fixture(repo => {
  const page = mutation(); commit(repo, [page]);
  const original = repo.read({ kind: 'page', id: page.id }), before = repo.library();
  const operationId = 'recover'.padEnd(128, 'x');
  const wireBytes = (type, data, library = repo.library()) => {
    const payload = { ok: true, library, type, data };
    return Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload }));
  };
  const after = { ...before, revision: before.revision + 1, changeSequence: before.changeSequence + 1 };
  const recoveryFor = markdown => ({ changes: [], hasMore: false, operation: { id: operationId, found: true, result: { ...original, page: { ...original.page, revision: 2, markdown } } } });
  const base = wireBytes('changes', recoveryFor(''), after);
  const unit = wireBytes('changes', recoveryFor('\u0001'), after) - base;
  const markdown = '\u0001'.repeat(Math.floor((256 * 1024 - 4096 - base) / unit));
  const edited = repo.edit({ operationId, id: page.id, expectedRevision: 1, markdown });
  assert.deepEqual(repo.changes({ operationId }).operation.result, edited);
  repo.rename({ kind: 'library', operationId: op(), id: before.id, expectedNameRevision: before.nameRevision, name: '"'.repeat(160) });
  const recovery = repo.changes({ operationId });
  assert.deepEqual(recovery.operation.result, edited);
  assert.ok(wireBytes('changes', recovery) > 256 * 1024 - 4096, 'Recovery uses the space reserved by the original write.');
  assert.ok(wireBytes('changes', recovery) <= 256 * 1024);
}));

test('knowledge collections: packaged stdio publishes readonly catalogs and App-only edits with exact operation recovery', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-collections-stdio-'));
  const client = new Client({ name: 'Knowledge collections test', version: '1' });
  try {
    await assertFreshAppBuild('knowledge-wiki');
    await cp(resolve('plugins/extensions/knowledge-wiki/dist'), join(directory, 'package'), { recursive: true });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(directory, 'package/server.cjs')], cwd: directory, env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'data') }, stderr: 'pipe' }));
    const { tools } = await client.listTools();
    for (const name of ['knowledge_list', 'knowledge_history']) {
      const tool = tools.find(item => item.name === name);
      assert.equal(tool.annotations.readOnlyHint, true); assert.equal(tool._meta?.ui?.resourceUri, undefined);
    }
    const editTool = tools.find(item => item.name === 'knowledge_edit');
    assert.equal(editTool.annotations.readOnlyHint, false); assert.deepEqual(editTool._meta.ui.visibility, ['app']);
    const call = async (name, args) => {
      const response = await client.callTool({ name, arguments: args });
      assert.ok(!response.isError, JSON.stringify(response)); assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 256 * 1024);
      return response.structuredContent;
    };
    const source = await call('source_import', sourceInput());
    const reused = await call('source_import', sourceInput({ deduplicate: true }));
    assert.equal(reused.data.id, source.data.id);
    const list = await call('knowledge_list', { kind: 'source', query: 'SOURCE', limit: 1 });
    assert.equal(list.type, 'list'); assert.equal(list.data.total, 1); assert.equal(list.data.items[0].id, source.data.id);
    const page = mutation();
    const staged = await call('wiki_commit', { operationId: op(), baseRevision: list.library.revision, payload: { pages: [page], relations: [] } });
    await call('wiki_apply', { operationId: op(), candidateId: staged.data.id, baseRevision: staged.data.baseRevision, contentHash: staged.data.contentHash });
    const request = { operationId: op(), id: page.id, expectedRevision: 1, markdown: 'User saved **Markdown**.' };
    const edited = await call('knowledge_edit', request);
    assert.equal(edited.type, 'page'); assert.equal(edited.data.page.revision, 2); assert.equal(edited.data.page.markdown, request.markdown);
    assert.deepEqual((await call('knowledge_changes', { operationId: request.operationId })).data.operation.result, edited.data);
    assert.deepEqual((await call('knowledge_edit', request)).data, edited.data);
    const history = await call('knowledge_history', { id: page.id, limit: 1 });
    assert.equal(history.type, 'history'); assert.equal(history.data.total, 2); assert.equal(history.data.hasMore, true); assert.ok(!('markdown' in history.data.items[0]));
    const stale = await client.callTool({ name: 'knowledge_edit', arguments: { ...request, operationId: op() } });
    assert.equal(stale.structuredContent.state, 'rejected'); assert.equal(stale.structuredContent.error.code, 'CONFLICT');
    assert.equal(stale.structuredContent.error.currentRevision, 2);
    for (const markdown of ['\u0001'.repeat(24000), '\\'.repeat(45000)]) {
      const request = { operationId: op(), id: page.id, expectedRevision: 2, markdown };
      const rejected = await client.callTool({ name: 'knowledge_edit', arguments: request });
      assert.equal(rejected.structuredContent.state, 'rejected'); assert.equal(rejected.structuredContent.error.code, 'LIMIT_EXCEEDED');
      const receipt = await call('knowledge_changes', { operationId: request.operationId });
      assert.equal(receipt.data.operation.found, false); assert.deepEqual(receipt.library, edited.library);
      assert.deepEqual((await call('knowledge_read', { kind: 'page', id: page.id })).data, edited.data);
    }
  } finally {
    await client.close();
    if (dirname(directory) !== tmpdir() || !basename(directory).startsWith('wiki-collections-')) throw new Error('Unexpected test directory.');
    await rm(directory, { recursive: true, force: true });
  }
});
