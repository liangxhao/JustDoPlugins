import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { knowledgeSources } from './knowledge-wiki-fixture.mjs';
import { assertFreshAppBuild } from '../scripts/apps.mjs';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-mcp-'));
  const packageDirectory = join(directory, 'package');
  const installed = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR;
  if (!installed) await assertFreshAppBuild('knowledge-wiki');
  await cp(installed ? resolve(installed, 'dist') : resolve('plugins/extensions/knowledge-wiki/dist'), packageDirectory, { recursive: true });
  const clients = new Set();
  const connect = async (dataDirectory = join(directory, 'data')) => {
    const client = new Client({ name: 'knowledge-wiki-test', version: '1' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(packageDirectory, 'server.cjs')],
      env: { ...process.env, MCP_APP_DATA_DIR: dataDirectory },
      stderr: 'pipe',
    });
    clients.add(client);
    await client.connect(transport);
    return client;
  };
  return {
    directory,
    connect,
    close: async () => {
      for (const client of clients) await client.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function call(client, name, arguments_ = {}) {
  const response = await client.callTool({ name, arguments: arguments_ });
  assert.ok(!response.isError, `${name}: ${JSON.stringify(response)}`);
  assert.equal(response.structuredContent.ok, true);
  assert.ok(Buffer.byteLength(JSON.stringify(response), 'utf8') <= 256 * 1024);
  return response.structuredContent;
}

function operation(prefix) {
  return `${prefix}_${randomUUID()}`;
}

test('knowledge MCP: agent-visible catalog and delete operations share the exact App contracts', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const imported = await call(client, 'source_import', { operationId: operation('import'), title: 'Synthetic maintenance file', name: 'sample.txt', mimeType: 'text/plain', text: 'Synthetic content.' });
    const target = { kind: 'source', id: imported.data.id, libraryId: imported.library.id };
    const moved = await call(client, 'knowledge_catalog_update', { ...target, folder: ['Synthetic'], expectedFolderRevision: 0, operationId: operation('move') });
    assert.deepEqual(moved.data.folder, ['Synthetic']);
    assert.equal(moved.data.folderRevision, 1);
    const preview = await call(client, 'knowledge_delete', { action: 'preview', ...target });
    assert.equal(preview.type, 'delete_preview');
    const request = { action: 'delete', ...target, operationId: operation('delete'), expectedChangeSequence: preview.data.changeSequence, impactHash: preview.data.impactHash };
    const rejected = await client.callTool({ name: 'knowledge_delete', arguments: { ...request, impactHash: '0'.repeat(64) } });
    assert.equal(rejected.structuredContent.error.code, 'CONFLICT');
    assert.equal((await call(client, 'knowledge_list', { kind: 'source' })).data.total, 1);
    const deleted = await call(client, 'knowledge_delete', request);
    assert.equal(deleted.type, 'deleted');
    assert.deepEqual(deleted.data, preview.data);
    assert.deepEqual((await call(client, 'knowledge_changes', { operationId: request.operationId })).data.operation.result, deleted.data);
    assert.equal((await call(client, 'knowledge_list', { kind: 'source' })).data.total, 0);
  } finally { await env.close(); }
});

