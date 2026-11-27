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

async function withLibrary(run) {
  const installed = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR;
  if (!installed) await assertFreshAppBuild('knowledge-wiki');
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-bibliography-'));
  const bundle = join(directory, 'bundle');
  const client = new Client({ name: 'Knowledge bibliography fixture', version: '1' });
  try {
    await cp(installed ? resolve(installed, 'dist') : resolve('plugins/extensions/knowledge-wiki/dist'), bundle, { recursive: true });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(bundle, 'server.cjs')],
      cwd: directory,
      env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'library') },
      stderr: 'pipe',
    }));
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'knowledge_bibliography' && tool.inputSchema.type === 'object'));
    await run(client);
  } finally {
    try { await client.close(); }
    finally {
      assert.equal(resolve(directory, '..'), resolve(tmpdir()));
      await rm(directory, { recursive: true, force: true });
    }
  }
}

const write = (client, name, args) => knowledgeCall(client, name, { ...args, operationId: randomUUID() });

function archive(client, libraryId, name, entries) {
  const manifest = { schemaVersion: 1, collection: 'synthetic-memory', title: 'Synthetic Memory Bibliography', entries };
  return write(client, 'source_import', {
    libraryId, title: name, name: `${name}.json`, mimeType: 'application/json', text: JSON.stringify(manifest),
  });
}

const preview = (client, libraryId, sourceVersionId) => knowledgeCall(client, 'knowledge_bibliography', {
  action: 'preview', sourceVersionId, libraryId,
});

function publication(plan) {
  const { sourceVersionId, libraryId, manifestHash, expectedChangeSequence } = plan;
  return { action: 'publish', sourceVersionId, libraryId, manifestHash, expectedChangeSequence, operationId: randomUUID() };
}

async function rejectBibliography(client, arguments_) {
  const response = await client.callTool({ name: 'knowledge_bibliography', arguments: arguments_ });
  assert.equal(response.isError, true, JSON.stringify(response));
  assert.equal(response.structuredContent.ok, false);
  assert.equal(response.structuredContent.state, 'rejected');
}

const listTitle = (client, exactTitle) => knowledgeCall(client, 'knowledge_list', { kind: 'page', exactTitle, limit: 2 });

test('knowledge MCP bibliography publishes a large deduplicated archive with linked evidence and a compact receipt', { timeout: 90000 }, () => withLibrary(async client => {
  const libraryId = (await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).library.id;
  const entries = Array.from({ length: 300 }, (_, index) => {
    const number = String(index + 1).padStart(3, '0');
    return {
      title: `Synthetic Catalog Paper ${number}`,
      doi: `10.5555/wiki.${number}`,
      url: `https://example.invalid/papers/${number}`,
      metadataSourceUrl: `https://example.invalid/metadata/${number}`,
      year: 2025,
      groups: [['Memory systems', 'Retrieval']],
    };
  });
  entries[0].arxiv = '2501.01234';
  const duplicate = {
    title: 'Unverified preprint spelling', arxiv: entries[0].arxiv,
    groups: [['Memory systems', 'Retrieval'], ['Benchmarks']],
  };
  const original = (await archive(client, libraryId, 'Synthetic large manifest', [duplicate, ...entries])).data;

  const plan = (await preview(client, libraryId, original.id)).data;
  assert.equal(plan.status, 'preview');
  assert.equal(plan.sourceVersionId, original.id);
  assert.equal(plan.libraryId, libraryId);
  assert.equal(plan.entries, 301);
  assert.equal(plan.papers, 300);
  assert.equal(plan.duplicateEntries, 1);
  assert.equal(plan.newPapers, 300);
  assert.equal(plan.existingPapers, 0);
  assert.match(plan.manifestHash, /^[a-f0-9]{64}$/);
  assert.equal((await knowledgeCall(client, 'knowledge_list', { kind: 'page' })).data.total, 0);

  const request = publication(plan);
  const response = await client.callTool({ name: 'knowledge_bibliography', arguments: request });
  assert.ok(!response.isError, JSON.stringify(response));
  assert.ok(Buffer.byteLength(JSON.stringify(response)) < 16 * 1024);
  assert.ok(!JSON.stringify(response).includes(entries[274].title));
  const published = response.structuredContent.data;
  assert.equal(published.status, 'published');
  assert.equal(published.papers, 300);
  assert.equal(published.manifestHash, plan.manifestHash);
  assert.equal(published.target.kind, 'page');
  const root = await knowledgeCall(client, 'knowledge_view', { target: published.target });
  assert.deepEqual(root.initialTarget, published.target);
  assert.equal(root.data.page.id, published.target.id);
  assert.equal(root.data.page.revision, published.target.revision);

  const catalog = await knowledgeCall(client, 'knowledge_list', { kind: 'page', query: 'Synthetic Catalog Paper', limit: 2 });
  assert.equal(catalog.data.total, 300);
  assert.equal((await listTitle(client, entries[0].title)).data.total, 1);
  const search = await knowledgeCall(client, 'knowledge_search', { query: entries[274].title, kinds: ['page'] });
  assert.ok(search.data.hits.some(hit => hit.title === entries[274].title));

  const paper = (await listTitle(client, entries[0].title)).data.items[0];
  const detail = (await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: paper.id })).data;
  assert.equal(detail.anchors[0].quote, entries[0].title);
  assert.deepEqual(detail.anchors[0].locator, { kind: 'json', pointer: '/entries/1/title' });
  const graph = (await knowledgeCall(client, 'knowledge_graph', { centerId: paper.id, depth: 1, limit: 20 })).data;
  const memberships = graph.edges.filter(edge => edge.kind === 'listed_in' && edge.from === paper.id);
  assert.equal(memberships.length, 2, 'The alias contributes its new group without duplicating the existing group.');
  const retrieval = graph.nodes.find(node => memberships.some(edge => edge.to === node.id) && node.title.includes('Retrieval'));
  assert.ok(retrieval);
  assert.ok(graph.nodes.some(node => memberships.some(edge => edge.to === node.id) && node.title.includes('Benchmarks')));
  for (const membership of memberships) {
    assert.ok(membership.anchorIds.length);
    const anchor = (await knowledgeCall(client, 'knowledge_read', { kind: 'anchor', id: membership.anchorIds[0] })).data;
    assert.equal(anchor.sourceVersionId, original.id);
    assert.equal(anchor.locator.kind, 'json');
    assert.match(anchor.locator.pointer, /^\/entries\/(?:0|1)(?:\/|$)/);
  }
  const categoryLinks = (await knowledgeCall(client, 'knowledge_graph', { mode: 'links', pageId: retrieval.id, direction: 'out' })).data;
  assert.ok(categoryLinks.items.some(edge => edge.kind === 'subcategory_of' && edge.to.title.includes('Memory systems')));
  const finalCategoryPage = (await knowledgeCall(client, 'knowledge_graph', { mode: 'links', pageId: retrieval.id, direction: 'in', offset: 280 })).data;
  assert.equal(finalCategoryPage.items.length, 20);
  assert.equal(finalCategoryPage.hasMore, false);

  const replay = await knowledgeCall(client, 'knowledge_bibliography', request);
  assert.deepEqual(replay.data, published);
  assert.deepEqual(replay.library, response.structuredContent.library);
  const receipt = (await knowledgeCall(client, 'knowledge_changes', { operationId: request.operationId, limit: 0 })).data.operation;
  assert.equal(receipt.found, true);
  assert.deepEqual(receipt.result, published);
}));

