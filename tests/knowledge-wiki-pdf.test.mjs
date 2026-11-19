import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import { buildAdditionalAssets } from '../plugins/extensions/knowledge-wiki/build.mjs';

const temporary = await mkdtemp(join(tmpdir(), 'knowledge-pdf-'));
after(() => rm(temporary, { recursive: true, force: true }));
const assets = await buildAdditionalAssets(resolve('.'), temporary);
const adapter = join(temporary, 'adapter.mjs');
await build({ entryPoints: ['plugins/extensions/knowledge-wiki/pdf-extractor.ts'], outfile: adapter, bundle: true, platform: 'node', format: 'esm', target: 'node24' });
const { extractPdf } = await import(pathToFileURL(adapter).href);
const sourceVersionId = '10000000-0000-4000-8000-000000000001';
const extract = (bytes, extra = {}) => extractPdf({ sourceVersionId, bytes, assetDirectory: temporary, ...extra });

function documentFromObjects(objects, extraTrailer = '') {
  const parts = ['%PDF-1.7\n'];
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(parts.join(''), 'latin1'));
    parts.push(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`);
  }
  const xref = Buffer.byteLength(parts.join(''), 'latin1');
  parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) parts.push(`${String(offset).padStart(10, '0')} 00000 n \n`);
  parts.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${extraTrailer} >>\nstartxref\n${xref}\n%%EOF\n`);
  return Uint8Array.from(Buffer.from(parts.join(''), 'latin1'));
}
function stream(text) { return `<< /Length ${Buffer.byteLength(text, 'latin1')} >>\nstream\n${text}\nendstream`; }
function pdf(pages, encrypted = false, pageWidth = 612) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const text of pages) {
    const id = objects.length + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`);
    const escaped = text.replace(/[\\()]/g, value => '\\' + value);
    objects.push(stream(text ? `BT /F1 12 Tf 30 750 Td (${escaped}) Tj ET` : ''));
  }
  if (encrypted) {
    objects.push(`<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`);
    return documentFromObjects(objects, `/Encrypt ${objects.length} 0 R /ID [<00112233445566778899aabbccddeeff><00112233445566778899aabbccddeeff>]`);
  }
  return documentFromObjects(objects);
}
function unicodePdf() {
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /SyntheticUnicode def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange 4 beginbfchar <0001> <4E2D> <0002> <6587> <0003> <D83DDE80> <0004> <8BC1> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end';
  return documentFromObjects([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /SyntheticUnicode /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SyntheticUnicode /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>',
    stream(cmap),
    stream('BT /F1 12 Tf 30 750 Td <0001000200030004> Tj ET'),
  ]);
}

test('PDF offline package includes engine, worker and resource copyright files', async () => {
  for (const name of ['pdf-extraction-worker.mjs', 'pdfjs/pdf.mjs', 'pdfjs/pdf.worker.mjs', 'pdfjs/LICENSE', 'pdfjs/cmaps/LICENSE', 'pdfjs/standard_fonts/LICENSE_FOXIT', 'pdfjs/standard_fonts/LICENSE_LIBERATION', 'pdfjs/wasm/LICENSE_OPENJPEG', 'pdfjs/iccs/LICENSE']) {
    assert.ok(assets.assets.includes(name), `Missing bundled resource: ${name}`);
    assert.ok((await readFile(join(temporary, name))).length);
  }
  assert.ok(assets.inputs.some(name => name.replaceAll('\\', '/').includes('node_modules/pdfjs-dist/')));
  assert.ok(!assets.assets.some(name => name.includes('canvas') || name.endsWith('.map')));
});

test('PDF text uses packaged assets and preserves physical page numbers offline', async () => {
  // The adapter, engine and support files are relocated to an isolated directory without node_modules.
  const result = await extract(pdf(['First physical page', 'Second physical page']));
  assert.equal(result.method, 'pdfjs');
  assert.equal(result.methodVersion, '6.4.299');
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.blocks.map(block => block.locator), [{ kind: 'pdf', page: 1 }, { kind: 'pdf', page: 2 }]);
  assert.match(result.blocks[0].text, /First physical page/);
  assert.match(result.warnings.join(' '), /images, charts, table structure/);
  const unicode = await extract(unicodePdf());
  assert.equal(unicode.status, 'complete');
  assert.match(unicode.blocks.map(block => block.text).join(''), /中文🚀证/);
  assert.ok(unicode.blocks.every(block => block.text.isWellFormed()));
});

test('PDF import does not execute an optional renderer found in an ancestor dependency directory', async () => {
  // A real resolvable package with an observable side effect detects ambient loading.
  const renderer = join(temporary, 'node_modules', '@napi-rs', 'canvas');
  const marker = join(temporary, 'ambient-renderer-executed');
  await mkdir(renderer, { recursive: true });
  await writeFile(join(renderer, 'package.json'), JSON.stringify({ name: '@napi-rs/canvas', main: 'index.cjs' }));
  await writeFile(join(renderer, 'index.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed'); module.exports = {};`);
  const result = await extract(pdf(['Isolated text evidence']));
  assert.equal(result.status, 'complete');
  assert.equal(existsSync(marker), false, 'The offline text engine must not load ambient native renderers.');
});