test('knowledge MCP: real discovery publishes explicit UI and keeps ordinary reads non-visual', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const { tools } = await client.listTools();
    const modelNames = tools.filter(tool => (tool._meta?.ui?.visibility ?? ['model', 'app']).includes('model')).map(tool => tool.name).sort();
    assert.deepEqual(modelNames, [
      'evidence_pack', 'knowledge_bibliography', 'knowledge_catalog_update', 'knowledge_changes', 'knowledge_delete', 'knowledge_export', 'knowledge_graph', 'knowledge_health', 'knowledge_list',
      'knowledge_policy', 'knowledge_read', 'knowledge_rename', 'knowledge_search', 'knowledge_view', 'organization_batch',
      'research_draft', 'research_evidence', 'research_publish', 'research_start',
      'source_extract', 'source_import', 'wiki_apply', 'wiki_commit',
    ].sort(), 'The model-visible catalog includes scoped research and the existing maintenance tools.');
    const manual = tools.find(tool => tool.name === 'open_knowledge');
    const visual = tools.find(tool => tool.name === 'knowledge_view');
    assert.ok(manual && visual);
    assert.deepEqual(manual._meta['openai/ui'].entrypoints, [{ type: 'global' }]);
    assert.deepEqual(manual._meta.ui.visibility, ['app']);
    assert.equal(manual.annotations.readOnlyHint, true);
    assert.equal(visual.annotations.readOnlyHint, true);
    assert.equal(visual._meta.ui.resourceUri, manual._meta.ui.resourceUri);
    for (const tool of tools) assert.equal(tool.inputSchema.type, 'object', tool.name);
    const branches = schema => (schema.anyOf ?? schema.oneOf)?.flatMap(branches) ?? [schema];
    const assertRequired = (name, selector, expected) => {
      const schema = tools.find(tool => tool.name === name).inputSchema;
      const branch = branches(schema).find(item => Object.entries(selector).every(([key, value]) => item.properties?.[key]?.const === value));
      assert.ok(branch, `${name}: advertised branch ${JSON.stringify(selector)}`);
      assert.deepEqual([...(branch.required ?? [])].sort(), [...expected].sort(), `${name}: defaulted fields are optional in the public input schema.`);
    };
    assertRequired('knowledge_list', { mode: 'items' }, ['kind']);
    assertRequired('knowledge_list', { mode: 'groups', kind: 'page' }, ['mode', 'kind', 'groupBy']);
    assertRequired('knowledge_list', { mode: 'organization_queue' }, ['mode']);
    assertRequired('knowledge_read', { kind: 'page_history' }, ['id', 'kind']);
    assertRequired('knowledge_graph', { mode: 'links' }, ['mode', 'pageId']);
    assertRequired('knowledge_graph', { mode: 'graph' }, []);
    assertRequired('knowledge_delete', { action: 'preview' }, ['action', 'kind', 'id', 'libraryId']);
    assertRequired('knowledge_delete', { action: 'delete' }, ['action', 'kind', 'id', 'libraryId', 'operationId', 'expectedChangeSequence', 'impactHash']);
    const deletion = tools.find(tool => tool.name === 'knowledge_delete');
    assert.ok((deletion._meta?.ui?.visibility ?? ['model', 'app']).includes('model'));
    assert.equal(deletion.annotations.destructiveHint, true);
    for (const name of ['knowledge_search', 'knowledge_list', 'knowledge_read', 'knowledge_graph', 'knowledge_changes']) {
      const tool = tools.find(item => item.name === name);
      assert.ok(tool, name);
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool._meta?.ui?.resourceUri, undefined, `${name} must not create another App view`);
    }
    for (const name of ['knowledge_groups', 'organization_queue', 'knowledge_history', 'knowledge_links']) {
      const alias = tools.find(tool => tool.name === name);
      assert.ok(alias, `The App compatibility route ${name} remains registered.`);
      assert.deepEqual(alias._meta?.ui?.visibility, ['app']);
      assert.equal(alias.annotations.readOnlyHint, true);
      assert.equal(alias._meta?.ui?.resourceUri, undefined);
    }
    const apply = tools.find(tool => tool.name === 'wiki_apply');
    const organization = tools.find(tool => tool.name === 'organization_batch');
    assert.equal(organization.annotations.readOnlyHint, false);
    assert.equal(organization._meta?.ui?.resourceUri, undefined);
    const applyVisibility = apply._meta?.ui?.visibility ?? ['model', 'app'];
    assert.ok(applyVisibility.includes('model') && applyVisibility.includes('app'));
    assert.equal(apply._meta?.ui?.resourceUri, undefined);
    assert.match(apply.description, /original user request explicitly authorizing application/);
    assert.match(apply.description, /explicit user confirmation of this exact candidate/);
    const instructions = client.getInstructions();
    assert.match(instructions, /read the exact saved candidate before wiki_apply/);
    assert.match(instructions, /original user request explicitly authorizes application.*or the user explicitly confirms that exact candidate/);
    assert.deepEqual(Object.keys(apply.inputSchema.properties).sort(), ['action', 'baseRevision', 'candidateId', 'contentHash', 'operationId']);
    assert.equal(apply.annotations.readOnlyHint, false);
    assert.equal(apply.annotations.destructiveHint, true);
    const { resources } = await client.listResources();
    const resource = resources.find(item => item.uri === manual._meta.ui.resourceUri);
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
    const html = (await client.readResource({ uri: resource.uri })).contents[0];
    assert.equal(html.mimeType, resource.mimeType);
    assert.ok(html.text.startsWith('<!doctype html>'), 'The Wiki resource serves the bundled page directly');
    assert.ok(html.text.includes("connect-src 'none'; frame-src 'none'"));
    assert.equal(html._meta?.ui?.csp?.frameDomains?.length ?? 0, 0);
    const opened = await client.callTool({ name: 'open_knowledge', arguments: {} });
    assert.ok(!opened.isError, JSON.stringify(opened));
    assert.ok(!JSON.stringify(opened).includes(env.directory), 'The data directory is not a public object reference');
    await assert.rejects(client.readResource({ uri: 'file:///unavailable-private-file.txt' }));
  } finally {
    await env.close();
  }
});

