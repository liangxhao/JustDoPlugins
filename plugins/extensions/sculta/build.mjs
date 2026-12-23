import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildHistoryWorker } from './history-worker-build.mjs';

const require = createRequire(import.meta.url);
const source = {
  version: '0.4.7',
  commit: '72f85d57e766fcaab7cf7d23e638c77cd653566a',
  file: 'sculta-0.4.7.tar.gz',
  bytes: 6_725_633,
  sha256: '8b3203c224b78244b2f187aadd5a64976e1b52c4aa4d6d46992a47549f78a6d3',
  url: 'https://codeload.github.com/wrong-nebula/sculta/tar.gz/refs/tags/v0.4.7',
};

const historySources = {
  'history-worker.mjs': 'history-worker.mjs',
  'history-worker-build.mjs': 'history-worker-build.mjs',
  'history-worker-source.md': 'README.md',
};

export function browserPlugins() {
  return [{ name: 'sculta-offline-history-worker', setup(builder) {
    builder.onLoad({ filter: /[\\/]sculta[\\/]history-preview\.ts$/ }, async args => {
      const worker = await buildHistoryWorker();
      const contents = await readFile(args.path, 'utf8');
      const reference = 'declare const SCULTA_HISTORY_WORKER_SOURCE: string;';
      assert.equal(contents.split(reference).length, 2, 'Missing history worker source declaration.');
      return {
        contents: contents.replace(reference, () => `const SCULTA_HISTORY_WORKER_SOURCE = ${JSON.stringify(worker)};`),
        loader: 'ts',
        resolveDir: dirname(args.path),
      };
    });
  } }];
}

export async function buildAdditionalAssets(root, output) {
  const engineEntry = require.resolve('sculta-3d');
  const upstream = dirname(dirname(engineEntry));
  const manifest = JSON.parse(await readFile(join(upstream, 'package.json'), 'utf8'));
  const plugin = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'sculta-3d');
  assert.equal(manifest.version, plugin.devDependencies['sculta-3d']);
  assert.equal(manifest.version, source.version, 'Update the pinned corresponding source when changing Sculta.');
  assert.equal(manifest.license, 'GPL-3.0-or-later');

  const wasm = await WebAssembly.compile(await readFile(join(upstream, 'wasm/sculta.wasm')));
  assert.deepEqual(WebAssembly.Module.imports(wasm), [], 'The Sculta WASM engine must not require host imports.');
  const { loadSculta } = await import(pathToFileURL(engineEntry).href);
  const engine = await loadSculta(wasm);
  const reference = { overview: engine.spec().replace('default m', 'this extension defaults to mm') };
  for (const topic of ['deform', 'curves', 'uv', 'remesh', 'scene'])
    reference[topic] = engine.specTopic(topic);
  for (const text of Object.values(reference))
    assert.ok(text && Buffer.byteLength(text) <= 8192, 'Invalid or oversized Sculta language reference.');
  const referenceName = 'model-language.json';
  await writeFile(join(output, referenceName), JSON.stringify(reference));

  const files = [
    'package.json', 'LICENSE',
    'bin/sculta.mjs', 'bin/blend-bridge.mjs',
    'lib/index.mjs', 'lib/edge.mjs', 'wasm/sculta.wasm',
  ];
  const destination = join(output, 'sculta-3d');
  for (const file of files) {
    const target = join(destination, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(upstream, file), target);
  }
  const sourceName = 'SOURCE.md';
  const tag = `v${manifest.version}`;
  await writeFile(join(destination, sourceName), [
    `# Sculta ${tag}`,
    '',
    'The local Sculta CLI, JavaScript runtime and WebAssembly engine in this directory are from the upstream npm distribution. The upstream license is in `LICENSE`.',
    '',
    `The installable distribution includes ../../sources/${source.file} with the corresponding source and build configuration. The intermediate build directory does not contain this archive.`,
    '',
    `[Corresponding upstream source at commit ${source.commit}](https://github.com/wrong-nebula/sculta/tree/${source.commit})`,
    '',
  ].join('\n'));

  return {
    assets: [...[...files, sourceName].map(file => `sculta-3d/${file}`), referenceName],
    inputs: [
      ...files.map(file => relative(root, join(upstream, file))),
      ...Object.keys(historySources).map(file => relative(root, fileURLToPath(new URL(file, import.meta.url)))),
    ],
  };
}

function verifySource(bytes) {
  assert.equal(bytes.length, source.bytes, 'Sculta corresponding source archive has the wrong size.');
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'), source.sha256,
    'Sculta corresponding source archive does not match its pinned checksum.',
  );
  return bytes;
}

async function fetchSource() {
  const response = await fetch(source.url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body)
    throw new Error(`Could not fetch the Sculta source archive (HTTP ${response.status}).`);
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(source.bytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes.length)
        throw new Error('Sculta source download exceeds its pinned size.');
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    return verifySource(bytes.subarray(0, offset));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Provision corresponding source at packaging time. */
export async function stageDistributionSources(root, target) {
  const cacheDirectory = join(root, 'dist', 'sources');
  const cache = join(cacheDirectory, source.file);
  let bytes;
  try {
    assert.equal((await stat(cache)).size, source.bytes, 'Cached Sculta source archive has the wrong size.');
    bytes = verifySource(await readFile(cache));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    bytes = await fetchSource();
    await mkdir(cacheDirectory, { recursive: true });
    const staging = await mkdtemp(join(cacheDirectory, '.sculta-source-'));
    try {
      const staged = join(staging, source.file);
      await writeFile(staged, bytes);
      await rename(staged, cache);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  const relativePath = `sources/${source.file}`;
  const historyDirectory = 'sources/history-preview';
  await mkdir(join(target, historyDirectory), { recursive: true });
  await writeFile(join(target, relativePath), bytes);
  for (const [from, name] of Object.entries(historySources))
    await copyFile(new URL(from, import.meta.url), join(target, historyDirectory, name));
  const upstream = dirname(dirname(require.resolve('sculta-3d')));
  await copyFile(join(upstream, 'LICENSE'), join(target, historyDirectory, 'LICENSE'));
  return [relativePath, ...[...Object.values(historySources), 'LICENSE'].map(file => `${historyDirectory}/${file}`)];
}
