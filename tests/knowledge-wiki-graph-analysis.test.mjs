import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/ui/graph-analysis.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { analyzeGraph, graphNodeType } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const node = (id, fields = {}) => ({ id, kind: 'page', title: id, revision: 1, ...fields });
const edge = (from, to, kind = 'related') => ({ id: `${from}:${to}:${kind}`, from, to, kind, anchorIds: [] });
const graph = (ids, edges = [], truncated = false) => ({ nodes: ids.map(id => typeof id === 'string' ? node(id) : id), edges, truncated });
const result = value => ({ communities: [...value.communities], insights: value.insights });
const bridges = value => value.insights.filter(item => item.kind === 'bridge').flatMap(item => item.nodeIds);

test('knowledge graph analysis: types use explicit saved categories and never infer from labels or source names', () => {
  for (const category of ['overview', 'entity', 'concept', 'synthesis', 'other']) assert.equal(graphNodeType(node('page', { category })), category);
  assert.equal(graphNodeType(node('source', { kind: 'source', category: 'concept' })), 'source');
  assert.equal(graphNodeType(node('entity', { title: 'Concepts / overview.md' })), 'other');
  assert.equal(graphNodeType(node('unknown', { category: 'inferred-person' })), 'other');
  assert.equal(graphNodeType(node('unknown-kind', { kind: 'other', category: 'concept' })), 'other');
});

test('knowledge graph analysis: two dense groups and an isolated node have deterministic communities and exact articulation points', () => {
  const input = graph(['a', 'b', 'c', 'd', 'e', 'f', 'z'], [edge('a', 'b'), edge('b', 'c'), edge('c', 'a'), edge('d', 'e'), edge('e', 'f'), edge('f', 'd'), edge('c', 'd')]);
  const value = analyzeGraph(input);
  assert.equal(value.communities.get('a'), value.communities.get('b')); assert.equal(value.communities.get('b'), value.communities.get('c'));
  assert.equal(value.communities.get('d'), value.communities.get('e')); assert.equal(value.communities.get('e'), value.communities.get('f'));
  assert.notEqual(value.communities.get('a'), value.communities.get('d')); assert.notEqual(value.communities.get('z'), value.communities.get('d'));
  assert.deepEqual(bridges(value), ['c', 'd']);
  assert.deepEqual(value.insights.find(item => item.kind === 'isolated'), { kind: 'isolated', nodeIds: ['z'] });
  assert.equal(value.insights.some(item => item.kind === 'sparse'), false);
  for (let turn = 0; turn < 9; turn++) {
    const nodes = [...input.nodes.slice(turn % input.nodes.length), ...input.nodes.slice(0, turn % input.nodes.length)].reverse();
    const edges = [...input.edges.slice(turn % input.edges.length), ...input.edges.slice(0, turn % input.edges.length)].reverse().map(item => ({ ...item, from: item.to, to: item.from }));
    assert.deepEqual(result(analyzeGraph({ nodes, edges, truncated: turn % 2 === 0 })), result(value), 'Input order, edge direction and the display truncation flag never alter analysis of the same saved topology.');
  }
});

test('knowledge graph analysis: actual articulation points are separate from sparse local groups and degree heuristics', () => {
  const star = analyzeGraph(graph(['hub', 'one', 'two', 'three', 'four'], ['one', 'two', 'three', 'four'].map(id => edge('hub', id))));
  assert.deepEqual(bridges(star), ['hub']);
  assert.deepEqual(star.insights.filter(item => item.kind === 'sparse'), [{ kind: 'sparse', nodeIds: ['four', 'hub', 'one', 'three', 'two'], community: star.communities.get('hub') }]);
  const cycle = analyzeGraph(graph(['a', 'b', 'c', 'd'], [edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('d', 'a')]));
  assert.deepEqual(bridges(cycle), []);
  const disconnected = analyzeGraph(graph(['a', 'b', 'c', 'd', 'e', 'x', 'y'], [edge('a', 'b'), edge('b', 'c'), edge('d', 'e'), edge('x', 'y')]));
  assert.deepEqual(bridges(disconnected), ['b']);
  assert.equal(disconnected.insights.some(item => item.kind === 'isolated'), false, 'A pair joined by one real edge is not isolated.');
});

