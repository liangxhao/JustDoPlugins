import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { exportMesh } from 'sculta-3d';

const built = await build({
  entryPoints: ['plugins/extensions/sculta/gltf-file-validation.ts'],
  bundle: true,
  write: false,
  format: 'esm',
});
const { validateGlbPreview } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`
);

const scultaFile = Buffer.from(await exportMesh([
  'units("mm")',
  'base = box(4, 2, 1) | mat("paint", color=(0.2,0.4,0.8))',
  'peg = cyl(0.5, 4) | move(8, 0, 0)',
  '_pin = cyl(0.25, 1)',
  'inst(_pin, at=[(0,0,2),(2,0,2)], name="pin")',
].join('\n'), 'glb', { scene: true, strict: true }));
const glbJsonEnd = 20 + scultaFile.readUInt32LE(12);
const scultaJson = JSON.parse(scultaFile.subarray(20, glbJsonEnd).toString('utf8'));
const scultaBin = scultaFile.subarray(glbJsonEnd + 8);

function glb(json, bin) {
  const metadata = Buffer.from(JSON.stringify(json));
  const jsonLength = (metadata.length + 3) & ~3;
  const bytes = Buffer.alloc(28 + jsonLength + bin.length);
  bytes.write('glTF');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.write('JSON', 16);
  bytes.fill(0x20, 20, 20 + jsonLength);
  metadata.copy(bytes, 20);
  bytes.writeUInt32LE(bin.length, 20 + jsonLength);
  bytes.write('BIN\0', 24 + jsonLength);
  bin.copy(bytes, 28 + jsonLength);
  return bytes;
}

function modified(update, bin = scultaBin) {
  const json = structuredClone(scultaJson);
  update(json);
  return glb(json, bin);
}

test('static GLB preview accepts a real Sculta scene with basic materials and repeated mesh instances', () => {
  assert.ok(scultaJson.nodes.length > scultaJson.meshes.length);
  assert.doesNotThrow(() => validateGlbPreview(scultaFile));
});

test('static GLB preview rejects unsupported resources before rendering', () => {
  assert.throws(() => validateGlbPreview(modified(json => { json.buffers[0].uri = 'external.bin'; })), /URI|uri/);
  assert.throws(() => validateGlbPreview(modified(json => { json.materials[0].normalTexture = { index: 0 }; })), /Texture/);
  assert.throws(() => validateGlbPreview(modified(json => { json.extensionsUsed = ['EXT_mesh_gpu_instancing']; })), /extensionsUsed/);
  assert.throws(() => validateGlbPreview(modified(json => { json.accessors[0].sparse = { count: 1 }; })), /sparse/);
  assert.throws(() => validateGlbPreview(scultaFile.subarray(0, -4)), /header/);
});

test('static GLB preview rejects out-of-bounds buffer views, accessors, and triangle indices', () => {
  assert.throws(() => validateGlbPreview(modified(json => {
    json.bufferViews[0].byteLength = json.buffers[0].byteLength + 1;
  })), /out of range/);
  assert.throws(() => validateGlbPreview(modified(json => { json.accessors[0].count *= 100; })), /out of bounds/);
  const badIndices = Buffer.from(scultaBin);
  const primitive = scultaJson.meshes[0].primitives[0];
  const accessor = scultaJson.accessors[primitive.indices];
  badIndices.writeUInt16LE(65535, scultaJson.bufferViews[accessor.bufferView].byteOffset);
  assert.throws(() => validateGlbPreview(modified(() => {}, badIndices)), /triangle index/);
});

test('static GLB preview verifies declared position bounds against stored coordinates', () => {
  const position = scultaJson.meshes[0].primitives[0].attributes.POSITION;
  assert.doesNotThrow(() => validateGlbPreview(modified(json => {
    for (const key of ['min', 'max'])
      json.accessors[position][key] = json.accessors[position][key].map(value => Number(value.toPrecision(9)));
  })));
  assert.throws(() => validateGlbPreview(modified(json => {
    json.accessors[position].min = [0, 0, 0];
    json.accessors[position].max = [0, 0, 0];
  })), /POSITION bounds/);
  assert.throws(() => validateGlbPreview(modified(json => {
    delete json.accessors[position].max;
  })), /POSITION bounds/);
});

test('static GLB preview limits repeated nodes, hierarchy depth, and expanded geometry', () => {
  assert.throws(() => validateGlbPreview(modified(json => { json.nodes[0].children = [0]; })), /hierarchy/);
  assert.throws(() => validateGlbPreview(modified(json => { json.scenes[0].nodes.push(0); })), /hierarchy/);
  const count = 1200;
  const bin = Buffer.alloc(count * 12);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, count, componentType: 5126, type: 'VEC3', min: [0, 0, 0], max: [0, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: Array.from({ length: 300 }, () => ({ mesh: 0 })),
    scenes: [{ nodes: Array.from({ length: 300 }, (_, i) => i) }],
  };
  assert.throws(() => validateGlbPreview(glb(json, bin)), /instances exceed/);
  json.nodes = Array.from({ length: 30 }, (_, i) => i < 29 ? { children: [i + 1] } : { mesh: 0 });
  json.scenes = [{ nodes: [0] }];
  assert.throws(() => validateGlbPreview(glb(json, bin)), /hierarchy/);
});
