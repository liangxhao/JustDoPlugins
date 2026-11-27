import type { Locator } from '../contracts';
import { icon } from './icons';
import type { Message } from './i18n';
import { markdownBudget, markdownContent } from './markdown';

export interface SourceReadingState { key: string; page: number }
export interface SourcePart { label: string; excerpt?: string; locator?: Locator; partial?: boolean }
type Translate = (key: Message) => string;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function sourceBody(part: SourcePart, budget: ReturnType<typeof markdownBudget>) {
  const value = part.excerpt ?? '';
  // A cell or JSON value is a literal datum. Prose accepts Markdown within its own locator.
  if (part.locator?.kind === 'table' || part.locator?.kind === 'json') {
    const body = el('div', 'source-page-text');
    body.append(el('p', undefined, value));
    return body;
  }
  const body = markdownContent(value, { preserveSoftBreaks: true, preserveListNumbers: true }, budget);
  body.classList.add('source-page-text');
  return body;
}

export function sourceReader(parts: SourcePart[], t: Translate, state: SourceReadingState) {
  const reader = el('section', 'source-document');
  reader.setAttribute('aria-label', t('parsedContent'));
  const pdf = parts.length > 0 && parts.every(part => part.locator?.kind === 'pdf');
  if (!pdf) {
    const budget = markdownBudget();
    for (const part of parts) {
      const block = el('section', 'source-text-block');
      const label = el('h3', 'source-part-label', part.label);
      if (part.partial) label.append(el('span', 'badge', t('excerpt')));
      block.append(label, sourceBody(part, budget));
      reader.append(block);
    }
    if (!parts.length) reader.append(el('p', 'meta', t('noBody')));
    return reader;
  }
  reader.classList.add('source-document-pdf');
  const pages = new Map<number, SourcePart[]>();
  for (const part of parts) {
    const page = (part.locator as Extract<Locator, { kind: 'pdf' }>).page;
    const blocks = pages.get(page);
    if (blocks) blocks.push(part);
    else pages.set(page, [part]);
  }
  const ordered = [...pages.keys()].sort((a, b) => a - b);
  if (!pages.has(state.page)) state.page = ordered[0];
  const toolbar = el('nav', 'source-pagination'); toolbar.setAttribute('aria-label', t('pageNavigation'));
  const select = el('select', 'source-page-select'); select.setAttribute('aria-label', t('pageNavigation'));
  const loaded = t('loadedPages').replace('{count}', String(ordered.length));
  select.title = loaded;
  select.setAttribute('aria-description', loaded);
  const label = (page: number) => t('pdfPage').replace('{page}', String(page));
  for (const page of ordered) { const option = el('option', undefined, label(page)); option.value = String(page); select.append(option); }
  const sheet = el('article', 'source-page');
  const change = (page: number) => {
    if (!pages.has(page)) return;
    state.page = page; render();
    reader.scrollIntoView({ block: 'start' });
  };
  const control = (key: Message, direction: number, path: string) => {
    const button = el('button', 'reader-action'); button.type = 'button';
    button.title = t(key); button.setAttribute('aria-label', t(key)); button.append(icon(path));
    button.addEventListener('click', () => change(ordered[ordered.indexOf(state.page) + direction]));
    return button;
  };
  const previous = control('previousPage', -1, 'previousPage');
  const next = control('nextPage', 1, 'nextPage');
  select.addEventListener('change', () => change(Number(select.value)));
  const excerpt = el('span', 'badge source-page-excerpt', t('excerpt'));
  const controls = el('div', 'source-page-controls');
  controls.append(previous, select, next);
  toolbar.append(el('span', 'source-format', 'PDF'), excerpt, controls);
  function render() {
    const index = ordered.indexOf(state.page);
    select.value = String(state.page); previous.disabled = index === 0; next.disabled = index === ordered.length - 1;
    const blocks = pages.get(state.page)!;
    excerpt.hidden = !blocks.some(part => part.partial);
    sheet.setAttribute('aria-label', label(state.page));
    const budget = markdownBudget();
    sheet.replaceChildren(...blocks.map(part => sourceBody(part, budget)));
  }
  render(); reader.append(toolbar, sheet);
  return reader;
}
