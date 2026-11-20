import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { assertFreshAppBuild } from '../scripts/apps.mjs';
import { knowledgeCall } from './knowledge-wiki-fixture.mjs';

function paperPdf(pages) {
  const references = pages.map((_, index) => `${4 + index * 2} 0 R`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${references.join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const text of pages) {
    const content = `BT /F1 12 Tf 30 750 Td (${text}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    );
  }
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\n`;
  pdf += `trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

async function rejectTool(client, name, args, code) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, true, JSON.stringify(result));
  assert.equal(result.structuredContent.ok, false);
  assert.equal(result.structuredContent.state, 'rejected');
  if (code) assert.equal(result.structuredContent.error.code, code);
  return result.structuredContent.error;
}

test('knowledge MCP: paired PDF research validates evidence, preserves old work and publishes the exact graph', { timeout: 90000 }, async () => {
  const installed = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR;
  if (!installed) await assertFreshAppBuild('knowledge-wiki');
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-research-'));
  const bundle = join(directory, 'bundle');
  const clients = [];
  const connect = async () => {
    const client = new Client({ name: 'knowledge-research-test', version: '1' });
    clients.push(client);
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(bundle, 'server.cjs')],
      cwd: directory,
      env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'data') },
      stderr: 'pipe',
    }));
    return client;
  };
  try {
    await cp(installed ? resolve(installed, 'dist') : resolve('plugins/extensions/knowledge-wiki/dist'), bundle, { recursive: true });
    let client = await connect();
    const call = (name, args) => knowledgeCall(client, name, args);
    const write = (name, args) => call(name, { ...args, operationId: randomUUID() });
    const rejectWrite = (name, args, code) => rejectTool(client, name, { ...args, operationId: randomUUID() }, code);
    const readDraft = (id, detail) => call('research_draft', { action: 'read', id, ...(detail ? { detail } : {}) });
    const openGraph = target => call('knowledge_view', { target });
    const readGraph = ({ id, version }) => call('research_graph_read', { id, version });

    const { tools } = await client.listTools();
    for (const name of ['research_start', 'research_evidence', 'research_draft', 'research_publish']) {
      const tool = tools.find(item => item.name === name);
      assert.ok(tool, `${name} is present in the MCP tool catalog`);
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.outputSchema?.type, 'object');
      assert.ok(!tool._meta?.ui?.visibility || tool._meta.ui.visibility.includes('model'));
    }
    assert.deepEqual(tools.find(tool => tool.name === 'research_graph_read')?._meta?.ui?.visibility, ['app']);

    const quoteA = 'Indexed lookup cut the median time by 20 percent.';
    const quoteB = 'Cached lookup cut the median time by 35 percent.';
    const paperA = (await write('source_import', {
      title: 'Indexed Lookup Study', name: 'indexed.pdf', mimeType: 'application/pdf',
      base64: paperPdf(['The experiment used a fixed corpus.', quoteA]).toString('base64'),
    })).data;
    const paperB = (await write('source_import', {
      title: 'Cached Lookup Study', name: 'cached.pdf', mimeType: 'application/pdf',
      base64: paperPdf([quoteB]).toString('base64'),
    })).data;
    const other = (await write('source_import', {
      title: 'Unrelated Notes', name: 'notes.txt', mimeType: 'text/plain', text: 'This material is outside the comparison.',
    })).data;

    const unavailable = await rejectWrite('research_start', { sourceIds: [paperA.id, paperB.id] });
    assert.equal(unavailable.path?.[0], 'sourceIds');
    assert.ok(Number.isInteger(unavailable.path?.[1]), 'The error locates the blocked source argument.');
    for (const paper of [paperA, paperB]) {
      const result = (await write('source_extract', { action: 'run', sourceVersionId: paper.id, expectedExtractionId: null })).data;
      assert.equal(result.extraction.method, 'pdfjs');
      assert.equal(result.extraction.status, 'complete');
    }
    const otherExtraction = (await write('source_extract', { action: 'run', sourceVersionId: other.id, expectedExtractionId: null })).data.extraction;
    const displayName = 'Indexed lookup, a reference edition with detailed assumptions '.repeat(3).trim();
    await write('knowledge_rename', { kind: 'source', id: paperA.id, expectedNameRevision: 0, name: displayName });
    const overview = await call('knowledge_read', { kind: 'library' });
    const existingId = randomUUID();
    const existingTitle = 'Existing Method Article';
    await write('knowledge_edit', {
      action: 'create', id: existingId, libraryId: overview.library.id, title: existingTitle,
      markdown: 'This existing entry belongs to the user.',
    });
    const oldBatch = (await write('organization_batch', {
      action: 'prepare', sourceRefs: [{ sourceVersionId: other.id, extractionId: otherExtraction.id }],
    })).data;

    const started = (await write('research_start', { sourceIds: [paperA.id, paperB.id] })).data;
    assert.equal(started.version, 0);
    assert.deepEqual(started.sources.map(({ number, id, status, blocks }) => ({ number, id, status, blocks })), [
      { number: 1, id: paperA.id, status: 'complete', blocks: 2 },
      { number: 2, id: paperB.id, status: 'complete', blocks: 1 },
    ]);
    assert.equal(started.sources[0].title, displayName);
    assert.ok(started.sources.every(source => source.provenance === 'extracted'));
    const { id, version } = started;
    const defaults = (await call('research_evidence', { id })).data;
    assert.deepEqual(defaults.evidence.map(item => item.ref), ['1:1', '2:1']);
    const selected = (await call('research_evidence', { id, windows: [{ source: 1, block: 2 }, { source: 2, block: 1 }] })).data;
    const [firstEvidence, secondEvidence] = selected.evidence;
    assert.equal(firstEvidence.ref, '1:2');
    assert.equal(firstEvidence.locator.page, 2);
    assert.match(firstEvidence.text, /20 percent/);
    assert.equal(secondEvidence.ref, '2:1');
    assert.equal(secondEvidence.locator.page, 1);
    assert.match(secondEvidence.text, /35 percent/);
    const continued = (await call('research_evidence', { id, windows: [{ source: 1, block: 2, offset: 8 }] })).data.evidence[0];
    assert.equal(continued.offset, 8);
    assert.equal(continued.text, firstEvidence.text.slice(8));
    const firstCitation = { ref: firstEvidence.ref, quote: quoteA };
    const secondCitation = { ref: secondEvidence.ref, quote: quoteB };

    const firstNode = { key: 'indexed', kind: 'paper', title: 'Indexed Lookup Evidence', claims: [{ text: 'Indexing cut median lookup time.', evidence: [firstCitation] }] };
    const secondNode = { key: 'cached', kind: 'paper', title: 'Cached Lookup Evidence', claims: [{ text: 'Caching cut median lookup time.', evidence: [secondCitation] }] };
    const comparison = { key: 'timings', from: firstNode.key, to: secondNode.key, kind: 'compares', text: 'The studies report different reductions in median time.', evidence: [firstCitation, secondCitation] };
    const comparisonNode = { key: 'comparison', kind: 'comparison', title: existingTitle, claims: [{ text: comparison.text, evidence: comparison.evidence }] };

    await rejectWrite('research_draft', {
      action: 'save', id, version, nodes: [{ ...firstNode, claims: [{ text: firstNode.claims[0].text, evidence: [{ ...firstCitation, quote: quoteB }] }] }],
    });
    await rejectWrite('research_draft', {
      action: 'save', id, version, nodes: [firstNode, secondNode], relations: [{ ...comparison, evidence: [firstCitation] }],
    });
    const sameSourceNode = { ...secondNode, title: 'Indexed Lookup Timing', claims: firstNode.claims };
    const unrelatedEvidence = await rejectWrite('research_draft', {
      action: 'save', id, version, nodes: [firstNode, sameSourceNode], relations: [comparison],
    }, 'INVALID_INPUT');
    assert.equal(unrelatedEvidence.path?.[0], 'relations');

    const firstDraft = (await write('research_draft', { action: 'save', id, version, nodes: [firstNode] })).data;
    assert.equal(firstDraft.version, version + 1);
    assert.deepEqual(firstDraft.missingSources, [2]);
    await rejectWrite('research_draft', { action: 'save', id, version, nodes: [secondNode] }, 'CONFLICT');
    const review = (await write('research_draft', {
      action: 'save', id, version: firstDraft.version, nodes: [secondNode, comparisonNode], relations: [comparison],
    })).data;
    assert.equal(review.status, 'draft');
    assert.equal(review.nodes, 3);
    assert.equal(review.relations, 1);
    assert.deepEqual(review.missingSources, []);

    const resumed = (await readDraft(id)).data;
    assert.equal(resumed.version, review.version);
    assert.deepEqual(resumed.outline.nodes.map(({ key }) => key).sort(), [firstNode.key, secondNode.key, comparisonNode.key].sort());
    assert.deepEqual(resumed.outline.relations, [{ key: comparison.key, from: firstNode.key, to: secondNode.key, kind: comparison.kind }]);
    const relationDetails = (await readDraft(id, { kind: 'relation', key: comparison.key })).data;
    assert.equal(relationDetails.version, review.version);
    assert.deepEqual(relationDetails.detail, { kind: 'relation', value: comparison });
    assert.equal(relationDetails.outline, undefined);

    const preview = await openGraph(review.target);
    assert.equal(preview.type, 'research_view');
    assert.deepEqual(preview.initialTarget, review.target);
    assert.deepEqual(preview.data, review);
    const previewGraph = await readGraph(review.target);
    assert.equal(previewGraph.type, 'research_graph');
    assert.deepEqual(previewGraph.data.sources.map(source => source.id), [paperA.id, paperB.id]);
    assert.deepEqual(previewGraph.data.relations[0].evidence.map(({ source, quote, locator }) => ({ source, quote, locator })), [
      { source: 1, quote: quoteA, locator: { kind: 'pdf', page: 2 } },
      { source: 2, quote: quoteB, locator: { kind: 'pdf', page: 1 } },
    ]);
    assert.equal((await call('knowledge_search', { query: firstNode.title, kinds: ['page'] })).data.hits.length, 0);

    const duplicate = await rejectWrite('research_publish', { id, version: review.version }, 'CONFLICT');
    assert.ok(duplicate.path?.includes('title'), 'The error identifies the conflicting title field.');
    const correctedTitle = 'Comparison of Indexed and Cached Lookup';
    const corrected = (await write('research_draft', {
      action: 'save', id, version: review.version, nodes: [{ ...comparisonNode, title: correctedTitle }],
    })).data;
    const operationId = randomUUID();
    const publishInput = { id, version: corrected.version, operationId };
    const publication = await call('research_publish', publishInput);
    const published = publication.data;
    assert.equal(published.status, 'published');
    assert.equal(published.pages, 3);
    assert.equal(published.relations, 1);

    await client.close();
    client = await connect();
    await client.listTools();
    const receipt = (await call('knowledge_changes', { operationId })).data.operation;
    assert.equal(receipt.found, true);
    assert.deepEqual(receipt.result, published);
    const replay = await call('research_publish', publishInput);
    assert.deepEqual(replay.data, published);
    assert.deepEqual(replay.library, publication.library);
    const current = (await readDraft(id)).data;
    assert.equal(current.status, 'published');
    assert.equal(current.version, published.version);
    const publishedView = await openGraph(published.target);
    assert.equal(publishedView.type, 'research_view');
    assert.deepEqual(publishedView.data, published);
    const graph = (await readGraph(published.target)).data;
    assert.equal(graph.status, 'published');
    assert.equal(graph.wikiRevision, published.wikiRevision);
    assert.deepEqual(graph.sources.map(source => source.id), [paperA.id, paperB.id]);
    assert.deepEqual(graph.nodes.map(node => node.title).sort(), [firstNode.title, secondNode.title, correctedTitle].sort());
    const hit = (await call('knowledge_search', { query: correctedTitle, kinds: ['page'] })).data.hits[0];
    const savedPage = (await call('knowledge_read', { kind: 'page', id: hit.id, revision: hit.revision })).data;
    assert.deepEqual(savedPage.anchors.map(anchor => anchor.sourceVersionId).sort(), [paperA.id, paperB.id].sort());
    const unchanged = (await call('knowledge_read', { kind: 'page', id: existingId })).data;
    assert.equal(unchanged.page.revision, 1);
    assert.equal(unchanged.page.markdown, 'This existing entry belongs to the user.');
    assert.deepEqual((await call('organization_batch', { action: 'read', id: oldBatch.id })).data, oldBatch);
  } finally {
    await Promise.allSettled(clients.map(client => client.close()));
    assert.equal(resolve(directory, '..'), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});
