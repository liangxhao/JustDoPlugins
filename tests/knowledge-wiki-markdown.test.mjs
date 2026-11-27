import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { chromium } from 'playwright';

const bundled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/ui/markdown.ts'], bundle: true, platform: 'browser', format: 'esm', write: false });
const { markdownContent } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
function render(text, check, options) {
  const window = new JSDOM('<!doctype html><body>').window;
  const previous = globalThis.document; globalThis.document = window.document;
  try { const root = markdownContent(text, options); window.document.body.append(root); check(root, window); }
  finally { globalThis.document = previous; window.close(); }
}

test('Markdown preserves inert formatting and renders added reading elements', () => {
  render('# Title\n\n**bold** and *italic*, `code`, ~~removed~~ and \\*literal\\*.\n\n> quoted\n\n- [ ] Pending **work**\n- [x] Done\n- [X] Done too\n\n1. Ordered\n\n---\n***\n___', root => {
    assert.equal(root.querySelector('h3').textContent, 'Title');
    assert.equal(root.querySelector('strong').textContent, 'bold');
    assert.equal(root.querySelector('em').textContent, 'italic');
    assert.equal(root.querySelector('code').textContent, 'code');
    assert.equal(root.querySelector('del').textContent, 'removed');
    assert.equal(root.querySelector('blockquote').textContent, 'quoted');
    assert.match(root.textContent, /\*literal\*/);
    assert.equal(root.querySelectorAll('hr').length, 3);
    assert.equal(root.querySelector('ol li').textContent, 'Ordered');
    const tasks = [...root.querySelectorAll('.markdown-task input')];
    assert.deepEqual(tasks.map(input => [input.checked, input.disabled]), [[false, true], [true, true], [true, true]]);
    tasks[0].click(); assert.equal(tasks[0].checked, false);
    assert.equal(tasks[0].getAttribute('aria-label'), 'Pending **work**');
  });
});

test('Markdown tables retain escaped/code pipes, align columns and leave malformed rows readable', () => {
  render('| Left | Center | Right |\n| :--- | :---: | ---: |\n| a\\|b | `c|d` | **value** |\n| fewer |\n| extra | cell | is | kept |\n\nOne | paragraph\n--- | invalid', root => {
    const table = root.querySelector('table');
    assert.equal(table.parentElement.className, 'markdown-table-scroll');
    assert.equal(table.parentElement.tabIndex, 0);
    assert.deepEqual([...table.querySelectorAll('th')].map(cell => [cell.textContent, cell.style.textAlign, cell.getAttribute('scope')]), [['Left', 'left', 'col'], ['Center', 'center', 'col'], ['Right', 'right', 'col']]);
    assert.deepEqual([...table.querySelectorAll('tbody tr:first-child td')].map(cell => cell.textContent), ['a|b', 'c|d', 'value']);
    assert.deepEqual([...table.querySelectorAll('tbody tr:last-child td')].map(cell => cell.textContent), ['fewer', '', '']);
    assert.match(root.textContent, /\| extra \| cell \| is \| kept \|/);
    assert.match(root.textContent, /One \| paragraph --- \| invalid/);
  });
});

test('Markdown reads saved research punctuation while keeping literal code and backslashes', () => {
  const body = String.raw`- Applications\: retrieval\, multimodal RAG\, and virtual\-environment use\.`;
  const code = String.raw`C:\reports\part\-a\.md`;
  render(body + '\n\n`' + code + '`\n\n' + String.raw`literal \\: and \\#`, root => {
    assert.equal(root.querySelector('li').textContent, 'Applications: retrieval, multimodal RAG, and virtual-environment use.');
    assert.equal(root.querySelector('code').textContent, code);
    assert.equal(root.querySelector('p:last-child').textContent, String.raw`literal \: and \#`);
  });
});

