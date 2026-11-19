import { posix } from 'node:path';
import { Unzip, UnzipInflate } from 'fflate';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { LIMITS, type ExtractionBlock, type ExtractionInput } from './contracts';
import { sourceFormat } from './source-format';
const MAX_BYTES = LIMITS.sourceBytes;
const MAX_TEXT = 512 * 1024;
const MAX_BLOCKS = 200;
const MAX_BLOCK_CHARS = 12000;
const MAX_INFLATED = 32 * 1024 * 1024;
const MAX_ENTRIES = 512;
const MAX_ODT_CONTENT = 4 * 1024 * 1024;
const MAX_EPUB_METADATA = 1024 * 1024;
const MAX_EPUB_CHAPTER = 4 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const xmlOptions = { transformTagName: (name: string) => name.split(':').pop()!, parseTagValue: false, processEntities: true, entityDecoder: { setExternalEntities() {}, addInputEntities() {}, reset() {}, setXmlVersion() {}, decode: (text: string) => decodeEntities(text) } };
const xmlParser = new XMLParser({ ...xmlOptions, ignoreAttributes: false, attributeNamePrefix: '@' });
const orderedXmlParser = new XMLParser({ ...xmlOptions, preserveOrder: true, trimValues: false });
const odtXmlParser = new XMLParser({ ...xmlOptions, preserveOrder: true, trimValues: false, ignoreAttributes: false, attributeNamePrefix: '@' });
const array = <T>(value: T | T[] | undefined): T[] => value === undefined ? [] : Array.isArray(value) ? value : [value];

function xml(bytes: Uint8Array, parser = xmlParser): any {
  const source = decoder.decode(bytes);
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(source)) throw new Error('XML declarations are not allowed.');
  if (XMLValidator.validate(source) !== true) throw new Error('Invalid XML.');
  return parser.parse(source);
}
function textOf(value: any): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join('');
  return Object.entries(value).filter(([key]) => !key.startsWith('@')).map(([, item]) => textOf(item)).join('');
}
function textRuns(value: any): string[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => key === 't' ? array(item).map(textOf) : key.startsWith('@') ? [] : array(item).flatMap(textRuns));
}

