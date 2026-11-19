import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import type { ExtractionBlock, ExtractionInput } from '../contracts';

const VERSION = '6.4.299';
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_OUTPUT = 512 * 1024;
const MAX_BLOCKS = 200;
const BLOCK_CHARS = 12000;
const MAX_PAGES = 2048;
const BASE_WARNING = 'Text extraction only: images, charts, table structure and reading order are not interpreted.';
interface TextItem { str?: string; hasEOL?: boolean }
interface PdfPage {
  streamTextContent(): ReadableStream<{ items: TextItem[] }>;
  cleanup(): void;
}
interface PdfDocument { numPages: number; getPage(page: number): Promise<PdfPage> }
interface LoadingTask { promise: Promise<PdfDocument>; destroy(): Promise<void> }
interface PdfEngine {
  version: string;
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(input: Record<string, unknown>): LoadingTask;
}
const input = workerData as { sourceVersionId: string; bytes: Uint8Array; assetDirectory: string };
const post = (message: Record<string, unknown>) => parentPort?.postMessage({ sourceVersionId: input.sourceVersionId, ...message });
// All document data arrive as bytes; resource requests are served only from packaged assets.
globalThis.fetch = async () => { throw new Error('Network access is disabled for PDF extraction.'); };
// The upstream legacy entry probes this optional renderer on import. Block the
// lookup in this isolated thread so an ancestor node_modules cannot execute it.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@napi-rs/canvas' || specifier.startsWith('@napi-rs/canvas/'))
      throw new Error('Optional PDF rendering dependencies are disabled.');
    return nextResolve(specifier, context);
  },
});

/** Implements PDF.js's public BinaryDataFactory hook with a closed set of local resource roots. */
class LocalBinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const directory = kind === 'cMapUrl' ? 'cmaps' : kind === 'standardFontDataUrl' ? 'standard_fonts' : kind === 'wasmUrl' ? 'wasm' : undefined;
    if (!directory || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(filename) || filename.includes('..')) throw new Error('Unsupported PDF resource.');
    return new Uint8Array(await readFile(join(input.assetDirectory, 'pdfjs', directory, filename)));
  }
}