test('Markdown links accept only explicit safe protocols and never activate embedded resources', () => {
  const unsafe = ['javascript:alert%281%29', 'data:text/html,hello', 'file:///secret', '//example.org', '/relative', 'https:\\example.org', 'https://example.org/white space', 'https://example.org/\u0001control', 'mailto:'];
  render('[web](https://example.org/path?q=hello#part) [plain](http://example.org) [mail](mailto:reader@example.org?subject=Hello)\n\n' + unsafe.map((url, i) => `[unsafe${i}](${url})`).join(' ') + '\n\n![image](https://example.org/image.png) <img src="https://example.org/pixel"> <script>bad()</script> `<a href=x>`', root => {
    const links = [...root.querySelectorAll('a')];
    assert.deepEqual(links.map(link => link.protocol), ['https:', 'http:', 'mailto:']);
    for (const link of links) {
      assert.equal(link.target, '_blank'); assert.equal(link.rel, 'noopener noreferrer');
      assert.equal(link.referrerPolicy, 'no-referrer');
    }
    assert.equal(root.querySelectorAll('img,script,iframe,object,embed,style').length, 0);
    assert.match(root.textContent, /!\[image\]/);
    for (let i = 0; i < unsafe.length; i++) assert.match(root.textContent, new RegExp(`unsafe${i}`));
    assert.match(root.textContent, /<script>bad\(\)<\/script>/);
  });
});

test('Markdown fences display inert language hints and require matching closing markers', () => {
  render('````ts\nconst a = "<img>";\n```\n[not a link](https://example.org)\n````\n\n~~~python\nprint("safe")\n~~~\n\n```<img>\nraw\n```', root => {
    assert.deepEqual([...root.querySelectorAll('.markdown-code-language')].map(node => node.textContent), ['ts', 'python']);
    assert.deepEqual([...root.querySelectorAll('pre code')].map(node => node.textContent), ['const a = "<img>";\n```\n[not a link](https://example.org)', 'print("safe")', 'raw']);
    assert.equal(root.querySelector('pre code').className, 'language-ts');
    assert.equal(root.querySelectorAll('a,img').length, 0);
  });
});

test('Markdown article links expose exact targets without turning code, embeds or nested syntax into actions', () => {
  const id = '401139df-0f03-4795-8835-49d10a7c3fb4';
  const syntax = [
    `[[ Topic Name ]] [[来源|中文标签]] [Stable](knowledge://pages/${id}) [External](https://example.com)`,
    '![[Embedded]] [[Outer [[Nested]] and [[Also nested]]]] [Outer [[Nested label]]](https://example.com)',
    '\\[[Escaped]] `[[Code]]` `` [[Outer code]] ` literal ``',
    '```md\n[[Fence]]\n```',
    `[Bad suffix](knowledge://pages/${id}/) [Bad query](knowledge://pages/${id}?x=1) [Wrong host](knowledge://files/${id})`,
    '| Link | Value |\n| --- | --- |\n| [[Table|Table label]] | Good |\n| [[Escaped pipe\\|Escaped label]] | Fine |',
  ].join('\n\n');
  render(syntax, root => {
    const links = [...root.querySelectorAll('.wiki-page-link')];
    assert.deepEqual(links.map(button => [button.tagName, button.type, button.dataset.wikiPageId, button.dataset.wikiPageTitle, button.textContent]), [
      ['BUTTON', 'button', undefined, 'Topic Name', 'Topic Name'],
      ['BUTTON', 'button', undefined, '来源', '中文标签'],
      ['BUTTON', 'button', id, undefined, 'Stable'],
      ['BUTTON', 'button', undefined, 'Table', 'Table label'],
      ['BUTTON', 'button', undefined, 'Escaped pipe', 'Escaped label'],
    ]);
    assert.equal(root.querySelectorAll('a').length, 1);
    assert.equal(root.querySelector('a').href, 'https://example.com/');
    assert.equal(root.querySelectorAll('tbody tr').length, 2);
    assert.match(root.textContent, /!\[\[Embedded\]\]/);
    assert.match(root.textContent, /\[\[Escaped\]\]/);
    assert.match(root.textContent, /Bad suffix.*Bad query.*Wrong host/);
    assert.deepEqual([...root.querySelectorAll('code')].map(code => code.textContent.trim()), ['[[Code]]', '[[Outer code]] ` literal', '[[Fence]]']);
  }, { wikiLinks: true });
  render(`[[Title]] [Stable](knowledge://pages/${id})`, root => {
    assert.equal(root.querySelectorAll('button,a').length, 0);
    assert.match(root.textContent, /\[\[Title\]\]/);
  });
});

