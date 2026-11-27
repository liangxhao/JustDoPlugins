import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync } from 'node:fs';
import { link, mkdtemp, readFile, rm, unlink, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { randomUUID } from 'node:crypto';
const bundled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository/objects.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { ObjectStore, hashBytes } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const repoBundle = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { KnowledgeRepository } = await import('data:text/javascript;base64,' + Buffer.from(repoBundle.outputFiles[0].text).toString('base64'));
const defaults = { offset:0, limit:20 };
const op = () => randomUUID();
function importText(repo, text = '中文知识与引用定位', sourceId) {
  return repo.importSource({operationId:op(),title:'领域资料', name:'notes.md', mimeType:'text/markdown',text,...(sourceId?{sourceId}:{})});
}
function candidate(repo, anchorIds = [], id = randomUUID(), expectedRevision = 0, markdown = '知识应当保留原始引用。') {
  return repo.stage({operationId:op(),baseRevision:repo.library().revision,payload:{pages:[{id,expectedRevision,title:'知识组织',markdown,tags:['领域'],citationIds:anchorIds}],relations:[]}});
}
function apply(repo, c, operationId = op()) { return repo.apply({operationId,candidateId:c.id,contentHash:c.contentHash,baseRevision:c.baseRevision}); }

test('knowledge objects: immutable hash publication, repeat import and corruption rejection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-objects-'));
  try {
    const store = new ObjectStore(dir);
    const bytes = Buffer.from('知识来源原件');
    const result = store.publish(bytes);
    assert.equal(result.hash, hashBytes(bytes));
    assert.deepEqual(store.read(result.hash), bytes);
    assert.deepEqual(store.publish(bytes), result);
    assert.deepEqual(await readdir(join(dir, 'staging')), []);
    assert.equal((await readdir(join(dir, 'objects'))).length, 1);
    await writeFile(join(dir, 'objects', result.hash), 'corrupted');
    assert.throws(() => store.read(result.hash), /INTEGRITY/);
    assert.throws(() => store.publish(bytes), /INTEGRITY/);
    assert.throws(() => store.read('../escape'), /INVALID_OBJECT/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('editable source keeps one named file and refreshes exact evidence without replacing old quotes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-editable-'));
  const repo = new KnowledgeRepository(dir);
  try {
    const input = { operationId: op(), title: 'Project notes', name: '会议纪要.md', mimeType: 'text/markdown', text: 'Original notes', editable: true, deduplicate: true };
    const source = repo.importSource(input);
    const relative = repo.prepareEditableOriginal(source.id);
    const path = join(dir, relative);
    assert.equal(relative, ['files', source.sourceId, input.name].join('/'));
    assert.deepEqual(await readdir(join(dir, 'objects')), []);
    assert.deepEqual(await readdir(join(dir, 'files', source.sourceId)), [input.name]);
    assert.deepEqual(repo.importSource({ ...input, operationId: op() }), source);

    const first = repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'run' });
    const anchor = repo.read({ kind: 'source', id: source.id, ...defaults }).anchors[0];
    await writeFile(path, 'Edited in another app');
    assert.equal(repo.prepareEditableOriginal(source.id), relative);
    assert.throws(() => repo.readOriginal(source.id), { code: 'SOURCE_EDITED' });
    assert.throws(() => repo.extract({ operationId: op(), sourceVersionId: source.id }), { code: 'SOURCE_EDITED' });

    const refresh = { operationId: op(), sourceVersionId: source.id, expectedExtractionId: first.extraction.id, action: 'refresh' };
    const prepared = repo.prepareExtraction(refresh);
    assert.equal(prepared.sourceHash, hashBytes('Edited in another app'));
    await writeFile(path, 'Edited again while parsing');
    assert.throws(() => repo.extract(refresh, undefined, {
      expectedExtractionId: first.extraction.id,
      sourceHash: prepared.sourceHash,
    }), { code: 'CONFLICT' });
    assert.equal(repo.overview().totals.sources, 1);

    const updated = repo.extract(refresh);
    assert.equal(updated.source.sourceId, source.sourceId);
    assert.equal(updated.source.revision, 2);
    assert.equal(repo.prepareEditableOriginal(updated.source.id), relative);
    assert.equal(repo.readOriginal(updated.source.id).bytes.toString(), 'Edited again while parsing');
    assert.throws(() => repo.prepareEditableOriginal(source.id), { code: 'HISTORICAL_SOURCE' });
    assert.equal(repo.read({ kind: 'anchor', id: anchor.id, ...defaults }).quote, 'Original notes');
    assert.deepEqual(repo.extract(refresh), updated);
    assert.deepEqual(await readdir(join(dir, 'objects')), []);
    assert.deepEqual(await readdir(join(dir, 'files', source.sourceId)), [input.name]);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test('legacy originals keep shared archive evidence and use one stable editable file when opened', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-editable-legacy-'));
  const repo = new KnowledgeRepository(dir);
  try {
    const source = importText(repo, 'Shared immutable original');
    const other = importText(repo, 'Shared immutable original');
    assert.deepEqual(await readdir(join(dir, 'objects')), [source.sha256]);
    const relative = repo.prepareEditableOriginal(source.id);
    const path = join(dir, relative);
    assert.equal(await readFile(path, 'utf8'), 'Shared immutable original');
    await writeFile(path, 'Local edits');
    assert.equal(repo.prepareEditableOriginal(source.id), relative);
    assert.equal(repo.readOriginal(source.id).bytes.toString(), 'Shared immutable original');
    assert.equal(repo.readOriginal(other.id).bytes.toString(), 'Shared immutable original');

    const updated = importText(repo, 'Later archived update', source.sourceId);
    assert.equal(updated.revision, 2);
    assert.throws(() => repo.prepareEditableOriginal(updated.id), { code: 'HISTORICAL_SOURCE' });
    assert.equal(await readFile(path, 'utf8'), 'Local edits');
    assert.equal(repo.readOriginal(updated.id).bytes.toString(), 'Later archived update');
    await writeFile(path, 'Later archived update');
    assert.equal(repo.prepareEditableOriginal(updated.id), relative);

    const alias = join(dir, 'unrelated-file.md');
    await link(path, alias);
    assert.throws(() => repo.prepareEditableOriginal(updated.id), { code: 'INTEGRITY' });
    await unlink(alias);
    assert.equal(repo.prepareEditableOriginal(updated.id), relative);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test('cancelled editable import rolls back its record and removes the unpublished file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-editable-cancel-'));
  const repo = new KnowledgeRepository(dir);
  const namedFiles = () => readdirSync(join(dir, 'files'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.name);
  try {
    const input = { operationId: op(), title: 'Draft', name: 'draft.md', mimeType: 'text/markdown', text: 'Draft bytes', editable: true };
    assert.throws(() => repo.importSource(input, () => {
      if (namedFiles().includes(input.name)) throw new Error('Cancelled before commit.');
    }), /Cancelled before commit/);
    assert.equal(repo.overview().totals.sources, 0);
    assert.deepEqual(namedFiles(), []);
    assert.deepEqual(await readdir(join(dir, 'staging')), []);
    const imported = repo.importSource(input);
    assert.equal(await readFile(join(dir, repo.prepareEditableOriginal(imported.id)), 'utf8'), input.text);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test('knowledge repository: originals, Chinese short search, extraction provenance and persistent history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-library-'));
  let repo;
  try {
    repo = new KnowledgeRepository(dir);
    const initial = repo.library();
    const source = importText(repo);
    assert.equal(repo.library().revision, 0);
    assert.equal(repo.library().changeSequence, initial.changeSequence + 1);
    assert.equal(repo.readOriginal(source.id).bytes.toString(), '中文知识与引用定位');
    const extracted = repo.extract({operationId:op(),sourceVersionId:source.id,action:'run'});
    assert.equal(extracted.extraction.provenance, 'extracted');
    const detail = repo.read({kind:'source',id:source.id,...defaults});
    const anchor = detail.anchors[0];
    assert.equal(repo.search({query:'知识',kinds:['source'],...defaults}).strategy, 'literal');
    assert.ok(repo.search({query:'知识',kinds:['source'],...defaults}).hits.length);
    assert.ok(repo.search({query:'引用定位',kinds:['source'],...defaults}).hits.length);
    assert.equal(repo.search({query:'%',kinds:['source'],...defaults}).hits.length, 0);
    const c = candidate(repo, [anchor.id]);
    assert.ok(!('payload' in repo.overview().candidates[0]));
    const committed = apply(repo,c);
    assert.equal(committed.revision, 1);
    const page = committed.pages[0];
    const pack = repo.evidence({action:'create',operationId:op(),pageRefs:[{id:page.id,revision:1}],anchorIds:[]});
    const retained = repo.evidence({action:'retain',id:pack.id,operationId:op(),pageRefs:[],anchorIds:[]});
    assert.equal(retained.manifestHash,pack.manifestHash);
    assert.equal(repo.library().revision,1);
    assert.equal(repo.overview().pages.length,1);
    repo.extract({operationId:op(),sourceVersionId:source.id,action:'attach',extraction:{method:'host-tool',methodVersion:'1',status:'partial',warnings:['Reported extraction'],blocks:[{id:'reported',text:'新提取结果',locator:{kind:'pdf',page:6}}]}});
    assert.equal(repo.read({kind:'anchor',id:anchor.id,...defaults}).quote, '中文知识与引用定位');
    const exported=repo.export({format:'json',pageRefs:[],packId:pack.id});
    assert.ok(exported.text.includes(anchor.id));
    assert.equal(repo.read({kind:'source',id:source.id,...defaults}).extraction.provenance,'reported');
    repo.close();
    repo = new KnowledgeRepository(dir);
    assert.equal(repo.library().id, initial.id);
    assert.equal(repo.read({kind:'page',id:page.id,revision:1,...defaults}).page.markdown,'知识应当保留原始引用。');
    assert.equal(repo.evidence({action:'read',id:pack.id,pageRefs:[],anchorIds:[]}).manifestHash,pack.manifestHash);
    assert.ok(repo.graph({depth:1,limit:40}).edges.some(e=>e.kind==='reference'));
  } finally { repo?.close(); await rm(dir,{recursive:true,force:true}); }
});
test('knowledge search combines literal lexical terms and centers bounded excerpts on matches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-search-'));
  const repo = new KnowledgeRepository(dir);
  try {
    const articles = [
      { title: 'Lineage report', markdown: `${'💡Background paragraph. '.repeat(80)}The late marker for 复查 is %_ and the literal "flag" extends the result.` },
      { title: 'Lineage appendix', markdown: 'Another 复查 only matches lineage; percent and underscore are absent.' },
      { title: 'Unrelated', markdown: 'Contains the late marker, with 复查 and %_ but the required title term is missing.' },
    ].map(page => ({ ...page, id: op(), expectedRevision: 0, tags: [], citationIds: [] }));
    apply(repo, repo.stage({ operationId: op(), baseRevision: 0, payload: { pages: articles, relations: [] } }));
    const search = (query, match, limit = 20, offset = 0) => repo.search({ query, ...(match ? { match } : {}), kinds: ['page'], limit, offset });
    assert.equal(search('lineage 复查 %_').hits.length, 0, 'Omitted match keeps literal phrase semantics.');
    const combined = search('lineage　复查 %_', 'all');
    assert.equal(combined.strategy, 'trigram');
    assert.deepEqual(combined.hits.map(hit => hit.id), [articles[0].id]);
    assert.match(combined.hits[0].snippet, /^….*late marker for 复查 is %_/);
    assert.ok(combined.hits[0].snippet.length <= 500 && combined.hits[0].snippet.isWellFormed());
    assert.deepEqual(new Set(search('复查 %_', 'all').hits.map(hit => hit.id)), new Set([articles[0].id, articles[2].id]));
    assert.equal(search('复查 %_', 'all').strategy, 'literal');
    assert.deepEqual(search('marker "flag"', 'all').hits.map(hit => hit.id), [articles[0].id]);
    assert.equal(search('marker "flag" OR nonexistent', 'all').hits.length, 0, 'FTS operators are treated as terms.');
    assert.match(search('late marker').hits.find(hit => hit.id === articles[0].id).snippet, /late marker/);
    assert.equal(search('lineage 复查', 'all', 1).hasMore, true);
    assert.equal(search('lineage 复查', 'all', 1, 1).hasMore, false);
    assert.throws(() => search(Array.from({ length: 17 }, (_, index) => `term${index}`).join(' '), 'all'), /at most 16 distinct terms/);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});