test('knowledge MCP: consolidated read modes preserve App query results and reject mixed contracts', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const importSource = async (name, folder, mimeType = 'text/plain') => (await call(client, 'source_import', {
      operationId: operation('mode_import'), title: name, name, folder, mimeType, text: 'Synthetic read-mode evidence.',
    })).data;
    const first = await importSource('paper.txt', ['papers']);
    const second = await importSource('data.csv', ['datasets'], 'text/csv');
    await importSource('later.txt', ['papers', 'nested']);
    for (const source of [first, second]) await call(client, 'source_extract', { operationId: operation('mode_extract'), sourceVersionId: source.id });
    const evidence = (await call(client, 'knowledge_read', { kind: 'source', id: first.id })).data;
    const a = randomUUID(), b = randomUUID(), anchorId = evidence.anchors[0].id;
    const pages = [
      { id: a, expectedRevision: 0, title: 'Read mode overview', markdown: 'First immutable article.', category: 'overview', tags: [], citationIds: [anchorId] },
      { id: b, expectedRevision: 0, title: 'Read mode concept', markdown: 'A linked concept.', category: 'concept', tags: [], citationIds: [anchorId] },
    ];
    const initial = await call(client, 'knowledge_read', { kind: 'library' });
    const staged = await call(client, 'wiki_commit', { operationId: operation('mode_stage'), baseRevision: initial.library.revision, payload: { pages, relations: [{ from: a, to: b, kind: 'related', anchorIds: [anchorId] }] } });
    const published = await call(client, 'wiki_apply', { operationId: operation('mode_apply'), candidateId: staged.data.id, contentHash: staged.data.contentHash, baseRevision: staged.data.baseRevision });
    const updated = await call(client, 'wiki_commit', { operationId: operation('mode_stage_update'), baseRevision: published.library.revision, payload: { pages: [{ ...pages[0], expectedRevision: 1, markdown: 'Second immutable article.' }], relations: [] } });
    await call(client, 'wiki_apply', { operationId: operation('mode_apply_update'), candidateId: updated.data.id, contentHash: updated.data.contentHash, baseRevision: updated.data.baseRevision });
    const pack = await call(client, 'evidence_pack', { action: 'create', operationId: operation('mode_pack'), pageRefs: [{ id: a, revision: 1 }], anchorIds: [anchorId] });
    const baseline = (await call(client, 'knowledge_read', { kind: 'library' })).library;
    const equivalent = async (oldName, oldArgs, name, args, type) => {
      const legacy = await call(client, oldName, oldArgs);
      const consolidated = await call(client, name, args);
      assert.equal(consolidated.type, type);
      assert.deepEqual(consolidated, legacy, `${name} ${JSON.stringify(args)} preserves the exact App response and library binding.`);
      return consolidated.data;
    };
    const itemArgs = { kind: 'source', sort: 'name', offset: 1, limit: 1 };
    const items = await equivalent('knowledge_list', itemArgs, 'knowledge_list', { mode: 'items', ...itemArgs }, 'list');
    assert.equal(items.total, 3); assert.equal(items.items.length, 1); assert.equal(items.hasMore, true);
    for (const args of [
      { kind: 'page', groupBy: 'category', offset: 0, limit: 1 },
      { kind: 'source', groupBy: 'folder', folder: [], offset: 1, limit: 1 },
      { kind: 'source', groupBy: 'format', folder: ['papers'], offset: 0, limit: 1 },
    ]) await equivalent('knowledge_groups', args, 'knowledge_list', { mode: 'groups', ...args }, 'groups');
    const queue = await equivalent('organization_queue', { state: 'ready', limit: 1 }, 'knowledge_list', { mode: 'organization_queue', state: 'ready', limit: 1 }, 'organization_queue');
    assert.equal(queue.ready, 2); assert.equal(queue.awaitingExtraction, 1); assert.equal(queue.hasMore, true);
    await equivalent('organization_queue', { state: 'awaiting_extraction' }, 'knowledge_list', { mode: 'organization_queue', state: 'awaiting_extraction' }, 'organization_queue');
    const history = await equivalent('knowledge_history', { id: a, offset: 0, limit: 1 }, 'knowledge_read', { kind: 'page_history', id: a, offset: 0, limit: 1 }, 'history');
    assert.equal(history.total, 2); assert.equal(history.items[0].revision, 2); assert.equal(history.hasMore, true);
    const oldHistory = await equivalent('knowledge_history', { id: a, offset: 1, limit: 1 }, 'knowledge_read', { kind: 'page_history', id: a, offset: 1, limit: 1 }, 'history');
    assert.equal(oldHistory.items[0].revision, 1);
    for (const [pageId, direction] of [[a, 'out'], [b, 'in']]) {
      const links = await equivalent('knowledge_links', { pageId, direction, limit: 1 }, 'knowledge_graph', { mode: 'links', pageId, direction, limit: 1 }, 'knowledge_links');
      assert.equal(links.items.length, 1); assert.equal(links.items[0].from.id, a); assert.equal(links.items[0].to.id, b);
      assert.deepEqual(links.items[0].anchorIds, [anchorId]);
    }
    const graph = await call(client, 'knowledge_graph', { limit: 80 });
    assert.equal(graph.type, 'graph');
    assert.ok(graph.data.edges.some(edge => edge.from === a && edge.to === first.id && edge.kind === 'reference'));
    const fixed = await equivalent('evidence_pack', { action: 'read', id: pack.data.id }, 'knowledge_read', { kind: 'pack', id: pack.data.id }, 'evidence');
    assert.deepEqual(fixed.pageRefs, [{ id: a, revision: 1 }]);

    const invalid = [
      ['knowledge_list', { mode: 'items', kind: 'page', groupBy: 'category' }],
      ['knowledge_list', { mode: 'groups', kind: 'page', groupBy: 'category', sort: 'name' }],
      ['knowledge_list', { mode: 'organization_queue', state: 'ready', kind: 'source' }],
      ['knowledge_list', { mode: 'unavailable', kind: 'source' }],
      ['knowledge_read', { kind: 'page_history' }],
      ['knowledge_read', { kind: 'page_history', id: a, revision: 1 }],
      ['knowledge_read', { kind: 'page_history', id: a, limit: 41 }],
      ['knowledge_graph', { mode: 'links', pageId: a, centerId: a }],
      ['knowledge_graph', { mode: 'links', direction: 'in' }],
      ['knowledge_graph', { mode: 'links', pageId: a, limit: 51 }],
    ];
    for (const [name, args] of invalid) {
      const rejected = await client.callTool({ name, arguments: args });
      assert.equal(rejected.isError, true, `${name}: ${JSON.stringify(args)}`);
      assert.equal(rejected.structuredContent.error.code, 'INVALID_INPUT');
      assert.equal(rejected.structuredContent.state, 'rejected');
    }
    assert.deepEqual((await call(client, 'knowledge_read', { kind: 'library' })).library, baseline, 'Successful and rejected read modes never advance revisions or change sequence.');
    const foreign = await env.connect(join(env.directory, 'foreign-data'));
    for (const [name, args] of [
      ['knowledge_read', { kind: 'page_history', id: a }],
      ['knowledge_graph', { mode: 'links', pageId: a }],
    ]) {
      const rejected = await foreign.callTool({ name, arguments: args });
      assert.equal(rejected.isError, true); assert.equal(rejected.structuredContent.error.code, 'NOT_FOUND');
    }
  } finally { await env.close(); }
});

