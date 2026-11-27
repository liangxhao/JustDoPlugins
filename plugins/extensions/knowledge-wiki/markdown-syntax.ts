import { idSchema } from './contracts';

const MAX_TABLE_COLUMNS = 24;
const MAX_TABLE_CELLS = 512;
export const MAX_MATH_LENGTH = 1024;
// Markdown backslash escapes apply to every ASCII punctuation character.
const inlinePrefix = /\\(?<escaped>[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])|(?<!`)(?<ticks>`{1,32})(?!`)(?<code>[^\r\n]*?)(?<!`)\k<ticks>(?!`)/;
const inlineMath = /(?<!\$)\$(?![$\s])(?<dollarMath>(?:\\[^\r\n]|[^\\$\r\n]){1,1024}?)(?<!\s)\$(?![$\d])|\\\((?<parenMath>(?:\\(?!\))[^\r\n]|[^\\\r\n]){1,1024}?)\\\)/;
const wikiOpening = /(?<wiki>!?\[\[)/;
const inlineSuffix = /(?<image>!\[(?<alt>[^\]\r\n]{0,500})\]\((?<imageDestination>[^\r\n)]{0,4096})\))|(?<!!)\[(?<label>[^\]\n]{1,500})\]\((?<destination>[^\n)]{1,4096})\)|\*\*(?=\S)(?<bold>[^*\n]+?)\*\*|__(?=\S)(?<boldAlt>[^_\n]+?)__|~~(?=\S)(?<deleted>[^~\n]+?)~~|\*(?=\S)(?<italic>[^*\n]+?)\*|(?<!\w)_(?=\S)(?<italicAlt>[^_\n]+?)_(?!\w)/;
const wikiTableMarkup = /^\[\[[^\r\n]{0,323}?\]\]+/;

type ArticleLink = { target: { kind: 'id' | 'title'; value: string }; label: string };

function wikiMarkupEnd(value: string, start: number): number {
  let depth = 1;
  for (let index = start; index < value.length; index++) {
    if (value.startsWith('[[', index)) { depth++; index++; }
    else if (value.startsWith(']]', index)) {
      index++;
      if (--depth === 0) {
        // Extra closing brackets make this markup literal too.
        while (value[index + 1] === ']') index++;
        return index + 1;
      }
    }
  }
  return value.length;
}

function wikiTitle(value: string): ArticleLink | undefined {
  const link = /^\[\[([^\[\]|\\\x00-\x1f\x7f]{1,160})(?:\\?\|([^\[\]|\\\x00-\x1f\x7f]{0,160}))?\]\]$/.exec(value);
  const title = link?.[1].trim();
  if (title) return { target: { kind: 'title', value: title }, label: link?.[2]?.trim() || title };
}

export function markdownInline(wikiLinks: boolean) {
  const pattern = new RegExp([inlineMath.source, inlinePrefix.source, ...(wikiLinks ? [wikiOpening.source] : []), inlineSuffix.source].join('|'), 'g');
  let remaining = 1000;
  return function* (value: string) {
    pattern.lastIndex = 0;
    let offset = 0, match: RegExpExecArray | null;
    while (remaining && (match = pattern.exec(value))) {
      remaining--;
      let [text] = match;
      const groups = match.groups!;
      const before = value.slice(offset, match.index);
      let link: ArticleLink | undefined;
      if (groups.wiki) {
        pattern.lastIndex = wikiMarkupEnd(value, pattern.lastIndex);
        text = value.slice(match.index, pattern.lastIndex);
        if (before.lastIndexOf('[') <= before.lastIndexOf(']') && value[pattern.lastIndex] !== '(') link = wikiTitle(text);
      } else if (wikiLinks && groups.label !== undefined && !groups.label.includes('[')) {
        const pageId = /^knowledge:\/\/pages\/([0-9a-f-]{36})$/i.exec(groups.destination);
        if (pageId?.[0] === groups.destination && idSchema.safeParse(pageId[1]).success) {
          link = { target: { kind: 'id', value: pageId[1] }, label: groups.label };
        }
      }
      offset = pattern.lastIndex;
      yield { before, text, groups, link };
    }
    return value.slice(offset);
  };
}

function tableCells(line: string, wikiLinks: boolean): string[] | undefined {
  const value = line.trim(), cells: string[] = [];
  let start = 0, ticks = 0, pipes = 0, trailingPipe = false;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '\\') { index++; continue; }
    if (value[index] === '`') {
      let end = index + 1;
      while (value[end] === '`') end++;
      const count = end - index;
      if (!ticks) ticks = count;
      else if (ticks === count) ticks = 0;
      index = end - 1; continue;
    }
    if (!ticks && wikiLinks && value.startsWith('[[', index)) {
      const token = wikiTableMarkup.exec(value.slice(index, index + 328))?.[0];
      if (token && wikiTitle(token)) { index += token.length - 1; continue; }
    }
    if (value[index] !== '|' || ticks) continue;
    cells.push(value.slice(start, index).trim()); start = index + 1; pipes++;
    trailingPipe = index === value.length - 1;
    if (cells.length > MAX_TABLE_COLUMNS + 1) return;
  }
  if (!pipes) return;
  cells.push(value.slice(start).trim());
  if (value.startsWith('|')) cells.shift();
  if (trailingPipe) cells.pop();
  if (!cells.length || cells.length > MAX_TABLE_COLUMNS) return;
  return cells;
}