/** Streaming output is counted from actual decoded chunks, never trusted ZIP size hints. */
function archive(bytes: Uint8Array): Map<string, Uint8Array> {
  // Require a complete ordinary ZIP directory; ZIP64 and multi-volume packages
  // are outside the bounded package extractors' supported surface.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { end = i; break; }
  }
  if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('Incomplete or multi-volume ZIP is unsupported.');
  const expectedEntries = view.getUint16(end + 10, true);
  if (expectedEntries > MAX_ENTRIES || expectedEntries !== view.getUint16(end + 8, true) || view.getUint32(end + 16, true) + view.getUint32(end + 12, true) !== end) throw new Error('Invalid or oversized ZIP directory.');
  const directory = new Map<string, { crc: number; size: number }>();
  let cursor = view.getUint32(end + 16, true);
  for (let entry = 0; entry < expectedEntries; entry++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) throw new Error('Invalid ZIP central entry.');
    const nameLength = view.getUint16(cursor + 28, true), extraLength = view.getUint16(cursor + 30, true), commentLength = view.getUint16(cursor + 32, true);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > end || view.getUint16(cursor + 8, true) & 1) throw new Error('Invalid or encrypted ZIP entry.');
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const local = view.getUint32(cursor + 42, true);
    if (directory.has(name) || local + 30 > cursor || view.getUint32(local, true) !== 0x04034b50) throw new Error('Invalid ZIP local entry.');
    const localLength = view.getUint16(local + 26, true);
    if (local + 30 + localLength > cursor || decoder.decode(bytes.subarray(local + 30, local + 30 + localLength)) !== name || view.getUint16(local + 8, true) !== view.getUint16(cursor + 10, true)) throw new Error('ZIP directory/local entry mismatch.');
    directory.set(name, { crc: view.getUint32(cursor + 16, true), size: view.getUint32(cursor + 24, true) }); cursor = next;
  }
  if (cursor !== end) throw new Error('Invalid ZIP directory length.');
  const files = new Map<string, Uint8Array>();
  let count = 0, finished = 0, inflated = 0, failure: Error | undefined;
  const names = new Set<string>();
  const streams: Array<{ terminate(): void }> = [];
  const unzip = new Unzip(file => {
    if (failure) return;
    count++;
    const name = file.name;
    if (count > MAX_ENTRIES || name.includes('\\') || name.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(name) || /^[a-z]:/i.test(name) || name.includes('\0') || names.has(name)) {
      failure = new Error('Unsafe ZIP path, duplicate entry or too many entries.');
      return;
    }
    names.add(name);
    streams.push(file);
    const chunks: Uint8Array[] = [];
    let length = 0;
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) { failure = error; return; }
      inflated += chunk.length;
      if (inflated > MAX_INFLATED) { failure = new Error('ZIP decoded data exceeds 32 MiB.'); file.terminate(); return; }
      length += chunk.length;
      chunks.push(chunk);
      if (final) {
        finished++;
        const result = new Uint8Array(length);
        let offset = 0;
        for (const part of chunks) { result.set(part, offset); offset += part.length; }
        const expected = directory.get(name);
        if (!expected || result.length !== expected.size || crc32(result) !== expected.crc) { failure = new Error('ZIP checksum or decoded size mismatch.'); return; }
        files.set(name, result);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    for (let offset = 0; offset < bytes.length && !failure; offset += 1024) {
      unzip.push(bytes.subarray(offset, offset + 1024), offset + 1024 >= bytes.length);
    }
  } finally {
    if (failure) streams.forEach(stream => stream.terminate());
  }
  if (failure) throw failure;
  if (!files.size || finished !== count || expectedEntries !== count) throw new Error('Empty, truncated or invalid package archive.');
  return files;
}
function relationship(base: string, target: unknown): string {
  if (typeof target !== 'string' || target.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/')) throw new Error('Invalid package relationship.');
  const resolved = posix.normalize(posix.join(base, target));
  if (resolved.startsWith('../') || resolved === '..') throw new Error('Package relationship escapes archive.');
  return resolved;
}

type OrderedXmlNode = Record<string, OrderedXmlNode[] | Record<string, string> | string>;
type AddBlock = (text: string, locator: ExtractionBlock['locator']) => void;
const xmlChildren = (node: OrderedXmlNode, tag: string) => {
  const value = node[tag];
  return Array.isArray(value) ? value : undefined;
};

function docxParagraphs(bytes: Uint8Array, add: AddBlock) {
  const main = archive(bytes).get('word/document.xml');
  if (!main) throw new Error('DOCX main document is missing.');
  const ordered: OrderedXmlNode[] = xml(main, orderedXmlParser);
  const body = ordered.flatMap(node => xmlChildren(node, 'document') ?? []).find(node => xmlChildren(node, 'body'));
  if (!body) throw new Error('DOCX main document body is missing.');
  let paragraph = 0;
  function paragraphs(nodes: OrderedXmlNode[]) {
    for (const node of nodes) {
      const children = xmlChildren(node, 'p');
      if (children) {
        add(docxRunText(children).join(''), { kind: 'docx', paragraph: ++paragraph });
        continue;
      }
      // Walk document and table containers in order. Ignore deleted text and drawing fallback trees.
      for (const tag of ['tbl', 'tr', 'tc', 'sdt', 'sdtContent', 'customXml', 'ins', 'moveTo']) {
        const nested = xmlChildren(node, tag);
        if (nested) paragraphs(nested);
      }
    }
  }
  paragraphs(xmlChildren(body, 'body')!);
}

const ODT_CONTAINERS = ['section', 'list', 'list-item', 'list-header', 'table', 'table-row', 'table-row-group', 'table-rows', 'table-header-rows', 'table-cell'];

function odtParagraphs(bytes: Uint8Array, add: AddBlock) {
  const content = archive(bytes).get('content.xml');
  if (!content) throw new Error('ODT content.xml is missing.');
  if (content.length > MAX_ODT_CONTENT) throw new Error('ODT content.xml exceeds 4 MiB.');
  const ordered: OrderedXmlNode[] = xml(content, odtXmlParser);
  const main = ordered.flatMap(node => xmlChildren(node, 'document-content') ?? []).flatMap(node => xmlChildren(node, 'body') ?? []);
  const text = main.find(node => xmlChildren(node, 'text'));
  if (!text) throw new Error('ODT main document body is missing.');
  let paragraph = 0;
  function walk(nodes: OrderedXmlNode[], depth: number) {
    if (depth > 128) throw new Error('ODT document nesting exceeds extraction bounds.');
    for (const node of nodes) {
      const content = xmlChildren(node, 'p') ?? xmlChildren(node, 'h');
      if (content) {
        add(odtInlineText(content), { kind: 'unlocated', description: `ODT · content.xml · paragraph ${++paragraph}` });
        continue;
      }
      for (const tag of ODT_CONTAINERS) {
        const nested = xmlChildren(node, tag);
        if (nested) walk(nested, depth + 1);
      }
    }
  }
  walk(xmlChildren(text, 'text')!, 0);
}

function odtInlineText(content: OrderedXmlNode[]): string {
  let text = '';
  function append(nodes: OrderedXmlNode[], depth: number) {
    if (depth > 128) throw new Error('ODT paragraph nesting exceeds extraction bounds.');
    for (const node of nodes) {
      const remaining = MAX_BLOCK_CHARS + 1 - text.length;
      if (remaining <= 0) return;
      if (typeof node['#text'] === 'string') text += node['#text'].slice(0, remaining);
      else if (xmlChildren(node, 'tab')) text += '\t';
      else if (xmlChildren(node, 'line-break')) text += '\n';
      else if (xmlChildren(node, 's')) {
        const attributes = node[':@'];
        const count = typeof attributes === 'object' && !Array.isArray(attributes)
          ? Number(Object.entries(attributes).find(([name]) => name === '@c' || name.endsWith(':c'))?.[1]) : 1;
        text += ' '.repeat(Number.isSafeInteger(count) && count > 0 ? Math.min(count, remaining) : 1);
      } else {
        const nested = xmlChildren(node, 'span') ?? xmlChildren(node, 'a');
        if (nested) append(nested, depth + 1);
      }
    }
  }
  append(content, 0);
  return text;
}

function epubArchivePath(base: string, href: unknown): string {
  if (typeof href !== 'string' || !href.trim() || /%(?:2f|5c)/i.test(href)) throw new Error('Invalid EPUB package path.');
  let decoded: string;
  try { decoded = decodeURIComponent(href); }
  catch { throw new Error('Invalid EPUB package path.'); }
  if (/[:?#\x00-\x1f\x7f]/.test(decoded)) throw new Error('Invalid EPUB package path.');
  return relationship(base, decoded);
}

function epubChapters(bytes: Uint8Array, add: AddBlock): boolean {
  const files = archive(bytes);
  const container = files.get('META-INF/container.xml');
  if (!container || container.length > MAX_EPUB_METADATA) throw new Error('Missing or oversized EPUB container.xml.');
  const root = array<any>(xml(container)?.container?.rootfiles?.rootfile).find(root => root?.['@media-type'] === 'application/oebps-package+xml');
  if (!root) throw new Error('EPUB container does not declare an OPF package.');
  const opfPath = epubArchivePath('', root['@full-path']);
  const opf = files.get(opfPath);
  if (!opf || opf.length > MAX_EPUB_METADATA) throw new Error('Missing or oversized EPUB OPF package.');
  const book = xml(opf)?.package;
  const entries = array<any>(book?.manifest?.item), spine = array<any>(book?.spine?.itemref);
  if (!entries.length || !spine.length || entries.length > MAX_ENTRIES || spine.length > MAX_ENTRIES) throw new Error('Missing or oversized EPUB reading order.');
  const manifest = new Map<string, { href: unknown; contentType: unknown }>();
  for (const entry of entries) {
    const id = entry?.['@id'];
    if (typeof id !== 'string' || !id || manifest.has(id)) throw new Error('Invalid or duplicate EPUB manifest ID.');
    manifest.set(id, { href: entry['@href'], contentType: entry['@media-type'] });
  }
  const processed = new Set<string>();
  const directory = posix.dirname(opfPath);
  let omitted = false;
  for (const [index, ref] of spine.entries()) {
    if (ref?.['@linear'] === 'no') { omitted = true; continue; }
    const item = manifest.get(ref?.['@idref']);
    if (item?.contentType !== 'application/xhtml+xml' && item?.contentType !== 'text/html') { omitted = true; continue; }
    let path: string, chapter: string;
    try {
      path = epubArchivePath(directory, item.href);
      const data = files.get(path);
      if (!data || data.length > MAX_EPUB_CHAPTER || processed.has(path)) { omitted = true; continue; }
      chapter = decoder.decode(data);
    } catch { omitted = true; continue; }
    processed.add(path);
    const heading = safePrefix(`EPUB · ${index + 1} · ${path}`, 240);
    const paragraphs = htmlText(chapter, item.contentType === 'application/xhtml+xml' ? 'xhtml' : 'html').split('\n').map(paragraph => paragraph.trim()).filter(Boolean);
    if (!paragraphs.length) omitted = true;
    for (const [index, paragraph] of paragraphs.entries()) add(paragraph, { kind: 'web', heading, paragraph: index + 1 });
  }
  return omitted;
}

function docxRunText(nodes: OrderedXmlNode[], result: string[] = []): string[] {
  for (const node of nodes) {
    const text = xmlChildren(node, 't');
    if (text) for (const child of text) { if (typeof child['#text'] === 'string') result.push(child['#text']); }
    else if (xmlChildren(node, 'tab')) result.push('\t');
    else if (xmlChildren(node, 'br') || xmlChildren(node, 'cr')) result.push('\n');
    else for (const tag of ['r', 'hyperlink', 'sdt', 'sdtContent', 'customXml', 'ins', 'moveTo', 'smartTag', 'fldSimple']) {
      const nested = xmlChildren(node, tag);
      if (nested) docxRunText(nested, result);
    }
  }
  return result;
}

/** No model calls, filesystem access or document-provided scripts are executed. */
export function extractSource(input: { bytes: Uint8Array; name: string; mimeType: string }): ExtractionInput {
  const result: ExtractionInput = { status: 'complete', method: 'builtin-text', methodVersion: '1', blocks: [], warnings: [] };
  let total = 2;
  function add(text: string, locator: ExtractionBlock['locator']) {
    text = text.replace(/\r\n?/g, '\n').trim();
    if (!text) return;
    if (result.blocks.length >= MAX_BLOCKS) { result.status = 'partial'; return; }
    if (text.length > MAX_BLOCK_CHARS) { text = safePrefix(text, MAX_BLOCK_CHARS); result.status = 'partial'; }
    const block = { id: `b${result.blocks.length + 1}`, text, locator };
    const remaining = MAX_TEXT - total - (result.blocks.length ? 1 : 0);
    while (Buffer.byteLength(JSON.stringify(block)) > remaining && block.text.length) {
      block.text = safePrefix(block.text, Math.max(0, block.text.length - Math.max(1, Math.ceil((Buffer.byteLength(JSON.stringify(block)) - remaining) / 3)))); result.status = 'partial';
    }
    if (!block.text) { result.status = 'partial'; return; }
    total += Buffer.byteLength(JSON.stringify(block)) + (result.blocks.length ? 1 : 0);
    result.blocks.push(block);
  }
  try {
    if (input.bytes.length > MAX_BYTES) throw new Error('Source exceeds 32 MiB.');
    const format = sourceFormat(input);
    if (format === 'pdf') {
      result.status = 'unsupported'; result.method = 'async-pdf-required';
      result.warnings.push('Original retained; use source_extract run through the isolated offline PDF engine, or attach an authorized host extraction.');
    } else if (format === 'docx') {
      result.method = 'builtin-docx';
      docxParagraphs(input.bytes, add);
      result.status = 'partial';
      result.warnings.push('Extracted main document and table paragraphs only; layout, headers, footnotes, drawings and embedded files need separate analysis.');
    } else if (format === 'odt') {
      result.method = 'builtin-odt';
      odtParagraphs(input.bytes, add);
      result.status = 'partial';
      result.warnings.push('Extracted ODT body and table paragraphs only; layout, footnotes, tracked changes, drawings and repeated table cells need separate analysis.');
    } else if (format === 'epub') {
      result.method = 'builtin-epub';
      const omitted = epubChapters(input.bytes, add);
      result.status = 'partial';
      result.warnings.push('Extracted static EPUB chapter text in spine order; images, styles and interactive content need separate analysis.');
      if (omitted) result.warnings.push('Some EPUB reading-order entries were skipped because they were supplementary, repeated, unavailable, unsafe or unreadable.');
    } else if (format === 'pptx') {
      result.method = 'builtin-pptx';
      const files = archive(input.bytes);
      const presentation = files.get('ppt/presentation.xml');
      const rels = files.get('ppt/_rels/presentation.xml.rels');
      if (!presentation || !rels) throw new Error('PPTX presentation metadata is missing.');
      const targets = new Map<string, string>();
      for (const rel of array<any>(xml(rels)?.Relationships?.Relationship)) {
        if (rel['@TargetMode'] !== 'External') targets.set(rel['@Id'], relationship('ppt', rel['@Target']));
      }
      const slides = array<any>(xml(presentation)?.presentation?.sldIdLst?.sldId);
      for (let index = 0; index < slides.length; index++) {
        const path = targets.get(slides[index]['@r:id']);
        const data = path && files.get(path);
        if (!path || !data) throw new Error('PPTX slide relationship is missing.');
        const slide = xml(data);
        for (const [shapeIndex, shape] of array<any>(slide?.sld?.cSld?.spTree?.sp).entries()) {
          const runs = array<any>(shape?.txBody?.p).map(p => textRuns(p).join('')).join('\n');
          add(runs, { kind: 'slide', slide: index + 1, shape: String(shape?.nvSpPr?.cNvPr?.['@id'] ?? shapeIndex + 1), notes: false });
        }
        const relPath = posix.join(posix.dirname(path), '_rels', posix.basename(path) + '.rels');
        const slideRels = files.get(relPath);
        if (slideRels) for (const rel of array<any>(xml(slideRels)?.Relationships?.Relationship)) {
          if (rel['@TargetMode'] !== 'External' && String(rel['@Type']).endsWith('/notesSlide')) {
            const notes = files.get(relationship(posix.dirname(path), rel['@Target']));
            if (notes) add(textRuns(xml(notes)).join('\n'), { kind: 'slide', slide: index + 1, notes: true });
          }
        }
      }
      result.status = 'partial';
      result.warnings.push('Extracted slide text and notes only; charts, pictures, grouped shapes and visual reading order need separate analysis.');
    } else if (format === 'xlsx') {
      result.method = 'builtin-xlsx';
      const files = archive(input.bytes);
      const workbook = files.get('xl/workbook.xml'), rels = files.get('xl/_rels/workbook.xml.rels');
      if (!workbook || !rels) throw new Error('XLSX workbook metadata is missing.');
      const targets = new Map<string, string>();
      for (const rel of array<any>(xml(rels)?.Relationships?.Relationship)) if (rel['@TargetMode'] !== 'External') targets.set(rel['@Id'], relationship('xl', rel['@Target']));
      const strings = files.get('xl/sharedStrings.xml');
      const shared = strings ? array<any>(xml(strings)?.sst?.si).map(item => textRuns(item).join('')) : [];
      const book = xml(workbook)?.workbook;
      const dateSystem = ['1', 'true'].includes(String(book?.workbookPr?.['@date1904'])) ? '1904' : '1900';
      for (const sheet of array<any>(book?.sheets?.sheet)) {
        const target = targets.get(sheet['@r:id']), data = target && files.get(target);
        if (!data) throw new Error('XLSX worksheet relationship is missing.');
        for (const row of array<any>(xml(data)?.worksheet?.sheetData?.row)) for (const cell of array<any>(row.c)) {
          const range = String(cell['@r'] ?? '');
          if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(range)) throw new Error('Invalid XLSX cell reference.');
          const type = String(cell['@t'] ?? 'n');
          const raw = textOf(cell.v);
          const value = type === 's' ? shared[Number(raw)] : type === 'inlineStr' ? textRuns(cell.is).join('') : raw;
          if (type === 's' && value === undefined) throw new Error('Invalid XLSX shared string reference.');
          const hasFormula = cell.f !== undefined;
          const formula = textOf(cell.f);
          if (formula.length > MAX_BLOCK_CHARS) throw new Error('Formula exceeds extraction bounds.');
          if (hasFormula && !formula) result.warnings.push('Shared or array formula definition is unresolved; cached values are not recalculated.');
          add(hasFormula ? `Formula: ${formula || '(unresolved shared/array formula)'}\nCached value: ${cell.v === undefined ? '(missing)' : value}` : value ?? '', { kind: 'table', sheet: String(sheet['@name']), sheetId: String(sheet['@sheetId']), range, valueType: type, dateSystem, ...(hasFormula ? { formula, cached: cell.v !== undefined } : {}) });
        }
      }
      result.status = 'partial';
      result.warnings.push('Raw cell values and formula caches only; no recalculation, formatted date/unit inference, charts or external links.');
    } else if (format) {
      const text = decoder.decode(input.bytes).replace(/^\uFEFF/, '');
      if (format === 'csv' || format === 'tsv') {
        result.method = 'builtin-delimited';
        const rows = parseDelimited(text, format === 'tsv' ? '\t' : ',');
        for (const [r, row] of rows.entries()) for (const [c, value] of row.entries()) add(value, { kind: 'table', sheet: 'data', range: `${columnName(c + 1)}${r + 1}`, row: r + 1, column: c + 1 });
      } else if (format === 'json') {
        result.method = 'builtin-json';
        const value = JSON.parse(text);
        let nodes = 0;
        function walk(v: unknown, pointer: string, depth: number) {
          if (++nodes > 50000 || depth > 64) throw new Error('JSON structure exceeds extraction bounds.');
          if (v && typeof v === 'object') for (const [key, child] of Object.entries(v)) walk(child, pointer + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'), depth + 1);
          else add(JSON.stringify(v), { kind: 'json', pointer });
        }
        walk(value, '', 0);
      } else if (format === 'html') {
        result.method = 'builtin-html';
        // HTML remains inert source text; this conservative extractor never instantiates a browser.
        const paragraphs = htmlText(text).split('\n');
        paragraphs.forEach((p, i) => add(p.replace(/[\t ]+/g, ' '), { kind: 'web', paragraph: i + 1 }));
        result.status = 'partial'; result.warnings.push('Conservative static HTML text only; navigation, tables and dynamic content may need host readability/browser extraction.');
      } else {
        const lines = text.split('\n');
        let start = 0, block: string[] = [], blockLength = 0;
        for (let i = 0; i < lines.length; i++) {
          if (blockLength + lines[i].length > 10000 && block.length) { add(block.join('\n'), { kind: 'text', startLine: start + 1, endLine: i }); start = i; block = []; blockLength = 0; }
          blockLength += lines[i].length + (block.length ? 1 : 0);
          block.push(lines[i]);
        }
        add(block.join('\n'), { kind: 'text', startLine: start + 1, endLine: lines.length });
      }
    } else {
      result.status = 'unsupported'; result.method = 'unsupported'; result.warnings.push('Original retained; no installed extractor for this format.');
    }
    if (result.status === 'complete' && !result.blocks.length) { result.status = 'partial'; result.warnings.push('No readable evidence blocks were extracted; empty output does not establish understanding.'); }
    if (result.status === 'partial') result.warnings.push('Extraction is partial; do not treat omitted content as absent evidence.');
  } catch (error) {
    result.status = 'failed'; result.blocks = [];
    result.warnings.push(error instanceof Error ? error.message : 'Extraction failed.');
  }
  result.warnings = [...new Set(result.warnings)].slice(0, 20);
  return result;
}

function columnName(n: number): string { let result = ''; while (n) { n--; result = String.fromCharCode(65 + n % 26) + result; n = Math.floor(n / 26); } return result; }
function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') { quoted = false; closed = true; } else field += ch; }
    else if (ch === '"' && !field && !closed) quoted = true;
    else if (ch === delimiter) { row.push(field); field = ''; closed = false; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; closed = false; }
    else { if (closed || ch === '"') throw new Error('Invalid quoted delimited field.'); field += ch; }
    if (rows.length > 100000 || row.length > 16384) throw new Error('Delimited structure exceeds bounds.');
  }
  if (quoted) throw new Error('Unclosed quoted field.');
  if (field || row.length || !rows.length) { row.push(field); rows.push(row); }
  return rows;
}

function opaqueMarkupEnd(text: string, at: number, xhtml: boolean): number | undefined {
  const open = text.startsWith('<!--', at) ? '<!--' : xhtml && text.startsWith('<![CDATA[', at) ? '<![CDATA[' : undefined;
  if (!open) return undefined;
  const close = open === '<!--' ? '-->' : ']]>';
  const end = text.indexOf(close, at + open.length);
  return end < 0 ? text.length : end + close.length;
}

/** Single pass over markup, including malformed/unclosed tags; no tail rescans. */
function htmlText(text: string, chapter?: 'html' | 'xhtml'): string {
  const out: string[] = [];
  let suppressed = '';
  let inBody = !chapter;
  const xhtml = chapter === 'xhtml';
  const lower = text.toLowerCase();
  for (let i = 0; i < text.length;) {
    if (suppressed) {
      const closeTag = '</' + suppressed;
      const close = xhtml ? text.indexOf('<', i) : lower.indexOf(closeTag, i);
      if (close < 0) break;
      if (xhtml && text.slice(close, close + closeTag.length).toLowerCase() !== closeTag) {
        i = opaqueMarkupEnd(text, close, true) ?? close + 1;
        continue;
      }
      let end = close + suppressed.length + 2;
      while (end < text.length && /\s/.test(text[end])) end++;
      if (text[end] !== '>') { i = end; continue; }
      suppressed = ''; i = end + 1; continue;
    }
    if (text[i] !== '<') {
      const next = text.indexOf('<', i), end = next < 0 ? text.length : next;
      if (inBody) out.push(chapter ? text.slice(i, end).replace(/\s+/g, ' ') : text.slice(i, end));
      i = end; continue;
    }
    const opaqueEnd = opaqueMarkupEnd(text, i, xhtml);
    if (opaqueEnd !== undefined) { i = opaqueEnd; continue; }
    let end = i + 1, quote = '';
    for (; end < text.length; end++) { const ch = text[end]; if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch; else if (ch === '>') break; }
    if (end === text.length) break;
    const rawTag = text.slice(i + 1, end).trim();
    const tag = rawTag.match(xhtml ? /^(\/?)\s*((?:[a-z][\w.-]*:)?([a-z][a-z0-9-]*))/i : /^(\/?)\s*([a-z][a-z0-9]*)/i);
    if (tag) {
      const name = (tag[3] ?? tag[2]).toLowerCase(), closing = Boolean(tag[1]);
      if (chapter && name === 'body') {
        if (closing || xhtml && rawTag.endsWith('/')) break;
        inBody = true;
      } else if (!closing && ['script', 'style', 'template', 'noscript'].includes(name)) {
        if (!(xhtml && rawTag.endsWith('/'))) suppressed = tag[2].toLowerCase();
      } else if (inBody) out.push(name === 'br' || (closing && ['p', 'div', 'li', 'tr', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(name)) ? '\n' : ' ');
    }
    i = end + 1;
  }
  return decodeEntities(out.join(''), true);
}

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(bytes: Uint8Array): number { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function decodeEntities(text: string, html = false): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, entity => {
    const names: Record<string,string> = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}; if (html) names.nbsp = ' '; const key = entity.slice(1,-1).toLowerCase(); if (names[key]) return names[key]; if (!key.startsWith('#')) return entity; const point = key.startsWith('#x') ? parseInt(key.slice(2),16) : parseInt(key.slice(1),10); return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\uFFFD';
  });
}

function safePrefix(text: string, length: number): string { const result = text.slice(0, length); return /[\uD800-\uDBFF]$/.test(result) ? result.slice(0, -1) : result; }
