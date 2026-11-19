import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { assertFreshAppBuild } from '../scripts/apps.mjs';

const bundle = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { KnowledgeRepository } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const op = () => randomUUID();
const source = (repo, fields = {}) => repo.importSource({ operationId: op(), title: 'Archived evidence', name: 'source.txt', mimeType: 'text/plain', text: 'Fixed original evidence.', ...fields });
const page = (fields = {}) => ({ id: op(), expectedRevision: 0, title: 'Knowledge article', markdown: 'A retained synthesis.', tags: ['fixed-tag'], citationIds: [], ...fields });
const commit = (repo, pages) => {
  const candidate = repo.stage({ operationId: op(), baseRevision: repo.library().revision, payload: { pages, relations: [] } });
  return repo.apply({ operationId: op(), candidateId: candidate.id, baseRevision: candidate.baseRevision, contentHash: candidate.contentHash });
};
async function cleanup(directory) {
  if (dirname(directory) !== tmpdir() || !basename(directory).startsWith('wiki-catalog-tree-')) throw new Error('Unexpected test directory.');
  await rm(directory, { recursive: true, force: true });
}
async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-catalog-tree-'));
  const repo = new KnowledgeRepository(directory);
  try { await run(repo, directory); }
  finally { repo.close(); await cleanup(directory); }
}
const counts = result => Object.fromEntries(result.items.map(item => [item.key, item.count]));

test('knowledge catalog tree: folder groups count all descendant source versions while directory listings stay exact', async () => fixture(repo => {
  const root = source(repo);
  for (let index = 0; index < 23; index++) source(repo, { name: `paper-${index}.pdf`, folder: ['研究'] });
  const nested = source(repo, { name: 'nested.pdf', folder: ['研究', '子目录'] });
  source(repo, { sourceId: nested.sourceId, name: 'nested.pdf', text: 'A later immutable original.' });
  source(repo, { name: 'sheet.csv', folder: ['研究', '子目录'] });
  source(repo, { folder: ['研究手册'] });
  source(repo, { folder: ['_%[x]'] });
  assert.equal(repo.overview().sources.length, 20);
  assert.deepEqual(counts(repo.groups({ kind: 'source', groupBy: 'folder' })), { '_%[x]': 1, '研究': 26, '研究手册': 1 });
  assert.deepEqual(counts(repo.groups({ kind: 'source', groupBy: 'folder', folder: ['研究'] })), { '子目录': 3 });
  assert.equal(repo.groups({ kind: 'source', groupBy: 'folder', folder: ['研究', '子目录'] }).total, 0);
  assert.equal(repo.groups({ kind: 'source', groupBy: 'folder', folder: ['not-present'] }).total, 0);
  assert.deepEqual(repo.list({ kind: 'source', folder: [] }).items.map(item => item.id), [root.id]);
  assert.equal(repo.list({ kind: 'source', folder: ['研究'] }).total, 23);
  assert.equal(repo.list({ kind: 'source', folder: ['研究', '子目录'] }).total, 3);
  assert.equal(repo.list({ kind: 'source' }).total, 29, 'Omitted folder retains the existing complete-version collection.');
  assert.equal(repo.list({ kind: 'source', folder: ['研究'], sourceType: 'pdf', query: 'PAPER-2' }).total, 4);
  assert.deepEqual(counts(repo.groups({ kind: 'source', groupBy: 'folder', sourceType: 'pdf' })), { '研究': 25 });
  assert.deepEqual(counts(repo.groups({ kind: 'source', groupBy: 'format', folder: ['研究', '子目录'] })), { pdf: 2, spreadsheet: 1 });
  assert.deepEqual(counts(repo.groups({ kind: 'source', groupBy: 'format', folder: [] })), { other: 1 });
}));

