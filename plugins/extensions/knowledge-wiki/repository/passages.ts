import type { ExtractionBlock } from '../contracts';
import type { ResearchPassage } from '../research-contracts';
import { researchLocator } from './research';

const PASSAGE_LENGTH = 180;
const MAX_BODY_MATCHES = 4;
const OUTLINE_LINK = /^\s*(?:(?:[-+*]|\d+[.)])\s+)?\[[^\]\r\n]+\]\(#[^\s)]+\)\s*$/u;
const literal = (term: string) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
const space = (value: string) => /^\s$/u.test(value);

export function passageAt(source: number, block: number, count: number, item: ExtractionBlock, offset: number, keepThrough = 0): ResearchPassage | undefined {
  return passageFromCharacters(source, block, count, item, [...item.text], offset, keepThrough);
}

function passageFromCharacters(source: number, block: number, count: number, item: ExtractionBlock, characters: string[], offset: number, keepThrough: number): ResearchPassage | undefined {
  let start = offset;
  while (start < characters.length && space(characters[start])) start++;
  if (start >= characters.length) return undefined;

  let end = start, length = 0, boundary = start;
  while (end < characters.length && length + characters[end].length <= PASSAGE_LENGTH) {
    length += characters[end].length;
    end++;
    if (length >= 120 && end >= keepThrough && /[。！？.!?\n]/u.test(characters[end - 1])) boundary = end;
  }
  const next = end === characters.length ? end : boundary > start ? boundary : end;
  end = next;
  while (end > start && space(characters[end - 1])) end--;
  return {
    ref: `${source}:${block}@${start}+${end - start}`, source, block, locator: researchLocator(item.locator),
    text: characters.slice(start, end).join(''), offset: start,
    ...(next < characters.length && characters.slice(next).some(char => !space(char)) ? { nextOffset: next } : {}),
    ...(block < count ? { nextBlock: block + 1 } : {}),
  };
}

type Candidate = { passage: ResearchPassage & { matchedTerms: string[] }; body: boolean; outlineTerms: Set<string> };

/** Rank exact local passages, then prefer adding evidence for terms missed by the first passage. */
export function findPassages(source: number, blocks: ExtractionBlock[], terms: string[]): ResearchPassage[] {
  const patterns = [...new Map(terms.map(term => [term.toLowerCase(), term])).values()].map(term => {
    const regex = literal(term);
    return { term, regex, scanner: new RegExp(regex, 'giu') };
  });
  const candidates = new Map<string, Candidate>();
  const bodyTerms = new Set<string>();
  for (const [index, item] of blocks.entries()) {
    const characters = [...item.text];
    const outlines = [...item.text.matchAll(/[^\r\n]+/gu)].filter(([line]) => OUTLINE_LINK.test(line))
      .map(line => ({ start: line.index, end: line.index + line[0].length }));
    const add = (match: RegExpExecArray & { index: number }, term: string, body: boolean, afterOutline = 0) => {
      const start = [...item.text.slice(0, match.index)].length;
      // Keep useful context without beginning inside the preceding outline row.
      const minimum = afterOutline >= match.index - 60 ? [...item.text.slice(0, afterOutline)].length : 0;
      const passage = passageFromCharacters(source, index + 1, blocks.length, item, characters, Math.max(minimum, start - 30), start + [...match[0]].length);
      if (!passage) return;
      let candidate = candidates.get(passage.ref);
      if (!candidate) {
        const matchedTerms = patterns.filter(({ regex }) => regex.test(passage.text)).map(({ term }) => term);
        if (!matchedTerms.length) return;
        candidate = { passage: { ...passage, matchedTerms }, body: false, outlineTerms: new Set() };
        candidates.set(passage.ref, candidate);
      }
      if (body) { bodyTerms.add(term); candidate.body = true; }
      else candidate.outlineTerms.add(term);
    };
    for (const { term, scanner } of patterns) {
      let outline = 0, bodyMatches = 0, previousBody = -Infinity;
      let fallback: (RegExpExecArray & { index: number }) | undefined;
      for (const match of item.text.matchAll(scanner)) {
        while (outline < outlines.length && outlines[outline].end <= match.index) outline++;
        const row = outlines[outline];
        if (row && match.index >= row.start && match.index + match[0].length <= row.end) {
          fallback ??= match;
          continue;
        }
        if (match.index - previousBody < PASSAGE_LENGTH / 2) continue;
        add(match, term, true, outlines[outline - 1]?.end);
        previousBody = match.index;
        if (++bodyMatches === MAX_BODY_MATCHES) break;
      }
      if (!bodyMatches && fallback) add(fallback, term, false);
    }
  }
  const ranked = [...candidates.values()].filter(candidate => candidate.body || [...candidate.outlineTerms].some(term => !bodyTerms.has(term)))
    .sort((a, b) => Number(b.body) - Number(a.body) || b.passage.matchedTerms.length - a.passage.matchedTerms.length ||
      a.passage.block - b.passage.block || a.passage.offset - b.passage.offset).map(({ passage }) => passage);
  const first = ranked[0];
  if (!first) return [];
  const covered = new Set(first.matchedTerms);
  const distinct = ranked.slice(1).filter(item => item.block !== first.block || item.offset >= first.offset + [...first.text].length ||
    item.offset + [...item.text].length <= first.offset);
  const second = distinct.sort((a, b) => b.matchedTerms.filter(term => !covered.has(term)).length - a.matchedTerms.filter(term => !covered.has(term)).length)[0];
  return second ? [first, second] : [first];
}
