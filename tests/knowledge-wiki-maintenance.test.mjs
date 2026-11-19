import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
const bundle = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { KnowledgeRepository } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const op = () => randomUUID();
const page = (id, title, citationIds = []) => ({ id, expectedRevision: 0, title, markdown: 'Evidence-backed synthesis.', tags: [], citationIds });
const importText = (repo, text = 'Evidence', sourceId) => repo.importSource({ operationId: op(), title: 'Source', name: 'source.txt', mimeType: 'text/plain', text, ...(sourceId ? { sourceId } : {}) });
const commit = (repo, pages, relations = []) => {
  const c = repo.stage({ operationId: op(), baseRevision: repo.library().revision, payload: { pages, relations } });
  return repo.apply({ operationId: op(), candidateId: c.id, contentHash: c.contentHash, baseRevision: c.baseRevision });
};
async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'wiki-maintenance-'));
  const repo = new KnowledgeRepository(directory);
  try { await run(repo, directory); } finally { repo.close(); await rm(directory, { recursive: true, force: true }); }
}

test('knowledge policy: CAS, idempotency and fixed organization snapshots', async () => fixture(repo => {
  const before = repo.library(), initial = repo.policy({ action: 'read' });
  assert.equal(initial.revision, 0);
  const input = { action: 'update', operationId: op(), expectedRevision: 0, purpose: 'Track trustworthy science', rulesText: 'Distinguish observations and synthesis.' };
  const policy = repo.policy(input); assert.deepEqual(repo.policy(input), policy);
  assert.equal(repo.library().revision, before.revision); assert.equal(repo.library().changeSequence, before.changeSequence + 1);
  assert.throws(() => repo.policy({ ...input, operationId: op() }), e => e.code === 'CONFLICT');
  const source = importText(repo); repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'run' });
  const batch = repo.organizationBatch({ action: 'prepare', operationId: op(), rulesText: 'Focus this batch on evaluation.' });
  assert.equal(batch.policyRevision, policy.revision); assert.match(batch.rulesText, /Track trustworthy science/); assert.match(batch.rulesText, /Focus this batch/);
  repo.policy({ action: 'update', operationId: op(), expectedRevision: policy.revision, purpose: 'A different purpose', rulesText: 'Different rules' });
  assert.deepEqual(repo.organizationBatch({ action: 'prepare', operationId: op(), rulesText: 'Focus this batch on evaluation.' }), batch);
  assert.throws(() => repo.organizationBatch({ action: 'prepare', operationId: op(), rulesText: 'Change active scope' }), e => e.code === 'CONFLICT');
}));

test('knowledge links and health: explicit page topology, full-data checks and advisory duplicate groups', async () => fixture(repo => {
  const a = op(), b = op(), c = op(), source = importText(repo);
  const extracted = repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'run' });
  const anchor = repo.read({ kind: 'source', id: source.id, offset: 0, limit: 20 }).anchors[0];
  commit(repo, [page(a, 'Alpha', [anchor.id]), page(b, 'ＡＬＰＨＡ'), page(c, 'Unconnected')], [{ from: a, to: b, kind: 'related', anchorIds: [] }, { from: b, to: source.id, kind: 'contradicts', anchorIds: [anchor.id] }]);
  const before = repo.library();
  assert.equal(repo.links({ pageId: a, direction: 'out', offset: 0, limit: 20 }).items[0].to.id, b);
  assert.equal(repo.links({ pageId: b, direction: 'in', offset: 0, limit: 20 }).items[0].from.id, a);
  assert.equal(repo.links({ pageId: b, direction: 'out', offset: 0, limit: 20 }).items.length, 0);
  repo.graph({ depth: 1, limit: 1 });
  const health = repo.health({ offset: 0, limit: 50 });
  assert.equal(health.totals.isolated, 1); assert.equal(health.totals.uncited, 2); assert.equal(health.totals.duplicate_titles, 1); assert.equal(health.totals.contradictions, 1);
  assert.equal(health.findings.find(f => f.kind === 'contradictions').sourceRefs[0].id, source.id);
  assert.deepEqual(repo.library(), before);
  const newer = importText(repo, 'New evidence', source.sourceId);
  const outdated = repo.health({ checks: ['outdated_sources'], offset: 0, limit: 20 });
  assert.equal(outdated.findings.length, 1); assert.equal(outdated.findings[0].pageRefs[0].id, a); assert.ok(outdated.findings[0].sourceRefs.some(s => s.id === newer.id));
  assert.equal(outdated.totals.awaiting_extraction, 1);
  assert.equal(repo.read({ kind: 'source', id: source.id, extractionId: extracted.extraction.id, offset: 0, limit: 20 }).anchors[0].id, anchor.id);
}));