test('knowledge MCP: organization schemas deliver exact no-change coverage through real stdio', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const original = await call(client, 'source_import', { operationId: operation('org_import'), title: 'Synthetic organization evidence', name: 'source.txt', mimeType: 'text/plain', text: 'A fixed extraction can support a no-change conclusion.' });
    const extracted = await call(client, 'source_extract', { operationId: operation('org_extract'), sourceVersionId: original.data.id });
    assert.equal((await call(client, 'knowledge_list', { mode: 'organization_queue' })).data.ready, 1);
    const prepared = await call(client, 'organization_batch', { action: 'prepare', operationId: operation('org_prepare') });
    const batch = prepared.data;
    assert.deepEqual(batch.sourceRefs, [{ sourceVersionId: original.data.id, extractionId: extracted.data.extraction.id }]);
    const evidence = await call(client, 'knowledge_read', { kind: 'source', id: original.data.id, extractionId: batch.sourceRefs[0].extractionId });
    const candidate = await call(client, 'wiki_commit', {
      operationId: operation('org_stage'), baseRevision: batch.baseRevision,
      organization: { batchId: batch.id, manifestHash: batch.manifestHash, coveredRefs: batch.sourceRefs },
      payload: { pages: [], relations: [], resolution: { kind: 'no_change', reason: 'This synthetic material needs no article change.', anchorIds: [evidence.data.anchors[0].id] } },
    });
    assert.equal(candidate.data.organization.batchId, batch.id);
    const applied = await call(client, 'wiki_apply', { operationId: operation('org_apply'), candidateId: candidate.data.id, contentHash: candidate.data.contentHash, baseRevision: batch.baseRevision });
    assert.equal(applied.data.revision, prepared.library.revision);
    assert.deepEqual(applied.data.pages, []);
    const queued = await call(client, 'knowledge_list', { mode: 'organization_queue' });
    assert.equal(queued.data.ready, 0);
    assert.equal(queued.data.items.length, 0);
    assert.equal((await call(client, 'organization_batch', { action: 'read', id: batch.id })).data.status, 'applied');
    const invalid = await client.callTool({ name: 'organization_batch', arguments: { action: 'read', id: batch.id, libraryId: randomUUID() } });
    assert.equal(invalid.isError, true);
  } finally { await env.close(); }
});

test('knowledge MCP: strict schemas reject caller-selected library identities and paths', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    for (const arguments_ of [{ libraryId: 'other-library' }, { path: '../another-library.sqlite' }, { userId: 'other-user' }]) {
      const response = await client.callTool({ name: 'open_knowledge', arguments: arguments_ });
      assert.equal(response.isError, true, JSON.stringify(arguments_));
      assert.ok(response.structuredContent, 'Validation failures must have machine-readable information');
    }
    const unknown = await client.callTool({ name: 'unavailable_knowledge_tool', arguments: {} });
    assert.equal(unknown.isError, true);
    assert.ok(unknown.structuredContent);
  } finally {
    await env.close();
  }
});