test('knowledge catalog tree: group paging progresses past forty folders with metadata-only bounded results', async () => fixture(repo => {
  for (let index = 0; index < 47; index++) source(repo, { folder: [`Folder-${String(index).padStart(2, '0')}`, 'Nested'] });
  const first = repo.groups({ kind: 'source', groupBy: 'folder', limit: 40 });
  assert.equal(first.total, 47); assert.equal(first.items.length, 40); assert.equal(first.hasMore, true);
  const next = repo.groups({ kind: 'source', groupBy: 'folder', offset: first.items.length, limit: 40 });
  assert.equal(next.items.length, 7); assert.equal(next.hasMore, false);
  assert.equal(new Set([...first.items, ...next.items].map(item => item.key)).size, 47);
  assert.ok([...first.items, ...next.items].every(item => item.count === 1 && Object.keys(item).sort().join() === 'count,key'));
  assert.deepEqual(repo.groups({ kind: 'source', groupBy: 'folder', offset: 99 }), { kind: 'source', groupBy: 'folder', items: [], total: 47, offset: 99, hasMore: false });
  assert.ok(Buffer.byteLength(JSON.stringify(first)) < 96 * 1024);
}));

test('knowledge catalog tree: exact-folder deduplication retains distinct logical sources and shares immutable object bytes', async () => fixture(async (repo, directory) => {
  const first = source(repo, { folder: ['alpha'], deduplicate: true });
  const same = source(repo, { folder: ['alpha'], deduplicate: true });
  const elsewhere = source(repo, { folder: ['beta'], deduplicate: true });
  assert.equal(same.id, first.id); assert.notEqual(elsewhere.id, first.id); assert.notEqual(elsewhere.sourceId, first.sourceId);
  assert.equal(elsewhere.sha256, first.sha256); assert.equal((await readdir(join(directory, 'objects'))).length, 1);
  assert.deepEqual(first.folder, ['alpha']); assert.equal(first.folderRevision, 0);
  assert.equal(source(repo, { deduplicate: true }).folder.length, 0);
  assert.notEqual(source(repo, { deduplicate: true }).id, first.id, 'Root imports do not merge into a nested folder.');
  const native = repo.importBytes({ operationId: op(), title: first.title, name: first.name, mimeType: first.mimeType, deduplicate: true, folder: ['alpha'] }, new TextEncoder().encode('Fixed original evidence.'));
  assert.equal(native.id, first.id);
  const other = new KnowledgeRepository(directory);
  try { assert.equal(source(other, { folder: ['alpha'], deduplicate: true }).id, first.id); }
  finally { other.close(); }
}));