test('knowledge original import: raw bytes retain the legacy base64 operation identity', async () => fixture(repo => {
  const bytes = Buffer.alloc(24576 * 2 + 2, 0xab);
  const metadata = { operationId: op(), title: 'Binary', name: 'binary.bin', mimeType: 'application/octet-stream', url: 'https://example.org/source' };
  const original = repo.importSource({ ...metadata, base64: bytes.toString('base64') });
  assert.deepEqual(repo.importBytes(metadata, bytes), original);
  assert.throws(() => repo.importBytes(metadata, Buffer.from('different')), e => e.code === 'CONFLICT');
  const next = { ...metadata, operationId: op() }, rawFirst = repo.importBytes(next, bytes);
  assert.deepEqual(repo.importSource({ ...next, base64: bytes.toString('base64') }), rawFirst);
}));

test('knowledge extraction: trusted run binds the parsed original hash and still records extracted provenance', async () => fixture(repo => {
  const source = importText(repo);
  const extraction = { status: 'complete', method: 'trusted-parser', methodVersion: '1', warnings: [], blocks: [{ id: 'page1', text: 'Parsed evidence', locator: { kind: 'pdf', page: 1 } }] };
  assert.throws(() => repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'run' }, undefined, { extraction, sourceHash: '0'.repeat(64) }), e => e.code === 'CONFLICT');
  const result = repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'run' }, undefined, { extraction, sourceHash: source.sha256 });
  assert.equal(result.extraction.provenance, 'extracted'); assert.equal(result.extraction.method, 'trusted-parser');
  assert.throws(() => repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'attach', extraction }, undefined, { extraction, sourceHash: source.sha256 }), e => e.code === 'INVALID_INPUT');
}));


test('knowledge links: a saved self relation is discoverable in either explicit direction', async () => fixture(repo => {
  const id = op(); commit(repo, [page(id, 'Self reference')], [{ from: id, to: id, kind: 'related', anchorIds: [] }]);
  for (const direction of ['in', 'out']) { const result = repo.links({ pageId: id, direction, offset: 0, limit: 20 }); assert.equal(result.items.length, 1); assert.equal(result.items[0].direction, direction); }
  assert.equal(repo.links({ pageId: id, direction: 'both', offset: 0, limit: 20 }).items.length, 1);
}));

const wireBytes = (repo, type, data) => {
  const payload = { ok: true, library: repo.library(), type, data };
  return Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload }));
};