test('knowledge MCP: archive, extract, stage, apply, retained evidence and restart form a real persisted flow', async () => {
  const env = await fixture();
  try {
    let client = await env.connect();
    const text = 'Knowledge systems retain original evidence.\nWiki pages cite exact source versions.';
    const original = await call(client, 'source_import', {
      operationId: operation('import'),
      title: 'Knowledge maintenance evidence',
      name: 'evidence.txt',
      mimeType: 'text/plain',
      text,
      url: 'https://example.invalid/not-fetched',
    });
    const source = original.data;
    assert.equal(source.sha256, createHash('sha256').update(text).digest('hex'));
    assert.equal(source.byteLength, Buffer.byteLength(text));
    assert.equal(source.resourceUri, `knowledge://sources/${source.id}`);
    assert.equal(source.text, undefined, 'An import receipt does not repeat source contents');
    const resource = (await client.readResource({ uri: source.resourceUri })).contents[0];
    assert.equal(resource.mimeType, 'text/plain');
    assert.equal(Buffer.from(resource.blob, 'base64').toString(), text);

    await call(client, 'source_extract', { operationId: operation('extract'), sourceVersionId: source.id });
    const evidence = (await call(client, 'knowledge_read', { kind: 'source', id: source.id })).data;
    assert.ok(evidence.blocks.length > 0);
    assert.ok(evidence.anchors.length > 0);
    assert.equal(evidence.extraction.provenance, 'extracted');
    const anchor = evidence.anchors[0];
    assert.equal(anchor.sourceVersionId, source.id);

    const before = await call(client, 'knowledge_read', { kind: 'library' });
    const pageId = randomUUID();
    const staged = await call(client, 'wiki_commit', {
      operationId: operation('stage'),
      baseRevision: before.library.revision,
      payload: {
        pages: [{ id: pageId, expectedRevision: 0, title: 'Knowledge maintenance', markdown: '# Knowledge maintenance\n\nRetain exact source evidence.', tags: ['knowledge'], citationIds: [anchor.id] }],
        relations: [],
      },
    });
    assert.equal(staged.data.payload, undefined, 'A staging receipt contains metadata only');
    assert.equal(staged.data.status, 'pending');
    let pages = await call(client, 'knowledge_search', { query: 'Knowledge', kinds: ['page'] });
    assert.equal(pages.data.hits.length, 0, 'Staging must not publish Wiki pages');
    const candidate = (await call(client, 'knowledge_read', { kind: 'candidate', id: staged.data.id })).data;
    assert.equal(candidate.payload.pages[0].id, pageId);

    const wrongHash = await client.callTool({
      name: 'wiki_apply',
      arguments: { operationId: operation('wronghash'), candidateId: candidate.id, contentHash: '0'.repeat(64), baseRevision: candidate.baseRevision },
    });
    assert.equal(wrongHash.isError, true);
    assert.equal(wrongHash.structuredContent.error.code, 'CONFLICT');

    const applyId = operation('apply');
    const applied = await call(client, 'wiki_apply', { operationId: applyId, candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    assert.equal(applied.data.status, 'committed');
    assert.equal(applied.data.pages[0].id, pageId);
    assert.ok(!JSON.stringify(applied).includes('humanApproved'), 'A local commit is not a human-approval claim');
    const recorded = await call(client, 'knowledge_changes', { operationId: applyId });
    assert.equal(recorded.data.operation.found, true);
    assert.equal(recorded.data.operation.result.status, 'committed');
    pages = await call(client, 'knowledge_search', { query: 'Knowledge', kinds: ['page'] });
    assert.equal(pages.data.hits.length, 1);

    const graph = await call(client, 'knowledge_graph');
    assert.ok(graph.data.nodes.some(node => node.id === pageId));
    assert.ok(graph.data.nodes.some(node => node.id === source.id));
    assert.ok(graph.data.edges.some(edge => edge.from === pageId && edge.to === source.id && edge.kind === 'reference'));
    const pack = await call(client, 'evidence_pack', { action: 'create', operationId: operation('pack'), pageRefs: [{ id: pageId, revision: 1 }], anchorIds: [anchor.id] });
    const retained = await call(client, 'evidence_pack', { action: 'retain', operationId: operation('retain'), id: pack.data.id });
    assert.equal(retained.data.retained, true);
    const exported = await call(client, 'knowledge_export', { format: 'markdown', packId: pack.data.id });
    assert.equal(exported.data.mimeType, 'text/markdown');
    assert.match(exported.data.text, /Knowledge maintenance/);

    await client.close();
    client = await env.connect();
    const reopened = await call(client, 'knowledge_read', { kind: 'page', id: pageId, revision: 1 });
    assert.equal(reopened.data.page.title, 'Knowledge maintenance');
    assert.equal(reopened.data.anchors[0].id, anchor.id);
    const fixedPack = await call(client, 'knowledge_read', { kind: 'pack', id: pack.data.id });
    assert.equal(fixedPack.data.manifestHash, pack.data.manifestHash);
    const view = await call(client, 'knowledge_view', { target: { kind: 'page', id: pageId, revision: 1 } });
    assert.deepEqual(view.initialTarget, { kind: 'page', id: pageId, revision: 1 });
    const anotherLibrary = await env.connect(join(env.directory, 'another-library'));
    const denied = await anotherLibrary.callTool({ name: 'knowledge_read', arguments: { kind: 'source', id: source.id } });
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent.error.code, 'NOT_FOUND');
  } finally {
    await env.close();
  }
});

test('knowledge MCP: offline PDF text enters the real source queue with physical citations and stable receipts', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    const imported = await call(client, 'source_import', { operationId: operation('real_pdf'), title: pdf.title, name: pdf.name, mimeType: pdf.mimeType, base64: pdf.bytes.toString('base64') });
    const input = { operationId: operation('real_pdf_extract'), sourceVersionId: imported.data.id };
    const extracted = await call(client, 'source_extract', input);
    assert.equal(extracted.data.extraction.status, 'complete');
    assert.equal(extracted.data.extraction.method, 'pdfjs');
    assert.equal(extracted.data.extraction.provenance, 'extracted');
    const replay = await call(client, 'source_extract', input);
    assert.deepEqual(replay.data, extracted.data);
    const detail = (await call(client, 'knowledge_read', { kind: 'source', id: imported.data.id })).data;
    assert.deepEqual(detail.anchors[0].locator, { kind: 'pdf', page: 1 });
    assert.match(detail.anchors[0].quote, /Synthetic citation evidence/);
    assert.equal((await call(client, 'knowledge_list', { mode: 'organization_queue' })).data.ready, 1);
    assert.ok((await call(client, 'knowledge_search', { query: 'citation' })).data.hits.some(hit => hit.id === imported.data.id));
    const markdown = await call(client, 'source_import', { operationId: operation('pdf_note'), title: 'PDF format notes', name: 'notes.md', mimeType: 'text/markdown', text: 'A PDF starts with %PDF-1.7; this is a Markdown explanation, not a PDF.' });
    const note = await call(client, 'source_extract', { operationId: operation('pdf_note_extract'), sourceVersionId: markdown.data.id });
    assert.equal(note.data.extraction.status, 'complete');
    assert.notEqual(note.data.extraction.method, 'pdfjs');
    const unknown = await call(client, 'source_import', { operationId: operation('pdf_unknown'), title: 'Downloaded document', name: 'download.bin', mimeType: 'application/octet-stream', base64: pdf.bytes.toString('base64') });
    const recognized = await call(client, 'source_extract', { operationId: operation('pdf_sniffed'), sourceVersionId: unknown.data.id });
    assert.equal(recognized.data.extraction.method, 'pdfjs');
    assert.equal(recognized.data.extraction.status, 'complete');
  } finally { await env.close(); }
});