test('knowledge catalog tree: moving a logical source uses its folder revision and preserves every original, anchor, pack and organization snapshot', async () => fixture((repo, directory) => {
  const original = source(repo, { folder: ['alpha'] });
  repo.extract({ operationId: op(), sourceVersionId: original.id, action: 'run' });
  const evidence = repo.read({ kind: 'source', id: original.id }), article = page({ category: 'entity', citationIds: [evidence.anchors[0].id] });
  commit(repo, [article]);
  const pack = repo.evidence({ action: 'create', operationId: op(), pageRefs: [{ id: article.id, revision: 1 }] });
  const exported = JSON.parse(repo.export({ format: 'json', packId: pack.id }).text);
  const newer = source(repo, { sourceId: original.sourceId, text: 'A new original version.' });
  const batch = repo.organizationBatch({ action: 'prepare', operationId: op() });
  const storedOriginals = () => {
    const db = new DatabaseSync(join(directory, 'knowledge.sqlite'), { readOnly: true });
    try { return db.prepare('SELECT * FROM source_versions ORDER BY rowid').all(); } finally { db.close(); }
  };
  const stored = storedOriginals(), before = repo.library();
  const request = { kind: 'source', operationId: op(), id: original.id, expectedFolderRevision: 0, folder: ['beta', 'moved'] };
  const receipt = repo.catalogUpdate(request);
  assert.deepEqual(receipt, { kind: 'source', id: original.id, folderRevision: 1, folder: request.folder });
  assert.deepEqual(repo.catalogUpdate(request), receipt); assert.deepEqual(repo.changes({ operationId: request.operationId }).operation.result, receipt);
  assert.equal(repo.library().revision, before.revision); assert.equal(repo.library().changeSequence, before.changeSequence + 1);
  for (const id of [original.id, newer.id]) {
    const current = repo.read({ kind: 'source', id }).source;
    assert.deepEqual(current.folder, request.folder); assert.equal(current.folderRevision, 1);
    assert.equal(current.sourceId, original.sourceId);
  }
  assert.deepEqual(storedOriginals(), stored); assert.deepEqual(repo.read({ kind: 'source', id: original.id }).anchors, evidence.anchors);
  assert.deepEqual(repo.organizationBatch({ action: 'read', id: batch.id }), batch);
  const afterExport = JSON.parse(repo.export({ format: 'json', packId: pack.id }).text);
  for (const key of ['pages', 'anchors', 'sources', 'pack']) assert.deepEqual(afterExport[key], exported[key]);
  assert.equal(repo.list({ kind: 'source', folder: ['alpha'] }).total, 0);
  assert.equal(repo.list({ kind: 'source', folder: request.folder }).total, 2);
  assert.deepEqual(counts(repo.groups({ kind: 'source', groupBy: 'folder' })), { beta: 2 });
  assert.equal(source(repo, { folder: request.folder, deduplicate: true }).id, original.id, 'Deduplication uses the current logical folder.');
  const other = new KnowledgeRepository(directory);
  try {
    assert.throws(() => other.catalogUpdate({ ...request, id: newer.id, operationId: op(), folder: [] }), error => error.code === 'CONFLICT' && error.currentRevision === 1);
    assert.deepEqual(other.read({ kind: 'source', id: original.id }).source.folder, request.folder);
  } finally { other.close(); }
}));