test('knowledge extraction: diagnostic projections bound new and historical operation receipts', async () => fixture((repo, directory) => {
  const source = importText(repo), operationId = op();
  const result = repo.extract({ operationId, sourceVersionId: source.id, action: 'attach', extraction: { status: 'partial', method: 'host', methodVersion: '1', warnings: Array(20).fill('\0'.repeat(500)), blocks: [{ id: 'b1', text: 'Actual evidence', locator: { kind: 'text', startLine: 1, endLine: 1 } }] } });
  assert.equal(result.extraction.warningsTruncated, true); assert.ok(wireBytes(repo, 'extraction', result) <= 256 * 1024);
  const detail = repo.read({ kind: 'source', id: source.id, offset: 0, limit: 20 });
  assert.equal(detail.extraction.warnings.length, 20); assert.equal(detail.source.extraction.warningsTruncated, true); assert.ok(wireBytes(repo, 'source', detail) <= 256 * 1024);
  const database = new DatabaseSync(join(directory, 'knowledge.sqlite'));
  try {
    const complete = JSON.parse(database.prepare('SELECT data FROM extractions WHERE id=?').get(result.extraction.id).data);
    database.prepare('UPDATE operations SET result=? WHERE id=?').run(JSON.stringify({ source: { ...source, extraction: complete }, extraction: complete }), operationId);
    const recovered = repo.changes({ operationId, afterSequence: 0, limit: 20 });
    const retried = repo.extract({ operationId, sourceVersionId: source.id, action: 'attach', extraction: { status: 'partial', method: 'host', methodVersion: '1', warnings: Array(20).fill('\0'.repeat(500)), blocks: [{ id: 'b1', text: 'Actual evidence', locator: { kind: 'text', startLine: 1, endLine: 1 } }] } });
    assert.ok(wireBytes(repo, 'extraction', retried) <= 256 * 1024);
    assert.equal(recovered.operation.found, true); assert.equal(recovered.operation.result.extraction.warningsTruncated, true); assert.ok(wireBytes(repo, 'changes', recovered) <= 256 * 1024);
    assert.equal(JSON.parse(database.prepare('SELECT result FROM operations WHERE id=?').get(operationId).result).extraction.warnings.length, 20);
  } finally { database.close(); }
}));

test('knowledge extraction: oversized evidence previews advance and exact parts reassemble Unicode hashes', async () => fixture(repo => {
  const source = importText(repo), full = '\0'.repeat(11998) + '🚀';
  repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'attach', extraction: { status: 'partial', method: 'host', methodVersion: '1', warnings: Array(20).fill('\0'.repeat(500)), blocks: [
    { id: 'large', text: full, locator: { kind: 'table', sheet: 'Synthetic', range: 'A1', formula: full, cached: true } },
    { id: 'next', text: 'Next block', locator: { kind: 'text', startLine: 2, endLine: 2 } },
  ] } });
  const first = repo.read({ kind: 'source', id: source.id, offset: 0, limit: 1 });
  assert.deepEqual(first.partialBlockIds, ['large']); assert.equal(first.blocks.length, 1); assert.equal(first.hasMore, true); assert.equal(first.blocks[0].locator.formula, undefined); assert.ok(wireBytes(repo, 'source', first) <= 256 * 1024);
  assert.equal(repo.read({ kind: 'source', id: source.id, offset: 1, limit: 1 }).blocks[0].id, 'next');
  const anchorId = first.anchors[0].id; assert.throws(() => repo.read({ kind: 'anchor', id: anchorId, offset: 0, limit: 20 }), e => e.code === 'LIMIT_EXCEEDED');
  const expectedHash = createHash('sha256').update(full).digest('hex');
  for (const part of ['quote', 'formula']) {
    let offset = 0, assembled = '';
    while (true) {
      const value = repo.read({ kind: 'anchor', id: anchorId, part, textOffset: offset, textLength: 4000, offset: 0, limit: 20 });
      assert.equal(value.offset, offset); assert.equal(value.partHash, expectedHash); assert.ok(value.text.isWellFormed()); assert.ok(wireBytes(repo, 'anchor_part', value) <= 256 * 1024);
      assembled += value.text; offset += [...value.text].length;
      if (!value.hasMore) break;
      assert.ok(value.text.length);
    }
    assert.equal(assembled, full);
  }
  const last = repo.read({ kind: 'anchor', id: anchorId, part: 'quote', textOffset: 11998, textLength: 1, offset: 0, limit: 20 });
  assert.equal(last.text, '🚀'); assert.equal(last.hasMore, false);
}));