test('Markdown renders local inline and display MathML and preserves code and currency', () => {
  const input = [
    String.raw`Inline $x_{1}^{2}$ and \(\frac{a}{b}\), $5 and $6. Escaped \$7.`,
    String.raw`$$\sum_{i=1}^n i$$`,
    String.raw`\[`, String.raw`\sqrt{2}`, String.raw`\]`,
    '`$z$`\n\n```tex\n$$f(x)$$\n```',
  ].join('\n\n').replace('\\[\n\n', '\\[\n').replace('\n\n\\]', '\n\\]');
  render(input, root => {
    const math = [...root.querySelectorAll('math')];
    assert.equal(math.length, 4);
    assert.deepEqual(math.map(item => item.getAttribute('display')), [null, null, 'block', 'block']);
    assert.ok(root.querySelector('msubsup') && root.querySelector('mfrac') && root.querySelector('msqrt'));
    assert.deepEqual([...root.querySelectorAll('code')].map(item => item.textContent), ['$z$', '$$f(x)$$']);
    assert.match(root.textContent, /\$5 and \$6\. Escaped \$7\./);
    assert.equal(root.querySelectorAll('link,style,script,img,iframe').length, 0);
  });
});

test('Markdown bounds formulas and keeps failed or untrusted TeX inert', () => {
  const unsafe = [String.raw`$\includegraphics{https://example.org/assets.png}$`, String.raw`$\href{https://example.org}{x}$`, String.raw`$\htmlId{page}{x}$`, String.raw`$\def\rec{\rec}\rec$`];
  render(unsafe.join(' · ') + '\n\n$$\\unsupportedCommand{x}$$', root => {
    assert.equal(root.querySelectorAll('img,a,script,iframe,[href],[src],#page').length, 0);
    assert.match(root.textContent, /\\def\\rec\{\\rec\}\\rec/);
    assert.equal(root.querySelector('.markdown-math-fallback').textContent, '$$\\unsupportedCommand{x}$$');
  });
  render(Array.from({ length: 40 }, () => '$x$').join(' '), root => {
    assert.equal(root.querySelectorAll('math').length, 32);
    assert.match(root.textContent, /\$x\$/);
  });
});

test('Markdown archived-image opt-in uses bounded inert source placeholders and exact alt text', () => {
  const id = '401139df-0f03-4795-8835-49d10a7c3fb4';
  const archived = `![  diagram <tag>  ](knowledge://sources/${id})`;
  const related = [`![escaped query](knowledge://sources/${id}?test=1)`, `![HTTP](https://example.com/image.png)`, '`' + archived + '`'];
  render([archived, ...related].join(' · '), root => {
    const placeholders = [...root.querySelectorAll('[data-wiki-image-source]')];
    assert.deepEqual(placeholders.map(item => [item.tagName, item.dataset.wikiImageSource, item.textContent]), [['SPAN', id, '  diagram <tag>  ']]);
    assert.equal(root.querySelectorAll('img,tag,a,[src],[href]').length, 0);
    assert.match(root.textContent, /!\[escaped query\]/);
    assert.equal(root.querySelector('code').textContent, archived);
  }, { archivedImages: true });
  render(archived, root => {
    assert.equal(root.querySelectorAll('[data-wiki-image-source]').length, 0);
    assert.equal(root.textContent, archived);
  });
  render(Array(30).fill(archived).join(' '), root => {
    assert.equal(root.querySelectorAll('[data-wiki-image-source]').length, 24);
  }, { archivedImages: true });
});

test('Markdown renders bounded Mermaid flows as inert local SVG and keeps other diagrams as code', () => {
  const fence = text => `\`\`\`mermaid\n${text}\n\`\`\``;
  const simple = 'flowchart TD\nA[起点] --> Check{继续?}\nCheck -->|是| B(完成)\nCheck -- 否 --> C["返回 [下一步]"]';
  const failures = [
    'sequenceDiagram\nAlice->>Bob: Hello',
    'flowchart LR\nA-->B-->A',
    'flowchart LR\nA-->B\nclick A "https://example.org"',
    'flowchart TB\n%%{init:{"theme":"base"}}%%\nA-->B',
    'flowchart TD\nA["<img src=x>"] --> B',
    'flowchart LR\nA--> |no closing delimiter B',
    `flowchart TD\n${Array.from({ length: 33 }, (_, index) => `N${index}`).join('\n')}`,
    `flowchart TD\n${Array.from({ length: 49 }, () => 'A-->B').join('\n')}`,
  ];
  render([fence(simple), ...failures.map(fence), '\`\`\`mermaid\nflowchart LR\nUnclosed-->End'].join('\n\n'), root => {
    const svg = root.querySelector('.markdown-mermaid svg');
    assert.equal(root.querySelectorAll('svg').length, 1);
    assert.equal(svg.getAttribute('role'), 'img');
    assert.equal(svg.querySelector('desc').textContent, simple);
    assert.equal(svg.querySelectorAll('g.mermaid-node').length, 4);
    assert.equal(svg.querySelectorAll('path.mermaid-edge').length, 3);
    assert.ok(svg.querySelector('g.mermaid-node polygon'));
    assert.ok(svg.querySelector('g.mermaid-node rect[rx="12"]'));
    assert.deepEqual([...svg.querySelectorAll('.mermaid-edge-label title')].map(node => node.textContent), ['是', '否']);
    assert.equal(root.querySelectorAll('svg script,svg a,svg image,svg foreignObject').length, 0);
    assert.deepEqual([...root.querySelectorAll('pre code')].map(node => node.textContent), [...failures, 'flowchart LR\nUnclosed-->End']);
  });
  render(Array(9).fill(fence('graph LR\nA-->B')).join('\n\n'), root => {
    assert.equal(root.querySelectorAll('.markdown-mermaid').length, 8);
    assert.equal(root.querySelectorAll('pre code').length, 1);
  });
});

