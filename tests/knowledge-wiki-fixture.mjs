import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../plugins/extensions/knowledge-wiki/package.json', import.meta.url));
const { zipSync, strToU8 } = require('fflate');
const office = files => zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(value)])));

export async function knowledgeCall(client, name, args = {}) {
  const response = await client.callTool({ name, arguments: args });
  assert.ok(!response.isError, `${name}: ${JSON.stringify(response)}`);
  assert.equal(response.structuredContent.ok, true);
  assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 256 * 1024);
  return response.structuredContent;
}

/** Explicit synthetic fixtures; no user documents, real URLs or background tasks. */
export function knowledgeSources() {
  const values = [];
  for (let i = 0; i < 5; i++) values.push({ name: `领域笔记${i + 1}.md`, title: `知识笔记 ${i + 1}`, mimeType: 'text/markdown', text: `# 知识组织 ${i + 1}\n保留来源、引用定位和版本；新证据需要修订依据。` });
  for (let i = 0; i < 4; i++) values.push({ name: `评测数据${i + 1}.csv`, title: `检索评测 ${i + 1}`, mimeType: 'text/csv', text: '方法,数据口径,备注\n字面检索,中文短词,"知识、记忆\n保留原始字符串"\n图谱,引用关系,不把布局当证据' });
  for (let i = 0; i < 3; i++) values.push({ name: `评测配置${i + 1}.json`, title: `评测配置 ${i + 1}`, mimeType: 'application/json', text: JSON.stringify({ topic: '引用定位', evidence: { retained: true, method: 'synthetic fixture' }, sample: i }) });
  for (let i = 0; i < 3; i++) values.push({ name: `技术快照${i + 1}.html`, title: `技术快照 ${i + 1}`, mimeType: 'text/html', text: '<h1>增量知识</h1><script>throw "MUST NOT RUN"</script><p>知识更新应保留原始引用 &amp; 版本。</p><p>有限检索不等于完整覆盖。</p>' });
  for (let i = 0; i < 2; i++) values.push({ name: `架构评审${i + 1}.pptx`, title: `架构评审 ${i + 1}`, mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', bytes: office({
    'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="s1" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="4"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>Agent 知识归纳与版本引用</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  }) });
  for (let i = 0; i < 2; i++) values.push({ name: `引用清单${i + 1}.xlsx`, title: `引用清单 ${i + 1}`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: office({
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Results" sheetId="1" r:id="s1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="s1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>引用定位</t></is></c><c r="B1"><v>12</v></c></row><row r="2"><c r="B2"><f>B1+1</f><v>13</v></c></row></sheetData></worksheet>',
  }) });
  const stream = 'BT /F1 12 Tf 30 50 Td (Synthetic citation evidence) Tj ET';
  let pdf = '%PDF-1.4\n';
  const positions = [0];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  objects.forEach((value, i) => { positions.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${value}\nendobj\n`; });
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${positions.slice(1).map(value => `${String(value).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${start}\n%%EOF\n`;
  values.push({ name: '合成论文.pdf', title: '来源追溯论文', mimeType: 'application/pdf', bytes: Buffer.from(pdf) });
  return values;
}

export async function seedKnowledge(client) {
  const sources = [], anchors = [];
  for (const fixture of knowledgeSources()) {
    const { data: source } = await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: fixture.title, name: fixture.name, mimeType: fixture.mimeType,
      ...(fixture.bytes ? { base64: Buffer.from(fixture.bytes).toString('base64') } : { text: fixture.text }),
    });
    await knowledgeCall(client, 'source_extract', {
      operationId: randomUUID(), sourceVersionId: source.id, action: fixture.external ? 'attach' : 'run',
      ...(fixture.external ? { extraction: { method: 'synthetic-host-extractor', methodVersion: '1', status: 'partial', warnings: ['Synthetic supplied extraction; original semantics are reported.'], blocks: [{ id: 'pdf-p1', text: 'Synthetic citation evidence', locator: { kind: 'pdf', page: 1 } }] } } : {}),
    });
    const { data: detail } = await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id });
    assert.ok(detail.anchors.length, fixture.name);
    sources.push(detail.source); anchors.push(...detail.anchors);
  }
  const titles = ['Agent 记忆', '引用定位', '增量整理', '检索评测', '证据保留', '知识图谱', '原件版本', '领域综述'];
  const pageIds = titles.map(() => randomUUID());
  const initial = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
  const payload = {
    pages: titles.map((title, i) => ({ id: pageIds[i], expectedRevision: 0, title, markdown: `## ${title}\n\n本页归纳合成资料，保留确切原件与提取版本。\n\n知识、记忆和引用需要共同维护；图谱布局不代表证据。`, tags: ['合成验收'], citationIds: [anchors[i].id, anchors[anchors.length - 1 - i].id] })),
    relations: pageIds.slice(1).map((id, i) => ({ from: pageIds[0], to: id, kind: i === 2 ? 'contradicts' : 'related', anchorIds: [anchors[i].id] })),
  };
  const staged = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: initial.library.revision, payload });
  const candidate = staged.data;
  const committed = await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
  return { sources, anchors, pages: committed.data.pages, candidateId: candidate.id };
}
