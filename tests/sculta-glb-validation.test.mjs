import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { exportMesh } from 'sculta-3d';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const built = await build({
  stdin: { contents: `
    export { validateGlbPreview } from './plugins/extensions/sculta/gltf-file-validation';
    export { loadModelFrame } from './plugins/extensions/sculta/viewer';
  `, resolveDir: '.' },
  bundle: true,
  write: false,
  format: 'esm',
});
const { loadModelFrame, validateGlbPreview } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`
);

const scultaFile = Buffer.from(await exportMesh([
  'units("mm")',
  'base = box(4, 2, 1) | mat("paint", color=(0.2,0.4,0.8))',
  'peg = cyl(0.5, 4) | move(8, 0, 0)',
  '_pin = cyl(0.25, 1)',
  'inst(_pin, at=[(0,0,2),(2,0,2)], name="pin")',
  'glass = cyl(2, 4, segs=24) | move(0,0,6) | mat("glass", transmission=0.8, ior=1.46)',
  'lamp = sphere(0.75) | move(0,0,6) | mat("lamp", emissive=(1,0.8,0.1), emissive_strength=3)',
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

function loadGlb(bytes) {
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
}

test('GLB preview accepts a real Sculta lamp with scalar glass, emission and repeated mesh instances', () => {
  assert.ok(scultaJson.nodes.length > scultaJson.meshes.length);
  assert.deepEqual(scultaJson.extensionsUsed, [
    'KHR_materials_emissive_strength', 'KHR_materials_ior', 'KHR_materials_transmission',
  ]);
  assert.doesNotThrow(() => validateGlbPreview(scultaFile));
  assert.doesNotThrow(() => validateGlbPreview(modified(json => { json.extensionsRequired = json.extensionsUsed; })));
});

test('static GLB preview rejects unsupported resources before rendering', () => {
  assert.throws(() => validateGlbPreview(modified(json => { json.buffers[0].uri = 'external.bin'; })), /URI|uri/);
  assert.throws(() => validateGlbPreview(modified(json => { json.materials[0].normalTexture = { index: 0 }; })), /Texture/);
  assert.throws(() => validateGlbPreview(modified(json => { json.extensionsUsed = ['EXT_mesh_gpu_instancing']; })), /extensionsUsed/);
  assert.throws(() => validateGlbPreview(modified(json => { json.accessors[0].sparse = { count: 1 }; })), /sparse/);
  assert.throws(() => validateGlbPreview(scultaFile.subarray(0, -4)), /header/);
});

test('GLB preview rejects material extensions that request textures or use invalid scalar fields', () => {
  const transmission = 'KHR_materials_transmission';
  const options = json => json.materials.find(material => material.extensions?.[transmission]).extensions[transmission];
  assert.throws(() => validateGlbPreview(modified(json => {
    options(json).transmissionTexture = { index: 0 };
  })), /transmissionTexture/);
  assert.throws(() => validateGlbPreview(modified(json => {
    options(json).transmissionFactor = 2;
  })), /invalid numeric value/);
  assert.throws(() => validateGlbPreview(modified(json => {
    json.extensionsUsed = json.extensionsUsed.filter(extension => extension !== transmission);
  })), /Undeclared GLB material extension/);
  assert.throws(() => validateGlbPreview(modified(json => {
    json.extensionsUsed = json.extensionsUsed.filter(extension => extension !== transmission);
    json.extensionsRequired = [transmission];
  })), /Required GLB extensions/);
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

test('static GLB preview accepts two-byte index alignment and rejects misaligned component reads', async () => {
  const primitive = scultaJson.meshes[0].primitives[0];
  const index = scultaJson.accessors[primitive.indices];
  const indexView = scultaJson.bufferViews[index.bufferView];
  assert.equal(index.componentType, 5123);
  const offset = scultaBin.length + 2;
  const length = offset + indexView.byteLength;
  const bin = Buffer.alloc((length + 3) & ~3);
  scultaBin.copy(bin);
  scultaBin.copy(bin, offset, indexView.byteOffset, indexView.byteOffset + indexView.byteLength);
  const relocated = modified(json => {
    json.bufferViews[index.bufferView].byteOffset = offset;
    json.buffers[0].byteLength = length;
  }, bin);
  assert.doesNotThrow(() => validateGlbPreview(relocated));
  const { scene } = await loadGlb(relocated);
  assert.ok(scene.children.length > 0);

  assert.throws(() => validateGlbPreview(modified(json => {
    json.bufferViews[index.bufferView].byteOffset++;
  })), /Misaligned|misaligned/);
  const position = scultaJson.accessors[primitive.attributes.POSITION];
  assert.throws(() => validateGlbPreview(modified(json => {
    json.bufferViews[position.bufferView].byteOffset += 2;
  })), /Misaligned|misaligned/);
});

test('static GLB preview reuses an embedded byte range referenced by separate views', async () => {
  const bin = Buffer.alloc(36);
  bin.writeFloatLE(1, 12);
  bin.writeFloatLE(1, 28);
  const view = { buffer: 0, byteLength: bin.length };
  const accessor = { count: 3, componentType: 5126, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] };
  const frame = await loadModelFrame(glb({
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [view, view],
    accessors: [0, 1].map(bufferView => ({ ...accessor, bufferView })),
    meshes: [0, 1].map(POSITION => ({ primitives: [{ attributes: { POSITION } }] })),
    nodes: [{ mesh: 0 }, { mesh: 1, translation: [2, 0, 0] }],
    scenes: [{ nodes: [0, 1] }],
  }, bin));
  try {
    const [first, second] = frame.content.children;
    assert.equal(first.geometry.getAttribute('position').array.buffer, second.geometry.getAttribute('position').array.buffer);
  } finally {
    frame.dispose();
  }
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

test('static GLB preview rejects cycles and repeated node placements', () => {
  assert.throws(() => validateGlbPreview(modified(json => { json.nodes[0].children = [0]; })), /hierarchy/);
  assert.throws(() => validateGlbPreview(modified(json => { json.scenes[0].nodes.push(0); })), /hierarchy/);
  assert.throws(() => validateGlbPreview(modified(json => {
    const first = json.nodes.length;
    json.nodes.push({ children: [first + 1] }, { children: [first] });
  })), /acyclic hierarchy/);
});

test('static GLB preview accepts large geometry, many instances and deep trees', () => {
  const count = 300_000;
  const bin = Buffer.alloc(count * 12);
  bin.writeFloatLE(1, 0);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, count, componentType: 5126, type: 'VEC3', min: [0, 0, 0], max: [1, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: Array.from({ length: 520 }, () => ({ mesh: 0 })),
    scenes: [{ nodes: Array.from({ length: 520 }, (_, i) => i) }],
  };
  const bytes = glb(json, bin);
  assert.ok(bytes.length > 3 * 1024 * 1024);
  assert.doesNotThrow(() => validateGlbPreview(bytes));
  json.nodes = Array.from({ length: 30 }, (_, i) => i < 29 ? { children: [i + 1] } : { mesh: 0 });
  json.scenes = [{ nodes: [0] }];
  assert.doesNotThrow(() => validateGlbPreview(glb(json, bin)));
});

test('static GLB preview accepts shared roots across scenes and keeps the designated default scene', async () => {
  const variants = modified(json => {
    const sharedRoot = json.scenes[0].nodes[0];
    const variantRoot = json.nodes.length;
    json.nodes.push({ mesh: 0, translation: [0.5, 0, 0] });
    json.scenes.push({ name: 'Alternate', nodes: [sharedRoot, variantRoot] });
    json.scene = 1;
  });
  assert.doesNotThrow(() => validateGlbPreview(variants));
  const { scene, scenes } = await loadGlb(variants);
  assert.equal(scene, scenes[1]);
  assert.equal(scene.name, 'Alternate');
  assert.equal(scene.children.length, 2);
  assert.notEqual(scene.children[0], scenes[0].children[0]);
  assert.equal(scene.children[1].position.x, 0.5);
  const frame = await loadModelFrame(variants);
  try {
    assert.equal(frame.content.name, 'Alternate');
    assert.equal(frame.content.children.length, 2);
    assert.equal(frame.content.children[1].position.x, 0.5);
  } finally {
    frame.dispose();
  }
});

test('static GLB preview accepts roots shared across many scenes and requires reachable nodes', () => {
  assert.doesNotThrow(() => validateGlbPreview(modified(json => {
    json.nodes = Array.from({ length: 65 }, (_, index) => index === 0 ? { mesh: 0 } : {});
    json.scenes = Array.from({ length: 9 }, () => ({ nodes: Array.from({ length: 65 }, (_, i) => i) }));
  })));
  assert.throws(() => validateGlbPreview(modified(json => { json.nodes.push({ mesh: 0 }); })), /reachable/);
});

test('static GLB preview enforces one parent across scenes and only accepts roots at scene level', () => {
  assert.throws(() => validateGlbPreview(modified(json => {
    const alternateRoot = json.nodes.length;
    json.nodes.push({ children: [json.scenes[0].nodes[0]] });
    json.scenes.push({ nodes: [alternateRoot] });
  })), /child node as a root/);
  assert.throws(() => validateGlbPreview(modified(json => {
    const [first, second] = json.scenes[0].nodes.splice(0, 2);
    const child = json.nodes.length;
    json.nodes.push({ mesh: 0 });
    json.nodes[first].children = [child];
    json.nodes[second].children = [child];
    json.scenes.push({ nodes: [first] }, { nodes: [second] });
  })), /repeats a child node/);
});
