import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Worker } from 'node:worker_threads';

import { build } from 'esbuild';
import { renderPng } from 'sculta-3d';

import { buildHistoryWorker } from '../plugins/extensions/sculta/history-worker-build.mjs';

const worker = await buildHistoryWorker();
const portAdapter = `
const { parentPort } = require('node:worker_threads');
globalThis.self = {
  addEventListener(_type, listener) { parentPort.once('message', data => listener({ data })); },
  postMessage(message, transfer) { parentPort.postMessage(message, transfer); },
  close() { parentPort.close(); },
};
`;

async function preview(code, format = 'glb') {
  const job = new Worker(portAdapter + worker, { eval: true });
  try {
    return await new Promise((resolve, reject) => {
      job.once('message', resolve);
      job.once('error', reject);
      job.once('exit', code => reject(new Error(`The history worker exited without a result (${code}).`)));
      job.postMessage({ code, format });
    });
  } finally {
    await job.terminate();
  }
}

function modelWidth(result) {
  assert.equal(result.type, 'result', result.message);
  assert.equal(result.format, 'glb');
  const bytes = Buffer.from(result.bytes);
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  const jsonBytes = bytes.readUInt32LE(12);
  const manifest = JSON.parse(bytes.toString('utf8', 20, 20 + jsonBytes));
  const position = manifest.meshes[0].primitives[0].attributes.POSITION;
  const { min, max } = manifest.accessors[position];
  return max[0] - min[0];
}

test('history worker renders an old script with the CLI default unit and preserves explicit script units', { timeout: 15000 }, async () => {
  assert.ok(Math.abs(modelWidth(await preview('shape = box(4, 3, 2)')) - 0.004) < 0.000001);
  assert.ok(Math.abs(modelWidth(await preview('units("in")\nshape = box(4, 3, 2)')) - 0.1016) < 0.000001);
  const png = await preview('shape = box(4, 3, 2)', 'png');
  assert.equal(png.type, 'result', png.message);
  assert.equal(png.format, 'png');
  const iso = await renderPng('shape = box(4, 3, 2)', 512, { scene: true, strict: true, unit: 'mm', view: 'iso' });
  assert.ok(Buffer.from(png.bytes).equals(iso), 'History fallback renders one isometric view');
});

test('history worker renders a long script with a GLB larger than 3 MiB', { timeout: 15000 }, async () => {
  const code = [
    '# ' + 'comment '.repeat(4096),
    ...Array.from({ length: 40 }, (_, index) =>
      `body${index} = sphere(10, segs=128, rings=32, at=(${index * 30},0,0)) | pivot("base")`),
  ].join('\n');
  assert.ok(Buffer.byteLength(code) > 24 * 1024);
  const result = await preview(code);
  assert.equal(result.type, 'result', result.message);
  assert.equal(result.format, 'glb');
  assert.ok(result.bytes.byteLength > 3 * 1024 * 1024);
  assert.equal(Buffer.from(result.bytes).toString('ascii', 0, 4), 'glTF');
});

test('history worker rejects invalid, empty and approximate scenes without producing preview bytes', { timeout: 15000 }, async () => {
  const empty = await preview('value = 2');
  assert.equal(empty.type, 'error');
  assert.equal(empty.kind, 'evaluation');
  assert.match(empty.message, /did not create/);
  assert.equal(empty.bytes, undefined);

  const invalid = await preview('shape = unknown_primitive()');
  assert.equal(invalid.type, 'error');
  assert.equal(invalid.kind, 'evaluation');
  assert.equal(invalid.bytes, undefined);

  const shifted = 'p = box(2, 2, 2) | add(box(1, 1, 1) | rot(0, 0, 0.0000001), at=(1.499999, 1, 1.5))';
  const approximate = await preview(shifted);
  assert.equal(approximate.type, 'error');
  assert.equal(approximate.kind, 'evaluation');
  assert.match(approximate.message, /SCULTA_BOOLEAN_APPROXIMATE/);
  assert.equal(approximate.bytes, undefined);
});

const browserClient = (await build({
  entryPoints: ['plugins/extensions/sculta/history-preview.ts'], bundle: true, write: false,
  format: 'iife', globalName: 'historyClient', define: { SCULTA_HISTORY_WORKER_SOURCE: '"test worker"' },
})).outputFiles[0].text;

test('history client terminates cancelled and failed jobs and revokes the worker URLs', async () => {
  let listeners;
  let starts = 0;
  let terminations = 0;
  let revocations = 0;
  const context = {
    TextEncoder, Blob,
    URL: {
      createObjectURL: () => 'blob:test',
      revokeObjectURL(url) { assert.equal(url, 'blob:test'); revocations++; },
    },
    Worker: class {
      constructor() { listeners = new Map(); starts++; }
      addEventListener(name, callback) { listeners.set(name, callback); }
      postMessage() {}
      terminate() { terminations++; }
    },
  };
  runInNewContext(browserClient, context);
  const { renderHistoryArtifact } = context.historyClient;

  const closed = new AbortController();
  closed.abort(new Error('Already closed'));
  await assert.rejects(renderHistoryArtifact('shape = box(2,2,2)', 'glb', closed.signal), /Already closed/);
  assert.equal(starts, 0);

  const controller = new AbortController();
  const pending = renderHistoryArtifact('shape = box(2,2,2)', 'glb', controller.signal);
  controller.abort(new Error('Closed during rendering'));
  await assert.rejects(pending, /Closed during rendering/);

  const failed = renderHistoryArtifact('shape = box(2,2,2)', 'png', new AbortController().signal);
  listeners.get('messageerror')();
  await assert.rejects(failed, { name: 'HistoryPreviewError', kind: 'runtime' });
  assert.equal(starts, 2);
  assert.equal(terminations, 2);
  assert.equal(revocations, 2);
});