test('knowledge page reads: bounded citation windows retain the complete saved article and exact source metadata', async () => fixture(repo => {
  const citationIds = [], expectedSources = new Map();
  for (let index = 0; index < 32; index++) {
    const source = repo.importSource({ operationId: op(), title: '"'.repeat(160), name: '"'.repeat(251) + '.txt', mimeType: 'text/plain', url: 'https://example.test/' + String(index).padStart(2, '0') + 'a'.repeat(2020), text: `Original ${index}` });
    expectedSources.set(source.id, source);
    repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'attach', extraction: { status: 'complete', method: 'host', methodVersion: '1', warnings: [], blocks: [{ id: `b${index}` + '"'.repeat(97), text: '"'.repeat(12000), locator: { kind: 'json', pointer: '/' + '"'.repeat(1023) } }] } });
    citationIds.push(repo.read({ kind: 'source', id: source.id }).anchors[0].id);
  }
  const pageId = op(), markdown = '"'.repeat(24 * 1024);
  commit(repo, [{ id: pageId, expectedRevision: 0, title: 'Complete article', markdown, citationIds, tags: Array(12).fill('"'.repeat(48)) }]);
  const complete = [];
  let offset = 0;
  while (true) {
    const detail = repo.read({ kind: 'page', id: pageId, revision: 1, offset, limit: 20 });
    assert.equal(detail.offset, offset); assert.equal(detail.page.markdown, markdown); assert.deepEqual(detail.page.citationIds, citationIds);
    assert.ok(detail.anchors.length > 0 && detail.anchors.length < 20); assert.ok(wireBytes(repo, 'page', detail) <= 256 * 1024);
    assert.deepEqual(new Set(detail.sources.map(source => source.id)), new Set(detail.anchors.map(anchor => anchor.sourceVersionId)));
    for (const source of detail.sources) assert.deepEqual(source, expectedSources.get(source.id));
    complete.push(...detail.anchors.map(anchor => anchor.id)); offset += detail.anchors.length;
    if (!detail.hasMore) break;
  }
  assert.deepEqual(complete, citationIds);
  const ended = repo.read({ kind: 'page', id: pageId, offset: 100, limit: 20 });
  assert.equal(ended.hasMore, false); assert.deepEqual(ended.anchors, []); assert.deepEqual(ended.sources, []); assert.deepEqual(ended.page.citationIds, citationIds);
}));

test('knowledge reads: quote-heavy source windows and library overview fit the actual dual MCP envelope', async () => fixture(repo => {
  const source = importText(repo);
  const blocks = Array.from({ length: 20 }, (_, index) => ({ id: `block-${index}`, text: '"'.repeat(8000), locator: { kind: 'text', startLine: index + 1, endLine: index + 1 } }));
  repo.extract({ operationId: op(), sourceVersionId: source.id, action: 'attach', extraction: { status: 'complete', method: 'host', methodVersion: '1', warnings: Array(20).fill('"'.repeat(500)), blocks } });
  const complete = [];
  let offset = 0;
  while (true) {
    const detail = repo.read({ kind: 'source', id: source.id, offset, limit: 20 });
    assert.ok(detail.blocks.length); assert.ok(wireBytes(repo, 'source', detail) <= 256 * 1024);
    complete.push(...detail.blocks); offset += detail.blocks.length;
    if (!detail.hasMore) break;
  }
  assert.deepEqual(complete, blocks);
  for (let batch = 0; batch < 5; batch++) commit(repo, Array.from({ length: 20 }, () => ({ ...page(op(), '"'.repeat(160)), tags: Array(12).fill('"'.repeat(48)) })));
  const overview = repo.overview();
  assert.equal(overview.totals.pages, 100); assert.ok(overview.pages.length > 0 && overview.pages.length < 100);
  assert.ok(wireBytes(repo, 'overview', overview) <= 256 * 1024);
}));