test('knowledge MCP: bound imports and extraction reuse preserve exact saved receipts', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const initial = await call(client, 'knowledge_read', { kind: 'library' });
    const libraryId = initial.library.id;
    const pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    const original = { title: pdf.title, name: pdf.name, mimeType: pdf.mimeType, base64: pdf.bytes.toString('base64') };
    const foreignLibraryId = randomUUID();
    const denied = await client.callTool({ name: 'source_import', arguments: { ...original, operationId: operation('wrong_library'), libraryId: foreignLibraryId } });
    assert.equal(denied.structuredContent.error.code, 'CONFLICT');
    const privateUrl = await client.callTool({ name: 'source_import', arguments: { ...original, operationId: operation('private_url'), libraryId, url: 'https://synthetic-user:synthetic-password@example.invalid/paper' } });
    assert.equal(privateUrl.structuredContent.error.code, 'INVALID_INPUT');
    assert.ok(!JSON.stringify(privateUrl).includes('synthetic-password'));
    assert.equal((await call(client, 'knowledge_read', { kind: 'library' })).data.totals.sources, 0);

    const archived = (await call(client, 'source_import', { ...original, libraryId, operationId: operation('archive') })).data;
    const sourceVersionId = archived.id;
    const base = { sourceVersionId, action: 'run' };
    const wrongScope = await client.callTool({ name: 'source_extract', arguments: { ...base, libraryId: foreignLibraryId, operationId: operation('wrong_extraction_scope') } });
    assert.equal(wrongScope.structuredContent.error.code, 'CONFLICT');
    const firstInput = { ...base, expectedExtractionId: null, operationId: operation('first_pdf') };
    const first = await call(client, 'source_extract', firstInput);
    assert.equal(first.data.extraction.status, 'complete');

    const reuseInput = { ...base, libraryId, reuse: true, operationId: operation('reuse_pdf') };
    const reused = await call(client, 'source_extract', reuseInput);
    assert.equal(reused.data.reused, true);
    assert.deepEqual(reused.data.extraction, first.data.extraction);
    assert.equal(reused.library.changeSequence, first.library.changeSequence);
    const reprocess = await call(client, 'source_extract', { ...base, libraryId, expectedExtractionId: first.data.extraction.id, operationId: operation('rerun_pdf') });
    assert.notEqual(reprocess.data.extraction.id, first.data.extraction.id);
    assert.equal(reprocess.library.changeSequence, first.library.changeSequence + 1);
    const stale = await client.callTool({ name: 'source_extract', arguments: { ...base, libraryId, expectedExtractionId: first.data.extraction.id, reuse: true, operationId: operation('stale_pdf') } });
    assert.equal(stale.structuredContent.error.code, 'CONFLICT');
    assert.deepEqual((await call(client, 'source_extract', firstInput)).data, first.data);
    assert.deepEqual((await call(client, 'source_extract', reuseInput)).data, reused.data);
    assert.deepEqual((await call(client, 'knowledge_changes', { operationId: reuseInput.operationId })).data.operation.result, reused.data);
  } finally { await env.close(); }
});