function safePrefix(text: string, start: number, length: number): string {
  let end = Math.min(start + length, text.length);
  if (end > start && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return text.slice(start, end);
}

async function extract(engine: PdfEngine): Promise<ExtractionInput> {
  const blocks: ExtractionBlock[] = [];
  const warnings = [BASE_WARNING];
  let serializedBytes = 2;
  let truncated = false;
  let emptyPages = 0;
  let failedPages = 0;
  const assetRoot = join(input.assetDirectory, 'pdfjs');
  engine.GlobalWorkerOptions.workerSrc = pathToFileURL(join(assetRoot, 'pdf.worker.mjs')).href;
  const loading = engine.getDocument({
    data: input.bytes,
    useWorkerFetch: false,
    BinaryDataFactory: LocalBinaryDataFactory,
    cMapUrl: assetRoot + '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assetRoot + '/standard_fonts/',
    wasmUrl: assetRoot + '/wasm/',
    iccUrl: assetRoot + '/iccs/',
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    maxImageSize: 0,
    stopAtErrors: true,
    verbosity: 0,
  });
  try {
    const document = await loading.promise;
    if (!Number.isInteger(document.numPages) || document.numPages < 1) throw new Error('Invalid page count.');
    const pages = Math.min(document.numPages, MAX_PAGES);
    for (let pageNumber = 1; pageNumber <= pages && !truncated; pageNumber++) {
      post({ kind: 'progress', page: pageNumber, totalPages: document.numPages });
      let page: PdfPage | undefined;
      let reader: ReadableStreamDefaultReader<{ items: TextItem[] }> | undefined;
      let pending = '';
      let pageHasText = false;
      let blockNumber = 0;
      const add = (text: string): boolean => {
        const value = text.trim();
        if (!value) return true;
        const block: ExtractionBlock = { id: `pdf-${pageNumber}-${++blockNumber}`, text: value, locator: { kind: 'pdf', page: pageNumber } };
        const size = Buffer.byteLength(JSON.stringify(block)) + (blocks.length ? 1 : 0);
        if (blocks.length >= MAX_BLOCKS || serializedBytes + size > MAX_OUTPUT) { truncated = true; return false; }
        blocks.push(block);
        serializedBytes += size;
        return true;
      };
      try {
        page = await document.getPage(pageNumber);
        reader = page.streamTextContent().getReader();
        while (!truncated) {
          const chunk = await reader.read();
          if (chunk.done) break;
          for (const item of chunk.value.items) {
            if (typeof item.str !== 'string' || !item.str.trim()) continue;
            pageHasText = true;
            // PDF strings are untrusted; repair malformed UTF-16 before they become immutable evidence.
            const value = item.str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
            let offset = 0;
            while (offset < value.length && !truncated) {
              const part = safePrefix(value, offset, BLOCK_CHARS - pending.length);
              if (!part.length) {
                if (!add(pending)) break;
                pending = '';
                continue;
              }
              pending += part;
              offset += part.length;
              if (pending.length >= BLOCK_CHARS - 1) { if (!add(pending)) break; pending = ''; }
            }
            if (pending && pending.length < BLOCK_CHARS - 1) pending += item.hasEOL ? '\n' : ' ';
            if (truncated) break;
          }
        }
        if (!truncated) add(pending);
        if (!pageHasText) emptyPages++;
      } catch {
        // Keep only prior complete pages: an interrupted page is never presented as full coverage.
        while (blocks.at(-1)?.locator.kind === 'pdf' && (blocks.at(-1)!.locator as { page: number }).page === pageNumber) blocks.pop();
        serializedBytes = Buffer.byteLength(JSON.stringify(blocks));
        failedPages++;
      } finally {
        try { await reader?.cancel(); } catch { /* The outer worker deadline is the hard stop. */ }
        reader?.releaseLock();
        page?.cleanup();
      }
    }
    if (document.numPages > MAX_PAGES) { truncated = true; warnings.push('Only the first 2048 physical pages were examined.'); }
    if (truncated) warnings.push('Text was truncated at the bounded evidence budget; the remaining document was not examined.');
    if (emptyPages) warnings.push(`${emptyPages} examined physical page(s) contained no extractable text; they may be blank or require external OCR.`);
    if (failedPages) warnings.push(`${failedPages} physical page(s) could not be extracted and were omitted.`);
    const status: ExtractionInput['status'] = !blocks.length ? (failedPages ? 'failed' : 'needs-ocr') : truncated || emptyPages > 0 || failedPages > 0 ? 'partial' : 'complete';
    return { method: 'pdfjs', methodVersion: VERSION, status, blocks, warnings };
  } catch (error) {
    const password = error instanceof Error && error.name === 'PasswordException';
    return { method: 'pdfjs', methodVersion: VERSION, status: password ? 'unsupported' : 'failed', blocks: [], warnings: [password ? 'Password-protected PDFs require an externally authorized extraction; passwords are not accepted by this tool.' : 'The PDF could not be parsed; it may be invalid, damaged or unsupported.'] };
  } finally {
    await loading.destroy();
  }
}

try {
  if (!(input.bytes instanceof Uint8Array) || !input.bytes.length || input.bytes.length > MAX_BYTES) throw new Error('Invalid PDF bytes.');
  const engine = await import(pathToFileURL(join(input.assetDirectory, 'pdfjs', 'pdf.mjs')).href) as PdfEngine;
  if (engine.version !== VERSION) throw new Error('Unexpected PDF engine version.');
  post({ kind: 'result', extraction: await extract(engine) });
} catch {
  post({ kind: 'unavailable' });
} finally {
  parentPort?.close();
}
