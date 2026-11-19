import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../plugins/extensions/knowledge-wiki/package.json', import.meta.url));
const { zipSync, strToU8 } = require('fflate');
const bundled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/extractors.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { extractSource } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const extract = (name, text, mimeType = 'application/octet-stream') => extractSource({ name, mimeType, bytes: strToU8(text) });
const zipped = (name, files) => extractSource({ name, mimeType: 'application/zip', bytes: zipSync(Object.fromEntries(Object.entries(files).map(([k,v]) => [k, strToU8(v)]))) });

test('knowledge extraction: Unicode text and literal table ranges are preserved', () => {
  const text = extract('notes.md', '# 中文知识\n来源引用。');
  assert.equal(text.status, 'complete');
  assert.equal(text.blocks[0].locator.startLine, 1);
  const csv = extract('data.csv', '项目,备注\r\nA,"第一行\n第二行"\r\nB,"包含""引号"""');
  assert.equal(csv.status, 'complete');
  assert.equal(csv.blocks.find(b => b.locator.range === 'B2').text, '第一行\n第二行');
  assert.equal(csv.blocks.find(b => b.locator.range === 'B3').text, '包含"引号"');
  assert.equal(extract('bad.csv', 'A,"not closed').status, 'failed');
});
test('knowledge extraction: JSON pointers and inert HTML never execute document code', () => {
  const json = extract('data.json', '{"a/b":{"~x":12}}');
  assert.equal(json.blocks[0].locator.pointer, '/a~1b/~0x');
  assert.equal(extract('bad.json', '{').status, 'failed');
  const html = extract('page.html', '<h1>Title</h1><script>throw new Error("EXECUTED")</script><p>Facts &amp; evidence</p>');
  assert.equal(html.status, 'partial');
  assert.ok(html.blocks.some(b => b.text.includes('Facts & evidence')));
  assert.ok(!html.blocks.some(b => b.text.includes('EXECUTED')));
  const raw = extract('raw.html', '<script>if (a < b) run();</script><style>.x{content:"<"}</style><p>Actual evidence</p>');
  assert.equal(raw.blocks[0].text,'Actual evidence');
});
test('knowledge extraction: DOCX keeps document/table order, literal text and paragraph positions', () => {
  const result = zipped('Word.DOCX', {
    'word/document.xml': `<w:document xmlns:w="urn:word"><w:body>
      <w:p><w:r><w:t>中文 &amp; facts </w:t><w:tab/><w:t>表格前</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格内容</w:t><w:br/><w:t>第二行</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p/><w:p><w:del><w:r><w:delText>Deleted</w:delText></w:r></w:del><w:r><w:instrText>Field command</w:instrText><w:t>表格后</w:t></w:r></w:p>
    </w:body></w:document>`,
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.method, 'builtin-docx');
  assert.deepEqual(result.blocks.map(block => [block.locator.kind, block.locator.paragraph, block.text]), [
    ['docx', 1, '中文 & facts \t表格前'], ['docx', 2, '表格内容\n第二行'], ['docx', 4, '表格后'],
  ]);
  assert.equal(zipped('unsafe.docx', { 'word/document.xml': '<!DOCTYPE document><document/>' }).status, 'failed');
});

test('knowledge extraction: ODT walks body, headings, tables and lists in document order', () => {
  const result = zipped('Writer.ODT', {
    'content.xml': `<o:document-content xmlns:o="urn:office" xmlns:t="urn:text" xmlns:b="urn:table"><o:body><o:text>
      <t:tracked-changes><t:p>Hidden tracked text</t:p></t:tracked-changes>
      <t:h>中文 &amp; title</t:h><t:p>Prefix<t:s t:c="2"/><t:span>inline</t:span><t:tab/>suffix</t:p>
      <b:table><b:table-header-rows><b:table-row><b:table-cell><t:p>Table<t:line-break/>cell</t:p></b:table-cell></b:table-row></b:table-header-rows></b:table>
      <t:p/><t:list><t:list-item><t:p>Listed <t:a>evidence</t:a></t:p></t:list-item></t:list>
    </o:text></o:body></o:document-content>`,
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.method, 'builtin-odt');
  assert.deepEqual(result.blocks.map(({ locator, text }) => [locator.kind, locator.description, text]), [
    ['unlocated', 'ODT · content.xml · paragraph 1', '中文 & title'],
    ['unlocated', 'ODT · content.xml · paragraph 2', 'Prefix  inline\tsuffix'],
    ['unlocated', 'ODT · content.xml · paragraph 3', 'Table\ncell'],
    ['unlocated', 'ODT · content.xml · paragraph 5', 'Listed evidence'],
  ]);
  assert.equal(zipped('invalid.odt', { 'content.xml': '<!DOCTYPE fake><fake/>' }).status, 'failed');
  assert.equal(zipped('missing.odt', { 'styles.xml': '<styles/>' }).status, 'failed');
});

const epubContainer = (path = 'OPS/book.opf') => `<container xmlns="urn:epub"><rootfiles><rootfile full-path="${path}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
test('knowledge extraction: EPUB uses the OPF spine and extracts inert archive-local chapter body text', () => {
  const book = zipped('Book.EPUB', {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': epubContainer(),
    'OPS/book.opf': `<package xmlns="urn:opf"><manifest>
      <item id="one" href="Text/Chapter%20One.xhtml" media-type="application/xhtml+xml"/>
      <item id="two" href="../Text/Second.xhtml" media-type="application/xhtml+xml"/>
      <item id="remote" href="https://example.invalid/text.xhtml" media-type="application/xhtml+xml"/>
      <item id="outside" href="%2e%2e/%2e%2e/outside.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="two"/><itemref idref="remote"/><itemref idref="outside"/><itemref idref="one"/></spine></package>`,
    'OPS/Text/Chapter One.xhtml': `<html><head><title>Metadata outside chapter body</title></head><body><p>First in manifest &amp; second in reader.</p><p>Another paragraph</p></body></html>`,
    'Text/Second.xhtml': `<x:html xmlns:x="http://www.w3.org/1999/xhtml"><x:body><x:script src="https://example.invalid/code"/><x:script><![CDATA[const fake = '</x:script>'; throw new Error('SCRIPT OMITTED')]]></x:script><x:p>第二章</x:p><x:style>.never {}</x:style></x:body></x:html>`,
    'outside.xhtml': '<html><body><p>Outside attempted directory</p></body></html>',
  });
  assert.equal(book.status, 'partial');
  assert.equal(book.method, 'builtin-epub');
  assert.ok(book.warnings.some(warning => /entries were skipped/.test(warning)));
  assert.deepEqual(book.blocks.map(({ locator, text }) => [locator.kind, locator.heading, locator.paragraph, text]), [
    ['web', 'EPUB · 1 · Text/Second.xhtml', 1, '第二章'],
    ['web', 'EPUB · 4 · OPS/Text/Chapter One.xhtml', 1, 'First in manifest & second in reader.'],
    ['web', 'EPUB · 4 · OPS/Text/Chapter One.xhtml', 2, 'Another paragraph'],
  ]);
});

