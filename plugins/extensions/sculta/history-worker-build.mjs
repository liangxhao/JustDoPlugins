// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const workerFile = fileURLToPath(new URL('./history-worker.mjs', import.meta.url));
const pinnedWasmHash = '480b64e43733e04c195a6591792a0e42acb9086bc082c122cec5c95818f7b7f9';
const virtualWasm = 'sculta-history-wasm';

function readSectionSize(bytes, offset) {
  let size = 0;
  for (let part = 0; part < 5; part++) {
    assert.ok(offset < bytes.length, 'Truncated WASM section length.');
    const value = bytes[offset++];
    size += (value & 0x7f) * 128 ** part;
    if (!(value & 0x80)) return { size, offset };
  }
  throw new Error('Invalid WASM section length.');
}

// The upstream binary has one defined memory with an initial 19 pages and no
// declared maximum. Add a 2048-page (128 MiB) ceiling only to the browser copy.
// Preserve the engine instructions, initial allocation, CLI binary and source.
export function limitHistoryWasmMemory(bytes) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), pinnedWasmHash, 'Sculta 0.4.7 WASM changed.');
  let position = 8;
  while (position < bytes.length) {
    const section = bytes[position];
    const { size, offset } = readSectionSize(bytes, position + 1);
    const end = offset + size;
    assert.ok(end <= bytes.length, 'WASM section exceeds the input.');
    if (section === 5) {
      assert.deepEqual(bytes.subarray(offset, end), Buffer.from([1, 0, 19]), 'Unexpected WASM memory limits.');
      const limits = Buffer.from([1, 1, 19, 0x80, 0x10]);
      return Buffer.concat([bytes.subarray(0, position), Buffer.from([section, limits.length]), limits, bytes.subarray(end)]);
    }
    position = end;
  }
  throw new Error('Missing WASM memory section.');
}

export async function buildHistoryWorker() {
  const bounded = limitHistoryWasmMemory(await readFile(require.resolve('sculta-3d/sculta.wasm')));
  const wasm = await WebAssembly.compile(bounded);
  assert.deepEqual(WebAssembly.Module.imports(wasm), [], 'The history engine must not require host imports.');
  const worker = await build({
    entryPoints: [workerFile], bundle: true, write: false, minify: true,
    platform: 'browser', format: 'iife', target: 'chrome132', logLevel: 'silent',
    banner: { js: '/*! Sculta history worker, GPL-3.0-or-later. Corresponding source is in sources/. */' },
    plugins: [{ name: virtualWasm, setup(builder) {
      builder.onResolve({ filter: /^sculta-history-wasm$/ }, () => ({ path: virtualWasm, namespace: virtualWasm }));
      builder.onLoad({ filter: /^sculta-history-wasm$/, namespace: virtualWasm }, () => ({ contents: bounded, loader: 'binary' }));
    } }],
  });
  const source = worker.outputFiles[0].text;
  assert.doesNotMatch(source, /\b(?:import|importScripts|fetch|WebSocket|XMLHttpRequest)\s*\(/, 'The history worker must be self-contained.');
  return source;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await writeFile(process.argv[2] ?? 'history-preview.js', await buildHistoryWorker());