test('knowledge repository: cross-connection CAS, candidate hash, idempotency and all-or-nothing batch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-library-'));
  const repo = new KnowledgeRepository(dir), other = new KnowledgeRepository(dir);
  try {
    const first = candidate(repo), stale = candidate(other);
    const operationId = op();
    const committed = apply(repo, first, operationId);
    assert.deepEqual(apply(repo,first,operationId),committed);
    assert.throws(()=>apply(other,stale), /changed/);
    assert.equal(repo.overview().totals.pages,1);
    assert.throws(()=>repo.apply({operationId:op(),candidateId:stale.id,contentHash:'0'.repeat(64),baseRevision:0}), /changed/);
    assert.throws(()=>repo.stage({operationId:op(),baseRevision:1,payload:{pages:[{id:randomUUID(),expectedRevision:0,title:'would write',markdown:'new',tags:[],citationIds:[]},{id:randomUUID(),expectedRevision:1,title:'bad',markdown:'bad',tags:[],citationIds:[]}],relations:[]}}), /expected revision/);
    assert.equal(repo.overview().totals.pages,1);
    const input={operationId:op(),title:'Same',name:'same.txt',mimeType:'text/plain',text:'same bytes'};
    assert.deepEqual(repo.importSource(input),repo.importSource(input));
    assert.throws(()=>repo.importSource({...input,text:'different'}),/different input/);
    const receipt=repo.changes({afterSequence:0,limit:100,operationId:first.id});
    assert.equal(receipt.operation.found,false);
    assert.ok(repo.changes({afterSequence:0,limit:100}).changes.every((c,i,a)=>!i||a[i-1].sequence<c.sequence));
  } finally { other.close(); repo.close(); await rm(dir,{recursive:true,force:true}); }
});
test('knowledge deletion: exact source revision cascades atomically while fixed evidence stays readable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-delete-'));
  const repo = new KnowledgeRepository(dir), other = new KnowledgeRepository(dir);
  try {
    const originalBytes = 'Only the removed version contains this synthetic phrase.';
    const source = importText(repo, originalBytes);
    const sibling = importText(repo, 'The next archived version remains available.', source.sourceId);
    for (const version of [source, sibling]) repo.extract({ operationId: op(), sourceVersionId: version.id, action: 'run' });
    const old = repo.read({ kind: 'source', id: source.id, ...defaults });
    const anchor = old.anchors[0], remaining = repo.read({ kind: 'source', id: sibling.id, ...defaults }).anchors[0];
    const page = (title, citationIds) => ({ id: op(), expectedRevision: 0, title, markdown: `Synthetic text for ${title}`, tags: [], citationIds });
    const exclusive = page('Exclusive article', [anchor.id]);
    const shared = page('Shared article', [anchor.id, remaining.id]);
    const independent = page('Independent article', []);
    apply(repo, repo.stage({ operationId: op(), baseRevision: 0, payload: { pages: [exclusive, shared, independent], relations: [
      { from: exclusive.id, to: shared.id, kind: 'related', anchorIds: [] },
      { from: shared.id, to: independent.id, kind: 'supports', anchorIds: [anchor.id, remaining.id] },
    ] } }));
    const pack = repo.evidence({ action: 'create', operationId: op(), pageRefs: [{ id: exclusive.id, revision: 1 }], anchorIds: [] });
    const batch = repo.organizationBatch({ action: 'prepare', operationId: op() });
    const staleCandidate = candidate(repo, [remaining.id]);
    const target = { libraryId: repo.library().id, kind: 'source', id: source.id };
    const preview = () => repo.deleteItem({ ...target, action: 'preview' });
    const stale = preview();
    assert.deepEqual([stale.removedPages, stale.updatedPages, stale.affectedRelations, stale.cancelsBatch], [1, 1, 2, true]);
    assert.deepEqual(stale.pageTitles, [exclusive.title]);
    other.rename({ kind: 'source', id: sibling.id, expectedNameRevision: 0, name: 'Current display name', operationId: op() });
    assert.throws(() => repo.deleteItem({ ...target, action: 'delete', operationId: op(), expectedChangeSequence: stale.changeSequence, impactHash: stale.impactHash }), { code: 'CONFLICT' });
    const expected = preview();
    const deletion = { ...target, action: 'delete', operationId: op(), expectedChangeSequence: expected.changeSequence, impactHash: expected.impactHash };
    assert.throws(() => repo.deleteItem({ ...deletion, impactHash: '0'.repeat(64) }), { code: 'CONFLICT' });
    let guardCalls = 0;
    assert.throws(() => repo.deleteItem(deletion, () => { if (++guardCalls === 3) throw new Error('revoked before commit'); }), /revoked before commit/);
    assert.deepEqual(preview(), expected, 'A late cancellation must roll back the entire cascade.');
    assert.deepEqual(repo.deleteItem(deletion), expected);
    assert.deepEqual(other.deleteItem(deletion), expected, 'Exact repeats replay the receipt.');
    assert.deepEqual(repo.changes({ operationId: deletion.operationId }).operation.result, expected);
    assert.throws(() => repo.extract({ action: 'run', sourceVersionId: source.id, operationId: op() }), { code: 'NOT_FOUND' });
    assert.throws(() => repo.readOriginal(source.id), { code: 'NOT_FOUND' });
    assert.throws(() => repo.read({ kind: 'page', id: exclusive.id, ...defaults }), { code: 'NOT_FOUND' });
    assert.throws(() => apply(repo, staleCandidate), { code: 'CONFLICT' });
    assert.throws(() => candidate(repo, [], exclusive.id), { code: 'CONFLICT' });
    assert.throws(() => candidate(repo, [anchor.id]), { code: 'NOT_FOUND' });
    assert.equal(repo.read({ kind: 'page', id: exclusive.id, revision: 1, ...defaults }).removed, true);
    assert.equal(repo.history({ id: exclusive.id, ...defaults }).total, 1);
    assert.deepEqual(repo.read({ kind: 'page', id: shared.id, ...defaults }).page.citationIds, [remaining.id]);
    assert.equal(repo.read({ kind: 'page', id: shared.id, ...defaults }).page.revision, 2);
    assert.deepEqual(repo.read({ kind: 'page', id: shared.id, revision: 1, ...defaults }).page.citationIds, [anchor.id, remaining.id]);
    assert.equal(repo.read({ kind: 'source', id: source.id, extractionId: old.extraction.id, ...defaults }).source.removed, true);
    assert.equal(repo.readOriginal(source.id, true).bytes.toString(), originalBytes);
    assert.match(repo.export({ format: 'json', pageRefs: [], packId: pack.id }).text, new RegExp(anchor.id));
    assert.deepEqual(repo.list({ kind: 'source' }).items.map(item => item.id), [sibling.id]);
    assert.equal(repo.groups({ kind: 'source', groupBy: 'format' }).items[0].count, 1);
    assert.equal(repo.search({ query: 'removed version', kinds: ['source'] }).hits.length, 0);
    assert.equal(repo.search({ query: 'Exclusive article', kinds: ['page'] }).hits.length, 0);
    const graph = repo.graph({ depth: 1, limit: 40 });
    assert.ok(!graph.nodes.some(node => [source.id, exclusive.id].includes(node.id)));
    assert.ok(!graph.edges.some(edge => edge.anchorIds.includes(anchor.id)));
    assert.deepEqual(graph.edges.find(edge => edge.kind === 'supports').anchorIds, [remaining.id]);
    assert.equal(repo.health({}).totals.outdated_sources, 0);
    assert.equal(repo.organizationBatch({ action: 'read', id: batch.id }).status, 'cancelled');
    assert.deepEqual(repo.organizationBatch({ action: 'prepare', operationId: op() }).sourceRefs.map(ref => ref.sourceVersionId), [sibling.id]);
    const reusedBytes = repo.importSource({ operationId: op(), title: source.title, name: source.name, mimeType: source.mimeType, text: originalBytes, deduplicate: true });
    assert.equal(reusedBytes.sha256, source.sha256);
    assert.notEqual(reusedBytes.id, source.id);
  } finally { other.close(); repo.close(); await rm(dir, { recursive: true, force: true }); }
});

