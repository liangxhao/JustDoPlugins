import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const bundled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/ui/source-reader.ts'], bundle: true, platform: 'browser', format: 'esm', write: false });
const { sourceReader } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const translate = key => ({ parsedContent: '解析内容', excerpt: '摘录', pageNavigation: '页码', previousPage: '上一页', nextPage: '下一页', pdfPage: '第 {page} 页', loadedPages: '已载入 {count} 页' })[key] ?? key;

test('source reader renders prose Markdown, preserves soft breaks, and keeps remote or structured content inert', () => {
  const window = new JSDOM('<!doctype html><body>').window;
  const previous = globalThis.document; globalThis.document = window.document;
  try {
    const reader = sourceReader([
      { label: '行 1–5', excerpt: '<script>unsafe()</script>\n\nOriginal **evidence**.\nSecond line.\n\n![External](https://example.invalid/image.png)', partial: true },
      { label: 'cell', locator: { kind: 'table', sheet: 'Values', range: 'A1' }, excerpt: '**literal cell value**' },
      { label: 'field', locator: { kind: 'json', pointer: '/value' }, excerpt: '**literal JSON value**' },
    ], translate, { key: '', page: 0 });
    assert.equal(reader.querySelector('.badge').textContent, '摘录');
    assert.equal(reader.querySelectorAll('script,img,.wiki-page-link').length, 0);
    assert.equal(reader.querySelectorAll('.source-page-text strong').length, 1);
    assert.equal(reader.querySelector('.source-page-text strong').parentElement.textContent, 'Original evidence.\nSecond line.');
    assert.deepEqual([...reader.querySelectorAll('.source-page-text:not(.markdown)')].map(node => node.textContent), ['**literal cell value**', '**literal JSON value**']);
    assert.match(reader.textContent, /<script>unsafe\(\)<\/script>/);
  } finally { globalThis.document = previous; window.close(); }
});

test('source reader groups multiple fragments by their physical PDF page and marks partial evidence', () => {
  const window = new JSDOM('<!doctype html><body>').window;
  const previous = globalThis.document; globalThis.document = window.document;
  try {
    const parts = [
      { label: 'first', locator: { kind: 'pdf', page: 3 }, excerpt: '**First fragment.**\n\n17. First reference\n21. Second reference' },
      { label: 'second', locator: { kind: 'pdf', page: 3 }, excerpt: 'Second fragment.', partial: true },
      { label: 'later', locator: { kind: 'pdf', page: 5 }, excerpt: 'Later page.' },
    ];
    const state = { key: '', page: 3 };
    const reader = sourceReader(parts, translate, state);
    assert.equal(reader.querySelectorAll('option').length, 2);
    const sheet = reader.querySelector('.source-page');
    const select = reader.querySelector('.source-page-select');
    assert.equal(sheet.getAttribute('aria-label'), '第 3 页');
    assert.equal(reader.querySelectorAll(':scope > .source-pagination').length, 1);
    assert.equal(reader.classList.contains('source-document-pdf'), true);
    assert.equal(reader.querySelectorAll('.source-page-heading,.source-page-count').length, 0);
    assert.equal(select.title, '已载入 2 页');
    assert.equal(select.getAttribute('aria-description'), '已载入 2 页');
    assert.equal(reader.querySelector('.badge').textContent, '摘录');
    assert.equal(reader.querySelectorAll('.source-page-text').length, 2);
    assert.equal(reader.querySelector('.source-page-text strong').textContent, 'First fragment.');
    assert.equal(reader.querySelector('.source-page-text ol').start, 17);
    assert.deepEqual([...reader.querySelectorAll('.source-page-text li')].map(item => item.value), [17, 21]);
    assert.doesNotMatch(reader.querySelector('.source-page').textContent, /Later page/);
    assert.equal(state.page, 3);
  } finally { globalThis.document = previous; window.close(); }
});

test('source reader preserves PDF navigation identity, focus and exact physical-page boundaries', () => {
  const window = new JSDOM('<!doctype html><body>').window;
  window.HTMLElement.prototype.scrollIntoView = function () {};
  const previous = globalThis.document; globalThis.document = window.document;
  try {
    const parts = [
      { label: 'preview', locator: { kind: 'pdf', page: 3 }, excerpt: '<b>Original fragment.</b>', partial: true },
      { label: 'complete', locator: { kind: 'pdf', page: 5 }, excerpt: 'Final physical page.' },
    ];
    const original = JSON.stringify(parts), state = { key: 'same-extraction', page: 3 };
    const reader = sourceReader(parts, translate, state); window.document.body.append(reader);
    const sheet = reader.querySelector('.source-page'), nav = reader.querySelector('.source-pagination');
    const select = reader.querySelector('select'), previousPage = nav.querySelector('[aria-label="上一页"]'), nextPage = nav.querySelector('[aria-label="下一页"]');
    assert.equal(previousPage.disabled, true); assert.equal(nextPage.disabled, false);
    select.focus(); select.value = '5'; select.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(state.page, 5); assert.equal(sheet.getAttribute('aria-label'), '第 5 页');
    assert.equal(reader.querySelector('.source-pagination'), nav); assert.equal(reader.querySelector('select'), select);
    assert.equal(window.document.activeElement, select, 'Page changes keep the active control mounted.');
    assert.equal(previousPage.disabled, false); assert.equal(nextPage.disabled, true);
    assert.equal([...nav.querySelectorAll('.badge')].filter(badge => !badge.hidden).length, 0);
    assert.match(sheet.textContent, /Final physical page/); assert.doesNotMatch(sheet.textContent, /Original fragment/);
    nextPage.click(); assert.equal(state.page, 5, 'The last page cannot wrap around or read an unprovided physical page.');
    previousPage.click(); assert.equal(state.page, 3); assert.equal(sheet.getAttribute('aria-label'), '第 3 页');
    assert.equal([...nav.querySelectorAll('.badge')].filter(badge => !badge.hidden).length, 1);
    assert.equal(sheet.querySelectorAll('b').length, 0); assert.match(sheet.textContent, /<b>Original fragment\.<\/b>/);
    assert.equal(JSON.stringify(parts), original);
    assert.doesNotMatch(reader.textContent, /已载入/);
  } finally { globalThis.document = previous; window.close(); }
});