test('knowledge catalog tree: page category changes create exact immutable revisions and omitted mutations preserve the current category', async () => fixture(repo => {
  const original = source(repo); repo.extract({ operationId: op(), sourceVersionId: original.id, action: 'run' });
  const anchor = repo.read({ kind: 'source', id: original.id }).anchors[0];
  const article = page({ category: 'concept', citationIds: [anchor.id] }), other = page({ title: 'Uncategorized' }); commit(repo, [article, other]);
  const pack = repo.evidence({ action: 'create', operationId: op(), pageRefs: [{ id: article.id, revision: 1 }] });
  const fixedExport = JSON.parse(repo.export({ format: 'json', packId: pack.id }).text);
  const before = repo.read({ kind: 'page', id: article.id }), library = repo.library();
  const request = { kind: 'page', operationId: op(), id: article.id, expectedRevision: 1, category: 'synthesis' };
  const receipt = repo.catalogUpdate(request);
  assert.deepEqual(receipt, { kind: 'page', id: article.id, pageRevision: 2, category: 'synthesis' });
  assert.deepEqual(repo.catalogUpdate(request), receipt); assert.deepEqual(repo.changes({ operationId: request.operationId }).operation.result, receipt);
  const changed = repo.read({ kind: 'page', id: article.id });
  for (const key of ['title', 'markdown', 'tags', 'citationIds']) assert.deepEqual(changed.page[key], before.page[key]);
  assert.deepEqual(changed.anchors, before.anchors); assert.deepEqual(changed.sources, before.sources);
  assert.equal(changed.page.category, 'synthesis'); assert.equal(repo.library().revision, library.revision + 1);
  assert.deepEqual(repo.read({ kind: 'page', id: article.id, revision: 1 }), before);
  const currentExport = JSON.parse(repo.export({ format: 'json', packId: pack.id }).text);
  for (const key of ['pages', 'anchors', 'sources', 'pack']) assert.deepEqual(currentExport[key], fixedExport[key]);
  assert.throws(() => repo.catalogUpdate({ ...request, operationId: op(), category: 'entity' }), error => error.code === 'CONFLICT' && error.currentRevision === 2);
  assert.throws(() => repo.catalogUpdate({ ...request, category: 'entity' }), error => error.code === 'CONFLICT');
  const cancelled = { ...request, operationId: op(), expectedRevision: 2, category: 'entity' }; let checks = 0;
  assert.throws(() => repo.catalogUpdate(cancelled, () => { if (++checks === 3) throw new Error('revoked'); }), /revoked/);
  assert.equal(repo.changes({ operationId: cancelled.operationId }).operation.found, false);
  assert.equal(repo.read({ kind: 'page', id: article.id }).page.revision, 2);
  assert.equal(repo.list({ kind: 'page', category: 'concept' }).total, 0);
  assert.deepEqual(repo.list({ kind: 'page', category: 'synthesis' }).items.map(item => item.id), [article.id]);
  commit(repo, [{ ...article, expectedRevision: 2, markdown: 'Updated content.', category: undefined }]);
  assert.equal(repo.read({ kind: 'page', id: article.id }).page.category, 'synthesis');
  repo.edit({ operationId: op(), id: article.id, expectedRevision: 3, markdown: 'Manual edit preserves its category.' });
  repo.rename({ kind: 'page', operationId: op(), id: article.id, expectedRevision: 4, name: 'Renamed synthesis' });
  assert.equal(repo.read({ kind: 'page', id: article.id }).page.category, 'synthesis');
  assert.deepEqual(counts(repo.groups({ kind: 'page', groupBy: 'category' })), { other: 1, synthesis: 1 });
  assert.equal(repo.groups({ kind: 'page', groupBy: 'category', query: 'Renamed' }).items[0].count, 1);
  assert.equal(repo.history({ id: article.id }).items.find(item => item.revision === 1).category, 'concept');
  assert.equal(repo.list({ kind: 'page', category: 'other' }).items[0].id, other.id);
}));

test('knowledge catalog tree: legacy metadata defaults safely and rejected, unchanged or revoked updates leave no receipt', async () => fixture((repo, directory) => {
  const original = source(repo), article = page(); commit(repo, [article]);
  const db = new DatabaseSync(join(directory, 'knowledge.sqlite'));
  try {
    db.prepare('DELETE FROM source_folders WHERE source_id=?').run(original.sourceId);
    db.prepare("UPDATE pages SET data=json_remove(data,'$.category') WHERE id=?").run(article.id);
  } finally { db.close(); }
  assert.deepEqual(repo.read({ kind: 'source', id: original.id }).source.folder, []);
  assert.equal(repo.read({ kind: 'source', id: original.id }).source.folderRevision, 0);
  assert.equal(repo.read({ kind: 'page', id: article.id }).page.category, 'other');
  assert.equal(repo.list({ kind: 'page', category: 'other' }).total, 1);
  assert.deepEqual(counts(repo.groups({ kind: 'page', groupBy: 'category' })), { other: 1 });
  const before = repo.library();
  const unchanged = { kind: 'source', operationId: op(), id: original.id, expectedFolderRevision: 0, folder: [] };
  assert.throws(() => repo.catalogUpdate(unchanged), error => error.code === 'INVALID_INPUT');
  const request = { ...unchanged, operationId: op(), folder: ['revoked'] }; let checks = 0;
  assert.throws(() => repo.catalogUpdate(request, () => { if (++checks === 3) throw new Error('revoked'); }), /revoked/);
  assert.deepEqual(repo.library(), before); assert.deepEqual(repo.read({ kind: 'source', id: original.id }).source.folder, []);
  assert.equal(repo.changes({ operationId: request.operationId }).operation.found, false);
  for (const folder of [[''], ['.'], ['..'], ['/absolute'], ['a\\b'], ['C:'], ['x\u0000y'], [' leading'], ['trailing '], ['x'.repeat(81)], Array(9).fill('deep')]) {
    assert.throws(() => source(repo, { folder }));
    assert.throws(() => repo.catalogUpdate({ ...request, operationId: op(), folder }));
    assert.throws(() => repo.groups({ kind: 'source', groupBy: 'folder', folder }));
  }
  assert.throws(() => source(repo, { sourceId: original.sourceId, folder: [] }));
  assert.throws(() => repo.list({ kind: 'page', folder: [] }));
  assert.throws(() => repo.list({ kind: 'source', category: 'entity' }));
  assert.throws(() => repo.groups({ kind: 'page', groupBy: 'folder' }));
  assert.throws(() => repo.groups({ kind: 'source', groupBy: 'format', limit: 41 }));
  assert.throws(() => repo.catalogUpdate({ kind: 'page', operationId: op(), id: article.id, expectedRevision: 1, category: 'invented' }));
  assert.throws(() => repo.catalogUpdate({ kind: 'page', operationId: op(), id: article.id, expectedRevision: 1, category: 'other' }), error => error.code === 'INVALID_INPUT');
  assert.throws(() => repo.catalogUpdate({ ...request, operationId: op(), id: op() }), error => error.code === 'NOT_FOUND');
}));

