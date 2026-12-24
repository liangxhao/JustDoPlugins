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

export async function buildHistoryWorker() {
  const bytes = await readFile(require.resolve('sculta-3d/sculta.wasm'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), pinnedWasmHash, 'Sculta 0.4.7 WASM changed.');
  const wasm = await WebAssembly.compile(bytes);
  assert.deepEqual(WebAssembly.Module.imports(wasm), [], 'The history engine must not require host imports.');
  const worker = await build({
    entryPoints: [workerFile], bundle: true, write: false, minify: true,
    platform: 'browser', format: 'iife', target: 'chrome132', logLevel: 'silent',
    banner: { js: '/*! Sculta history worker, GPL-3.0-or-later. Corresponding source is in sources/. */' },
    plugins: [{ name: virtualWasm, setup(builder) {
      builder.onResolve({ filter: /^sculta-history-wasm$/ }, () => ({ path: virtualWasm, namespace: virtualWasm }));
      builder.onLoad({ filter: /^sculta-history-wasm$/, namespace: virtualWasm }, () => ({ contents: bytes, loader: 'binary' }));
    } }],
  });
  const source = worker.outputFiles[0].text;
  assert.doesNotMatch(source, /\b(?:import|importScripts|fetch|WebSocket|XMLHttpRequest)\s*\(/, 'The history worker must be self-contained.');
  return source;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await writeFile(process.argv[2] ?? 'history-preview.js', await buildHistoryWorker());