function displayMath(lines: string[], index: number, limit: number) {
  const line = lines[index];
  if (line.length > MAX_MATH_LENGTH + 8) return;
  const oneLine = /^ {0,3}(?:\$\$(.*?)\$\$|\\\[(.*?)\\\])\s*$/.exec(line);
  if (oneLine) return { source: oneLine[1] ?? oneLine[2], end: index };
  const open = /^ {0,3}(\$\$|\\\[)\s*$/.exec(line);
  if (!open) return;
  const close = open[1] === '$$' ? /^ {0,3}\$\$\s*$/ : /^ {0,3}\\\]\s*$/;
  let length = 0;
  for (let end = index + 1; end < limit; end++) {
    if (close.test(lines[end])) return { source: lines.slice(index + 1, end).join('\n'), end };
    length += lines[end].length + 1;
    if (length > MAX_MATH_LENGTH || /^ {0,3}(?:`{3,}|~{3,})/.test(lines[end])) return;
  }
}

type Block =
  | { kind: 'paragraph' | 'quote'; value: string }
  | { kind: 'heading'; value: string; level: number }
  | { kind: 'item'; value: string; ordinal?: number; checked?: boolean }
  | { kind: 'table'; header: string[]; divider: string[]; rows: string[][] }
  | { kind: 'code'; value: string; language?: string; closed?: boolean }
  | { kind: 'math'; source: string; value: string }
  | { kind: 'rule' | 'blank' };

/** The reader and the service walk the same bounded set of renderable Markdown blocks. */
export function* markdownBlocks(text: string, wikiLinks: boolean, preserveSoftBreaks = false): Generator<Block> {
  const lines = text.split(/\r?\n/), limit = Math.min(lines.length, 2000);
  let paragraph: string[] = [], code: string[] | undefined;
  let fence = '', language: string | undefined, tableRemaining = MAX_TABLE_CELLS;
  function* flush(): Generator<Block> {
    if (paragraph.length) { yield { kind: 'paragraph', value: paragraph.join(preserveSoftBreaks ? '\n' : ' ') }; paragraph = []; }
  }
  for (let index = 0; index < limit; index++) {
    const line = lines[index], marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (code) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        yield { kind: 'code', value: code.join('\n'), language, closed: true }; code = undefined;
      } else code.push(line);
      continue;
    }
    if (marker && (marker[1][0] !== '`' || !marker[2].includes('`'))) {
      yield* flush(); code = []; fence = marker[1];
      const hint = marker[2].trim().split(/\s/, 1)[0];
      language = /^[a-z\d][a-z\d_+.#-]{0,39}$/i.test(hint) ? hint : undefined;
      continue;
    }
    const display = displayMath(lines, index, limit);
    if (display) {
      yield* flush();
      yield { kind: 'math', source: display.source, value: lines.slice(index, display.end + 1).join('\n') };
      index = display.end; continue;
    }
    if (!line.trim()) { yield* flush(); yield { kind: 'blank' }; continue; }
    if (/^(?:\*{3,}|-{3,}|_{3,})$/.test(line.replace(/\s/g, ''))) {
      yield* flush(); yield { kind: 'rule' }; continue;
    }
    const header = tableRemaining > 0 && index + 1 < limit ? tableCells(line, wikiLinks) : undefined;
    const divider = header ? tableCells(lines[index + 1], wikiLinks) : undefined;
    if (header && divider?.length === header.length && divider.every(cell => /^:?-{3,}:?$/.test(cell)) && header.length * 2 <= tableRemaining) {
      yield* flush();
      const rows: string[][] = [];
      tableRemaining -= header.length; index++;
      while (index + 1 < limit && tableRemaining >= header.length) {
        const values = tableCells(lines[index + 1], wikiLinks);
        if (!values || values.length > header.length) break;
        rows.push(values); tableRemaining -= header.length; index++;
      }
      yield { kind: 'table', header, divider, rows }; continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      yield* flush(); yield { kind: 'heading', level: heading[1].length, value: heading[2] }; continue;
    }
    const item = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(.+)$/.exec(line);
    if (item) {
      yield* flush();
      const task = /^\[([ xX])\]\s+(.+)$/.exec(item[2]);
      yield { kind: 'item', ordinal: item[1] === undefined ? undefined : Number(item[1]), value: task?.[2] ?? item[2], ...(task && { checked: task[1] !== ' ' }) }; continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) { yield* flush(); yield { kind: 'quote', value: quote[1] }; continue; }
    paragraph.push(line);
  }
  yield* flush();
  if (code) yield { kind: 'code', value: code.join('\n'), language };
  if (lines.length > limit) yield { kind: 'code', value: lines.slice(limit).join('\n') };
}

export function* articleLinkTokens(markdown: string): Generator<ArticleLink> {
  if (!markdown.includes('[[') && !markdown.toLowerCase().includes('knowledge://pages/')) return;
  const inline = markdownInline(true);
  for (const block of markdownBlocks(markdown, true)) {
    const fragments = block.kind === 'table' ? [block.header, ...block.rows].flat()
      : block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'item' || block.kind === 'quote' ? [block.value] : [];
    for (const fragment of fragments) for (const { link } of inline(fragment)) if (link) yield link;
  }
}
