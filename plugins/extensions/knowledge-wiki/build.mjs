import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { build } from 'esbuild';

/** Package the public PDF.js Node text API and all of its local support files. */
export async function buildAdditionalAssets(root, output) {
  const require = createRequire(import.meta.url);
  const pdfjs = dirname(require.resolve('pdfjs-dist/package.json'));
  assert.equal(JSON.parse(await readFile(join(pdfjs, 'package.json'), 'utf8')).version, '6.4.299', 'Unsupported PDF.js distribution.');
  const worker = await build({
    absWorkingDir: root,
    entryPoints: ['plugins/extensions/knowledge-wiki/pdf/worker.ts'],
    outfile: join(output, 'pdf-extraction-worker.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    metafile: true,
  });
  const resources = [
    ['legacy/build/pdf.mjs', 'pdfjs/pdf.mjs'],
    ['legacy/build/pdf.worker.mjs', 'pdfjs/pdf.worker.mjs'],
    ['LICENSE', 'pdfjs/LICENSE'],
    ['package.json', 'pdfjs/package.json'],
  ];
  for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    for (const file of await readdir(join(pdfjs, directory), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const source = relative(pdfjs, join(file.parentPath, file.name));
      resources.push([source, join('pdfjs', source)]);
    }
  }
  for (const [from, to] of resources) {
    await mkdir(dirname(join(output, to)), { recursive: true });
    await copyFile(join(pdfjs, from), join(output, to));
  }
  return {
    assets: ['pdf-extraction-worker.mjs', ...resources.map(([, to]) => to.replaceAll('\\', '/'))],
    inputs: [...Object.keys(worker.metafile.inputs), ...resources.map(([from]) => join(pdfjs, from))],
  };
}