test('knowledge catalog tree: packaged tools expose complete groups and shared CAS assignments with exact recovery receipts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-catalog-tree-stdio-'));
  const client = new Client({ name: 'Knowledge catalog tree test', version: '1' });
  try {
    await assertFreshAppBuild('knowledge-wiki');
    await cp(resolve('plugins/extensions/knowledge-wiki/dist'), join(directory, 'package'), { recursive: true });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(directory, 'package/server.cjs')], cwd: directory, env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'data') }, stderr: 'pipe' }));
    const { tools } = await client.listTools();
    const groups = tools.find(item => item.name === 'knowledge_groups'), update = tools.find(item => item.name === 'knowledge_catalog_update');
    assert.equal(groups.annotations.readOnlyHint, true); assert.equal(groups._meta?.ui?.resourceUri, undefined);
    assert.equal(update.annotations.readOnlyHint, false);
    assert.deepEqual(update._meta?.ui?.visibility ?? ['model', 'app'], ['model', 'app']);
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result)); assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 256 * 1024);
      return result.structuredContent;
    };
    const imported = await call('source_import', { operationId: op(), title: 'Folder evidence', name: 'same.txt', mimeType: 'text/plain', folder: ['One', 'Nested'], text: 'A fixed original.' });
    assert.deepEqual(imported.data.folder, ['One', 'Nested']);
    assert.deepEqual((await call('knowledge_groups', { kind: 'source', groupBy: 'folder' })).data.items, [{ key: 'One', count: 1 }]);
    const request = { kind: 'source', operationId: op(), id: imported.data.id, libraryId: imported.library.id, expectedFolderRevision: 0, folder: ['Two'] };
    const moved = await call('knowledge_catalog_update', request);
    assert.equal(moved.type, 'catalog_update'); assert.deepEqual(moved.data, { kind: 'source', id: imported.data.id, folderRevision: 1, folder: ['Two'] });
    assert.deepEqual((await call('knowledge_changes', { operationId: request.operationId })).data.operation.result, moved.data);
    assert.deepEqual((await call('knowledge_catalog_update', request)).data, moved.data);
    assert.equal((await call('knowledge_list', { kind: 'source', folder: ['Two'] })).data.total, 1);
    const stale = await client.callTool({ name: 'knowledge_catalog_update', arguments: { ...request, operationId: op(), folder: [] } });
    assert.equal(stale.structuredContent.state, 'rejected'); assert.equal(stale.structuredContent.error.code, 'CONFLICT');
  } finally { await client.close(); await cleanup(directory); }
});