test('knowledge deletion: direct page removal clears backlinks without deleting its sources', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-page-delete-'));
  const repo = new KnowledgeRepository(dir);
  try {
    const source = importText(repo);
    repo.extract({ operationId: op(), sourceVersionId: source.id });
    const anchor = repo.read({ kind: 'source', id: source.id, ...defaults }).anchors[0];
    const pages = [op(), op()].map((id, index) => ({ id, expectedRevision: 0, title: `Article ${index}`, markdown: 'Synthetic article.', tags: [], citationIds: [anchor.id] }));
    apply(repo, repo.stage({ operationId: op(), baseRevision: 0, payload: { pages, relations: [{ from: pages[0].id, to: pages[1].id, kind: 'related' }] } }));
    const target = { kind: 'page', libraryId: repo.library().id, id: pages[0].id };
    const plan = repo.deleteItem({ ...target, action: 'preview' });
    assert.equal(plan.affectedRelations, 1);
    repo.deleteItem({ ...target, action: 'delete', expectedChangeSequence: plan.changeSequence, impactHash: plan.impactHash, operationId: op() });
    assert.equal(repo.links({ pageId: pages[1].id }).items.length, 0);
    assert.equal(repo.read({ kind: 'page', id: pages[1].id, ...defaults }).page.revision, 1);
    assert.equal(repo.overview().totals.sources, 1);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});