test('knowledge extraction: EPUB rejects an escaping container or malformed manifest', () => {
  const escaping = zipped('escaping.epub', { 'META-INF/container.xml': epubContainer('../outside.opf'), 'outside.opf': '<package/>' });
  assert.equal(escaping.status, 'failed');
  assert.match(escaping.warnings.join(' '), /escapes archive/);
  const malformed = zipped('malformed.epub', { 'META-INF/container.xml': epubContainer(), 'OPS/book.opf': '<package><manifest></package>' });
  assert.equal(malformed.status, 'failed');
  assert.match(malformed.warnings.join(' '), /Invalid XML/);
});

test('knowledge extraction: known UTF-8 text, MIME parameters and structured aliases', () => {
  for (const name of ['outline.org', 'outline.rst', 'outline.log']) {
    assert.equal(extract(name, '证据').blocks[0].locator.startLine, 1);
  }
  assert.equal(extract('no-extension', 'name\tamount', 'TEXT/TAB-SEPARATED-VALUES; charset=UTF-8').blocks[1].locator.range, 'B1');
  assert.equal(extract('capture', '{"label":"evidence"}', 'application/ld+json; charset=utf-8').blocks[0].locator.pointer, '/label');
  assert.equal(extract('capture.txt', '{"label":"evidence"}', 'application/json').blocks[0].locator.pointer, '/label');
  assert.equal(extract('capture.md', '<p>visible</p><script>alert(1)</script>', 'text/html').blocks[0].text, 'visible');
  assert.equal(extract('archive.bin', 'This type is unknown.').status, 'unsupported');
});
test('knowledge extraction: unsupported PDF and binary originals are not claimed as understood', () => {
  assert.equal(extract('paper.pdf', '%PDF-1.7').status, 'unsupported');
  const binary = extractSource({ name: 'unknown.bin', mimeType: 'application/octet-stream', bytes: new Uint8Array([0xff,0xfe]) });
  assert.ok(['unsupported','failed'].includes(binary.status));
  assert.equal(binary.blocks.length, 0);
  assert.equal(extractSource({ name:'big.txt', mimeType:'text/plain', bytes:new Uint8Array(32*1024*1024+1) }).status, 'failed');
});
test('knowledge extraction: block limits are visible as partial rather than silently complete', () => {
  const result = extract('large.csv', Array.from({length:250}, (_, i) => `item ${i}`).join('\n'));
  assert.equal(result.status, 'partial');
  assert.equal(result.blocks.length, 200);
});
test('knowledge extraction: XLSX sheet identity, real cell coordinates and formula cache preserved', () => {
  const result = zipped('sample.xlsx', {
    'xl/workbook.xml': '<workbook xmlns:r="r"><workbookPr date1904="1"/><sheets><sheet name="财务" sheetId="7" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>金额</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="B1" t="s"><v>0</v></c></row><row r="2"><c r="B2"><f>SUM(C2:D2)</f><v>15</v></c></row></sheetData></worksheet>',
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.blocks[0].text, '金额');
  assert.equal(result.blocks[0].locator.sheet, '财务');
  assert.equal(result.blocks[0].locator.sheetId, '7');
  assert.equal(result.blocks[1].locator.range, 'B2');
  assert.equal(result.blocks[1].locator.dateSystem, '1904');
  assert.match(result.blocks[1].text, /Cached value: 15/);
});
test('knowledge extraction: PPTX presentation order and speaker notes retained', () => {
  const result = zipped('slides.pptx', {
    'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId9"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId9" Target="slides/slide3.xml"/></Relationships>',
    'ppt/slides/slide3.xml': '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="4"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>主题知识</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    'ppt/slides/_rels/slide3.xml.rels': '<Relationships><Relationship Id="notes" Type="http://schema/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide1.xml': '<notes><p><t>演讲备注</t></p></notes>',
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.blocks[0].text, '主题知识');
  assert.equal(result.blocks[0].locator.slide, 1);
  assert.equal(result.blocks[0].locator.shape, '4');
  assert.equal(result.blocks[1].locator.notes, true);
});
test('knowledge extraction: dangerous XML, archive traversal and decompression bombs rejected', () => {
  assert.equal(zipped('bad.xlsx', {'../outside':'x'}).status, 'failed');
  assert.equal(zipped('bad.xlsx', {'xl/workbook.xml':'<!DOCTYPE x [<!ENTITY boom "x">]><workbook/>','xl/_rels/workbook.xml.rels':'<Relationships/>'}).status, 'failed');
  assert.equal(zipped('bad.xlsx', Object.fromEntries(Array.from({length:513}, (_,i)=>[`f${i}`, 'x']))).status, 'failed');
  const bomb = extractSource({ name:'bomb.xlsx', mimeType:'application/zip', bytes:zipSync({'bomb.txt':new Uint8Array(33*1024*1024)}) });
  assert.equal(bomb.status, 'failed');
  assert.ok(bomb.warnings.some(w => w.includes('32 MiB')));
});

test('knowledge extraction: serialized budget and malformed markup remain bounded', () => {
  const csv = extract('big.csv', Array.from({length:60},()=> 'x'.repeat(11000)).join('\n'));
  assert.equal(csv.status,'partial');
  const unicode = extract('unicode.txt','A'.repeat(11999)+'🚀Z');
  assert.ok(unicode.blocks.every(b=>b.text.isWellFormed()));
  assert.ok(Buffer.byteLength(JSON.stringify(csv.blocks)) <= 512*1024);
  const start = performance.now();
  assert.equal(extract('bad.html','<'.repeat(1024*1024)).status,'partial');
  assert.equal(extract('raw-bad.html','<script>' + '</scriptx '.repeat(100000) + '>').status,'partial');
  assert.ok(performance.now()-start < 2000);
});

test('knowledge extraction: Office entities, unresolved formulas and CRC corruption', () => {
  const files = {
    'xl/workbook.xml':'<workbook><workbookPr date1904="true"/><sheets><sheet name="R&amp;D &#x4E2D;&#25991;" sheetId="1" r:id="s"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="s" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="A1"><f>A2&gt;0</f><v>1</v></c><c r="B1"><f t="shared" si="0"/><v>2</v></c></row></sheetData></worksheet>'
  };
  const result = zipped('book.xlsx',files);
  assert.equal(result.blocks[0].locator.sheet,'R&D 中文');
  assert.equal(result.blocks[0].locator.formula,'A2>0');
  assert.equal(result.blocks[0].locator.dateSystem,'1904');
  assert.equal(result.blocks[1].locator.cached,true);
  assert.ok(result.warnings.some(w=>w.includes('unresolved')));
  const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(v)])),{level:0});
  const index = Buffer.from(bytes).indexOf(Buffer.from('A2&gt;0')); bytes[index] = 66;
  const corrupt = extractSource({name:'bad.xlsx',mimeType:'application/zip',bytes});
  assert.equal(corrupt.status,'failed'); assert.match(corrupt.warnings.join(' '),/checksum/);
});


test('knowledge extraction: empty readable output never claims complete understanding', () => {
  for (const [name,text] of [['blank.md',' \n\t'],['empty.json','{}'],['empty.html','<script>hidden()</script>']]) {
    const result = extract(name,text); assert.equal(result.status,'partial'); assert.equal(result.blocks.length,0); assert.ok(result.warnings.length);
  }
});


test('knowledge extraction: many short Markdown lines have bounded processing time and coverage', () => {
  const input = 'a\n'.repeat(4*1024*1024);
  const start = performance.now(); const result = extract('many-lines.md',input);
  assert.equal(result.status,'partial'); assert.ok(result.blocks.length <= 200);
  assert.equal(result.blocks[0].locator.startLine,1);
  assert.equal(result.blocks[1].locator.startLine,result.blocks[0].locator.endLine+1);
  assert.ok(performance.now()-start < 10000);
});
