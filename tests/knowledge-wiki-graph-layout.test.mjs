import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const compiled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/ui/graph-layout.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { fitGraphCamera, layoutGraphNodes } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const item = (id, kind = 'page') => ({ id, kind });

test('graph layout: sparse real nodes stay compact and camera uses a capped uniform scale', () => {
  const nodes = [item('one', 'source'), item('two', 'source')];
  const points = layoutGraphNodes(nodes, [], new Map());
  assert.deepEqual([...points.keys()].sort(), ['one', 'two']);
  assert.ok(Math.hypot(points.get('one').x - points.get('two').x, points.get('one').y - points.get('two').y) < 250);
  const camera = fitGraphCamera(points.values(), 1400, 1000);
  assert.ok(camera.scale <= 1.35);
  const single = layoutGraphNodes([item('single')], [], new Map());
  const center = fitGraphCamera(single.values(), 600, 440);
  const point = single.get('single');
  assert.equal(point.x * center.scale + center.x, 300);
  assert.equal(point.y * center.scale + center.y, (440 - 15) / 2);
});

test('graph layout: connected and disconnected components remain finite and bounded without fabricated nodes', () => {
  const nodes = Array.from({ length: 80 }, (_, index) => item(String(index), index % 4 ? 'page' : 'source'));
  const links = nodes.slice(1, 26).map(node => ({ source: '0', target: node.id }));
  for (let index = 27; index < 48; index++) links.push({ source: String(index), target: String(index + 1) });
  const points = layoutGraphNodes(nodes, links, new Map());
  assert.equal(points.size, nodes.length);
  for (const node of nodes) {
    const point = points.get(node.id);
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
    assert.ok(Math.abs(point.x) < 3000 && Math.abs(point.y) < 3000);
  }
  const camera = fitGraphCamera(points.values(), 320, 500);
  for (const point of points.values()) {
    assert.ok(point.x * camera.scale + camera.x >= 20 && point.x * camera.scale + camera.x <= 300);
    assert.ok(point.y * camera.scale + camera.y >= 20 && point.y * camera.scale + camera.y <= 480);
  }
});

test('graph layout: growing a graph preserves exact cached positions and does not mutate the cache', () => {
  const original = layoutGraphNodes([item('a'), item('b')], [{ source: 'a', target: 'b' }], new Map());
  const before = structuredClone(original);
  const nodes = [item('a'), item('b'), item('c', 'source')];
  const extended = layoutGraphNodes(nodes, [{ source: 'a', target: 'b' }, { source: 'a', target: 'c' }], original);
  assert.deepEqual(original, before);
  assert.deepEqual(extended.get('a'), original.get('a'));
  assert.deepEqual(extended.get('b'), original.get('b'));
  assert.ok(Math.hypot(extended.get('c').x - extended.get('a').x, extended.get('c').y - extended.get('a').y) < 250);
  assert.deepEqual(layoutGraphNodes(nodes, [], extended), extended);
});