test('knowledge MCP: escape-heavy diagnostics remain recoverable and full evidence has a bounded segmented read', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const original = await call(client, 'source_import', { operationId: operation('diagnostic_original'), title: 'Synthetic diagnostics', name: 'evidence.dat', mimeType: 'application/octet-stream', text: 'Synthetic evidence original' });
    const operationId = operation('diagnostic_extract');
    const extracted = await call(client, 'source_extract', { operationId, sourceVersionId: original.data.id, action: 'attach', extraction: { status: 'partial', method: 'synthetic-host', methodVersion: '1', warnings: Array(20).fill('\0'.repeat(500)), blocks: [{ id: 'simple', text: 'A verifiable short excerpt.', locator: { kind: 'text', startLine: 1, endLine: 1 } }] } });
    assert.equal(extracted.data.extraction.warningsTruncated, true);
    const receipt = await call(client, 'knowledge_changes', { operationId });
    assert.equal(receipt.data.operation.found, true);
    assert.equal(receipt.data.operation.result.extraction.id, extracted.data.extraction.id);
    const detail = await call(client, 'knowledge_read', { kind: 'source', id: original.data.id });
    assert.equal(detail.data.extraction.warnings.length, 20, 'Full diagnostics remain readable when the source response fits.');
    const long = '\0'.repeat(11998) + '🚀';
    await call(client, 'source_extract', { operationId: operation('large_evidence'), sourceVersionId: original.data.id, action: 'attach', extraction: { status: 'partial', method: 'synthetic-table', methodVersion: '1', warnings: [], blocks: [{ id: 'large', text: long, locator: { kind: 'table', sheet: 'Synthetic', range: 'A1', formula: long } }] } });
    const preview = await call(client, 'knowledge_read', { kind: 'source', id: original.data.id, limit: 1 });
    assert.deepEqual(preview.data.partialBlockIds, ['large']);
    assert.equal(preview.data.hasMore, false);
    const anchorId = preview.data.anchors[0].id;
    const oversized = await client.callTool({ name: 'knowledge_read', arguments: { kind: 'anchor', id: anchorId } });
    assert.equal(oversized.structuredContent.error.code, 'LIMIT_EXCEEDED');
    for (const part of ['quote', 'formula']) {
      let offset = 0, text = '', partHash;
      do {
        const response = await call(client, 'knowledge_read', { kind: 'anchor', id: anchorId, part, textOffset: offset, textLength: 4000 });
        assert.equal(response.type, 'anchor_part');
        assert.equal(response.data.offset, offset);
        assert.equal(response.data.text.isWellFormed(), true);
        text += response.data.text; partHash = response.data.partHash;
        offset += [...response.data.text].length;
        if (!response.data.hasMore) break;
      } while (offset < 12000);
      assert.equal(text, long);
      assert.equal(createHash('sha256').update(text).digest('hex'), partHash);
    }
  } finally { await env.close(); }
});

test('knowledge MCP: persistent rules and current backlinks are visible through the actual tool catalog', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const { tools } = await client.listTools();
    for (const name of ['knowledge_graph', 'knowledge_health']) {
      const tool = tools.find(item => item.name === name);
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool._meta?.ui?.resourceUri, undefined);
    }
    const before = await call(client, 'knowledge_policy', { action: 'read' });
    assert.equal(before.data.revision, 0);
    const saved = await call(client, 'knowledge_policy', { action: 'update', operationId: operation('policy'), expectedRevision: 0, purpose: 'Track domain research', rulesText: 'Cite original evidence and connect existing topics.' });
    assert.equal(saved.data.revision, 1);
    const conflict = await client.callTool({ name: 'knowledge_policy', arguments: { action: 'update', operationId: operation('policy_conflict'), expectedRevision: 0, purpose: 'Stale', rulesText: '' } });
    assert.equal(conflict.structuredContent.error.code, 'CONFLICT');
    const a = randomUUID(), b = randomUUID();
    const candidate = await call(client, 'wiki_commit', { operationId: operation('linked_topics'), baseRevision: saved.library.revision, payload: { pages: [a, b].map((id, i) => ({ id, expectedRevision: 0, title: `Topic ${i}`, markdown: 'Synthetic topic for structural maintenance.' })), relations: [{ from: a, to: b, kind: 'related' }] } });
    await call(client, 'wiki_apply', { operationId: operation('apply_linked'), candidateId: candidate.data.id, contentHash: candidate.data.contentHash, baseRevision: candidate.data.baseRevision });
    const backlinks = await call(client, 'knowledge_graph', { mode: 'links', pageId: b, direction: 'in' });
    assert.equal(backlinks.data.items[0].from.id, a);
    assert.equal(backlinks.data.items[0].direction, 'in');
    const health = await call(client, 'knowledge_health');
    assert.equal(health.data.totals.uncited, 2);
    assert.equal(health.data.totals.isolated, 0);
    assert.equal(health.data.findings.filter(item => item.kind === 'uncited').length, 2);
  } finally { await env.close(); }
});

test('knowledge MCP: binary originals and externally reported PDF extraction keep honest provenance', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const bytes = Buffer.from('%PDF-1.7\nsynthetic PDF original, not a renderable real paper');
    const imported = await call(client, 'source_import', { operationId: operation('pdf'), title: 'Synthetic PDF', name: 'paper.pdf', mimeType: 'application/pdf', base64: bytes.toString('base64') });
    const extracted = await call(client, 'source_extract', { operationId: operation('pdf_extract'), sourceVersionId: imported.data.id });
    assert.equal(extracted.data.extraction.status, 'failed', 'A malformed PDF is retained and honestly marked as failed.');
    const attached = await call(client, 'source_extract', {
      operationId: operation('pdf_attach'),
      sourceVersionId: imported.data.id,
      action: 'attach',
      extraction: {
        method: 'authorized-host-test-fixture',
        methodVersion: '1',
        status: 'partial',
        blocks: [{ id: 'page-2', text: 'Synthetic page evidence for the contract test.', locator: { kind: 'pdf', page: 2 } }],
        warnings: ['Synthetic extraction; remaining pages were not supplied.'],
      },
    });
    assert.equal(attached.data.extraction.provenance, 'reported');
    assert.equal(attached.data.extraction.status, 'partial');
    const detail = (await call(client, 'knowledge_read', { kind: 'source', id: imported.data.id })).data;
    assert.deepEqual(detail.anchors[0].locator, { kind: 'pdf', page: 2 });
    assert.equal(detail.anchors[0].provenance, 'reported');
    const original = (await client.readResource({ uri: imported.data.resourceUri })).contents[0];
    assert.deepEqual(Buffer.from(original.blob, 'base64'), bytes, 'External extraction does not overwrite the original');
  } finally {
    await env.close();
  }
});

