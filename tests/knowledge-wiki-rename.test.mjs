import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { assertFreshAppBuild } from '../scripts/apps.mjs';

const bundled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { KnowledgeRepository } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const op = () => randomUUID();
const source = (repo, text = 'Original evidence.', sourceId) => repo.importSource({ operationId: op(), title: 'Original title', name: 'original.md', mimeType: 'text/markdown', text, ...(sourceId ? { sourceId } : {}) });
const read = (repo, kind, id, revision) => repo.read({ kind, id, ...(revision ? { revision } : {}) });
async function cleanup(directory) {
  if (dirname(directory) !== tmpdir() || !basename(directory).startsWith('knowledge-rename-')) throw new Error('Unexpected test directory.');
  await rm(directory, { recursive: true, force: true });
}
function createPage(repo, citationIds = []) {
  const id = randomUUID();
  const candidate = repo.stage({ operationId: op(), baseRevision: repo.library().revision, payload: { pages: [{ id, expectedRevision: 0, title: 'Original article', markdown: 'Original **body**.', tags: ['kept'], citationIds }], relations: [] } });
  repo.apply({ operationId: op(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
  return read(repo, 'page', id).page;
}
async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-rename-'));
  const repo = new KnowledgeRepository(directory);
  try { await run(repo, directory); }
  finally { repo.close(); await cleanup(directory); }
}

test('knowledge rename: source labels persist across versions without changing fixed evidence or original facts', async () => fixture(async (repo, directory) => {
  const first = source(repo);
  repo.extract({ operationId: op(), sourceVersionId: first.id, action: 'run' });
  const firstRead = read(repo, 'source', first.id);
  const page = createPage(repo, [firstRead.anchors[0].id]);
  const pack = repo.evidence({ action: 'create', operationId: op(), pageRefs: [{ id: page.id, revision: page.revision }] });
  const exported = JSON.parse(repo.export({ format: 'json', packId: pack.id }).text);
  const second = source(repo, 'Second original evidence.', first.sourceId);
  repo.extract({ operationId: op(), sourceVersionId: second.id, action: 'run' });
  const batch = repo.organizationBatch({ action: 'prepare', operationId: op() });
  const before = repo.library();
  const archived = () => {
    const database = new DatabaseSync(join(directory, 'knowledge.sqlite'), { readOnly: true });
    try { return database.prepare('SELECT * FROM source_versions ORDER BY revision').all(); }
    finally { database.close(); }
  };
  const originalRows = archived();
  const rename = { kind: 'source', id: first.id, operationId: op(), expectedNameRevision: 0, name: '研究资料.md' };
  const receipt = repo.rename(rename);
  assert.deepEqual(receipt, { kind: 'source', id: first.id, name: '研究资料.md', nameRevision: 1 });
  assert.deepEqual(repo.rename(rename), receipt);
  assert.equal(repo.library().changeSequence, before.changeSequence + 1);
  assert.equal(repo.library().revision, before.revision);
  for (const id of [first.id, second.id]) {
    const version = read(repo, 'source', id).source;
    assert.equal(version.displayName, rename.name);
    assert.equal(version.nameRevision, 1);
    assert.equal(version.name, 'original.md');
    assert.equal(version.title, 'Original title');
  }
  assert.deepEqual(read(repo, 'source', first.id).anchors, firstRead.anchors);
  assert.deepEqual(read(repo, 'source', first.id).blocks, firstRead.blocks);
  assert.equal(repo.readOriginal(first.id).bytes.toString(), 'Original evidence.');
  assert.deepEqual(archived(), originalRows);
  const afterExport = JSON.parse(repo.export({ format: 'json', packId: pack.id }).text);
  for (const field of ['pages', 'anchors', 'sources', 'pack']) assert.deepEqual(afterExport[field], exported[field]);
  assert.deepEqual(repo.organizationBatch({ action: 'read', id: batch.id }), batch);
  assert.ok(repo.graph({}).nodes.filter(item => item.kind === 'source').every(item => item.title === rename.name));
  assert.equal(repo.search({ query: '研究资料', kinds: ['source'] }).hits.length, 2);
  const originalTitleHits = repo.search({ query: 'Original title', kinds: ['source'] }).hits;
  assert.equal(originalTitleHits.length, 2);
  assert.ok(originalTitleHits.every(hit => hit.title === rename.name));
  repo.extract({ operationId: op(), sourceVersionId: second.id, action: 'run' });
  assert.equal(repo.search({ query: '研究资料', kinds: ['source'] }).hits.length, 2);
  const third = source(repo, 'Third original evidence.', first.sourceId);
  assert.equal(third.displayName, rename.name);
  const pendingSource = repo.health({ checks: ['awaiting_extraction'] }).findings
    .flatMap(finding => finding.sourceRefs).find(item => item.id === third.id);
  assert.ok(pendingSource, 'The unparsed version remains visible in the health check.');
  assert.equal(pendingSource.title, rename.name);
  const reopened = new KnowledgeRepository(directory);
  try {
    assert.equal(read(reopened, 'source', first.id).source.displayName, rename.name);
    assert.deepEqual(reopened.changes({ operationId: rename.operationId }).operation.result, receipt);
  } finally { reopened.close(); }
}));

test('knowledge rename: compare-and-swap and revoked writes cannot overwrite newer source labels', async () => fixture(async (repo, directory) => {
  const item = source(repo);
  const other = new KnowledgeRepository(directory);
  try {
    const first = { kind: 'source', id: item.id, operationId: op(), expectedNameRevision: 0, name: 'Current.md' };
    repo.rename(first);
    assert.throws(() => other.rename({ ...first, operationId: op(), name: 'Stale.md' }), error => error.code === 'CONFLICT' && error.currentRevision === 1);
    assert.throws(() => repo.rename({ ...first, name: 'Different.md' }), error => error.code === 'CONFLICT');
    let boundary = 0;
    assert.throws(() => repo.rename({ ...first, operationId: op(), expectedNameRevision: 1, name: 'Denied.md' }, () => {
      if (++boundary === 3) throw new Error('Write authority revoked');
    }), /authority revoked/);
    assert.equal(read(repo, 'source', item.id).source.displayName, 'Current.md');
    assert.equal(read(repo, 'source', item.id).source.nameRevision, 1);
  } finally { other.close(); }
}));

test('knowledge rename: library names have separate revisions and leave pending Wiki candidates valid', async () => fixture(async repo => {
  const before = repo.library();
  const candidate = repo.stage({ operationId: op(), baseRevision: before.revision, payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title: 'Pending article', markdown: 'Body', tags: [], citationIds: [] }], relations: [] } });
  repo.rename({ kind: 'library', id: before.id, operationId: op(), expectedNameRevision: 0, name: '我的研究库' });
  assert.equal(repo.library().title, '我的研究库');
  assert.equal(repo.library().nameRevision, 1);
  assert.equal(repo.library().revision, before.revision);
  assert.throws(() => repo.rename({ kind: 'library', id: before.id, operationId: op(), expectedNameRevision: 0, name: 'Stale' }), error => error.code === 'CONFLICT');
  assert.throws(() => repo.rename({ kind: 'library', id: randomUUID(), operationId: op(), expectedNameRevision: 1, name: 'Foreign' }), error => error.code === 'NOT_FOUND');
  assert.equal(repo.apply({ operationId: op(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision }).status, 'committed');
}));