test('knowledge review: discard handles stale and batch candidates without publishing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-discard-'));
  const repo = new KnowledgeRepository(dir);
  try {
    const stale = candidate(repo), published = apply(repo, candidate(repo));
    const discard = (candidate, operationId = op()) => ({ action: 'discard', candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision, operationId });
    const input = discard(stale);
    assert.throws(() => repo.apply({ ...input, contentHash: '0'.repeat(64) }), { code: 'CONFLICT' });
    const cancelled = repo.apply(input);
    assert.deepEqual(cancelled, { candidateId: stale.id, status: 'cancelled', revision: published.revision, pages: [] });
    assert.deepEqual(repo.apply(input), cancelled);
    assert.deepEqual(repo.changes({ operationId: input.operationId }).operation.result, cancelled);
    assert.equal(repo.read({ kind: 'candidate', id: stale.id, ...defaults }).status, 'cancelled');
    assert.throws(() => apply(repo, stale), { code: 'CONFLICT' });

    const source = importText(repo);
    repo.extract({ operationId: op(), sourceVersionId: source.id });
    const anchor = repo.read({ kind: 'source', id: source.id, ...defaults }).anchors[0];
    const batch = repo.organizationBatch({ action: 'prepare', operationId: op() });
    const staged = repo.stage({ operationId: op(), baseRevision: batch.baseRevision, organization: { batchId: batch.id, manifestHash: batch.manifestHash, coveredRefs: batch.sourceRefs }, payload: {
      pages: [], resolution: { kind: 'no_change', reason: 'Synthetic evidence is already covered.', anchorIds: [anchor.id] },
    } });
    assert.equal(repo.apply(discard(staged)).status, 'cancelled');
    assert.equal(repo.organizationBatch({ action: 'read', id: batch.id }).status, 'cancelled');
    const queue = repo.organizationQueue({});
    assert.equal(queue.activeBatch, undefined);
    assert.equal(queue.ready, 1);
    assert.equal(repo.overview().totals.pages, 1);
    assert.equal(repo.library().revision, published.revision);
  } finally { repo.close(); await rm(dir, { recursive: true, force: true }); }
});
test('knowledge repository: invalid references, cancellation, expiry and closed lifecycle reject cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-library-'));
  const repo = new KnowledgeRepository(dir);
  try {
    assert.throws(()=>candidate(repo,[randomUUID()]), /not found/);
    const before=repo.library();
    assert.throws(()=>repo.importSource({operationId:op(),title:'cancelled',name:'x.txt',mimeType:'text/plain',text:'private'},()=>{throw new Error('cancelled');}),/cancelled/);
    assert.deepEqual(repo.library(),before);
    assert.throws(()=>repo.evidence({action:'create',operationId:op(),pageRefs:[],anchorIds:[],expiresAt:'2000-01-01T00:00:00Z'}),/future/);
    repo.close();
    assert.throws(()=>repo.library(), /closed/);
  } finally { repo.close(); await rm(dir,{recursive:true,force:true}); }
});
test('knowledge objects: cancelled publication leaves no success or staging residue', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-objects-'));
  try {
    const store = new ObjectStore(dir);
    let calls = 0;
    assert.throws(() => store.publish(Buffer.from('cancel'), () => { if (++calls === 2) throw new Error('cancelled'); }), /cancelled/);
    assert.deepEqual(await readdir(join(dir, 'staging')), []);
    assert.deepEqual(await readdir(join(dir, 'objects')), []);
    assert.throws(() => store.publish(new Uint8Array(32*1024*1024+1)), /LIMIT/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('knowledge repository: fixed extraction history, center clipping and anchor-only export', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-fixed-'));
  const repo = new KnowledgeRepository(dir);
  try {
    const source = importText(repo, 'old evidence');
    const first = repo.extract({operationId:op(),sourceVersionId:source.id,action:'run'});
    const old = repo.read({kind:'source',id:source.id,...defaults});
    const page = candidate(repo, [old.anchors[0].id]); apply(repo,page);
    repo.extract({operationId:op(),sourceVersionId:source.id,action:'attach',extraction:{status:'complete',method:'host',methodVersion:'1',blocks:[{id:'new',text:'new evidence',locator:{kind:'text',startLine:1,endLine:1}}],warnings:[]}});
    const fixed = repo.read({kind:'source',id:source.id,extractionId:first.extraction.id,...defaults});
    assert.equal(fixed.blocks[0].text,'old evidence');
    assert.equal(fixed.source.extraction.id,first.extraction.id);
    const another = importText(repo,'other');
    assert.throws(()=>repo.read({kind:'source',id:another.id,extractionId:first.extraction.id,...defaults}),/different source/);
    assert.equal(repo.graph({centerId:source.id,depth:1,limit:1}).nodes[0].id,source.id);
    assert.equal(repo.graph({centerId:another.id,depth:1,limit:1}).nodes[0].status,'pending');
    const pack = repo.evidence({operationId:op(),action:'create',pageRefs:[],anchorIds:[old.anchors[0].id]});
    const exported = repo.export({format:'markdown',packId:pack.id,pageRefs:[]});
    assert.match(exported.text,/old evidence/); assert.match(exported.text,new RegExp(first.extraction.id));
  } finally { repo.close(); await rm(dir,{recursive:true,force:true}); }
});


test('knowledge repository: bounded previews advertise truncation and full anchors retain hashes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-preview-')); const repo = new KnowledgeRepository(dir);
  try {
    const source = importText(repo,'original');
    const text = 'A'.repeat(239)+'🚀'+'资料'.repeat(1000);
    repo.extract({operationId:op(),sourceVersionId:source.id,action:'attach',extraction:{status:'partial',method:'host',methodVersion:'1',warnings:[],blocks:[{id:'formula',text,locator:{kind:'table',sheet:'sheet',range:'A1',formula:'x'.repeat(12000),cached:true}}]}});
    const detail = repo.read({kind:'source',id:source.id,...defaults}); const p = detail.anchors[0];
    assert.equal(p.quoteTruncated,true); assert.equal(p.locatorTruncated,true); assert.ok(p.quote.isWellFormed()); assert.equal(p.locator.formula,undefined);
    const full = repo.read({kind:'anchor',id:p.id,...defaults}); assert.equal(full.quote,text); assert.equal(hashBytes(full.quote),full.quoteHash); assert.equal(p.quoteHash,full.quoteHash); assert.equal(full.locator.formula.length,12000);
    const c = candidate(repo,[p.id]); apply(repo,c);
    assert.equal(repo.read({kind:'page',id:c.payload.pages[0].id,...defaults}).anchors[0].quoteTruncated,true);
  } finally {repo.close();await rm(dir,{recursive:true,force:true});}
});