test('knowledge MCP bibliography rejects unbound inputs and preserves edited papers during incremental publication', { timeout: 90000 }, () => withLibrary(async client => {
  const libraryId = (await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).library.id;
  const first = {
    title: 'Synthetic First Memory Study', doi: '10.5555/wiki.stable', arxiv: '2501.04123',
    groups: [['Memory systems', 'Evaluation']],
  };
  const archived = (await archive(client, libraryId, 'Initial bibliography', [first])).data;
  const stale = (await preview(client, libraryId, archived.id)).data;
  await rejectBibliography(client, { ...publication(stale), libraryId: randomUUID() });
  await rejectBibliography(client, { ...publication(stale), manifestHash: '0'.repeat(64) });

  const invalid = (await archive(client, libraryId, 'Invalid bibliography', [{ title: 'Missing a stable identifier' }])).data;
  await rejectBibliography(client, { action: 'preview', sourceVersionId: invalid.id, libraryId });
  await rejectBibliography(client, publication(stale));
  assert.equal((await knowledgeCall(client, 'knowledge_list', { kind: 'page' })).data.total, 0);

  const fresh = (await preview(client, libraryId, archived.id)).data;
  const firstPublication = (await knowledgeCall(client, 'knowledge_bibliography', publication(fresh))).data;
  const paper = (await listTitle(client, first.title)).data.items[0];
  const manualText = 'A manually maintained synthesis with the actual scope and limitations.';
  const edited = (await write(client, 'knowledge_edit', { id: paper.id, expectedRevision: paper.revision, markdown: manualText })).data.page;

  const alias = { title: 'Publisher spelling for the same paper', arxiv: first.arxiv, groups: [['Memory systems', 'Evaluation']] };
  const second = { title: 'Synthetic Second Memory Study', doi: '10.5555/wiki.second', groups: [['Memory systems', 'Evaluation']] };
  const increment = (await archive(client, libraryId, 'Incremental bibliography', [alias, second])).data;
  const extracted = (await write(client, 'source_extract', { action: 'run', sourceVersionId: increment.id })).data.extraction;
  const next = (await preview(client, libraryId, increment.id)).data;
  assert.equal(next.newPapers, 1);
  assert.equal(next.existingPapers, 1);
  const secondPublication = (await knowledgeCall(client, 'knowledge_bibliography', publication(next))).data;
  assert.equal(secondPublication.target.id, firstPublication.target.id);
  const reopenedSource = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: increment.id })).data;
  assert.equal(reopenedSource.extraction.id, extracted.id, 'Publishing the bibliography preserves an existing normal extraction.');
  const reopened = (await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: paper.id })).data.page;
  assert.equal(reopened.title, first.title);
  assert.equal(reopened.revision, edited.revision);
  assert.equal(reopened.markdown, manualText);
  assert.equal((await listTitle(client, alias.title)).data.total, 0);
  assert.equal((await listTitle(client, second.title)).data.total, 1);
}));