test('knowledge rename: article title changes create one new page revision and preserve historical content', async () => fixture(async repo => {
  const before = createPage(repo);
  const baseRevision = repo.library().revision;
  const input = { kind: 'page', id: before.id, operationId: op(), expectedRevision: before.revision, name: 'Renamed article' };
  const result = repo.rename(input);
  assert.deepEqual(result, { kind: 'page', id: before.id, name: input.name, pageRevision: before.revision + 1 });
  assert.deepEqual(repo.rename(input), result);
  const after = read(repo, 'page', before.id).page;
  assert.equal(after.title, input.name);
  for (const field of ['markdown', 'tags', 'citationIds']) assert.deepEqual(after[field], before[field]);
  assert.deepEqual(read(repo, 'page', before.id, before.revision).page, before);
  assert.equal(repo.library().revision, baseRevision + 1);
  assert.equal(repo.graph({}).nodes.find(node => node.id === before.id).title, input.name);
  assert.equal(repo.search({ query: 'Renamed', kinds: ['page'] }).hits[0].id, before.id);
  assert.throws(() => repo.rename({ ...input, operationId: op(), name: 'Stale rename' }), error => error.code === 'CONFLICT');
}));

test('knowledge rename: malformed names, extra writes and foreign IDs are rejected', async () => fixture(async repo => {
  const item = source(repo);
  const input = { kind: 'source', id: item.id, operationId: op(), expectedNameRevision: 0, name: 'Valid.md' };
  for (const name of ['', '   ', '../escape', 'dir\\name', 'bad\u0000name', 'newline\n', '.', '..', 'x'.repeat(256)])
    assert.throws(() => repo.rename({ ...input, operationId: op(), name }));
  assert.throws(() => repo.rename({ ...input, markdown: 'forbidden content change' }));
  assert.throws(() => repo.rename({ ...input, id: randomUUID() }), error => error.code === 'NOT_FOUND');
  assert.equal(read(repo, 'source', item.id).source.nameRevision, 0);
}));

