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

test('Knowledge Wiki body links and health use current pages and shared Agent tools', async () => {
  const installed = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR;
  if (!installed) await assertFreshAppBuild('knowledge-wiki');
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-body-links-'));
  const packageDirectory = join(directory, 'package');
  const client = new Client({ name: 'knowledge-wiki-body-links-test', version: '1' });
  try {
    await cp(installed ? resolve(installed, 'dist') : resolve('plugins/extensions/knowledge-wiki/dist'), packageDirectory, { recursive: true });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(packageDirectory, 'server.cjs')],
      env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'data') },
      stderr: 'pipe',
    }));
    const call = (name, args) => knowledgeCall(client, name, args);
    const listing = await client.listTools();
    const graph = listing.tools.find(tool => tool.name === 'knowledge_graph');
    assert.equal(graph.annotations.readOnlyHint, true);
    assert.ok(graph.inputSchema.anyOf.some(schema => schema.properties.mode?.const === 'body_links'));

    const from = randomUUID(), second = randomUUID(), duplicateA = randomUUID(), duplicateB = randomUUID();
    const target = 'BDC32A84-C1CE-44F7-8CF4-561D28D3A63F';
    const markdown = [
      '[[TARGET Name|Primary]] [[TARGET Name|Second label]]',
      `[Stable](knowledge://pages/${target}) [Wrong case](knowledge://pages/${target.toLowerCase()})`,
      '[[Duplicate]] [[DUPLICATE|Same target]] [[Absent]] [[ABSENT]]',
      '`[[Inline code]]` \\[[Escaped]] ![[Embed]]',
      '```md\n[[Fence]]\n```',
    ].join('\n\n');
    const stage = async (pages, relations = []) => {
      const { library } = await call('knowledge_read', { kind: 'library' });
      const { data } = await call('wiki_commit', { operationId: randomUUID(), baseRevision: library.revision, payload: { pages, relations } });
      return data;
    };
    const apply = candidate => call('wiki_apply', {
      operationId: randomUUID(), candidateId: candidate.id, baseRevision: candidate.baseRevision, contentHash: candidate.contentHash,
    });
    const page = (id, title, markdown = 'Synthetic article.') => ({ id, title, expectedRevision: 0, markdown });
    await apply(await stage([
      { ...page(from, 'Origin', markdown), tags: ['Retention'], category: 'concept' },
      page(second, 'Other origin', '[[Target\nName]]'),
      page(target, 'Target Name', `[Self](knowledge://pages/${target})`),
      page(duplicateA, 'Duplicate'),
      page(duplicateB, 'dUPLICATE'),
    ], [{ from, to: duplicateA, kind: 'supports', anchorIds: [] }]));

    const readLinks = (pageId, args = {}) => call('knowledge_graph', { mode: 'body_links', pageId, ...args });
    const outgoing = await readLinks(from, { direction: 'out', limit: 2 });
    assert.equal(outgoing.type, 'body_links');
    assert.equal(outgoing.data.page.id, from);
    assert.equal(outgoing.data.libraryRevision, outgoing.library.revision);
    assert.equal(outgoing.data.hasMore, true);
    assert.deepEqual(outgoing.data.items.map(item => [item.target.kind, item.target.value, item.status, item.label, item.occurrences, item.to?.id]), [
      ['title', 'TARGET Name', 'resolved', 'Primary', 2, target],
      ['id', target, 'resolved', 'Stable', 1, target],
    ]);
    const remaining = (await readLinks(from, { offset: 2, direction: 'out' })).data;
    assert.equal(remaining.hasMore, false);
    assert.equal(remaining.libraryRevision, outgoing.data.libraryRevision);
    assert.deepEqual(remaining.items.map(item => [item.target.value, item.status, item.to]), [
      [target.toLowerCase(), 'missing', undefined], ['Duplicate', 'ambiguous', undefined], ['Absent', 'missing', undefined],
    ]);
    assert.ok([...outgoing.data.items, ...remaining.items].every(item => item.from.id === from && item.direction === 'out'));
    assert.deepEqual((await readLinks(from, { offset: 9, direction: 'out' })).data.items, []);

    const incoming = (await readLinks(target, { direction: 'in' })).data.items;
    assert.equal(incoming.length, 3);
    assert.ok(incoming.every(item => item.direction === 'in' && item.status === 'resolved' && item.to.id === target));
    assert.deepEqual(incoming.filter(item => item.from.id === second).map(item => item.target.value), ['Target Name']);
    assert.deepEqual(incoming.filter(item => item.from.id === from).map(item => item.label), ['Primary', 'Stable']);
    const both = (await readLinks(target)).data;
    assert.deepEqual(both.items.map(item => item.direction), ['out', 'in', 'in', 'in']);
    assert.equal(both.items[0].from.id, target);
    assert.equal(both.items[0].to.id, target);

    const graphLinks = (await call('knowledge_graph', { mode: 'links', pageId: from })).data.items;
    assert.deepEqual(graphLinks.map(item => [item.kind, item.to.id]), [['supports', duplicateA]]);
    const check = () => call('knowledge_health', { checks: ['broken_links'] });
    const health = await check();
    assert.equal(health.data.totals.broken_links, 1);
    assert.equal(health.data.totals.isolated, 3);
    assert.deepEqual(health.data.findings.map(item => [item.kind, item.pageRefs[0].id, item.brokenLinks]), [['broken_links', from, { missing: 2, ambiguous: 1 }]]);
    assert.equal((await call('knowledge_list', { kind: 'page', exactTitle: 'Duplicate' })).data.total, 2);
    for (const input of [{ mode: 'body_links' }, { mode: 'body_links', pageId: from, centerId: target }]) {
      const invalid = await client.callTool({ name: 'knowledge_graph', arguments: input });
      assert.equal(invalid.structuredContent.error.code, 'INVALID_INPUT');
    }

    await call('knowledge_rename', { kind: 'page', id: target, expectedRevision: 1, name: 'Renamed Target', operationId: randomUUID() });
    const changed = (await readLinks(from, { direction: 'out' })).data;
    assert.equal(changed.libraryRevision, outgoing.data.libraryRevision + 1);
    assert.deepEqual(changed.items.slice(0, 2).map(item => [item.status, item.to?.title]), [['missing', undefined], ['resolved', 'Renamed Target']]);
    assert.equal((await check()).data.totals.broken_links, 2);

    const { data: before } = await call('knowledge_read', { kind: 'page', id: from });
    const repaired = before.page.markdown.replace('[[TARGET Name|Primary]]', `[Primary](knowledge://pages/${target})`);
    const { id, title, revision, tags, category, citationIds } = before.page;
    const candidate = await stage([{ id, title, expectedRevision: revision, markdown: repaired, tags, category, citationIds }]);
    assert.equal((await readLinks(from)).data.items[0].status, 'missing');
    await apply(candidate);
    const { data: after } = await call('knowledge_read', { kind: 'page', id: from });
    assert.equal(after.page.markdown, repaired);
    assert.deepEqual(after.page.tags, tags);
    assert.equal(after.page.category, category);
    assert.equal((await readLinks(from)).data.items[0].occurrences, 2);

    const deletion = { kind: 'page', id: target, libraryId: health.library.id };
    const { data: impact } = await call('knowledge_delete', { action: 'preview', ...deletion });
    await call('knowledge_delete', { action: 'delete', ...deletion, expectedChangeSequence: impact.changeSequence, impactHash: impact.impactHash, operationId: randomUUID() });
    assert.equal((await readLinks(from)).data.items[0].status, 'missing');
    const missing = await client.callTool({ name: 'knowledge_graph', arguments: { mode: 'body_links', pageId: target } });
    assert.equal(missing.structuredContent.error.code, 'NOT_FOUND');
    assert.equal((await call('knowledge_read', { kind: 'page', id: target, revision: 2 })).data.removed, true);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
