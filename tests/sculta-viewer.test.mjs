import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { PerspectiveCamera, Vector3 } from 'three';

const built = await build({
  stdin: { contents: "export { fitPerspectiveDistance, loadStlFrame, previewBufferSize } from './plugins/extensions/sculta/viewer.ts';", resolveDir: '.' },
  bundle: true,
  write: false,
  format: 'esm',
});
const { fitPerspectiveDistance, loadStlFrame, previewBufferSize } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`
);

test('Sculta fits long and shallow models in wide, narrow and top views', () => {
  const examples = [
    { size: [12, 0.2, 3], direction: [1, 1, 1], aspect: 1.7 },
    { size: [8, 12, 0.4], direction: [0, 0, 1], aspect: 0.45 },
    { size: [0.4, 4, 10], direction: [0, 1, 0], aspect: 2.5 },
  ];
  for (const { size, direction, aspect } of examples) {
    const center = new Vector3(30, -15, 12);
    const halfSize = new Vector3(...size);
    const view = new Vector3(...direction).normalize();
    const camera = new PerspectiveCamera(45, aspect, 0.001, 1000);
    camera.position.copy(center).addScaledVector(view, fitPerspectiveDistance(halfSize, view, aspect));
    camera.lookAt(center);
    camera.updateMatrixWorld();
    let occupied = 0;
    for (const x of [-halfSize.x, halfSize.x]) {
      for (const y of [-halfSize.y, halfSize.y]) {
        for (const z of [-halfSize.z, halfSize.z]) {
          const corner = new Vector3(x, y, z).add(center).project(camera);
          assert.ok(corner.z > -1 && corner.z < 1, 'The bounds are within the camera clipping range');
          occupied = Math.max(occupied, Math.abs(corner.x), Math.abs(corner.y));
        }
      }
    }
    assert.ok(occupied > 0.79 && occupied < 0.83, `The model fills the usable view with a margin (${occupied})`);
  }
});

test('Sculta bounds the physical drawing buffer while preserving density on small viewports', () => {
  assert.deepEqual(previewBufferSize(375, 675, 3), { width: 750, height: 1350 });
  for (const [width, height] of [[2048, 2048], [3840, 2160], [320, 3500]]) {
    const buffer = previewBufferSize(width, height, 2);
    assert.ok(buffer.width <= 2048 && buffer.height <= 2048);
    assert.ok(buffer.width * buffer.height <= 2 * 1024 * 1024);
    assert.ok(Math.abs(buffer.width / width - buffer.height / height) <= 1 / Math.min(width, height));
  }
});

test('Sculta loads whole binary STL buffers and views limited to the STL payload', () => {
  const source = new Uint8Array(134);
  const header = new DataView(source.buffer);
  header.setUint32(80, 1, true);
  const facet = [0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 4, 0];
  facet.forEach((value, index) => header.setFloat32(84 + index * 4, value, true));
  const padded = new Uint8Array(147);
  padded.set(source, 7);
  for (const bytes of [source, padded.subarray(7, 141)]) {
    const frame = loadStlFrame(bytes);
    assert.equal(frame.bounds.radius, 2.5);
    let geometryDisposals = 0;
    frame.content.children[0].geometry.addEventListener('dispose', () => { geometryDisposals++; });
    frame.dispose();
    frame.dispose();
    assert.equal(geometryDisposals, 1);
  }
});

test('Sculta loads a valid STL larger than 3 MiB', () => {
  const facet = Buffer.alloc(50);
  [0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 4, 0].forEach((value, index) => facet.writeFloatLE(value, index * 4));
  const faces = 63_000;
  const bytes = Buffer.alloc(84 + faces * facet.length);
  bytes.writeUInt32LE(faces, 80);
  bytes.fill(facet, 84);
  assert.ok(bytes.length > 3 * 1024 * 1024);
  const frame = loadStlFrame(bytes);
  try {
    assert.equal(frame.content.children[0].geometry.getAttribute('position').count, faces * 3);
    assert.equal(frame.bounds.radius, 2.5);
  } finally {
    frame.dispose();
  }
});