test('PDF image-only or blank pages, mixed coverage, corrupt and password files are explicit', async () => {
  const blank = await extract(pdf(['']));
  assert.equal(blank.status, 'needs-ocr');
  assert.deepEqual(blank.blocks, []);
  const mixed = await extract(pdf(['', 'Visible evidence']));
  assert.equal(mixed.status, 'partial');
  assert.equal(mixed.blocks[0].locator.page, 2);
  assert.match(mixed.warnings.join(' '), /1 examined physical page/);
  const bad = await extract(new TextEncoder().encode('%PDF-1.7\nnot a document'));
  assert.equal(bad.status, 'failed');
  assert.equal(bad.blocks.length, 0);
  const password = await extract(pdf(['Secret'], true));
  assert.equal(password.status, 'unsupported');
  assert.match(password.warnings.join(' '), /Password-protected/);
});

test('PDF text budgets return partial evidence with visible truncation', async () => {
  // Keep the long line inside a real page box; PDF.js intentionally omits text outside the page.
  const result = await extract(pdf(Array.from({ length: 12 }, () => 'evidence '.repeat(8000)), false, 1000000));
  assert.equal(result.status, 'partial');
  assert.ok(result.blocks.length > 0 && result.blocks.length <= 200);
  assert.ok(result.blocks.every(block => block.text.length <= 12000 && block.text.isWellFormed()));
  assert.ok(Buffer.byteLength(JSON.stringify(result.blocks)) <= 512 * 1024);
  assert.match(result.warnings.join(' '), /truncated/);
});

test('PDF size limits cover a 32 MiB archived original and reject larger bytes', async () => {
  const original = pdf(['Bounded original']);
  const bytes = new Uint8Array(32 * 1024 * 1024);
  bytes.fill(32);
  bytes.set(original);
  const result = await extract(bytes);
  assert.equal(result.status, 'complete');
  assert.equal(result.blocks[0].text, 'Bounded original');
  await assert.rejects(extract(new Uint8Array(32 * 1024 * 1024 + 1)), error => error.code === 'LIMIT_EXCEEDED');
});

test('PDF cancellation stops the worker, bounds concurrent tasks and permits a later attempt', async () => {
  const controller = new AbortController();
  let progressed = false;
  const first = extract(pdf(['Cancelled evidence', 'Later page']), { signal: controller.signal, onProgress() { progressed = true; controller.abort(); } });
  await assert.rejects(extract(pdf(['Concurrent'])), error => error.code === 'LIMIT_EXCEEDED');
  await assert.rejects(first, error => error.code === 'CANCELLED');
  assert.equal(progressed, true);
  assert.equal((await extract(pdf(['Subsequent attempt']))).status, 'complete');
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(extract(pdf(['Never started']), { signal: stopped.signal }), error => error.code === 'CANCELLED');
});

test('PDF hard deadline terminates a stuck isolated engine and releases its capacity', { timeout: 30000 }, async () => {
  const stuck = join(temporary, 'stuck');
  await mkdir(stuck);
  await writeFile(join(stuck, 'pdf-extraction-worker.mjs'), 'while (true) {}');
  const started = performance.now();
  const result = await extract(pdf(['Deadline']), { assetDirectory: stuck });
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.blocks, []);
  assert.match(result.warnings.join(' '), /20 second/);
  assert.ok(performance.now() - started >= 19000);
  assert.equal((await extract(pdf(['After deadline']))).status, 'complete');
});