test('knowledge graph analysis: malformed endpoints, self-links, duplicate nodes and multiple saved edge kinds do not invent connectivity', () => {
  const simple = graph(['a', 'b', 'c', 'z'], [edge('a', 'b'), edge('b', 'c')]);
  const repeated = { nodes: [...simple.nodes, node('b')], edges: [...simple.edges, edge('b', 'a', 'supports'), edge('a', 'b', 'contradicts'), edge('b', 'b'), edge('z', 'z'), edge('a', 'missing'), edge(undefined, 'z')], truncated: false };
  assert.deepEqual(result(analyzeGraph(repeated)), result(analyzeGraph(simple)));
  assert.deepEqual(result(analyzeGraph(graph([]))), { communities: [], insights: [] });
  const isolated = analyzeGraph(graph(['b', 'a']));
  assert.deepEqual(isolated.insights, [{ kind: 'isolated', nodeIds: ['a', 'b'] }]);
  assert.equal(new Set(isolated.communities.values()).size, 2);
});

test('knowledge graph analysis: bounded dense inputs remain deterministic and analysis never changes the supplied graph', () => {
  const ids = Array.from({ length: 80 }, (_, index) => `node-${String(index).padStart(2, '0')}`), edges = [];
  for (let a = 0; a < ids.length && edges.length < 2000; a++) for (let b = a + 1; b < ids.length && edges.length < 2000; b++) edges.push(edge(ids[a], ids[b]));
  const input = graph(ids, edges, true), before = JSON.stringify(input);
  input.nodes.forEach(Object.freeze); input.edges.forEach(item => { Object.freeze(item.anchorIds); Object.freeze(item); });
  Object.freeze(input.nodes); Object.freeze(input.edges); Object.freeze(input);
  const value = analyzeGraph(input);
  assert.equal(value.communities.size, 80); assert.ok(value.insights.every(item => item.nodeIds.every(id => ids.includes(id))));
  assert.deepEqual(result(analyzeGraph(input)), result(value)); assert.equal(JSON.stringify(input), before);
  const bounded = analyzeGraph(graph([...ids, 'outside'], [...edges, edge('outside', 'node-00')]));
  assert.equal(bounded.communities.size, 80); assert.equal(bounded.communities.has('outside'), false);
});

test('knowledge graph analysis: repository graph projects saved article categories without changing sources or older page facts', async () => {
  const repositoryBundle = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
  const { KnowledgeRepository } = await import('data:text/javascript;base64,' + Buffer.from(repositoryBundle.outputFiles[0].text).toString('base64'));
  const directory = await mkdtemp(join(tmpdir(), 'wiki-graph-analysis-')), repo = new KnowledgeRepository(directory);
  try {
    const id = randomUUID(), original = repo.importSource({ operationId: randomUUID(), title: 'Entity concepts', name: 'concept.md', mimeType: 'text/markdown', text: 'A source is still a source.' });
    const candidate = repo.stage({ operationId: randomUUID(), baseRevision: 0, payload: { pages: [{ id, expectedRevision: 0, title: 'Overview label', markdown: 'Explicit category.', tags: [], citationIds: [], category: 'entity' }], relations: [] } });
    repo.apply({ operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    const saved = repo.graph({}), article = saved.nodes.find(item => item.id === id), source = saved.nodes.find(item => item.id === original.id);
    assert.equal(article.category, 'entity'); assert.equal(graphNodeType(article), 'entity');
    assert.equal(source.category, undefined); assert.equal(graphNodeType(source), 'source');
    repo.catalogUpdate({ kind: 'page', operationId: randomUUID(), id, expectedRevision: 1, category: 'synthesis' });
    assert.equal(repo.graph({}).nodes.find(item => item.id === id).category, 'synthesis');
    assert.equal(repo.read({ kind: 'page', id, revision: 1 }).page.category, 'entity');
  } finally {
    repo.close();
    if (dirname(directory) !== tmpdir() || !basename(directory).startsWith('wiki-graph-analysis-')) throw new Error('Unexpected test directory.');
    await rm(directory, { recursive: true, force: true });
  }
});