test('knowledge repository: duplicate source import verifies archived original and rejects empty complete reports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-repeat-integrity-')); const repo = new KnowledgeRepository(dir);
  try {
    const source = importText(repo,'same bytes');
    assert.throws(()=>repo.extract({operationId:op(),sourceVersionId:source.id,action:'attach',extraction:{status:'complete',method:'host',methodVersion:'1',warnings:[],blocks:[]}}),e=>e.code==='INVALID_INPUT');
    await writeFile(join(dir,'objects',source.sha256),'corrupt');
    assert.throws(()=>importText(repo,'same bytes',source.sourceId),e=>e.code==='INTEGRITY');
    await rm(join(dir,'objects',source.sha256));
    assert.throws(()=>importText(repo,'same bytes',source.sourceId),e=>e.code==='INTEGRITY');
  } finally {repo.close();await rm(dir,{recursive:true,force:true});}
});


test('knowledge repository: canonical Base64 imports the full 32 MiB boundary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowledge-base64-')); const repo = new KnowledgeRepository(dir);
  try {
    const bytes = Buffer.alloc(32*1024*1024,0xa5);
    const input = {operationId:op(),title:'Binary boundary',name:'boundary.bin',mimeType:'application/octet-stream',base64:bytes.toString('base64')};
    const source = repo.importSource(input); assert.equal(source.byteLength,bytes.length); assert.deepEqual(repo.readOriginal(source.id).bytes,bytes);
    for (const base64 of ['YQ=','YQ===','YR==','Y Q==']) assert.throws(()=>repo.importSource({...input,operationId:op(),base64}),e=>e.code==='INVALID_INPUT');
  } finally {repo.close();await rm(dir,{recursive:true,force:true});}
});
