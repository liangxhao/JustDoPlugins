export const MAX_SEARCH_TERMS = 16;

export function searchTerms(query: string, match: 'literal' | 'all' = 'literal'): string[] {
  const phrase = query.trim();
  if (!phrase) return [];
  return match === 'all' ? [...new Set(phrase.split(/\s+/u))] : [phrase];
}

export function searchSnippet(body: string, terms: string[]): string {
  const limit = 500;
  if (body.length <= limit) return body;
  let hitStart = Infinity, hitLength = 0;
  for (const term of terms) {
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
    const hit = pattern.exec(body);
    if (hit && hit.index < hitStart) { hitStart = hit.index; hitLength = hit[0].length; }
  }
  const width = limit - 2;
  const preferred = Number.isFinite(hitStart) ? Math.max(0, hitStart - Math.floor((width - hitLength) / 2)) : 0;
  let start = Math.min(preferred, body.length - width);
  let end = start + width;
  // Keep the excerpt well-formed when its boundary falls inside a surrogate pair.
  if (/[\uDC00-\uDFFF]/.test(body[start])) start++;
  if (/[\uD800-\uDBFF]/.test(body[end - 1])) end--;
  return (start ? '…' : '') + body.slice(start, end) + (end < body.length ? '…' : '');
}