test('Markdown bounds rich DOM while preserving content beyond token, table and line budgets', () => {
  const rows = ['| A | B |', '| --- | --- |', ...Array.from({ length: 700 }, (_, index) => `| row${index} | value |`)];
  render(rows.join('\n'), root => {
    assert.ok(root.querySelectorAll('th,td').length <= 512);
    assert.match(root.textContent, /row699/);
  });
  render(Array.from({ length: 1100 }, (_, index) => `[link${index}](https://example.org)`).join(' '), root => {
    assert.equal(root.querySelectorAll('a').length, 1000);
    assert.match(root.textContent, /\[link1099\]\(https:\/\/example.org\)/);
  });
  render(Array.from({ length: 2100 }, (_, index) => `# Line ${index}`).join('\n'), root => {
    assert.equal(root.querySelectorAll('h3').length, 2000);
    assert.match(root.querySelector('pre').textContent, /# Line 2099/);
  });
});

test('Markdown scrolls wide tables in a narrow browser view without loading embedded resources', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 600 } });
    const requests = [];
    await page.route('**/*', route => { requests.push(route.request().url()); return route.abort(); });
    const script = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/ui/markdown.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'KnowledgeMarkdown', write: false });
    await page.setContent('<!doctype html><style>body{margin:8px;--accent:#6564bd;--line:#d9dce4;--graph:#f2f3fa;--muted:#667085}</style>');
    await page.addStyleTag({ content: await readFile('plugins/extensions/knowledge-wiki/ui/markdown.css', 'utf8') });
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.evaluate(() => {
      const text = '| First | Second | Third | Fourth |\n| --- | --- | --- | --- |\n| Wide content | Other value | A third column | Last column |\n\n- [ ] Read only\n\n$$\\frac{5}{7}$$\n\n[[Next article]] [safe](https://example.org) ![image](https://example.org/image.png) <iframe src="https://example.org/frame"></iframe>\n\n\`\`\`mermaid\ngraph LR\nNode1-->Node2\n\`\`\`';
      document.body.append(KnowledgeMarkdown.markdownContent(text, { wikiLinks: true }));
    });
    const dimensions = await page.locator('.markdown-table-scroll').evaluate(node => ({ width: node.clientWidth, scrollWidth: node.scrollWidth, overflow: getComputedStyle(node).overflowX, documentWidth: document.documentElement.scrollWidth }));
    assert.equal(dimensions.overflow, 'auto');
    assert.ok(dimensions.scrollWidth > dimensions.width);
    assert.ok(dimensions.documentWidth <= 320, JSON.stringify(dimensions));
    const task = page.getByRole('checkbox');
    assert.equal(await task.isDisabled(), true);
    assert.equal(await page.locator('math mfrac').count(), 1);
    assert.equal(await page.locator('.markdown-mermaid').evaluate(node => node.scrollWidth > node.clientWidth), true);
    await page.getByRole('link', { name: 'safe' }).focus();
    assert.equal(await page.getByRole('link', { name: 'safe' }).evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
    const nextArticle = page.getByRole('button', { name: 'Next article' });
    await nextArticle.focus();
    assert.equal(await nextArticle.evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
    const originalUrl = page.url();
    await nextArticle.press('Enter');
    assert.equal(page.url(), originalUrl);
    assert.deepEqual(requests, []);
  } finally { await browser.close(); }
});
