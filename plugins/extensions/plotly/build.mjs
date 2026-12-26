import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

import hashes from './topology.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const version = require('plotly.js-strict-dist-min/package.json').version;
const source = 'https://raw.githubusercontent.com/plotly/plotly.js/v' + version + '/';
const schemaHash = 'b2af98da4913d13165a82c233cb3d1b59a6527d7fe76c28f8061e5c258121612';

async function prepareJson(cache, name, hash) {
  const file = join(cache, name + '.json');
  let bytes;
  try {
    bytes = await readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const cached = Boolean(bytes);
  if (!cached) {
    const folder = name === 'plot-schema' ? 'dist/' : 'topojson/dist/';
    const response = await fetch(source + folder + name + '.json', { signal: AbortSignal.timeout(45000) });
    if (!response.ok) throw new Error('Failed to prepare Plotly resource ' + name + ': ' + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== hash)
    throw new Error('Plotly resource checksum mismatch: ' + name);
  if (!cached) await writeFile(file, bytes);
  return JSON.parse(bytes.toString('utf8'));
}

export async function buildAdditionalAssets(root, output) {
  const cache = join(root, 'dist/sources/plotly', version);
  await mkdir(cache, { recursive: true });
  const assets = [];
  const inputs = ['plugins/extensions/plotly/topology.json'];
  // Opaque frames cannot start a worker directly at the loopback URL. Supply
  // the self-contained module as text to a first-party loader, only when used.
  const worker = await build({
    absWorkingDir: root,
    entryPoints: ['plugins/extensions/plotly/script-worker.ts'],
    write: false, bundle: true, minify: true, platform: 'browser', target: 'chrome132',
    format: 'iife', define: { 'import.meta.url': 'self.location.href' }, metafile: true,
  });
  inputs.push(...Object.keys(worker.metafile.inputs));
  const sourceText = JSON.stringify(worker.outputFiles[0].text);
  await writeFile(join(output, 'script-worker.js'), 'window.plotlyScriptWorkerSource=' + sourceText + ';\n');
  assets.push('script-worker.js');
  // Split by scope so a tool invocation only inflates the requested attributes.
  const schema = await prepareJson(cache, 'plot-schema', schemaHash);
  const layout = schema.layout.layoutAttributes;
  const encode = value => gzipSync(JSON.stringify(value)).toString('base64');
  const index = {};
  for (const [name, trace] of Object.entries(schema.traces)) {
    Object.assign(name === 'barpolar' ? layout.polar : layout, trace.layoutAttributes);
    index[name] = encode(trace.attributes);
  }
  index.layout = encode(layout);
  await writeFile(join(output, 'attributes.json'), JSON.stringify(index));
  assets.push('attributes.json');
  for (const [name, spec] of [['plotly.js', 'plotly.js-strict-dist-min'], ['mathjax.js', 'mathjax/es5/tex-svg.js']]) {
    const path = require.resolve(spec);
    if (name === 'plotly.js') {
      // Scope the transport to the renderer bundle (including MapLibre). Do not
      // replace window.fetch or change the source of the bundled map worker.
      const source = await readFile(path, 'utf8');
      await writeFile(join(output, name), '(function(fetch) {\n' + source + '\n})(window.plotlyResourceFetch);\n');
    } else await copyFile(path, join(output, name));
    inputs.push(path);
    assets.push(name);
  }
  const names = Object.keys(hashes);
  for (let i = 0; i < names.length; i += 4) {
    const batch = names.slice(i, i + 4);
    await Promise.all(batch.map(async name => {
      const map = await prepareJson(cache, name, hashes[name]);
      const script = 'window.PlotlyGeoAssets.topojson[' + JSON.stringify(name) + ']=' + JSON.stringify(map) + ';\n';
      await writeFile(join(output, name + '.js'), script);
    }));
    assets.push(...batch.map(name => name + '.js'));
  }
  return { inputs, assets };
}