test('knowledge rename: packaged stdio exposes renaming to agents and the App and resolves its operation receipt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-rename-stdio-'));
  const client = new Client({ name: 'Knowledge rename test', version: '1' });
  try {
    await assertFreshAppBuild('knowledge-wiki');
    await cp(resolve('plugins/extensions/knowledge-wiki/dist'), join(directory, 'package'), { recursive: true });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(directory, 'package/server.cjs')], cwd: directory, env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'data') }, stderr: 'pipe' }));
    const tools = await client.listTools();
    const tool = tools.tools.find(item => item.name === 'knowledge_rename');
    assert.equal(tool.annotations.readOnlyHint, false);
    assert.equal(tool.annotations.destructiveHint, true);
    const visibility = tool._meta?.ui?.visibility ?? ['model', 'app'];
    assert.ok(visibility.includes('model') && visibility.includes('app'));
    assert.equal(tool._meta?.ui?.resourceUri, undefined);
    const call = async (name, args) => {
      const response = await client.callTool({ name, arguments: args });
      assert.ok(!response.isError, JSON.stringify(response));
      return response.structuredContent;
    };
    const { library } = await call('knowledge_read', { kind: 'library' });
    const args = { kind: 'library', id: library.id, operationId: op(), expectedNameRevision: library.nameRevision, name: 'Stored library name' };
    const renamed = await call('knowledge_rename', args);
    assert.equal(renamed.type, 'rename');
    assert.equal(renamed.library.title, args.name);
    assert.equal(renamed.library.nameRevision, library.nameRevision + 1);
    assert.deepEqual((await call('knowledge_changes', { operationId: args.operationId })).data.operation.result, renamed.data);
    assert.deepEqual((await call('knowledge_rename', args)).data, renamed.data);
    const imported = await call('source_import', {
      operationId: op(), title: 'Synthetic research note', name: 'original.txt', mimeType: 'text/plain', text: 'Synthetic evidence.',
    });
    const { data: { source: original } } = await call('knowledge_read', { kind: 'source', id: imported.data.id });
    const name = 'Research notes.txt';
    const updated = await call('knowledge_rename', {
      kind: 'source', id: original.id, expectedNameRevision: original.nameRevision, operationId: op(), name,
    });
    const { data: { source: current } } = await call('knowledge_read', { kind: 'source', id: original.id });
    assert.equal(updated.data.name, name);
    assert.equal(current.displayName, name);
    assert.equal(current.name, original.name);
    assert.equal(current.sha256, original.sha256);
  } finally { await client.close(); await cleanup(directory); }
});