test('knowledge MCP: preview resources return bounded byte segments of archived originals', async () => {
  const env = await fixture();
  try {
    const client = await env.connect();
    const partBytes = 8 * 1024 * 1024;
    const bytes = Buffer.alloc(partBytes + 17, 0x61);
    bytes.write('%PDF-1.7\n', 12);
    bytes.write('last segment', partBytes);
    const { data: source } = await call(client, 'source_import', {
      operationId: operation('preview_pdf'), title: 'Legacy PDF', name: 'legacy.pdf',
      mimeType: 'application/octet-stream', base64: bytes.toString('base64'),
    });
    for (const part of [0, 1]) {
      const uri = `${source.resourceUri}?part=${part}`;
      const { contents } = await client.readResource({ uri });
      assert.equal(contents.length, 1);
      assert.equal(contents[0].uri, uri);
      assert.equal(contents[0].mimeType, 'application/octet-stream');
      assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), bytes.subarray(part * partBytes, (part + 1) * partBytes));
    }
    await assert.rejects(client.readResource({ uri: `${source.resourceUri}?part=2` }));
    await assert.rejects(client.readResource({ uri: `${source.resourceUri}?part=0&path=private.pdf` }));
    const { data: text } = await call(client, 'source_import', {
      operationId: operation('preview_text'), title: 'Archived text', name: 'text.txt',
      mimeType: 'text/plain; charset=utf-8', text: '原文',
    });
    const textUri = `${text.resourceUri}?part=0`;
    const { contents } = await client.readResource({ uri: textUri });
    assert.deepEqual(contents, [{ uri: textUri, mimeType: 'text/plain', blob: Buffer.from('原文').toString('base64') }]);
  } finally {
    await env.close();
  }
});

test('knowledge MCP: complete articles stay readable when large citation attachments require actual wire-budget pagination', async () => {
  const env = await fixture();
  try {
    const client = await env.connect(), citationIds = [], sources = new Map();
    for (let index = 0; index < 32; index++) {
      const source = (await call(client, 'source_import', { operationId: operation('citation_original'), title: '题'.repeat(160), name: '件'.repeat(251) + '.txt', mimeType: 'text/plain', url: 'https://example.test/' + String(index).padStart(2, '0') + 'a'.repeat(2020), text: `Original ${index}` })).data;
      sources.set(source.id, source);
      await call(client, 'source_extract', { operationId: operation('citation_extract'), sourceVersionId: source.id, action: 'attach', extraction: { status: 'complete', method: 'synthetic-host', methodVersion: '1', warnings: [], blocks: [{ id: `b${index}` + '"'.repeat(97), text: '"'.repeat(12000), locator: { kind: 'json', pointer: '/' + '"'.repeat(1023) } }] } });
      citationIds.push((await call(client, 'knowledge_read', { kind: 'source', id: source.id })).data.anchors[0].id);
    }
    const pageId = randomUUID(), markdown = '"'.repeat(24 * 1024);
    const candidate = (await call(client, 'wiki_commit', { operationId: operation('citation_article'), baseRevision: 0, payload: { pages: [{ id: pageId, expectedRevision: 0, title: 'Synthetic cited article', markdown, citationIds, tags: [] }] } })).data;
    await call(client, 'wiki_apply', { operationId: operation('citation_apply'), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    const first = await call(client, 'knowledge_read', { kind: 'page', id: pageId, revision: 1 });
    assert.equal(first.data.hasMore, true); assert.ok(first.data.anchors.length < 20);
    const visual = await call(client, 'knowledge_view', { target: { kind: 'page', id: pageId, revision: 1 } });
    assert.deepEqual(visual.data, first.data); assert.deepEqual(visual.initialTarget, { kind: 'page', id: pageId, revision: 1 });
    const actual = [];
    let offset = 0;
    while (true) {
      const result = offset === 0 ? first : await call(client, 'knowledge_read', { kind: 'page', id: pageId, revision: 1, offset });
      const detail = result.data;
      assert.equal(detail.offset, offset); assert.equal(detail.page.markdown, markdown); assert.deepEqual(detail.page.citationIds, citationIds); assert.ok(detail.anchors.length);
      assert.deepEqual(new Set(detail.sources.map(source => source.id)), new Set(detail.anchors.map(anchor => anchor.sourceVersionId)));
      for (const source of detail.sources) assert.deepEqual(source, sources.get(source.id));
      actual.push(...detail.anchors.map(anchor => anchor.id)); offset += detail.anchors.length;
      if (!detail.hasMore) break;
      assert.ok(offset < citationIds.length);
    }
    assert.deepEqual(actual, citationIds);
    const ended = (await call(client, 'knowledge_read', { kind: 'page', id: pageId, revision: 1, offset: citationIds.length })).data;
    assert.equal(ended.hasMore, false); assert.deepEqual(ended.anchors, []); assert.deepEqual(ended.sources, []);
    assert.equal((await call(client, 'open_knowledge')).data.totals.pages, 1);
  } finally { await env.close(); }
});
