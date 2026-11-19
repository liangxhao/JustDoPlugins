import { render as renderKatex } from 'katex';
import { idSchema } from '../contracts';
import { markdownBlocks, markdownInline, MAX_MATH_LENGTH } from '../markdown-syntax';
import { mermaidFlow } from './mermaid-flow';

const MAX_MATH_EXPRESSIONS = 32;
const MAX_MATH_CHARACTERS = 8192;
const MAX_ARCHIVED_IMAGES = 24;
const MAX_DIAGRAMS = 8;

function linkDestination(value: string): string | undefined {
  // Do not normalize relative or whitespace-obfuscated destinations into URLs.
  if (!/^(?:https?:\/\/|mailto:)/i.test(value) || /[\s\u0000-\u001f\u007f\\]/.test(value)) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname) return url.href;
    if (url.protocol === 'mailto:' && url.pathname) return url.href;
  } catch { /* Invalid destinations remain readable text. */ }
  return;
}

/** Bounded Markdown with inert text, local MathML and opt-in archived image placeholders. */
export function markdownContent(text: string, options: { wikiLinks?: boolean; archivedImages?: boolean } = {}): HTMLElement {
  const root = document.createElement('div'); root.className = 'markdown';
  const wikiLinks = options.wikiLinks === true, inline = markdownInline(wikiLinks);
  let mathRemaining = MAX_MATH_EXPRESSIONS, mathCharacters = MAX_MATH_CHARACTERS, imageRemaining = MAX_ARCHIVED_IMAGES, diagramsRemaining = MAX_DIAGRAMS;
  const formula = (source: string, displayMode: boolean): HTMLElement | undefined => {
    if (!source.trim() || source.length > MAX_MATH_LENGTH || source.length > mathCharacters || !mathRemaining) return;
    mathRemaining--; mathCharacters -= source.length;
    const wrapper = document.createElement('span');
    wrapper.className = displayMode ? 'markdown-math markdown-math-display' : 'markdown-math';
    try {
      renderKatex(source, wrapper, { displayMode, output: 'mathml', trust: false, throwOnError: true, strict: 'error', maxExpand: 128, maxSize: 16 });
      return wrapper;
    } catch { return; }
  };
  const appendInline = (parent: HTMLElement, value: string) => {
    const tokens = inline(value);
    let next = tokens.next();
    while (!next.done) {
      const { before, text, groups, link } = next.value;
      const { dollarMath, parenMath, escaped, code, wiki, image, alt, imageDestination, label, destination, bold, boldAlt, deleted, italic, italicAlt } = groups;
      if (before) parent.append(before);
      const math = dollarMath ?? parenMath;
      if (math !== undefined) parent.append(formula(math, false) ?? text);
      else if (escaped) parent.append(escaped);
      else if (link) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'wiki-page-link'; button.textContent = link.label;
        if (link.target.kind === 'id') button.dataset.wikiPageId = link.target.value;
        else button.dataset.wikiPageTitle = link.target.value;
        parent.append(button);
      } else if (image) {
        const source = options.archivedImages && imageRemaining > 0 && /^knowledge:\/\/sources\/([0-9a-f-]{36})$/i.exec(imageDestination);
        if (source && source[0] === imageDestination && idSchema.safeParse(source[1]).success) {
          imageRemaining--;
          const placeholder = document.createElement('span');
          placeholder.className = 'wiki-image-source'; placeholder.dataset.wikiImageSource = source[1].toLowerCase();
          placeholder.textContent = alt; parent.append(placeholder);
        } else parent.append(text);
      } else if (wiki) parent.append(text);
      else if (label !== undefined) {
        const href = linkDestination(destination);
        if (href) {
          const anchor = document.createElement('a');
          anchor.textContent = label; anchor.href = href; anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer'; anchor.referrerPolicy = 'no-referrer';
          parent.append(anchor);
        } else parent.append(text);
      } else {
        const strong = bold ?? boldAlt;
        const element = document.createElement(code !== undefined ? 'code' : strong !== undefined ? 'strong' : deleted !== undefined ? 'del' : 'em');
        element.textContent = code ?? strong ?? deleted ?? italic ?? italicAlt;
        parent.append(element);
      }
      next = tokens.next();
    }
    if (next.value) parent.append(next.value);
  };
  const codeBlock = (value: string, hint?: string, closed = false) => {
    if (closed && hint === 'mermaid' && diagramsRemaining > 0) {
      diagramsRemaining--;
      const graphic = mermaidFlow(value);
      if (graphic) { root.append(graphic); return; }
    }
    const pre = document.createElement('pre'), content = document.createElement('code');
    content.textContent = value; pre.append(content);
    if (hint) {
      const wrapper = document.createElement('div'), label = document.createElement('span');
      wrapper.className = 'markdown-code-block'; label.className = 'markdown-code-language';
      label.textContent = hint; content.className = `language-${hint}`;
      wrapper.append(label, pre); root.append(wrapper);
    } else root.append(pre);
  };
  let list: HTMLUListElement | HTMLOListElement | undefined;
  for (const block of markdownBlocks(text, wikiLinks)) {
    if (block.kind !== 'item') list = undefined;
    switch (block.kind) {
      case 'blank': break;
      case 'rule': root.append(document.createElement('hr')); break;
      case 'code': codeBlock(block.value, block.language, block.closed); break;
      case 'math': {
        const rendered = formula(block.source, true);
        if (rendered) root.append(rendered);
        else {
          const plain = document.createElement('p');
          plain.className = 'markdown-math-fallback'; plain.textContent = block.value; root.append(plain);
        }
        break;
      }
      case 'heading':
      case 'paragraph':
      case 'quote': {
        const tag = block.kind === 'heading' ? `h${Math.min(6, Math.max(3, block.level + 1))}` : block.kind === 'quote' ? 'blockquote' : 'p';
        const element = document.createElement(tag); appendInline(element, block.value); root.append(element);
        break;
      }
      case 'item': {
        const type = block.ordered ? 'OL' : 'UL';
        if (!list || list.tagName !== type) { list = document.createElement(block.ordered ? 'ol' : 'ul'); root.append(list); }
        const li = document.createElement('li');
        if (block.checked !== undefined) {
          const checkbox = document.createElement('input'), label = document.createElement('span');
          checkbox.type = 'checkbox'; checkbox.checked = block.checked; checkbox.disabled = true;
          checkbox.setAttribute('aria-label', block.value); li.className = 'markdown-task';
          appendInline(label, block.value); li.append(checkbox, label);
        } else appendInline(li, block.value);
        list.append(li); break;
      }
      case 'table': {
        const wrapper = document.createElement('div'), table = document.createElement('table');
        const head = document.createElement('thead'), body = document.createElement('tbody');
        wrapper.className = 'markdown-table-scroll'; wrapper.tabIndex = 0;
        const row = (values: string[], heading = false) => {
          const tr = document.createElement('tr');
          for (let column = 0; column < block.header.length; column++) {
            const cell = document.createElement(heading ? 'th' : 'td');
            if (heading) cell.setAttribute('scope', 'col');
            const format = block.divider[column];
            if (format.endsWith(':')) cell.style.textAlign = format.startsWith(':') ? 'center' : 'right';
            else if (format.startsWith(':')) cell.style.textAlign = 'left';
            appendInline(cell, values[column] ?? ''); tr.append(cell);
          }
          return tr;
        };
        head.append(row(block.header, true));
        for (const values of block.rows) body.append(row(values));
        table.append(head, body); wrapper.append(table); root.append(wrapper);
        break;
      }
    }
  }
  return root;
}
