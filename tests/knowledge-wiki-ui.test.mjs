import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { seedKnowledge, knowledgeCall, knowledgeSources } from './knowledge-wiki-fixture.mjs';
import { openKnowledgeFixture } from './knowledge-wiki-ui-fixture.mjs';

async function organizationSource(client) {
  const imported = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '私人资料标题', name: 'organization.md', mimeType: 'text/markdown', text: '源正文秘标：只通过知识工具阅读，不放进宿主请求。' });
  await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: imported.data.id, action: 'attach', extraction: { method: 'synthetic-organization-fixture', methodVersion: '1', status: 'partial', warnings: ['Only synthetic text evidence supplied.'], blocks: [{ id: 'text-1', text: '源正文秘标：只通过知识工具阅读，不放进宿主请求。', locator: { kind: 'text', startLine: 1, endLine: 1 } }] } });
  return (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: imported.data.id })).data;
}
async function openOrganization(frame) {
  await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
  await frame.getByRole('button', { name: '整理资料', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '整理资料', exact: true });
  await dialog.waitFor();
  return dialog;
}
async function openLibraryTool(frame, name) {
  await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
  await frame.getByRole('button', { name, exact: true }).click();
  const dialog = frame.getByRole('dialog', { name, exact: true }); await dialog.waitFor(); return dialog;
}
async function chooseArticleAction(frame, name) {
  const actions = frame.locator('.article-actions-disclosure');
  await actions.locator('summary').click();
  await actions.getByRole('button', { name, exact: true }).click();
}
async function createArticle(client, title = '手工知识', markdown = '第一版正文', citationIds = []) {
  const current = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
  const candidate = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: current.library.revision, payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title, markdown, citationIds, tags: ['测试'] }], relations: [] } })).data;
  const result = await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
  return result.data.pages[0];
}

test('knowledge-wiki: directory import preserves nested identity, reuses exact duplicates and moves originals through a verified receipt', { timeout: 120000 }, async () => {
  const fixture = await openKnowledgeFixture({ preview: true });
  const selectedDirectory = await mkdtemp(join(tmpdir(), 'knowledge-wiki-picker-'));
  try {
    const { client, frame, page } = fixture;
    const root = join(selectedDirectory, '资料集');
    await Promise.all([mkdir(join(root, '甲', '中文'), { recursive: true }), mkdir(join(root, '乙'), { recursive: true })]);
    const pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    await Promise.all([
      writeFile(join(root, '甲', '报告.pdf'), pdf.bytes),
      writeFile(join(root, '乙', '报告.pdf'), pdf.bytes),
      writeFile(join(root, '甲', '中文', '说明.txt'), 'A synthetic selected source, with no filesystem authority beyond the picker.'),
    ]);
    await page.setViewportSize({ width: 1160, height: 800 });
    const opened = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    const selectDirectory = async () => {
      await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
      const chooser = page.waitForEvent('filechooser');
      await frame.getByRole('button', { name: '导入文件夹', exact: true }).click();
      await (await chooser).setFiles(root);
      await frame.locator('[data-app-content] > .status.loading').waitFor({ state: 'hidden' });
    };
    await selectDirectory();
    const imported = (await knowledgeCall(client, 'knowledge_list', { kind: 'source', limit: 40 })).data.items;
    assert.equal(imported.length, 3);
    const reports = imported.filter(source => source.name === '报告.pdf');
    assert.equal(reports.length, 2);
    assert.notEqual(reports[0].id, reports[1].id, 'Identical basenames and bytes in different selected folders remain separate sources.');
    assert.equal(reports[0].sha256, reports[1].sha256);
    assert.deepEqual(reports.map(source => source.folder).sort(), [['资料集', '乙'], ['资料集', '甲']].sort());
    assert.deepEqual(imported.find(source => source.name === '说明.txt').folder, ['资料集', '甲', '中文']);
    assert.ok(imported.every(source => source.extraction), 'Each explicitly selected source completes its extraction attempt.');
    const extractions = await page.evaluate(() => globalThis.calls.filter(name => name === 'source_extract').length);
    await selectDirectory();
    const repeated = (await knowledgeCall(client, 'knowledge_list', { kind: 'source', limit: 40 })).data.items;
    assert.deepEqual(repeated.map(source => source.id).sort(), imported.map(source => source.id).sort());
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_extract').length), extractions, 'Repeated exact folder imports reuse the archived extraction.');

    const original = reports.find(source => source.folder.at(-1) === '甲');
    const before = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: original.id })).data;
    const view = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'source', id: original.id } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), view);
    await frame.getByRole('heading', { name: '报告.pdf', exact: true }).waitFor();
    const move = await openLibraryTool(frame, '移动资料');
    await move.getByLabel('归档文件夹', { exact: true }).fill('归档库/已审');
    const changes = await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_catalog_update').length);
    fixture.dropNextResponse('knowledge_catalog_update');
    await move.getByRole('button', { name: '保存', exact: true }).click();
    await move.getByRole('button', { name: '核对保存结果', exact: true }).waitFor();
    assert.equal(await move.getByLabel('归档文件夹', { exact: true }).inputValue(), '归档库/已审');
    await move.getByRole('button', { name: '核对保存结果', exact: true }).click(); await move.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_catalog_update').length), changes + 1, 'An unknown move is verified without replaying its write.');
    const moved = await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: original.id });
    assert.deepEqual(moved.data.source.folder, ['归档库', '已审']);
    assert.equal(moved.data.source.folderRevision, 1);
    for (const key of ['id', 'sourceId', 'revision', 'name', 'sha256', 'resourceUri', 'byteLength']) assert.equal(moved.data.source[key], before.source[key]);
    assert.equal(moved.data.extraction.id, before.extraction.id);
    assert.equal(moved.library.revision, view.library.revision, 'Archive locations do not change article revisions.');
    assert.equal((await knowledgeCall(client, 'knowledge_list', { kind: 'source', limit: 40 })).data.total, 3);
    await frame.getByRole('button', { name: '打开原件', exact: true }).click();
    await page.waitForFunction(() => globalThis.previews.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.previews[0]), {
      name: before.source.name, mimeType: before.source.mimeType, sha256: before.source.sha256,
      resources: [{ uri: `${before.source.resourceUri}?part=0`, byteLength: before.source.byteLength }],
    });
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally {
    await fixture.close();
    assert.ok(resolve(selectedDirectory).startsWith(resolve(join(tmpdir(), 'knowledge-wiki-picker-'))));
    await rm(selectedDirectory, { recursive: true, force: true });
  }
});

test('knowledge-wiki: article categories retain history while full grouped catalogs and nested folders paginate', { timeout: 120000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const pages = Array.from({ length: 23 }, (_, index) => ({ id: randomUUID(), expectedRevision: 0, title: `分类文章${String(index).padStart(2, '0')}`, markdown: `Original categorized article ${index}.`, tags: [], citationIds: [], category: index ? 'entity' : 'other' }));
    for (let offset = 0; offset < pages.length; offset += 20) {
      const current = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
      const staged = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: current.library.revision, payload: { pages: pages.slice(offset, offset + 20), relations: [] } })).data;
      await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: staged.id, contentHash: staged.contentHash, baseRevision: staged.baseRevision });
    }
    for (let index = 1; index <= 25; index++) {
      const folder = ['归档', `资料${String(index).padStart(2, '0')}`];
      for (let item = 1; item <= (index === 1 ? 21 : 1); item++) await knowledgeCall(client, 'source_import', { operationId: randomUUID(), folder, title: `Folder source ${index}-${item}`, name: `目录${String(index).padStart(2, '0')}-${String(item).padStart(2, '0')}.txt`, mimeType: 'text/plain', text: `Synthetic source ${index}/${item}.` });
    }
    await page.setViewportSize({ width: 1160, height: 800 });
    const reviewLibrary = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const categoryCandidate = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: reviewLibrary.library.revision, payload: { pages: [{ ...pages[0], expectedRevision: 1, category: 'synthesis' }], relations: [] } })).data;
    const review = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'changeSet', id: categoryCandidate.id, contentHash: categoryCandidate.contentHash } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), review);
    await frame.locator('.revision-before').getByText('文章分类 · 其他', { exact: true }).waitFor();
    await frame.locator('.revision-after').getByText('文章分类 · 综合', { exact: true }).waitFor();
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pages[0].id })).data.page.category, 'other', 'Reviewing a category change never applies it.');
    const opened = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    const catalog = frame.locator('.wiki-workspace-catalog');
    const entity = catalog.locator('.catalog-group-toggle[data-group-key="entity"]'); await entity.waitFor();
    assert.equal(await entity.locator('.catalog-group-count').textContent(), '22');
    await entity.click();
    const group = catalog.locator('.catalog-group[data-group-key="entity"]');
    await group.locator('.list .row').nth(19).waitFor();
    assert.equal(await group.locator('.list .row').count(), 20);
    await group.locator('.collection-pager').getByRole('button', { name: '下一页', exact: true }).click();
    await group.locator('.collection-pager').getByText('21–22 / 22', { exact: true }).waitFor();
    assert.equal(await group.locator('.list .row').count(), 2);
    await group.locator('.collection-pager').getByRole('button', { name: '上一页', exact: true }).click();
    await group.locator('.list .row').nth(19).waitFor();
    const initial = (await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pages[0].id, revision: 1 })).data.page;
    await catalog.locator('.catalog-group-toggle[data-group-key="other"]').click();
    await catalog.locator('.row').filter({ hasText: pages[0].title }).click();
    await frame.locator('.wiki-workspace-detail').getByRole('heading', { name: pages[0].title, exact: true }).waitFor();
    const revision = (await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).library.revision;
    const classify = await openLibraryTool(frame, '设置分类');
    await classify.getByLabel('文章分类', { exact: true }).selectOption('concept');
    await classify.getByRole('button', { name: '保存', exact: true }).click(); await classify.waitFor({ state: 'hidden' });
    const updated = await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pages[0].id });
    assert.equal(updated.data.page.category, 'concept'); assert.equal(updated.data.page.revision, 2); assert.equal(updated.library.revision, revision + 1);
    for (const key of ['id', 'title', 'markdown']) assert.equal(updated.data.page[key], initial[key]);
    assert.deepEqual(updated.data.page.citationIds, initial.citationIds); assert.deepEqual(updated.data.page.tags, initial.tags);
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pages[0].id, revision: 1 })).data.page.category, 'other');
    await catalog.locator('.catalog-group-toggle[data-group-key="concept"] .catalog-group-count').getByText('1', { exact: true }).waitFor();
    await mkdir('test-results/ui', { recursive: true });
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-classification.png' });

    const classifyAgain = await openLibraryTool(frame, '设置分类');
    await classifyAgain.getByLabel('文章分类', { exact: true }).selectOption('overview');
    const writes = await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_catalog_update').length);
    fixture.dropNextResponse('knowledge_catalog_update');
    await classifyAgain.getByRole('button', { name: '保存', exact: true }).click();
    await classifyAgain.getByRole('button', { name: '核对保存结果', exact: true }).waitFor();
    const historic = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: pages[0].id, revision: 1 } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), historic);
    await frame.locator('.reader-metadata').getByText('v1', { exact: true }).waitFor();
    await classifyAgain.getByRole('button', { name: '核对保存结果', exact: true }).click(); await classifyAgain.waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.reader-metadata').textContent(), 'v1');
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pages[0].id, revision: 1 })).data.page.category, 'other');
    const head = (await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pages[0].id })).data.page;
    assert.equal(head.revision, 3); assert.equal(head.category, 'overview');
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_catalog_update').length), writes + 1, 'Verifying a classification never replays its write or projects it onto the historical reader.');
    const reopen = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), reopen);

    await catalog.getByRole('button', { name: '资料', exact: true }).click();
    await catalog.locator('.catalog-folder-row[data-folder-name="归档"]').click();
    await catalog.locator('.catalog-folder-row').nth(19).waitFor();
    assert.equal(await catalog.locator('.catalog-folder-row').count(), 20);
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-folder-tree.png' });
    await catalog.locator('.catalog-folder-pager').getByRole('button', { name: '下一页', exact: true }).click();
    await catalog.locator('.catalog-folder-pager').getByText('21–25 / 25', { exact: true }).waitFor();
    assert.equal(await catalog.locator('.catalog-folder-row').count(), 5);
    await catalog.locator('.catalog-folder-row[data-folder-name="资料25"]').click();
    await catalog.locator('.list .row').filter({ hasText: '目录25-01.txt' }).waitFor();
    assert.deepEqual(await catalog.locator('.catalog-breadcrumb button').allTextContents(), ['根目录', '归档', '资料25']);
    await catalog.locator('.catalog-breadcrumb .catalog-crumb[data-folder-depth="1"]').click();
    await catalog.locator('.catalog-folder-row[data-folder-name="资料01"]').click();
    await catalog.locator('.list .row').nth(19).waitFor();
    assert.equal(await catalog.locator('.list .row').count(), 20);
    await catalog.locator('.catalog-entries .collection-pager').getByRole('button', { name: '下一页', exact: true }).click();
    await catalog.locator('.catalog-entries .collection-pager').getByText('21–21 / 21', { exact: true }).waitFor();
    assert.equal(await catalog.locator('.list .row').count(), 1);
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: graph filters, community colors and insights locate exact visible identities within the loaded scope', { timeout: 120000 }, async () => {
  const fixture = await openKnowledgeFixture({ message: true });
  try {
    const { client, frame, page } = fixture;
    const source = (await knowledgeCall(client, 'source_import', { operationId: randomUUID(), name: 'graph-source.txt', title: 'Explicit graph evidence', mimeType: 'text/plain', text: 'A synthetic graph citation with an exact original.' })).data;
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: source.id, action: 'run' });
    const detail = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id })).data;
    const ids = { a: randomUUID(), b: randomUUID(), bridge: randomUUID(), isolated: randomUUID() };
    const title = '同名图谱节点';
    const pages = [
      { id: ids.a, expectedRevision: 0, title, markdown: 'Exact graph article A.', category: 'entity', tags: [], citationIds: [] },
      { id: ids.b, expectedRevision: 0, title, markdown: 'Exact graph article B.', category: 'concept', tags: [], citationIds: [] },
      { id: ids.bridge, expectedRevision: 0, title: '显式关系中枢', markdown: 'The displayed relationships were explicitly stored.', category: 'synthesis', tags: [], citationIds: [detail.anchors[0].id] },
      { id: ids.isolated, expectedRevision: 0, title: '独立主题', markdown: 'An isolated saved topic is still a valid article.', category: 'other', tags: [], citationIds: [] },
    ];
    const current = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const staged = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: current.library.revision, payload: { pages, relations: [{ from: ids.a, to: ids.bridge, kind: 'related', anchorIds: [] }, { from: ids.b, to: ids.bridge, kind: 'supports', anchorIds: [detail.anchors[0].id] }] } })).data;
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: staged.id, contentHash: staged.contentHash, baseRevision: staged.baseRevision });
    await page.setViewportSize({ width: 1160, height: 800 });
    const opened = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    const center = frame.locator('.wiki-workspace-center');
    await center.locator('.graph-node').nth(4).waitFor();
    const types = center.locator('.graph-type-select');
    await types.selectOption('concept');
    await center.locator(`.graph-node[data-node-id="${ids.b}"]`).waitFor();
    assert.equal(await center.locator('.graph-node').count(), 1);
    await types.selectOption('source');
    await center.locator(`.graph-node[data-node-id="${source.id}"]`).waitFor();
    assert.equal(await center.locator('.graph-node').count(), 1);
    await types.selectOption(''); await center.locator('.graph-node').nth(4).waitFor();
    await center.locator('.graph-color-select').selectOption('community');
    await center.locator('.graph-node[data-tone^="community-"]').nth(4).waitFor();
    assert.equal(await center.locator('.graph-node[data-tone^="community-"]').count(), 5);

    await center.getByRole('button', { name: '定位节点', exact: true }).click();
    const locator = center.locator('.graph-locator');
    await locator.getByLabel('输入图谱节点标题', { exact: true }).fill(title);
    for (const id of [ids.a, ids.b]) {
      const result = locator.locator(`.graph-locate-result[data-node-id="${id}"]`); await result.waitFor();
      assert.equal((await result.locator('.graph-result-id').textContent()).trim(), id);
    }
    await locator.locator(`.graph-locate-result[data-node-id="${ids.b}"]`).click();
    await frame.locator('.wiki-workspace-detail .markdown').getByText('Exact graph article B.', { exact: true }).waitFor();
    assert.equal(await center.locator(`.graph-node.selected[data-node-id="${ids.b}"]`).count(), 1);
    await center.getByRole('button', { name: '图谱洞察', exact: true }).click();
    const insights = frame.locator('.graph-insights-panel'); await insights.waitFor();
    assert.match(await insights.locator('.graph-insight-scope').innerText(), /图谱|载入|显示/);
    const research = insights.getByRole('button', { name: '交给 Agent 研究 · 独立主题', exact: true });
    assert.equal(await page.evaluate(() => globalThis.messages.length), 0);
    await page.evaluate(() => { globalThis.messageMode = 'reject'; });
    await research.focus(); await research.press('Enter');
    await frame.getByText('宿主未接纳图谱研究请求。', { exact: true }).waitFor();
    assert.equal(await research.evaluate(button => button === document.activeElement), true);
    await page.evaluate(() => { globalThis.messageMode = 'unknown'; });
    await research.click();
    await frame.getByText('图谱研究请求状态未确认，请先查看对话草稿。', { exact: true }).waitFor();
    assert.equal(await research.isDisabled(), true);
    const researchMessages = await page.evaluate(() => globalThis.messages);
    assert.equal(researchMessages.length, 2);
    for (const { content: [{ text }] } of researchMessages) {
      assert.doesNotMatch(text, /独立主题|An isolated saved topic/);
      assert.deepEqual(JSON.parse(text.split('\n').at(-1)), {
        libraryId: opened.library.id, insight: 'isolated', node: { kind: 'page', id: ids.isolated, revision: 1 }, graph: { partial: false },
      });
    }
    await insights.locator(`.graph-insight[data-insight-kind="isolated"] .graph-insight-node[data-node-id="${ids.isolated}"]`).click();
    await frame.locator('.wiki-workspace-detail .markdown').getByText('An isolated saved topic is still a valid article.', { exact: true }).waitFor();
    assert.equal(await center.locator(`.graph-node.selected[data-node-id="${ids.isolated}"]`).count(), 1);

    await types.selectOption('entity');
    await frame.locator('.wiki-workspace-catalog .row').filter({ hasText: '独立主题' }).click();
    await frame.locator('.wiki-workspace-detail .markdown').getByText('An isolated saved topic is still a valid article.', { exact: true }).waitFor();
    await center.getByRole('button', { name: '聚焦关联', exact: true }).click();
    await center.locator('.graph-filter-empty').waitFor();
    assert.equal(await types.inputValue(), 'entity', 'An empty category remains explicit instead of appearing to select all nodes.');
    assert.match(await types.locator('option[value="entity"]').textContent(), /0/);
    assert.equal(await center.locator('.graph-node').count(), 0);
    await types.selectOption('');
    await center.locator(`.graph-node[data-node-id="${ids.isolated}"]`).waitFor();
    await center.getByRole('button', { name: '返回概览', exact: true }).click();
    await center.locator('.graph-node').nth(4).waitFor();

    for (let offset = 0; offset < 41; offset += 20) {
      const latest = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
      const updates = Array.from({ length: Math.min(20, 41 - offset) }, (_, index) => ({ id: randomUUID(), expectedRevision: 0, title: `额外范围节点${offset + index}`, markdown: 'A bounded graph must report its loaded scope.', category: 'other', tags: [], citationIds: [] }));
      const relations = [];
      for (let start = 0; start < updates.length; start += 5) {
        const connected = updates.slice(start, start + 4);
        for (let index = 1; index < connected.length; index++) relations.push({ from: connected[index - 1].id, to: connected[index].id, kind: 'related', anchorIds: [] });
        if (connected.length >= 3) relations.push({ from: connected[0].id, to: connected[2].id, kind: 'related', anchorIds: [] });
      }
      const candidate = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: latest.library.revision, payload: { pages: updates, relations } })).data;
      await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    }
    await center.locator('.wiki-graph-heading').getByRole('button', { name: '刷新', exact: true }).click();
    await center.locator('.wiki-graph-heading .badge').getByText('局部图谱', { exact: true }).waitFor();
    await center.getByRole('button', { name: '图谱洞察', exact: true }).click();
    await insights.waitFor();
    assert.match(await insights.locator('.graph-insight-scope').innerText(), /局部|部分|截断/);
    const reads = new Set(['knowledge_read', 'knowledge_list', 'knowledge_groups', 'knowledge_links', 'knowledge_graph']);
    assert.ok((await page.evaluate(() => globalThis.calls)).every(name => reads.has(name)), 'Graph exploration only reads saved objects; presentation and analysis never create facts or writes.');
    await center.getByRole('button', { name: '适配图谱', exact: true }).click();
    await frame.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    await mkdir('test-results/ui', { recursive: true }); await page.screenshot({ path: 'test-results/ui/knowledge-wiki-graph-insights.png' });
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: compact catalog controls preserve icon semantics and responsive toolbar navigation', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const parsed = (await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: 'Parsed icon fixture', name: 'parsed-icon.txt', mimeType: 'text/plain', text: 'A selected source with a saved extraction.' })).data;
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: parsed.id, action: 'run' });
    await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: 'Pending icon fixture', name: 'pending-icon.txt', mimeType: 'text/plain', text: 'A selected source awaiting extraction.' });
    const article = await createArticle(client, '紧凑目录知识', 'Compact presentation still opens the exact saved article.');
    await page.setViewportSize({ width: 1160, height: 800 });
    const opened = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    const toolbar = frame.locator('[data-app-toolbar]');
    const catalog = frame.locator('.wiki-workspace-catalog');
    const assertWorkspaceNavigation = async () => {
      assert.equal(await toolbar.getByRole('button', { name: '星图', exact: true }).count(), 1);
      assert.equal(await toolbar.getByRole('button', { name: '审核', exact: true }).count(), 1);
      assert.equal(await toolbar.getByRole('button', { name: '知识', exact: true }).count(), 0);
      assert.equal(await toolbar.getByRole('button', { name: '资料', exact: true }).count(), 0);
    };
    const assertCompactControls = async (expectedCount = '2 份') => {
      await catalog.locator('.catalog-query').waitFor();
      const count = catalog.locator('.wiki-catalog-header-count .catalog-count');
      assert.equal(await count.count(), 1);
      assert.equal((await count.textContent()).trim().replace(/\s+/g, ' '), expectedCount);
      const geometry = await catalog.evaluate(node => {
        const header = node.querySelector('.wiki-workspace-panel-header').getBoundingClientRect();
        const tabs = [...node.querySelectorAll('.wiki-catalog-tabs button')].map(item => item.getBoundingClientRect());
        const count = node.querySelector('.wiki-catalog-header-count').getBoundingClientRect();
        const controls = node.querySelector('.collection-controls').getBoundingClientRect();
        const query = node.querySelector('.catalog-query').getBoundingClientRect();
        const sort = node.querySelector('.catalog-sort').getBoundingClientRect();
        return {
          tabsInHeader: tabs.length === 2 && tabs.every(rect => rect.top >= header.top && rect.bottom <= header.bottom),
          countInHeader: count.top >= header.top && count.bottom <= header.bottom && count.width > 0,
          queryAndSortAligned: Math.abs(query.top + query.height / 2 - sort.top - sort.height / 2) <= 2,
          twoRows: header.height <= 48 && controls.height <= 40 && controls.top >= header.bottom - 1 && controls.bottom <= header.bottom + 58,
          sortWidth: sort.width,
        };
      });
      assert.equal(geometry.tabsInHeader, true); assert.equal(geometry.countInHeader, true);
      assert.equal(geometry.queryAndSortAligned, true); assert.equal(geometry.twoRows, true, JSON.stringify(geometry));
      assert.ok(geometry.sortWidth > 0 && geometry.sortWidth <= 40, 'The accessible sort selector uses a compact icon slot.');
      assert.equal(await catalog.getByRole('button', { name: '筛选', exact: true }).count(), 0);
      assert.equal(await catalog.getByLabel('目录视图', { exact: true }).count(), 0);
      assert.equal(await catalog.locator('.catalog-breadcrumb:visible').count(), 0, 'The root folder does not add a redundant breadcrumb row.');
    };
    await catalog.locator('.wiki-catalog-tabs').getByRole('button', { name: '知识', exact: true }).click();
    await catalog.locator('.row').filter({ hasText: article.title }).waitFor();
    await assertCompactControls('1 篇');
    await catalog.locator('.wiki-catalog-tabs').getByRole('button', { name: '资料', exact: true }).click();
    await catalog.locator('.row').filter({ hasText: 'parsed-icon.txt' }).waitFor();
    for (const [state, label] of [['complete', '已解析'], ['pending', '待解析']]) {
      const status = catalog.locator(`.catalog-source-status[data-extraction-state="${state}"]`); await status.waitFor();
      assert.equal(await status.getAttribute('role'), 'img'); assert.equal(await status.getAttribute('aria-label'), label);
      assert.equal(await status.getAttribute('title'), label); assert.equal(await status.textContent(), '');
      assert.equal(await status.locator('svg').count(), 1);
    }
    await assertWorkspaceNavigation(); await assertCompactControls();
    await catalog.getByRole('button', { name: '收起目录', exact: true }).click();
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await catalog.getByRole('button', { name: '展开目录', exact: true }).click();
    await assertCompactControls();
    const audit = toolbar.getByRole('button', { name: '审核', exact: true }); await audit.focus(); await audit.press('Enter');
    await frame.locator('.wiki-catalog:visible').waitFor(); assert.equal(await toolbar.getByRole('button', { name: '审核', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await toolbar.getByRole('button', { name: '知识', exact: true }).count(), 1);
    assert.equal(await toolbar.getByRole('button', { name: '资料', exact: true }).count(), 1);
    const graph = toolbar.getByRole('button', { name: '星图', exact: true }); await graph.focus(); await graph.press('Enter');
    await catalog.waitFor(); await assertWorkspaceNavigation(); await assertCompactControls();
    await mkdir('test-results/ui', { recursive: true });
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-compact-catalog-1160.png' });
    await page.setViewportSize({ width: 900, height: 800 }); await frame.locator('.wiki-workspace[data-mode="drawer"]').waitFor();
    await assertWorkspaceNavigation(); await assertCompactControls();

    await page.setViewportSize({ width: 320, height: 720 });
    await frame.locator('.wiki-workspace[data-mode="compact"]').waitFor({ state: 'attached' });
    await frame.locator('.wiki-workspace').waitFor({ state: 'hidden' });
    const navigate = async name => {
      const direct = toolbar.getByRole('button', { name, exact: true });
      if (await direct.count()) await direct.click();
      else {
        await toolbar.getByRole('button', { name: '更多', exact: true }).click();
        await frame.locator('.action-menu').getByRole('button', { name, exact: true }).click();
      }
    };
    await navigate('资料');
    await frame.locator('.wiki-catalog .row').filter({ hasText: 'parsed-icon.txt' }).waitFor();
    assert.equal(await frame.locator('.wiki-catalog .row').count(), 2);
    const query = frame.locator('.wiki-catalog .catalog-query'); await query.focus(); await query.press('Tab');
    const sort = frame.locator('.wiki-catalog .catalog-sort');
    assert.equal(await sort.evaluate(node => node === document.activeElement), true);
    await sort.press('ArrowDown');
    await frame.waitForFunction(() => document.querySelector('.wiki-catalog .catalog-sort')?.value === 'name');
    await frame.locator('.wiki-catalog .row').first().getByText('parsed-icon.txt', { exact: true }).waitFor();
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-compact-catalog-320.png' });
    await navigate('知识'); await frame.locator('.wiki-catalog .row').filter({ hasText: article.title }).waitFor();
    await navigate('审核'); assert.equal(await toolbar.getByRole('button', { name: '审核', exact: true }).getAttribute('aria-pressed'), 'true');
    await navigate('星图'); await frame.locator('.graph-node').first().waitFor();
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: wide workspace links the catalog, graph and full PDF reader while preserving its camera and reading page', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ preview: true });
  try {
    const { client, frame, page } = fixture;
    const pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    const filename = 'workspace-reading.pdf';
    const source = (await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '工作台阅读', name: filename, mimeType: 'application/pdf', base64: Buffer.from(pdf.bytes).toString('base64') })).data;
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: source.id, action: 'attach', extraction: { method: 'synthetic-workspace-pages', methodVersion: '1', status: 'complete', warnings: [], blocks: Array.from({ length: 10 }, (_, index) => ({ id: `workspace-page-${index + 1}`, locator: { kind: 'pdf', page: index + 1 }, text: `WORKSPACE-PAGE-${index + 1}\n\n${'A complete synthetic paragraph remains attached to its exact archived source. '.repeat(80)}` })) } });
    const article = await createArticle(client, '工作台知识文章', '## 工作台正文\n\n**同一份全文详情**应与知识目录和星图选择一致。');
    await page.setViewportSize({ width: 1160, height: 800 });
    const opened = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    const workspace = frame.locator('.wiki-workspace'); await frame.locator('.wiki-workspace[data-mode="wide"]').waitFor();
    const catalog = workspace.locator('.wiki-workspace-catalog'), center = workspace.locator('.wiki-workspace-center'), detail = workspace.locator('.wiki-workspace-detail');
    await center.locator('.graph-node').first().waitFor();
    await catalog.getByRole('button', { name: '知识', exact: true }).click();
    await catalog.locator('.row').filter({ hasText: article.title }).click();
    await detail.getByRole('heading', { name: article.title, exact: true }).waitFor();
    const retainedClose = await detail.getByRole('button', { name: '关闭详情', exact: true }).elementHandle();
    assert.equal(await detail.locator('.reader .markdown strong').textContent(), '同一份全文详情');
    assert.equal(await catalog.locator('.row[aria-current="true"]').count(), 1);
    assert.match(await catalog.locator('.row[aria-current="true"]').innerText(), /工作台知识文章/);

    await center.getByRole('button', { name: '放大图谱', exact: true }).click();
    await frame.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    const graph = center.locator('.graph svg[role="group"]'), retainedGraph = await graph.elementHandle();
    const camera = await graph.evaluate(node => ({ zoom: node.dataset.zoom, x: node.dataset.panX, y: node.dataset.panY }));
    assert.ok(Number(camera.zoom) > 1);
    const positions = await center.locator('.graph-node').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.dataset.nodeId, node.getAttribute('transform')])));
    const pdfNode = center.locator(`.graph-node[data-node-id="${source.id}"]`); await pdfNode.focus(); await pdfNode.press('Enter');
    await detail.getByRole('heading', { name: filename, exact: true }).waitFor();
    const sourceHeading = detail.locator('.wiki-workspace-panel-header .source-reader-heading'); await sourceHeading.waitFor();
    assert.equal(await detail.getByRole('heading', { name: filename, exact: true }).count(), 1);
    assert.equal(await detail.locator('.wiki-workspace-detail-content .reader > .reader-heading').count(), 0, 'Desktop source controls share the shell heading instead of adding another title row.');
    assert.equal(await retainedClose.evaluate(node => node.isConnected && node === document.querySelector('.wiki-workspace-detail .workspace-detail-close')), true);
    const compactGeometry = await detail.evaluate(panel => {
      const header = panel.querySelector('.wiki-workspace-panel-header').getBoundingClientRect();
      const title = panel.querySelector('.source-reader-heading').getBoundingClientRect();
      const close = panel.querySelector('.workspace-detail-close').getBoundingClientRect();
      const text = panel.querySelector('.source-page-text').getBoundingClientRect();
      const pagination = panel.querySelector('.source-pagination').getBoundingClientRect();
      const controls = [...panel.querySelectorAll('.source-pagination .source-format,.source-pagination .reader-action,.source-pagination select')].map(node => node.getBoundingClientRect());
      return {
        headerHeight: header.height,
        sameTitleRow: Math.abs(title.top + title.height / 2 - close.top - close.height / 2) <= 3,
        onePageRow: controls.every(rect => rect.top >= pagination.top && rect.bottom <= pagination.bottom),
        textOffset: text.top - header.bottom,
      };
    });
    assert.equal(compactGeometry.sameTitleRow, true); assert.ok(compactGeometry.headerHeight <= 52);
    assert.equal(compactGeometry.onePageRow, true); assert.ok(compactGeometry.textOffset >= 0 && compactGeometry.textOffset <= 150, JSON.stringify(compactGeometry));
    assert.equal(await detail.locator('.source-original-metadata').getAttribute('open'), null);
    assert.equal(await sourceHeading.getByRole('img', { name: '已解析', exact: true }).textContent(), '');
    assert.equal(await detail.locator('.source-page').count(), 1); assert.equal(await detail.getByRole('combobox', { name: '页码', exact: true }).locator('option').count(), 10);
    await detail.getByRole('combobox', { name: '页码', exact: true }).selectOption('6');
    assert.match(await detail.locator('.source-page-text').innerText(), /WORKSPACE-PAGE-6/);
    const pageSelect = detail.locator('.source-page-select'), retainedSelect = await pageSelect.elementHandle();
    await pageSelect.focus(); await pageSelect.press('ArrowDown');
    await detail.locator('.source-page[aria-label="第 7 页"]').waitFor();
    assert.equal(await retainedSelect.evaluate(node => node.isConnected && document.activeElement === node), true);
    await pageSelect.press('ArrowUp'); await detail.locator('.source-page[aria-label="第 6 页"]').waitFor();
    assert.equal(await pageSelect.getAttribute('title'), '已载入 10 页');
    assert.equal(await pageSelect.getAttribute('aria-description'), '已载入 10 页');
    assert.equal(await detail.locator('.source-page-heading,.source-page-count').count(), 0);
    assert.equal(await retainedGraph.evaluate(node => node.isConnected && node === document.querySelector('.wiki-workspace-center .graph svg[role="group"]')), true, 'Selection updates reuse the mounted graph rather than replacing its SVG.');
    assert.deepEqual(await graph.evaluate(node => ({ zoom: node.dataset.zoom, x: node.dataset.panX, y: node.dataset.panY })), camera);
    assert.deepEqual(await center.locator('.graph-node').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.dataset.nodeId, node.getAttribute('transform')]))), positions);
    await catalog.getByRole('button', { name: '资料', exact: true }).click();
    await catalog.locator('.row[aria-current="true"]').filter({ hasText: filename }).waitFor();
    assert.equal(await frame.locator('.reader').count(), 1, 'Catalog and graph share one authoritative reader.');
    const geometry = await workspace.evaluate(node => {
      const left = node.querySelector('.wiki-workspace-catalog').getBoundingClientRect(), center = node.querySelector('.wiki-workspace-center').getBoundingClientRect(), right = node.querySelector('.wiki-workspace-detail').getBoundingClientRect();
      const shell = node.getBoundingClientRect(), toolbar = document.querySelector('[data-app-toolbar]').getBoundingClientRect();
      return {
        gutters: [center.left - left.right, right.left - center.right],
        margins: [shell.left - toolbar.left, toolbar.right - shell.right, shell.top - toolbar.bottom],
        heights: [left.height, center.height, right.height],
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.ok(geometry.gutters.every(gap => gap >= 0 && gap <= 4), JSON.stringify(geometry.gutters));
    assert.ok(geometry.margins.every(gap => gap >= 0 && gap <= 6), JSON.stringify(geometry.margins));
    assert.ok(geometry.heights.every(height => height > 400)); assert.equal(geometry.overflow, false);
    const centerBounds = await center.boundingBox();
    await detail.locator('.wiki-workspace-detail-content').evaluate(node => { node.scrollTop = 250; });
    const readingScroll = await detail.locator('.wiki-workspace-detail-content').evaluate(node => node.scrollTop);
    assert.ok(readingScroll > 0);
    const sticky = await detail.evaluate(panel => {
      const viewport = panel.querySelector('.wiki-workspace-detail-content').getBoundingClientRect();
      const pagination = panel.querySelector('.source-pagination').getBoundingClientRect();
      return { top: pagination.top, minimum: viewport.top, maximum: viewport.top + 2, position: getComputedStyle(panel.querySelector('.source-pagination')).position };
    });
    assert.equal(sticky.position, 'sticky'); assert.ok(sticky.top >= sticky.minimum - 1 && sticky.top <= sticky.maximum, JSON.stringify(sticky));
    const waitForReadingScroll = selector => frame.waitForFunction(async ({ selector, position }) => {
      const matches = () => Math.abs((document.querySelector(selector)?.scrollTop ?? 0) - position) <= 1;
      if (!matches()) return false;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return matches();
    }, { selector, position: readingScroll }, { timeout: 5000 });
    assert.deepEqual(await center.boundingBox(), centerBounds, 'Scrolling a full document leaves the graph pane fixed.');
    assert.equal(await frame.locator('[data-app-content]').evaluate(node => node.scrollTop), 0);
    for (const [panel, key] of [['catalog', 'ArrowRight'], ['detail', 'ArrowLeft']]) {
      const divider = workspace.locator(`[data-workspace-resize="${panel}"]`);
      const before = Number(await divider.getAttribute('aria-valuenow'));
      await divider.focus(); await divider.press(key);
      const after = Number(await divider.getAttribute('aria-valuenow'));
      assert.ok(after > before, 'Keyboard dividers increase their respective panel width within the shared layout budget.');
      assert.equal(await divider.getAttribute('aria-orientation'), 'vertical');
      assert.equal(await retainedGraph.evaluate(node => node.isConnected && node === document.querySelector('.wiki-workspace-center .graph svg[role="group"]')), true);
    }
    const detailDivider = workspace.locator('[data-workspace-resize="detail"]');
    const handle = await detailDivider.boundingBox();
    const grabX = handle.x + handle.width + 1, grabY = handle.y + handle.height / 2;
    await page.mouse.move(grabX, grabY);
    await page.mouse.down();
    await page.mouse.move(grabX - 320, grabY, { steps: 5 });
    await page.mouse.up();
    const wideDetailWidth = (await detail.boundingBox()).width;
    assert.ok(wideDetailWidth >= 540, 'Dragging just outside the thin divider can widen the detail beyond the old limit.');
    assert.equal(wideDetailWidth, Number(await detailDivider.getAttribute('aria-valuemax')));
    assert.ok((await center.boundingBox()).width >= 320);
    const controlCenters = await center.locator('.graph-explorer-controls > *').evaluateAll(controls => controls.map(control => {
      const rect = control.getBoundingClientRect();
      return rect.top + rect.height / 2;
    }));
    assert.ok(controlCenters.length > 1 && Math.max(...controlCenters) - Math.min(...controlCenters) <= 1,
      'The graph tools fit in one row at the minimum center width.');
    await mkdir('test-results/ui', { recursive: true });
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-workspace-pdf-1160.png' });
    await detailDivider.press('Home');
    assert.equal((await detail.boundingBox()).width, 280);
    await page.setViewportSize({ width: 900, height: 800 });
    await frame.locator('.wiki-workspace[data-mode="drawer"]').waitFor();
    assert.equal(await detail.isVisible(), true);
    assert.equal(await detail.getByRole('combobox', { name: '页码', exact: true }).inputValue(), '6');
    assert.equal(await detail.getAttribute('aria-modal'), null);
    assert.equal(await catalog.evaluate(node => node.inert || Boolean(node.closest('[inert]'))), false);
    assert.equal(await center.evaluate(node => node.inert || Boolean(node.closest('[inert]'))), false);
    await detailDivider.press('End');
    const drawerBounds = await detail.boundingBox(), catalogBounds = await catalog.boundingBox();
    assert.ok(drawerBounds.width >= 600, 'The drawer can use the available space to the right of the catalog.');
    assert.ok(drawerBounds.x >= catalogBounds.x + catalogBounds.width);
    await catalog.getByRole('button', { name: '知识', exact: true }).click();
    await catalog.getByRole('button', { name: '资料', exact: true }).click();
    assert.equal(await detail.getByRole('combobox', { name: '页码', exact: true }).inputValue(), '6', 'The drawer stays non-modal while the directory remains usable.');
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-workspace-drawer-900.png' });
    await page.setViewportSize({ width: 1160, height: 800 }); await frame.locator('.wiki-workspace[data-mode="wide"]').waitFor();
    await waitForReadingScroll('.wiki-workspace-detail-content');

    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 320, height: 720 });
      await frame.locator('.reader').waitFor();
      assert.equal(await frame.locator('.reader').count(), 1);
      assert.equal(await frame.getByRole('combobox', { name: '页码', exact: true }).inputValue(), '6');
      assert.match(await frame.locator('.source-page-text').innerText(), /WORKSPACE-PAGE-6/);
      await frame.getByRole('button', { name: '返回', exact: true }).waitFor();
      await waitForReadingScroll('[data-app-content]');
      assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.setViewportSize({ width: 1160, height: 800 }); await frame.locator('.wiki-workspace[data-mode="wide"]').waitFor();
      assert.equal(await frame.locator('.reader').count(), 1);
      assert.equal(await detail.getByRole('combobox', { name: '页码', exact: true }).inputValue(), '6');
      assert.match(await detail.locator('.source-page-text').innerText(), /WORKSPACE-PAGE-6/);
      await waitForReadingScroll('.wiki-workspace-detail-content');
      assert.deepEqual(await graph.evaluate(node => ({ zoom: node.dataset.zoom, x: node.dataset.panX, y: node.dataset.panY })), camera);
    }
    await detail.getByRole('button', { name: '打开原件', exact: true }).click(); await page.waitForFunction(() => globalThis.previews.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.previews[0]), { name: filename, mimeType: 'application/pdf', sha256: source.sha256, resources: [{ uri: `${source.resourceUri}?part=0`, byteLength: source.byteLength }] });
    await detail.getByRole('button', { name: '关闭详情', exact: true }).click();
    assert.equal(await frame.locator('.reader').count(), 0); assert.ok(await center.locator('.graph-node').count());
    const readonlyCalls = new Set(['knowledge_read', 'knowledge_list', 'knowledge_links', 'knowledge_groups']);
    assert.ok((await page.evaluate(() => globalThis.calls)).every(name => readonlyCalls.has(name)), 'Selection, resize and preview never perform business writes.');
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: workspace catalog reads and late details cannot replace a newer selection', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const source = await organizationSource(client), article = await createArticle(client, '并发知识选择', '旧知识详情不可覆盖后来选中的资料。');
    const nextArticle = await createArticle(client, '并发第二篇', 'A second matching title permits a newer literal search while the first request is held.');
    await page.setViewportSize({ width: 1160, height: 800 });
    const opened = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    const workspace = frame.locator('.wiki-workspace[data-mode="wide"]'); await workspace.waitFor();
    const catalog = workspace.locator('.wiki-workspace-catalog'), center = workspace.locator('.wiki-workspace-center'), detail = workspace.locator('.wiki-workspace-detail');
    await catalog.getByRole('button', { name: '知识', exact: true }).click();
    await catalog.locator('.row').filter({ hasText: article.title }).click();
    await detail.getByRole('heading', { name: article.title, exact: true }).waitFor();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    const retainedGraph = await center.locator('.graph svg[role="group"]').elementHandle();
    const activateNode = async id => { const node = center.locator(`.graph-node[data-node-id="${id}"]`); await node.focus(); await node.press('Enter'); };
    const releaseRead = async (gate, matches) => {
      const received = page.waitForResponse(response => {
        if (!response.url().endsWith('/tool')) return false;
        try { return matches(response.request().postDataJSON()); } catch { return false; }
      });
      gate.release(); await (await received).finished();
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };

    const queryInput = catalog.locator('.catalog-query');
    const olderQuery = article.title;
    const oldKeyword = fixture.holdNextResponse('knowledge_list', undefined);
    await queryInput.fill(olderQuery); await oldKeyword.captured;
    assert.equal(await queryInput.isEnabled(), true, 'Read requests must not prevent the next search input.');
    const newerKeyword = page.waitForResponse(response => {
      if (!response.url().endsWith('/tool')) return false;
      try { const params = response.request().postDataJSON(); return params.name === 'knowledge_list' && params.arguments.query === nextArticle.title; } catch { return false; }
    });
    await queryInput.fill(nextArticle.title); await (await newerKeyword).finished();
    await catalog.locator('.row').filter({ hasText: nextArticle.title }).waitFor();
    await releaseRead(oldKeyword, params => params.name === 'knowledge_list' && params.arguments.query === olderQuery);
    assert.equal(await queryInput.inputValue(), nextArticle.title);
    assert.equal(await catalog.locator('.row').count(), 1);
    assert.match(await catalog.locator('.row').innerText(), /并发第二篇/);

    const query = article.title;
    const oldCatalog = fixture.holdNextResponse('knowledge_list', undefined);
    await queryInput.fill(query); await oldCatalog.captured;
    await activateNode(source.source.id);
    await detail.getByRole('heading', { name: source.source.name, exact: true }).waitFor();
    assert.match(await detail.locator('.reader').innerText(), /源正文秘标/);
    await catalog.getByRole('button', { name: '资料', exact: true }).click();
    await catalog.locator('.row[aria-current="true"]').filter({ hasText: source.source.name }).waitFor();
    await releaseRead(oldCatalog, params => params.name === 'knowledge_list' && params.arguments.query === query);
    assert.equal(await catalog.getByRole('button', { name: '资料', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.match(await catalog.locator('.row[aria-current="true"]').innerText(), /organization\.md/);
    assert.equal(await detail.getByRole('heading', { name: source.source.name, exact: true }).count(), 1, 'A delayed directory response cannot replace the selected detail.');

    const oldDetail = fixture.holdNextResponse('knowledge_read', article.id);
    await activateNode(article.id); await oldDetail.captured;
    await activateNode(source.source.id);
    await detail.getByRole('heading', { name: source.source.name, exact: true }).waitFor();
    await releaseRead(oldDetail, params => params.name === 'knowledge_read' && params.arguments.id === article.id);
    assert.equal(await detail.getByRole('heading', { name: article.title, exact: true }).count(), 0);
    assert.equal(await detail.getByRole('heading', { name: source.source.name, exact: true }).count(), 1);
    assert.match(await detail.locator('.reader').innerText(), /源正文秘标/);
    assert.equal(await frame.locator('.reader').count(), 1);
    assert.equal(await retainedGraph.evaluate(node => node.isConnected && node === document.querySelector('.wiki-workspace-center .graph svg[role="group"]')), true);
    assert.ok((await page.evaluate(() => globalThis.calls)).every(name => ['knowledge_read', 'knowledge_list', 'knowledge_links', 'knowledge_groups'].includes(name)));
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: complete collections and source search paginate beyond overview with literal filters', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    for (let index = 0; index < 23; index++) {
      const source = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: `原始 ${index}`, name: `目录-${String(index).padStart(2, '0')}.txt`, mimeType: 'text/plain', text: 'full-collection-marker 目录正文' });
      await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: source.data.id, action: 'run' });
    }
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '资料', exact: true }).click();
    await frame.getByLabel('排序', { exact: true }).selectOption('name');
    await frame.locator('.status.loading:visible').first().waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.list .row').count(), 20);
    assert.match(await frame.locator('.list .row').first().textContent(), /目录-00/);
    await frame.getByRole('button', { name: '下一页', exact: true }).click();
    await frame.locator('.status.loading:visible').first().waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.list .row').count(), 3);
    await frame.getByRole('button', { name: '上一页', exact: true }).click();
    await frame.locator('.status.loading:visible').first().waitFor({ state: 'hidden' });
    await frame.locator('.catalog-query').fill('目录-22');
    await frame.locator('.list .row').filter({ hasText: '目录-22' }).waitFor();
    await frame.locator('.status.loading:visible').first().waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.list .row').count(), 1);
    await frame.locator('.list .row').click(); await frame.getByRole('button', { name: '返回', exact: true }).click();
    await frame.locator('.status.loading:visible').first().waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.catalog-query').inputValue(), '目录-22');
    await frame.getByRole('button', { name: '库内搜索', exact: true }).click();
    await frame.getByLabel('搜索范围', { exact: true }).selectOption('source');
    const search = frame.locator('.search-row input'); await search.fill('full-collection-marker'); await search.press('Enter');
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.search-result').count(), 20);
    assert.ok(await frame.locator('.search-result mark').count() >= 20);
    assert.equal(await frame.locator('.search-snippet').first().evaluate(node => getComputedStyle(node).whiteSpace), 'normal');
    await frame.getByRole('button', { name: '下一页', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.search-result').count(), 3);
    await page.setViewportSize({ width: 320, height: 720 });
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await createArticle(client, '搜索范围', 'full-collection-marker');
    const result = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'query', query: 'full-collection-marker' } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), result);
    await frame.waitForFunction(() => document.querySelector('.search-row select')?.value === '');
    assert.equal(await frame.getByLabel('搜索范围', { exact: true }).inputValue(), '', 'A new host search uses the scope of its actual result.');
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: article editor preserves drafts, verifies unknown saves, reads history and uses host exports', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const article = await createArticle(client);
    const show = async revision => {
      const result = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: article.id, revision } });
      await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), result);
      await frame.locator('.reader').waitFor(); await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    };
    await show(1);
    const open = () => frame.locator('.reader-heading').getByRole('button', { name: '编辑正文', exact: true }).click();
    await open(); const editor = frame.locator('.page-editor'); const input = editor.getByLabel('Markdown', { exact: true });
    const markdown = '## 手工更新\n\n| 项目 | 状态 |\n| --- | --- |\n| 证据 | 保留 |\n\n- [x] 审核\n\n## 参考资料\n\n[参考](https://example.com/wiki)';
    await input.fill(markdown); await editor.getByRole('button', { name: '预览', exact: true }).click();
    assert.equal(await editor.locator('table tbody tr').count(), 1);
    await page.evaluate(() => globalThis.updateContext({ theme: 'dark' }));
    await editor.getByRole('button', { name: '编辑正文', exact: true }).click(); assert.equal(await input.inputValue(), markdown);
    await editor.getByRole('button', { name: '关闭并保留草稿', exact: true }).click(); await open(); assert.equal(await input.inputValue(), markdown);
    fixture.dropNextResponse('knowledge_edit');
    await editor.getByRole('button', { name: '保存正文', exact: true }).click();
    await editor.getByRole('button', { name: '核对保存结果', exact: true }).waitFor();
    assert.equal(await input.inputValue(), markdown); assert.ok(await input.isDisabled());
    await editor.getByRole('button', { name: '核对保存结果', exact: true }).click(); await editor.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_edit').length), 1);
    assert.match(await frame.locator('.reader-metadata').textContent(), /v2/);
    await frame.locator('.article-outline summary').click();
    await frame.getByRole('navigation', { name: '文章目录', exact: true }).getByRole('button', { name: '参考资料', exact: true }).click();
    assert.equal(await frame.locator('.reader .markdown').getByRole('heading', { name: '参考资料', exact: true }).evaluate(node => document.activeElement === node), true);
    await frame.locator('.reader .markdown a').click();
    await page.waitForFunction(() => globalThis.openedLinks.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.openedLinks), ['https://example.com/wiki']);
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '导出 Markdown', exact: true }).click();
    await page.waitForFunction(() => globalThis.downloads.length === 1);
    const exported = await page.evaluate(() => globalThis.downloads[0]);
    assert.match(exported.contents[0].resource.text, /手工更新/);
    await chooseArticleAction(frame, '版本历史');
    const history = frame.getByRole('dialog', { name: '版本历史', exact: true }); await history.locator('.list .row').first().waitFor();
    assert.equal(await history.locator('.list .row').count(), 2);
    await history.locator('.list .row').filter({ hasText: 'v1' }).click();
    await frame.getByText('第一版正文', { exact: true }).waitFor();
    await open(); await input.fill('历史草稿不能覆盖新版本'); await editor.getByRole('button', { name: '保存正文', exact: true }).click();
    await editor.getByText('文章已有新版本。草稿已保留，请关闭后查看最新版本再修改。', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '历史草稿不能覆盖新版本');
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: article.id })).data.page.revision, 2);
    await editor.getByRole('button', { name: '关闭并保留草稿', exact: true }).click();
    await show(2); await open(); await editor.locator('.editor-older-draft summary').click();
    assert.equal(await editor.getByLabel('旧版本草稿（只读，可选中文字复制）').inputValue(), '历史草稿不能覆盖新版本');
    assert.equal(await input.inputValue(), markdown, 'An older draft never silently overwrites the latest article.');
    await page.setViewportSize({ width: 320, height: 720 }); await editor.getByRole('button', { name: '预览', exact: true }).click();
    await mkdir('test-results/ui', { recursive: true }); await page.screenshot({ path: 'test-results/ui/knowledge-wiki-editor-320-dark.png' });
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const another = await createArticle(client, '另一篇文章', '另一篇的独立正文');
    const gate = fixture.holdNextResponse('knowledge_history', article.id);
    await editor.getByRole('button', { name: '关闭并保留草稿', exact: true }).click();
    await chooseArticleAction(frame, '版本历史'); await gate.captured;
    const newTarget = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: another.id, revision: 1 } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), newTarget);
    await history.waitFor({ state: 'hidden' }); gate.release();
    await frame.getByRole('heading', { name: '另一篇文章', exact: true }).waitFor();
    await chooseArticleAction(frame, '版本历史');
    await history.locator('.list .row').first().waitFor();
    assert.equal(await history.locator('.list .row').count(), 1);
    assert.match(await history.locator('.list .row').textContent(), /另一篇文章/);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: multi-file imports deduplicate, stop at file boundaries and never replay unknown writes', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click(); await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    const file = { name: '批量.txt', mimeType: 'text/plain', buffer: Buffer.from('已选择的合成资料') };
    await frame.locator('input[type=file]').setInputFiles([file, file]);
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).data.totals.sources, 1);
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_extract').length), 1);
    const gate = fixture.holdNextResponse('source_import', undefined);
    await frame.locator('input[type=file]').setInputFiles([{ ...file, name: '停止-1.txt' }, { ...file, name: '停止-2.txt' }]);
    await gate.captured; await frame.getByRole('button', { name: '停止后续导入', exact: true }).click(); gate.release();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).data.totals.sources, 2);
    const before = await page.evaluate(() => globalThis.calls.filter(name => name === 'source_import').length);
    fixture.dropNextResponse('source_import');
    await frame.locator('input[type=file]').setInputFiles([{ ...file, name: '未知-1.txt' }, { ...file, name: '未知-2.txt' }]);
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    await frame.locator('.status.error').getByText('操作结果未确认，请刷新核对；不会自动重试。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_import').length), before + 1);
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).data.totals.sources, 3);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: switching library panels replaces pending reads without releasing write ownership', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture; await organizationSource(client);
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click(); await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    const policyRead = fixture.holdNextResponse('knowledge_policy', undefined);
    let policy = await openLibraryTool(frame, '用途与规则'); await policyRead.captured;
    await policy.getByRole('button', { name: '关闭', exact: true }).click();
    let health = await openLibraryTool(frame, '知识检查'); await health.locator('.health-totals').waitFor();
    policyRead.release(); await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await health.locator('.health-totals').count(), 1);
    await health.getByRole('button', { name: '关闭', exact: true }).click();
    const healthRead = fixture.holdNextResponse('knowledge_health', undefined);
    health = await openLibraryTool(frame, '知识检查'); await healthRead.captured;
    await health.getByRole('button', { name: '关闭', exact: true }).click();
    policy = await openLibraryTool(frame, '用途与规则');
    await policy.getByLabel('知识库用途').fill('切换后的用途');
    healthRead.release(); await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await policy.getByLabel('知识库用途').inputValue(), '切换后的用途');
    const write = fixture.holdNextResponse('knowledge_policy', undefined);
    await policy.getByRole('button', { name: '保存规则', exact: true }).click(); await write.captured;
    await policy.getByRole('button', { name: '关闭', exact: true }).click();
    const healthCount = await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_health').length);
    health = await openLibraryTool(frame, '知识检查');
    await health.getByText('正在保存…', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_health').length), healthCount);
    write.release(); await page.waitForFunction(count => globalThis.calls.filter(name => name === 'knowledge_health').length > count, healthCount);
    await health.locator('.health-totals').waitFor();
    assert.equal((await knowledgeCall(client, 'knowledge_policy', { action: 'read' })).data.purpose, '切换后的用途');
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: touch scrolls the conversation until graph interaction is explicitly enabled', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ touch: true });
  try {
    const { page, frame, client, context } = fixture;
    const source = await organizationSource(client), current = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const staged = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: current.library.revision, payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title: '触屏图谱', markdown: '用于合成触屏滚动验收的知识正文。'.repeat(24), tags: [], citationIds: [source.anchors[0].id] }], relations: [] } });
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: staged.data.id, contentHash: staged.data.contentHash, baseRevision: staged.data.baseRevision });
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click(); await frame.locator('.summary h2').waitFor();
    const cdp = await context.newCDPSession(page);
    const drag = async () => {
      const bounds = await frame.locator('.graph').boundingBox(), x = bounds.x + bounds.width / 2, y = bounds.y + 145;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 10; step++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 8 }] }); await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve))); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await page.setViewportSize({ width: 360, height: 320 });
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion });
      await frame.evaluate(() => { document.querySelector('[data-app-content]').scrollTop = 0; });
      assert.equal(await frame.locator('.graph svg[role="group"]').evaluate(node => getComputedStyle(node).touchAction), 'pan-y');
      await drag(); await frame.waitForFunction(() => document.querySelector('[data-app-content]').scrollTop > 0);
      assert.equal(await frame.locator('.graph svg[role="group"]').getAttribute('data-pan-y'), '0');
      await frame.getByRole('button', { name: '拖动图谱', exact: true }).tap();
      await frame.evaluate(() => { document.querySelector('[data-app-content]').scrollTop = 0; globalThis.touchCancels = 0; document.querySelector('.graph svg[role="group"]').addEventListener('pointercancel', () => globalThis.touchCancels++); });
      assert.equal(await frame.locator('.graph svg[role="group"]').evaluate(node => getComputedStyle(node).touchAction), 'none');
      const calls = await page.evaluate(() => globalThis.calls.length);
      await drag();
      await frame.waitForFunction(() => Number(document.querySelector('.graph svg[role="group"]')?.getAttribute('data-pan-y')) < -60);
      assert.equal(await frame.evaluate(() => document.querySelector('[data-app-content]').scrollTop), 0);
      assert.equal(await frame.evaluate(() => globalThis.touchCancels), 0);
      assert.equal(await page.evaluate(() => globalThis.calls.length), calls);
      await frame.getByRole('button', { name: '适配图谱', exact: true }).click();
      await frame.getByRole('button', { name: '停止拖动', exact: true }).click();
    }
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: library changes clear old policy, organization drafts and late responses before writes', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const sourceA = await organizationSource(client), alternate = await fixture.alternateLibrary();
    const sourceB = await organizationSource(alternate.client);
    const policyA = await knowledgeCall(client, 'knowledge_policy', { action: 'read' }), policyB = await knowledgeCall(alternate.client, 'knowledge_policy', { action: 'read' });
    assert.equal(policyA.data.revision, policyB.data.revision);
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    let policy = await openLibraryTool(frame, '用途与规则');
    await policy.getByLabel('知识库用途').fill('仅属于 A 的草稿用途'); await policy.getByLabel('基础整理规则').fill('仅属于 A 的草稿规则');
    await policy.getByRole('button', { name: '关闭', exact: true }).click();
    let organization = await openOrganization(frame); await organization.getByLabel('整理规则（可选）').fill('仅属于 A 的追加规则');
    fixture.dropNextResponse('organization_batch'); await organization.getByRole('button', { name: '准备批次', exact: true }).click();
    await organization.getByText('批次操作结果未确认，请刷新核对；不会自动重试。', { exact: true }).waitFor();
    await organization.getByRole('button', { name: '关闭整理面板', exact: true }).click();
    policy = await openLibraryTool(frame, '用途与规则');
    const gate = fixture.holdNextResponse('knowledge_policy', undefined);
    await policy.getByRole('button', { name: '载入最新（覆盖草稿）', exact: true }).click(); await gate.captured;
    alternate.activate();
    const openedB = await knowledgeCall(alternate.client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), openedB);
    await frame.locator(`.graph-node[data-node-id="${sourceB.source.id}"]`).waitFor();
    await frame.locator('dialog[open]').waitFor({ state: 'hidden' });
    policy = await openLibraryTool(frame, '用途与规则');
    await frame.waitForFunction(() => document.querySelector('#library-purpose')?.disabled === false);
    assert.equal(await policy.getByLabel('知识库用途').inputValue(), policyB.data.purpose);
    assert.equal(await policy.getByLabel('基础整理规则').inputValue(), policyB.data.rulesText);
    await policy.getByLabel('知识库用途').fill('B 的用途'); await policy.getByLabel('基础整理规则').fill('B 的基础规则');
    gate.release(); await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await policy.getByLabel('知识库用途').inputValue(), 'B 的用途');
    await policy.getByRole('button', { name: '保存规则', exact: true }).click();
    await policy.getByText('规则已保存；已有批次保持原规则快照。', { exact: true }).waitFor();
    assert.equal((await knowledgeCall(alternate.client, 'knowledge_policy', { action: 'read' })).data.purpose, 'B 的用途');
    assert.equal((await knowledgeCall(client, 'knowledge_policy', { action: 'read' })).data.purpose, policyA.data.purpose);
    await policy.getByLabel('知识库用途').fill('B 已发送的保存');
    const pendingWrite = fixture.holdNextResponse('knowledge_policy', undefined);
    await policy.getByRole('button', { name: '保存规则', exact: true }).click(); await pendingWrite.captured;
    await policy.getByRole('button', { name: '关闭', exact: true }).click();
    fixture.activatePrimary();
    const openedA = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), openedA);
    await frame.locator(`.graph-node[data-node-id="${sourceA.source.id}"]`).waitFor();
    policy = await openLibraryTool(frame, '用途与规则');
    await frame.waitForFunction(() => document.querySelector('#library-purpose')?.disabled === false);
    pendingWrite.release(); await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await policy.getByLabel('知识库用途').inputValue(), policyA.data.purpose);
    assert.equal((await knowledgeCall(client, 'knowledge_policy', { action: 'read' })).data.purpose, policyA.data.purpose);
    assert.equal((await knowledgeCall(alternate.client, 'knowledge_policy', { action: 'read' })).data.purpose, 'B 已发送的保存');
    await policy.getByRole('button', { name: '关闭', exact: true }).click();
    alternate.activate();
    const reopenedB = await knowledgeCall(alternate.client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), reopenedB);
    await frame.locator(`.graph-node[data-node-id="${sourceB.source.id}"]`).waitFor();
    organization = await openOrganization(frame);
    assert.equal(await organization.getByLabel('整理规则（可选）').inputValue(), '');
    await organization.getByRole('button', { name: '准备批次', exact: true }).click();
    await organization.getByRole('button', { name: '复制请求', exact: true }).waitFor();
    const queueB = await knowledgeCall(alternate.client, 'organization_queue', {}), batchB = await knowledgeCall(alternate.client, 'organization_batch', { action: 'read', id: queueB.data.activeBatch.id });
    assert.equal(batchB.data.sourceRefs[0].sourceVersionId, sourceB.source.id);
    assert.notEqual(batchB.data.sourceRefs[0].sourceVersionId, sourceA.source.id);
    assert.doesNotMatch(batchB.data.rulesText, /仅属于 A/);
    assert.ok((await knowledgeCall(client, 'organization_queue', {})).data.activeBatch, 'An old write is not replayed or falsely rolled back during rebinding.');
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: first file import binds library identity before an unknown write and never replays it', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    fixture.dropNextResponse('source_import');
    await frame.locator('input[type=file]').setInputFiles({ name: 'first-unconfirmed.md', mimeType: 'text/markdown', buffer: Buffer.from('First source with an unconfirmed response') });
    await frame.getByText('操作结果未确认，请刷新核对；不会自动重试。', { exact: true }).waitFor();
    const calls = await page.evaluate(() => globalThis.calls);
    assert.ok(calls.indexOf('knowledge_read') >= 0 && calls.indexOf('knowledge_read') < calls.indexOf('source_import'));
    await frame.locator('input[type=file]').setInputFiles({ name: 'blocked-retry.md', mimeType: 'text/markdown', buffer: Buffer.from('Must remain blocked before receipt verification') });
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_import').length), 1);
    await frame.getByRole('button', { name: '刷新知识库', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_import').length), 1);
    const sources = (await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).data.sources;
    assert.deepEqual(sources.map(source => source.name), ['first-unconfirmed.md']);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: unknown source writes stay bound to their library without replaying or blocking another library', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const sourceA = await organizationSource(client), alternate = await fixture.alternateLibrary();
    const sourceB = await organizationSource(alternate.client);
    const importDisabled = async () => {
      const more = frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true });
      await more.click();
      const disabled = await frame.getByRole('button', { name: '导入资料', exact: true }).isDisabled();
      await more.click(); return disabled;
    };
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    fixture.dropNextResponse('source_import');
    await frame.locator('input[type=file]').setInputFiles({ name: 'unconfirmed-a.md', mimeType: 'text/markdown', buffer: Buffer.from('Unconfirmed source only in library A') });
    await frame.getByText('操作结果未确认，请刷新核对；不会自动重试。', { exact: true }).waitFor();
    assert.equal(await importDisabled(), true);
    alternate.activate();
    const openedB = await knowledgeCall(alternate.client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), openedB);
    await frame.locator(`.graph-node[data-node-id="${sourceB.source.id}"]`).waitFor();
    assert.equal(await importDisabled(), false, 'A missing receipt in A must not lock writes in B.');
    await frame.locator('input[type=file]').setInputFiles({ name: 'confirmed-b.md', mimeType: 'text/markdown', buffer: Buffer.from('Confirmed source only in library B') });
    await frame.locator('.reader').getByText('Confirmed source only in library B', { exact: true }).waitFor();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    fixture.activatePrimary();
    const reopenedA = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), reopenedA);
    await frame.locator(`.graph-node[data-node-id="${sourceA.source.id}"]`).waitFor();
    assert.equal(await importDisabled(), true, 'Returning to A must preserve its unknown outcome until verification.');
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await importDisabled(), false);
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_import').length), 2, 'Receipt verification must not replay either import.');
    const sourcesA = (await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).data.sources;
    const sourcesB = (await knowledgeCall(alternate.client, 'knowledge_read', { kind: 'library' })).data.sources;
    assert.ok(sourcesA.some(source => source.name === 'unconfirmed-a.md'));
    assert.ok(!sourcesB.some(source => source.name === 'unconfirmed-a.md'));
    assert.ok(sourcesB.some(source => source.name === 'confirmed-b.md'));
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: article reference windows append without changing the historical article revision', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const texts = Array.from({ length: 32 }, (_, index) => `Synthetic reference ${index + 1}`);
    const imported = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '分页出处合成资料', name: 'references.md', mimeType: 'text/markdown', text: texts.join('\n') });
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: imported.data.id, action: 'attach', extraction: { method: 'synthetic-reference-fixture', methodVersion: '1', status: 'complete', blocks: texts.map((text, index) => ({ id: `block-${index + 1}`, text, locator: { kind: 'text', startLine: index + 1, endLine: index + 1 } })) } });
    const source = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: imported.data.id, limit: 50 })).data;
    assert.equal(source.anchors.length, 32);
    const pageId = randomUUID();
    const create = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: imported.library.revision, payload: { pages: [{ id: pageId, expectedRevision: 0, title: '分页知识', markdown: '旧版本完整正文应在加载出处时保留。', tags: [], citationIds: source.anchors.map(anchor => anchor.id) }], relations: [] } });
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: create.data.id, contentHash: create.data.contentHash, baseRevision: create.data.baseRevision });
    const opened = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: pageId, revision: 1 } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    await frame.getByRole('button', { name: '更多出处', exact: true }).waitFor();
    assert.equal(await frame.locator('.article-reference').count(), 20);
    const current = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const edit = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: current.library.revision, payload: { pages: [{ id: pageId, expectedRevision: 1, title: '分页知识新版', markdown: '新版本正文不可替换当前历史阅读。', tags: [], citationIds: [source.anchors[0].id] }], relations: [] } });
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: edit.data.id, contentHash: edit.data.contentHash, baseRevision: edit.data.baseRevision });
    await frame.getByRole('button', { name: '更多出处', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.article-reference').count(), 32);
    assert.equal(await frame.getByRole('button', { name: '更多出处', exact: true }).count(), 0);
    assert.match(await frame.locator('.reader').innerText(), /旧版本完整正文应在加载出处时保留/);
    assert.doesNotMatch(await frame.locator('.reader').innerText(), /新版本正文不可替换/);
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.article-reader .reader-metadata').textContent(), 'v1');
    assert.match(await frame.locator('.reader').innerText(), /旧版本完整正文应在加载出处时保留/);
    assert.doesNotMatch(await frame.locator('.reader').innerText(), /新版本正文不可替换/);
    // A saved 0.2 page result carried the entire reference set, before windows
    // had explicit offset/hasMore fields. It must remain a valid history target.
    const latestView = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: pageId, revision: 2 } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), latestView);
    await frame.locator('.reader h2').getByText('分页知识新版', { exact: true }).waitFor();
    assert.equal(await frame.locator('.article-reference').count(), 1);
    const legacy = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: pageId, revision: 1 } });
    legacy.data = (await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pageId, revision: 1, limit: 50 })).data;
    delete legacy.data.offset; delete legacy.data.hasMore;
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), legacy);
    await frame.locator('.reader h2').getByText('分页知识', { exact: true }).waitFor();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.article-reference').count(), 32);
    assert.equal(await frame.getByRole('button', { name: '更多出处', exact: true }).count(), 0);
    assert.equal(await frame.locator('.article-reader .reader-metadata').textContent(), 'v1');
    assert.match(await frame.locator('.reader').innerText(), /旧版本完整正文应在加载出处时保留/);
    assert.doesNotMatch(await frame.locator('.reader').innerText(), /新版本正文不可替换/);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: legacy PDF can be re-extracted and the picker rejects unsafe transfer sizes before sending', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture, pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    const imported = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '旧 PDF 原件', name: pdf.name, mimeType: pdf.mimeType, base64: Buffer.from(pdf.bytes).toString('base64') });
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: imported.data.id, action: 'attach', extraction: { method: 'legacy-no-pdf', methodVersion: '0', status: 'unsupported', blocks: [], warnings: ['Previously unsupported.'] } });
    const view = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'source', id: imported.data.id } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), view);
    await frame.locator('.source-empty-state').getByText('当前宿主无法预览此原件。', { exact: true }).waitFor();
    await frame.getByRole('button', { name: '重新提取原件', exact: true }).click();
    assert.equal(await frame.getByRole('button', { name: '打开原件', exact: true }).count(), 0);
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.match(await frame.locator('.reader').innerText(), /Synthetic citation evidence/);
    assert.equal(await frame.locator('.source-page').getAttribute('aria-label'), '第 1 页');
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_extract').length), 1);
    const beforeImport = await page.evaluate(() => globalThis.calls.filter(name => name === 'source_import').length);
    await frame.locator('input[type=file]').setInputFiles({ name: 'over-transfer-limit.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(17 * 1024 * 1024) });
    await frame.getByText('界面导入上限为 16 MiB。更大的文件可通过工作区原生工具导入。', { exact: true }).waitFor();
    assert.equal(await frame.locator('input[type=file]').inputValue(), '');
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_import').length), beforeImport);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: opening originals requests the selected archived version and cancels on navigation', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ preview: true });
  try {
    const { frame, page, client } = fixture;
    const pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    const base64 = Buffer.from(pdf.bytes).toString('base64');
    const archived = (await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: '归档原件', name: '资料.pdf', mimeType: 'application/octet-stream', base64,
    })).data;
    await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), sourceId: archived.sourceId, title: '新版归档原件', name: '新版资料.pdf',
      mimeType: 'application/pdf', base64: Buffer.concat([Buffer.from(pdf.bytes), Buffer.from('\n% revised\n')]).toString('base64'),
    });
    const target = { kind: 'source', id: archived.id };
    const result = await knowledgeCall(client, 'knowledge_view', { target });
    await page.evaluate(value => {
      globalThis.previewMode = 'hold';
      return globalThis.sendResult({ content: [], structuredContent: value });
    }, result);
    await frame.locator('.source-reader-heading').getByRole('img', { name: '待解析', exact: true }).waitFor();
    const preview = frame.getByRole('button', { name: '打开原件', exact: true });
    await preview.click();
    await page.waitForFunction(() => globalThis.previews.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.previews), [{
      name: '资料.pdf', mimeType: 'application/octet-stream', sha256: archived.sha256,
      resources: [{ uri: `${archived.resourceUri}?part=0`, byteLength: archived.byteLength }],
    }]);
    assert.equal(await preview.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => globalThis.calls), []);
    await frame.getByRole('button', { name: '返回', exact: true }).click();
    await page.waitForFunction(() => globalThis.cancelledPreviews === 1);

    const text = (await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: '原始文本', name: 'text.txt', mimeType: 'text/plain; charset=utf-8', text: '原文',
    })).data;
    const textResult = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'source', id: text.id } });
    await page.evaluate(value => {
      globalThis.previewMode = 'accept';
      return globalThis.sendResult({ content: [], structuredContent: value });
    }, textResult);
    await preview.click();
    await page.waitForFunction(() => globalThis.previews.length === 2);
    assert.deepEqual(await page.evaluate(() => globalThis.previews[1]), {
      name: 'text.txt', mimeType: 'text/plain', sha256: text.sha256,
      resources: [{ uri: `${text.resourceUri}?part=0`, byteLength: text.byteLength }],
    });
    assert.deepEqual(fixture.errors, []);
    assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: pending sources expose the original and render extracted Markdown without changing the evidence', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ preview: true });
  try {
    const { client, frame, page } = fixture;
    const text = [
      '# 阅读笔记', '', '保留 **原始证据**。', '', '- 第一项', '- 第二项', '',
      '| 指标 | 取值 |', '| --- | --- |', '| 结果 | 42 |', '',
      '```text', 'sample_code', '```', '', '![外链图片](https://example.invalid/fixture.png)',
    ].join('\n');
    const source = (await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: '合成阅读资料', name: '阅读资料.md', mimeType: 'text/markdown', text,
    })).data;
    const target = { kind: 'source', id: source.id };
    const show = async () => {
      const result = await client.callTool({ name: 'knowledge_view', arguments: { target } });
      assert.ok(!result.isError);
      await page.evaluate(result => globalThis.sendResult(result), result);
    };
    await show();

    const empty = frame.locator('.source-empty-state');
    await empty.getByRole('heading', { name: '待解析', exact: true }).waitFor();
    assert.match(await empty.locator('p').innerText(), /原件|归档/);
    await frame.locator('.source-reader-heading').getByRole('img', { name: '待解析', exact: true }).waitFor();
    assert.equal(await frame.locator('.source-reader-heading').getByRole('button', { name: '打开原件', exact: true }).count(), 0);
    await empty.getByRole('button', { name: '打开原件', exact: true }).click();
    await page.waitForFunction(() => globalThis.previews.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.previews[0]), {
      name: source.name, mimeType: 'text/markdown', sha256: source.sha256,
      resources: [{ uri: `${source.resourceUri}?part=0`, byteLength: source.byteLength }],
    });
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'source_extract').length), 0);
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id })).data.extraction, undefined);
    await mkdir('test-results/ui', { recursive: true });
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-source-pending.png' });

    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: source.id, expectedExtractionId: null, action: 'run' });
    const extraction = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id })).data;
    await show();
    const content = frame.locator('.source-page-text.markdown');
    await content.getByRole('heading', { name: '阅读笔记', exact: true }).waitFor();
    assert.equal(await empty.count(), 0);
    assert.equal(await content.locator('strong').textContent(), '原始证据');
    assert.deepEqual(await content.locator('li').allTextContents(), ['第一项', '第二项']);
    await content.getByRole('table').getByRole('cell', { name: '42', exact: true }).waitFor();
    assert.match(await content.locator('pre code').textContent(), /sample_code/);
    assert.equal(await content.locator('img').count(), 0);
    assert.ok(await frame.locator('.source-reader-heading').getByRole('button', { name: '打开原件', exact: true }).isVisible());
    const reread = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id, extractionId: extraction.extraction.id })).data;
    assert.deepEqual(reread.blocks, extraction.blocks);
    const original = (await client.readResource({ uri: source.resourceUri })).contents[0];
    assert.equal(Buffer.from(original.blob, 'base64').toString('utf8'), text);
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-source-markdown.png' });
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: editable originals reopen after an external edit and refresh without changing prior evidence', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ managedFile: true, preview: true });
  try {
    const { page, client } = fixture;
    const name = '合成托管资料.md';
    await fixture.frame.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from('# 合成托管资料') });
    await fixture.frame.locator('.source-page-text').getByRole('heading', { name: '合成托管资料', exact: true }).waitFor();
    const catalog = (await knowledgeCall(client, 'knowledge_list', { kind: 'source', query: name, limit: 2 })).data;
    assert.equal(catalog.items.length, 1);
    const initial = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: catalog.items[0].id })).data;
    const { source } = initial;
    assert.equal(source.editable, true);
    const anchor = initial.anchors[0];
    const article = await createArticle(client, '引用旧证据的合成文章', '证据应保持在原提取版本。', [anchor.id]);

    await writeFile(join(fixture.dataDirectory, 'files', source.sourceId, name), '# 保存后的合成资料');
    await page.setViewportSize({ width: 1160, height: 720 });
    const frame = await fixture.reopen();
    assert.notEqual(frame, fixture.frame);
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    const reopenedCatalog = frame.locator('.wiki-workspace-catalog');
    await reopenedCatalog.getByRole('button', { name: '资料', exact: true }).click();
    await reopenedCatalog.locator('.row').filter({ hasText: name }).click();
    const detail = frame.locator('.source-reader-view');
    await detail.locator('.source-page-text').getByRole('heading', { name: '合成托管资料', exact: true }).waitFor();
    assert.equal(await detail.getByRole('heading', { name: '保存后的合成资料', exact: true }).count(), 0);
    const header = frame.locator('.source-reader-heading');
    const open = header.getByRole('button', { name: '打开原件', exact: true });
    await open.click();
    await page.waitForFunction(() => globalThis.managedOpens.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.managedOpens), [{ path: `files/${source.sourceId}/${name}` }]);
    assert.deepEqual(await page.evaluate(() => globalThis.previews), []);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.find(tool => tool.name === 'source_prepare_managed_file')?._meta?.ui?.visibility, ['app']);

    await page.evaluate(() => { globalThis.managedOpenMode = 'unknown'; });
    await open.click();
    await frame.getByText('无法确认原件是否已打开，请查看侧栏。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.managedOpens.length), 2);
    assert.deepEqual(await page.evaluate(() => globalThis.previews), []);

    await header.getByLabel('资料操作', { exact: true }).click();
    await header.getByRole('button', { name: '重新提取原件', exact: true }).click();
    await detail.locator('.source-page-text').getByRole('heading', { name: '保存后的合成资料' }).waitFor();
    const previous = (await knowledgeCall(client, 'knowledge_read', {
      kind: 'source', id: source.id, extractionId: source.extraction.id,
    })).data;
    assert.equal(previous.blocks[0].text, '# 合成托管资料');
    assert.equal(previous.anchors[0].id, anchor.id);
    assert.equal(previous.anchors[0].quoteHash, anchor.quoteHash);

    const current = (await knowledgeCall(client, 'knowledge_list', { kind: 'source', query: name, limit: 2 })).data.items[0];
    const preparing = fixture.holdNextResponse('source_prepare_managed_file', current.id);
    await open.click(); await preparing.captured;
    const olderView = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'source', id: source.id } } });
    await page.evaluate(result => globalThis.sendResult(result), olderView);
    await detail.locator('.source-page-text').getByRole('heading', { name: '合成托管资料', exact: true }).waitFor();
    await header.getByRole('button', { name: '查看最新提取版本', exact: true }).waitFor();
    const preparedResponse = page.waitForResponse(response => response.url().endsWith('/tool') &&
      response.request().postDataJSON()?.name === 'source_prepare_managed_file');
    preparing.release(); await (await preparedResponse).finished();
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => globalThis.managedOpens.length), 2);
    assert.deepEqual(await page.evaluate(() => globalThis.previews), []);

    const articleView = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'page', id: article.id, revision: article.revision } } });
    assert.ok(!articleView.isError);
    await page.evaluate(result => globalThis.sendResult(result), articleView);
    await frame.locator('.article-reference').filter({ hasText: name }).click();
    await detail.locator('.source-page-text').getByRole('heading', { name: '合成托管资料', exact: true }).waitFor();
    await header.getByRole('button', { name: '查看最新提取版本', exact: true }).waitFor();
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: a historical original keeps immutable preview on a managed-file host', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ managedFile: true, preview: true });
  try {
    const { frame, page, client } = fixture;
    const previous = (await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: '合成历史原件', name: 'history.md', mimeType: 'text/markdown', text: 'Historical bytes',
    })).data;
    const updated = (await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: '合成当前原件', name: 'history.md', mimeType: 'text/markdown', text: 'Current bytes', sourceId: previous.sourceId,
    })).data;
    assert.notEqual(updated.id, previous.id);
    const result = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'source', id: previous.id } } });
    assert.ok(!result.isError);
    await page.evaluate(result => globalThis.sendResult(result), result);
    await frame.locator('.source-reader-view').getByRole('button', { name: '打开原件', exact: true }).click();
    await page.waitForFunction(() => globalThis.previews.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.previews), [{
      name: previous.name, mimeType: previous.mimeType, sha256: previous.sha256,
      resources: [{ uri: `${previous.resourceUri}?part=0`, byteLength: previous.byteLength }],
    }]);
    assert.deepEqual(await page.evaluate(() => globalThis.managedOpens), []);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: detail headers keep titles and controls accessible at sidebar widths', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ preview: true });
  try {
    const { frame, page, client } = fixture;
    const pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    const filename = '56740_When_Where_and_How_Experimental_Knowledge_Source.pdf';
    const source = (await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: filename, name: filename, mimeType: 'application/pdf',
      base64: Buffer.from(pdf.bytes).toString('base64'),
    })).data;
    await knowledgeCall(client, 'source_extract', {
      operationId: randomUUID(), sourceVersionId: source.id, action: 'attach', extraction: {
        method: 'synthetic-header-fixture', methodVersion: '1', status: 'complete', warnings: [],
        blocks: [{ id: 'page-1', text: 'Synthetic PDF header evidence.', locator: { kind: 'pdf', page: 1 } }],
      },
    });
    const detail = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id })).data;
    const pageId = randomUUID();
    const staged = (await knowledgeCall(client, 'wiki_commit', {
      operationId: randomUUID(), baseRevision: 0, payload: {
        pages: [{ id: pageId, expectedRevision: 0, title: '用于验证详情页标题布局的知识文章', markdown: '## 正文\n\n正文保持可阅读。', tags: [], citationIds: [detail.anchors[0].id] }], relations: [],
      },
    })).data;
    const checkHeader = async (kind, target, heading) => {
      const result = await client.callTool({ name: 'knowledge_view', arguments: { target } });
      assert.ok(!result.isError, `${kind}: the requested reader opens successfully`);
      await page.evaluate(result => globalThis.sendResult(result), result);
      await frame.locator('.reader>.reader-heading').getByRole('heading', { name: heading, exact: true }).waitFor();
      for (const [width, theme] of [[504, 'light'], [320, 'dark']]) {
        await page.setViewportSize({ width, height: 720 });
        await page.evaluate(theme => globalThis.updateContext({ theme, locale: 'zh-CN' }), theme);
        await frame.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
        const geometry = await frame.locator('.reader>.reader-heading').evaluate(header => {
          const rect = header.getBoundingClientRect();
          const buttons = [...header.querySelectorAll('button, .article-actions-disclosure > summary, .source-actions-disclosure > summary')].filter(control =>
            control.getClientRects().length && (control.tagName === 'SUMMARY' || !control.closest('details:not([open])')),
          );
          const toolbar = header.querySelector('.article-reading-toolbar');
          const title = header.querySelector('h2').getBoundingClientRect();
          return {
            height: rect.height,
            articleToolbarBelowTitle: toolbar && toolbar.getBoundingClientRect().top >= title.bottom,
            aligned: buttons.every(button => {
              const box = button.getBoundingClientRect();
              return box.top >= rect.top - 1 && box.bottom <= rect.bottom + 1;
            }),
            iconButtons: buttons.every(button => button.querySelector('svg') && !button.textContent?.trim() && button.title && button.getAttribute('aria-label')),
            overflow: document.documentElement.scrollWidth > innerWidth,
          };
        });
        assert.ok(geometry.aligned, `${kind}: visible controls stay within the header`);
        if (kind === 'article') {
          assert.ok(geometry.articleToolbarBelowTitle, 'The article title uses a row of its own.');
          const toolbar = frame.locator('.article-reading-toolbar');
          const edit = toolbar.getByRole('button', { name: '编辑正文', exact: true });
          const actions = toolbar.locator('summary[aria-label="文章操作"]');
          assert.equal(await edit.getAttribute('title'), '编辑正文');
          assert.equal((await edit.textContent()).trim(), '');
          assert.ok(await edit.locator('svg').isVisible());
          const size = control => control.evaluate(node => [node.offsetWidth, node.offsetHeight]);
          assert.deepEqual(await size(edit), [28, 28]);
          assert.deepEqual(await size(actions), [28, 28]);
          assert.equal(await frame.locator('.article-reader .reader-heading h2').evaluate(node => getComputedStyle(node).fontSize), '16px');
        } else {
          assert.ok(geometry.iconButtons, `${kind}: controls remain accessible icons in the title row`);
          assert.ok(geometry.height <= 36, `${kind}: the header stays one compact row`);
        }
        assert.equal(geometry.overflow, false, `${kind}: no horizontal page overflow`);
        assert.equal(await frame.locator('[data-app-content]>.action').count(), 0, `${kind}: back has no separate action row`);
        if (kind === 'source') {
          const preview = frame.getByRole('button', { name: '打开原件', exact: true });
          assert.equal(await preview.locator('xpath=ancestor::header').count(), 1);
          assert.equal(await frame.locator('.reader-heading .state-complete svg').count(), 1);
          const state = frame.locator('.reader-heading .state-complete');
          assert.equal(await state.innerText(), '');
          assert.equal(await state.getAttribute('role'), 'img');
          assert.equal(await state.getAttribute('aria-label'), '已解析');
          assert.equal(await state.getAttribute('title'), '已解析');
          const actions = frame.locator('.source-actions-disclosure');
          assert.equal(await actions.getAttribute('open'), null);
          assert.equal(await actions.locator('summary').getAttribute('aria-label'), '资料操作');
          const metadata = frame.locator('.source-original-metadata');
          assert.equal(await metadata.getAttribute('open'), null);
          assert.match(await metadata.textContent(), /application\/pdf/);
          assert.match(await metadata.textContent(), new RegExp(filename.replaceAll('.', '\\.')));
          assert.equal(await frame.locator('.source-reader-view > .reader-metadata,.source-reader-view > .archive-location').count(), 0);
        }
        await mkdir('test-results/ui', { recursive: true });
        await page.screenshot({ path: `test-results/ui/knowledge-wiki-${kind}-header-${width}-${theme}.png` });
      }
    };
    await checkHeader('source', { kind: 'source', id: source.id }, filename);
    await checkHeader('candidate', { kind: 'changeSet', id: staged.id, contentHash: staged.contentHash }, '知识更新');
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: staged.id, contentHash: staged.contentHash, baseRevision: staged.baseRevision });
    await checkHeader('article', { kind: 'page', id: pageId, revision: 1 }, '用于验证详情页标题布局的知识文章');
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: PDF extraction reads one physical page at a time and preserves navigation across presentation changes', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const pdf = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    const source = (await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '阅读示例', name: 'reading.pdf', mimeType: 'application/pdf', base64: Buffer.from(pdf.bytes).toString('base64') })).data;
    const blocks = Array.from({ length: 10 }, (_, index) => ({
      id: `page-${index + 1}`, locator: { kind: 'pdf', page: index + 1 },
      text: `PAGE-${index + 1} first paragraph.\n\n${'A long synthetic evidence paragraph preserves its original text. '.repeat(95)}\n\n<img src="https://invalid.example/image">`,
    }));
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: source.id, action: 'attach', extraction: { method: 'synthetic-paginated-report', methodVersion: '1', status: 'complete', warnings: [], blocks } });
    const result = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'source', id: source.id } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), result);
    const select = frame.getByRole('combobox', { name: '页码', exact: true }); await select.waitFor();
    assert.equal(await select.locator('option').count(), 10);
    assert.equal(await frame.locator('.source-page').count(), 1);
    assert.equal(await frame.getByRole('button', { name: '上一页', exact: true }).isDisabled(), true);
    assert.match(await frame.locator('.source-page-text').innerText(), /PAGE-1 first paragraph/);
    assert.equal(await frame.locator('.source-page img').count(), 0);
    await frame.evaluate(() => { document.querySelector('[data-app-content]').scrollTop = 900; });
    await frame.getByRole('button', { name: '下一页', exact: true }).click();
    assert.equal(await select.inputValue(), '2');
    const position = await frame.evaluate(() => {
      const rect = selector => {
        const value = document.querySelector(selector).getBoundingClientRect();
        return { top: value.top, bottom: value.bottom, height: value.height };
      };
      const main = document.querySelector('[data-app-content]');
      return {
        body: rect('.source-page-text').top, controls: rect('.source-pagination').bottom,
        nav: rect('.source-pagination'), scrollTop: main.scrollTop,
      };
    });
    assert.ok(position.body >= position.controls && position.body < position.controls + 60, JSON.stringify(position));
    await select.selectOption('6');
    const calls = await page.evaluate(() => globalThis.calls.length);
    for (const [width, locale, theme, reducedMotion] of [[960, 'zh-CN', 'light', 'no-preference'], [320, 'en-US', 'dark', 'reduce']]) {
      await page.setViewportSize({ width, height: 720 }); await page.emulateMedia({ reducedMotion });
      await page.evaluate(context => globalThis.updateContext(context), { locale, theme, 'ui/shared-header': { height: 44, left: 0, right: 0 } });
      await frame.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      assert.equal(await frame.locator('.source-page-select').inputValue(), '6');
      assert.equal(await frame.locator('.source-page').getAttribute('aria-label'), locale.startsWith('zh') ? '第 6 页' : 'Page 6');
      assert.equal(await frame.locator('.source-page-select').getAttribute('title'), await frame.locator('.source-page-select').getAttribute('aria-description'));
      const pageControls = await frame.locator('.source-pagination').evaluate(nav => {
        const rect = nav.getBoundingClientRect();
        const controls = [...nav.querySelectorAll('.source-format,.reader-action,select')].map(node => node.getBoundingClientRect());
        return { height: rect.height, aligned: controls.every(box => box.top >= rect.top && box.bottom <= rect.bottom), countRows: nav.querySelectorAll('.source-page-count').length };
      });
      assert.ok(pageControls.aligned && pageControls.height <= 44, JSON.stringify(pageControls));
      assert.equal(pageControls.countRows, 0);
      assert.match(await frame.locator('.source-page').innerText(), /PAGE-6 first paragraph/);
      assert.equal(await frame.locator('.source-page-text p').count(), 3);
      assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await mkdir('test-results/ui', { recursive: true });
      await page.screenshot({ path: `test-results/ui/knowledge-wiki-pdf-reader-${width}-${theme}.png` });
    }
    assert.equal(await page.evaluate(() => globalThis.calls.length), calls, 'Reading and presentation changes never call business tools.');
    const original = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id })).data;
    assert.deepEqual(original.blocks.map(block => block.text), blocks.map(block => block.text));
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: source, article and library names use guarded edits and verify unknown writes without replay', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const source = await organizationSource(client);
    const show = async target => {
      const result = await knowledgeCall(client, 'knowledge_view', { target });
      await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), result);
      await frame.locator('.reader').waitFor();
    };
    const dialog = frame.getByRole('dialog', { name: '重命名', exact: true });
    const renameCalls = () => page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_rename').length);
    await show({ kind: 'source', id: source.source.id });
    const sourceActions = frame.locator('.source-actions-disclosure');
    await sourceActions.locator('summary[aria-label="资料操作"]').click();
    await sourceActions.getByRole('button', { name: '重命名', exact: true }).click();
    await dialog.getByLabel('新名称', { exact: true }).fill('../unsafe.md');
    await dialog.getByRole('button', { name: '保存名称', exact: true }).click();
    await dialog.getByText('请输入有效名称，不能包含路径或控制字符。', { exact: true }).waitFor();
    assert.equal(await renameCalls(), 0);
    await dialog.getByLabel('新名称', { exact: true }).fill('研究记录.md');
    await dialog.getByRole('button', { name: '保存名称', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await frame.getByRole('heading', { name: '研究记录.md', exact: true }).waitFor();
    const renamedSource = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.source.id })).data.source;
    assert.equal(renamedSource.name, source.source.name); assert.equal(renamedSource.sha256, source.source.sha256); assert.equal(renamedSource.displayName, '研究记录.md');
    const id = randomUUID();
    const staged = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: 0, payload: { pages: [{ id, expectedRevision: 0, title: '原文章标题', markdown: '正文和引用保持不变。', tags: [], citationIds: [source.anchors[0].id] }], relations: [] } })).data;
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: staged.id, contentHash: staged.contentHash, baseRevision: staged.baseRevision });
    await show({ kind: 'page', id, revision: 1 });
    await chooseArticleAction(frame, '重命名');
    await dialog.getByRole('button', { name: '保存名称', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    assert.equal(await renameCalls(), 1, 'An unchanged title must not invalidate existing review candidates.');
    fixture.dropNextResponse('knowledge_rename');
    await chooseArticleAction(frame, '重命名');
    await dialog.getByLabel('新名称', { exact: true }).fill('新的文章标题');
    await dialog.getByRole('button', { name: '保存名称', exact: true }).click();
    await dialog.getByRole('button', { name: '核对改名结果', exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '保存名称', exact: true }).isDisabled(), true);
    await dialog.getByRole('button', { name: '核对改名结果', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' }); await frame.getByRole('heading', { name: '新的文章标题', exact: true }).waitFor();
    assert.equal(await renameCalls(), 2);
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'page', id, revision: 1 })).data.page.title, '原文章标题');
    await chooseArticleAction(frame, '重命名');
    await knowledgeCall(client, 'knowledge_rename', { kind: 'page', id, expectedRevision: 2, name: '别处更新的标题', operationId: randomUUID() });
    await dialog.getByLabel('新名称', { exact: true }).fill('不能覆盖的标题');
    await dialog.getByRole('button', { name: '保存名称', exact: true }).click();
    await dialog.locator('.rename-message').filter({ hasText: /.+/ }).waitFor();
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'page', id })).data.page.title, '别处更新的标题');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '重命名知识库', exact: true }).click();
    await dialog.getByLabel('新名称', { exact: true }).fill('论文知识库');
    await dialog.getByRole('button', { name: '保存名称', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).library.title, '论文知识库');
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: graph keyboard focus exposes the full source name in a dense library', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    for (let index = 0; index < 24; index++) await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: `资料 ${index}`, name: `A readable source document ${index}.md`, mimeType: 'text/markdown', text: 'Synthetic source.',
    });
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('.graph-node').first().waitFor();
    assert.equal(await frame.locator('.graph-node').count(), 24);
    const calls = await page.evaluate(() => globalThis.calls.length);
    const focused = frame.locator('.graph-node[tabindex="0"]'); await focused.focus();
    assert.ok(await focused.locator('.graph-label text').count());
    assert.equal(await focused.locator('title').textContent(), await focused.getAttribute('aria-label'));
    assert.equal(await page.evaluate(() => globalThis.calls.length), calls);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: graph fills the available viewport and source summary shows only the filename', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const source = await organizationSource(client);
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('.graph-node').waitFor();
    const checkLayout = async () => {
      const geometry = await frame.evaluate(() => {
        const content = document.querySelector('[data-app-content]');
        const workspace = document.querySelector('.wiki-workspace[data-mode="wide"]:not([hidden])');
        const bounds = (workspace?.querySelector('.wiki-workspace-center-content') ?? content).getBoundingClientRect();
        const panelNode = document.querySelector('.graph-panel');
        const panel = panelNode.getBoundingClientRect();
        const { borderTopWidth, borderBottomWidth } = getComputedStyle(panelNode);
        const graph = document.querySelector('.graph').getBoundingClientRect();
        const footer = document.querySelector('.summary')?.getBoundingClientRect().height ?? 0;
        const matrix = document.querySelector('.graph svg>g').getAttribute('transform').match(/matrix\(([^)]+)\)/)[1].trim().split(/\s+/).map(Number);
        return {
          bottomGap: bounds.bottom - (workspace ? 0 : parseFloat(getComputedStyle(content).paddingBottom)) - panel.bottom,
          graphHeight: graph.height, availableHeight: panel.height - footer - parseFloat(borderTopWidth) - parseFloat(borderBottomWidth),
          overflow: content.scrollHeight > content.clientHeight + 1 || document.documentElement.scrollWidth > innerWidth,
          scaleX: matrix[0], scaleY: matrix[3],
        };
      });
      assert.ok(Math.abs(geometry.bottomGap) < 2, JSON.stringify(geometry));
      assert.ok(Math.abs(geometry.graphHeight - geometry.availableHeight) < 2, JSON.stringify(geometry));
      assert.equal(geometry.overflow, false);
      assert.equal(geometry.scaleX, geometry.scaleY, 'Graph coordinates must never stretch separately on each axis.');
      assert.ok(geometry.scaleX <= 1.35, 'A sparse graph stays compact instead of being enlarged to fill the screen.');
    };
    await checkLayout();
    await frame.locator(`.graph-node[data-node-id="${source.source.id}"] .graph-mark`).click();
    await frame.locator('.source-summary h2').waitFor();
    assert.equal(await frame.locator('.source-summary h2').innerText(), source.source.name);
    assert.equal(await frame.locator('.source-summary p').count(), 0);
    assert.equal(await frame.locator('.source-summary').innerText(), `${source.source.name}\n部分解析`);
    for (const [width, height, reducedMotion, theme] of [
      [1160, 900, 'no-preference', 'light'], [440, 720, 'reduce', 'dark'], [320, 480, 'reduce', 'light'],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion });
      await page.evaluate(theme => globalThis.updateContext({ theme, 'ui/shared-header': { height: 44, left: 0, right: 0 } }), theme);
      await frame.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      await checkLayout();
      await frame.locator('.graph-node').focus();
      assert.equal(await frame.locator('.graph-node').evaluate(node => getComputedStyle(node).outlineStyle), 'none');
      assert.notEqual(await frame.locator('.graph-node .graph-halo').evaluate(node => getComputedStyle(node).stroke), 'rgba(0, 0, 0, 0)');
      if (width >= 760) {
        await frame.locator('.wiki-workspace-detail .wiki-workspace-panel-header .source-reader-heading').getByRole('heading', { name: source.source.name, exact: true }).waitFor();
        assert.equal(await frame.locator('.source-summary').count(), 0, 'The workspace shows the full source in its detail pane.');
      } else assert.equal(await frame.locator('.source-summary').evaluate(node => node.getBoundingClientRect().height < 64), true);
      await mkdir('test-results/ui', { recursive: true });
      await page.screenshot({ path: `test-results/ui/knowledge-wiki-graph-fill-${width}-${height}.png` });
    }
    await frame.getByRole('button', { name: '阅读全文', exact: true }).click();
    await frame.locator('.reader').waitFor();
    assert.equal(await frame.locator('.graph-panel').count(), 0);
    await frame.getByText('源正文秘标：只通过知识工具阅读，不放进宿主请求。', { exact: true }).first().waitFor();
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: graph is stable, keyboard accessible and animated within embedded bounds', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { page, frame, client } = fixture;
    const seeded = await seedKnowledge(client);
    const opened = await knowledgeCall(client, 'open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    await frame.locator('.graph-node').first().waitFor();
    const count = await frame.locator('.graph-node').count(); assert.ok(count <= 80);
    assert.ok(await frame.locator('.graph-node.source rect.graph-mark').count());
    assert.equal(await frame.locator('.graph-node[tabindex="0"]').count(), 1);
    const node = frame.locator(`.graph-node[data-node-id="${seeded.pages[0].id}"]`); await node.focus(); await node.press('Enter');
    await frame.locator('.summary h2').getByText(seeded.pages[0].title, { exact: true }).waitFor();
    assert.ok(await node.locator('.graph-label text').count(), 'The selected node must keep a readable label in a dense layout.');
    const positions = await frame.locator('.graph-node').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.dataset.nodeId, node.getAttribute('transform')])));
    const calls = await page.evaluate(() => globalThis.calls.length);
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion });
      await frame.getByRole('button', { name: '放大图谱', exact: true }).click();
      assert.ok(await frame.evaluate(() => document.getAnimations().some(animation => animation.playState === 'running')), 'Short graph transitions remain active in both animation preference settings.');
      await frame.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
      assert.ok(Number(await frame.locator('.graph svg[role="group"]').getAttribute('data-zoom')) > 1);
      await page.setViewportSize({ width: 320, height: 720 });
      await page.evaluate(() => globalThis.updateContext({ theme: 'dark', locale: 'en-US', 'ui/shared-header': { height: 44, left: 80, right: 70 } }));
      await frame.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      assert.deepEqual(await frame.locator('.graph-node').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.dataset.nodeId, node.getAttribute('transform')]))), positions);
      await page.evaluate(() => globalThis.updateContext({ locale: 'zh-CN', 'ui/shared-header': null }));
      const fit = frame.getByRole('button', { name: '适配图谱', exact: true });
      await fit.press('Enter');
      await frame.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
      assert.equal(await frame.locator('.graph svg[role="group"]').getAttribute('data-zoom'), '1');
      const controls = await frame.locator('.graph-controls').evaluate(node => ({
        width: node.clientWidth, height: node.clientHeight,
        icons: [...node.querySelectorAll('button:not([hidden]) svg')].map(icon => icon.getBoundingClientRect().width),
      }));
      assert.ok(controls.width <= 136 && controls.height <= 30, JSON.stringify(controls));
      assert.equal(controls.icons.length, 5);
      assert.ok(controls.icons.every(width => width === 16), JSON.stringify(controls.icons));
    }
    assert.equal(await page.evaluate(() => globalThis.calls.length), calls);
    await page.setViewportSize({ width: 1160, height: 800 });
    await page.evaluate(() => globalThis.updateContext({ theme: 'light' }));
    await frame.getByRole('button', { name: '适配图谱', exact: true }).click();
    await frame.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    await mkdir('test-results/ui', { recursive: true });
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-graph-reference-1160.png' });
    await page.setViewportSize({ width: 320, height: 720 });
    await frame.getByRole('button', { name: '聚焦关联', exact: true }).click();
    await frame.getByRole('button', { name: '返回概览', exact: true }).waitFor();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.ok(await frame.locator('.graph-node').count() < count);
    await frame.getByRole('button', { name: '两跳关联', exact: true }).click();
    await frame.getByRole('button', { name: '一跳关联', exact: true }).waitFor();
    await frame.getByRole('button', { name: '返回概览', exact: true }).click();
    assert.equal(await frame.locator('.graph-node').count(), count);
    await frame.locator('.graph-node[tabindex="0"]').focus();
    const oldFocus = await frame.evaluate(() => document.activeElement.dataset.nodeId);
    await frame.locator('.graph-node[tabindex="0"]').press('ArrowRight');
    if (await frame.evaluate(() => document.activeElement.dataset.nodeId) === oldFocus) await frame.locator('.graph-node[tabindex="0"]').press('ArrowLeft');
    assert.notEqual(await frame.evaluate(() => document.activeElement.dataset.nodeId), oldFocus);
    assert.equal(await frame.locator('.graph-node[tabindex="0"]').count(), 1);
    await frame.locator('.graph-legend-details>summary').click();
    await frame.getByText('大小表示当前图内连接数', { exact: true }).waitFor();
    await frame.locator('.graph-legend-details>summary').click();
    await mkdir('test-results/ui', { recursive: true });
    await page.mouse.move(1, 1);
    await frame.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-graph-explore-320.png' });
    await frame.getByRole('button', { name: '阅读全文', exact: true }).click();
    assert.equal(await frame.locator('.graph svg[role="group"]').count(), 0);
    assert.equal(await frame.evaluate(() => document.getAnimations().filter(animation => animation.effect?.target?.closest?.('.graph')).length), 0);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: sidebar articles render old escapes and keep secondary actions out of the reading flow', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const title = 'Research sources and their role in organizing knowledge across multiple domains';
    const markdown = String.raw`- Applications\: retrieval\, multimodal RAG\, and virtual\-environment use\.`;
    const source = (await knowledgeCall(client, 'source_import', {
      operationId: randomUUID(), title: '视觉记忆文献综述', name: 'review.md', mimeType: 'text/markdown',
      text: 'Retrieval, multimodal RAG, and virtual-environment use are included in this synthetic example.',
    })).data;
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: source.id, action: 'run' });
    const evidence = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id })).data.anchors[0];
    const article = await createArticle(client, title, markdown, [evidence.id]);
    await page.setViewportSize({ width: 1180, height: 750 });
    const result = await knowledgeCall(client, 'open_knowledge');
    await page.evaluate(value => globalThis.sendResult({ content: [], structuredContent: value }), result);
    const catalog = frame.locator('.wiki-workspace-catalog');
    await catalog.getByRole('button', { name: '知识', exact: true }).click();
    await catalog.locator('.row').filter({ hasText: title }).click();
    const detail = frame.locator('.wiki-workspace-detail');
    await detail.getByRole('heading', { name: title, exact: true }).waitFor();
    const menu = detail.locator('.article-actions-disclosure');
    assert.equal(await detail.locator('.current-links').count(), 0);
    assert.equal(await detail.locator('.markdown li').textContent(), 'Applications: retrieval, multimodal RAG, and virtual-environment use.');
    const reference = detail.getByRole('button', { name: /视觉记忆文献综述.*第 1 行/ });
    assert.ok(await reference.isVisible());
    assert.ok(await reference.evaluate(row => {
      const title = row.querySelector('.article-reference-title').getBoundingClientRect();
      const location = row.querySelector('.article-reference-location').getBoundingClientRect();
      return Math.abs((title.top + title.bottom) - (location.top + location.bottom)) < 2 && title.right <= location.left;
    }));
    assert.ok(await detail.getByRole('button', { name: '编辑正文', exact: true }).isVisible());
    assert.equal(await menu.getByRole('button', { name: '重命名' }).isVisible(), false);
    const summary = menu.locator('summary');
    await summary.press('Enter');
    await menu.getByRole('button', { name: '重命名' }).waitFor();
    await summary.press('Escape');
    assert.equal(await summary.evaluate(node => node === document.activeElement && !node.parentElement.open), true);
    assert.ok(await detail.locator('.reader-heading h2').evaluate(node => node.offsetHeight > parseFloat(getComputedStyle(node).lineHeight)));
    await mkdir('test-results/ui', { recursive: true });
    await summary.evaluate(node => node.blur());
    await detail.screenshot({ path: 'test-results/ui/knowledge-wiki-article-detail.png' });
    const saved = await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: article.id, revision: article.revision });
    assert.equal(saved.data.page.markdown, markdown);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: current backlinks, health findings and versioned policy use real tools', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const seeded = await seedKnowledge(client), ids = [randomUUID(), randomUUID()];
    const library = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const staged = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: library.library.revision, payload: { pages: ids.map(id => ({ id, expectedRevision: 0, title: '同名检查条目', markdown: '当前关系与引用验收。', tags: [], citationIds: [] })), relations: [{ from: ids[0], to: seeded.pages[0].id, kind: 'supports', anchorIds: [seeded.anchors[0].id] }] } });
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: staged.data.id, contentHash: staged.data.contentHash, baseRevision: staged.data.baseRevision });
    const target = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: seeded.pages[0].id, revision: 1 } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), target);
    await frame.locator('.current-links .row').first().waitFor();
    assert.match(await frame.locator('.current-links').innerText(), /同名检查条目|指向当前/);
    assert.equal(await frame.locator('.current-links h3').textContent(), '关联文章');
    assert.equal(await frame.locator('.current-links > p').count(), 0);
    const health = await openLibraryTool(frame, '知识检查');
    await health.locator('.health-finding').first().waitFor();
    assert.match(await health.innerText(), /缺少引用|同名知识|已声明矛盾/);
    await mkdir('test-results/ui', { recursive: true }); await page.screenshot({ path: 'test-results/ui/knowledge-wiki-health.png' });
    await health.getByRole('button', { name: '关闭', exact: true }).click();
    const policy = await openLibraryTool(frame, '用途与规则');
    const purpose = policy.getByLabel('知识库用途'), rules = policy.getByLabel('基础整理规则');
    await purpose.waitFor(); await purpose.fill('个人 Agent 知识库'); await rules.fill('保留引用，优先增补已有知识。');
    const original = await knowledgeCall(client, 'knowledge_policy', { action: 'read' });
    await knowledgeCall(client, 'knowledge_policy', { action: 'update', operationId: randomUUID(), expectedRevision: original.data.revision, purpose: '外部用途', rulesText: '外部规则' });
    await policy.getByRole('button', { name: '保存规则', exact: true }).click();
    await policy.locator('.status').filter({ hasNotText: '正在' }).waitFor();
    assert.equal(await purpose.inputValue(), '个人 Agent 知识库');
    await policy.getByRole('button', { name: '载入最新（覆盖草稿）', exact: true }).click();
    await purpose.evaluate(node => new Promise(resolve => { const check = () => node.value === '外部用途' ? resolve() : requestAnimationFrame(check); check(); }));
    await purpose.fill('提交用途'); await rules.fill('保留引用，优先增补已有知识。');
    const gate = fixture.holdNextResponse('knowledge_policy', undefined);
    await policy.getByRole('button', { name: '保存规则', exact: true }).click(); await gate.captured;
    await purpose.fill('保存后的新草稿'); gate.release();
    await policy.getByText('已保存提交内容；随后输入的修改仍未保存。', { exact: true }).waitFor();
    assert.equal(await purpose.inputValue(), '保存后的新草稿');
    fixture.dropNextResponse('knowledge_policy'); await policy.getByRole('button', { name: '保存规则', exact: true }).click();
    await policy.getByText('保存结果未确认，请先核对；不会自动重试。', { exact: true }).waitFor();
    assert.equal(await policy.getByRole('button', { name: '保存规则', exact: true }).isDisabled(), true);
    await policy.getByRole('button', { name: '核对保存结果', exact: true }).click();
    await policy.getByText('规则已保存；已有批次保持原规则快照。', { exact: true }).waitFor();
    await page.setViewportSize({ width: 320, height: 720 }); await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => globalThis.updateContext({ theme: 'light' }));
    assert.equal(await purpose.inputValue(), '保存后的新草稿');
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-policy-320.png' });
    await policy.getByRole('button', { name: '关闭', exact: true }).click();
    const organization = await openOrganization(frame);
    await organization.getByRole('button', { name: '准备批次', exact: true }).click();
    await organization.getByRole('button', { name: '复制请求', exact: true }).waitFor();
    assert.match(await organization.innerText(), /保存后的新草稿|保留引用，优先增补已有知识/);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: uploading an unknown format offers a scoped, explicit extraction handoff', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ message: true });
  try {
    const { frame, page, client } = fixture;
    await frame.locator('input[type=file]').setInputFiles({ name: '不可信文件名.opaque', mimeType: 'application/octet-stream', buffer: Buffer.from([0x80, 0x81, 0x82]) });
    await frame.getByText(/资料导入完成.*1\/1/).waitFor();
    const queue = await knowledgeCall(client, 'knowledge_list', { mode: 'organization_queue', state: 'awaiting_extraction' });
    const { source, extraction } = queue.data.items[0];
    assert.equal(source.name, '不可信文件名.opaque');
    assert.equal(extraction.status, 'unsupported');
    assert.deepEqual(await page.evaluate(() => globalThis.messages), [], 'Import does not send a chat request.');
    const handoff = frame.getByRole('button', { name: '交给 Agent 补解析', exact: true });
    await page.evaluate(() => { globalThis.messageMode = 'reject'; });
    await handoff.click();
    await frame.getByText('宿主未接纳补解析请求', { exact: true }).waitFor();
    assert.equal(await handoff.isEnabled(), true);
    await page.evaluate(() => { globalThis.messageMode = 'unknown'; });
    await handoff.click();
    await frame.getByText('补解析请求状态未确认，请先查看对话草稿。', { exact: true }).waitFor();
    assert.equal(await handoff.isDisabled(), true);
    const deliveries = await page.evaluate(() => globalThis.messages);
    assert.equal(deliveries.length, 2);
    for (const delivery of deliveries) {
      const text = delivery.content[0].text;
      assert.ok(!text.includes(source.name));
      assert.deepEqual(JSON.parse(text.split('\n').at(-1)), { libraryId: queue.library.id, sourceVersionId: source.id, expectedExtractionId: extraction.id });
    }
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: source.id, expectedExtractionId: extraction.id, action: 'attach', extraction: {
      method: 'synthetic-parser', methodVersion: '1', status: 'complete', blocks: [{ id: 'b1', text: 'Agent 补解析的合成证据', locator: { kind: 'unlocated', description: 'Synthetic result' } }],
    } });
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.locator('.reader').getByText('Agent 补解析的合成证据', { exact: true }).waitFor();
    assert.equal(await handoff.count(), 0);
    const latest = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: source.id })).data;
    const view = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'source', id: source.id } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), view);
    const showLatest = frame.getByRole('button', { name: '查看最新提取版本', exact: true });
    await showLatest.waitFor();
    assert.equal(await frame.getByRole('button', { name: '交给 Agent 增强解析', exact: true }).count(), 0);
    await showLatest.click();
    await page.evaluate(() => { globalThis.messageMode = 'accept'; });
    await frame.getByRole('button', { name: '交给 Agent 增强解析', exact: true }).click();
    await frame.getByText('补解析请求已交给宿主。请在对话中确认并发送。', { exact: true }).waitFor();
    const enhanced = await page.evaluate(() => globalThis.messages.at(-1).content[0].text);
    assert.match(enhanced, /阅读顺序、版面或表格/);
    assert.deepEqual(JSON.parse(enhanced.split('\n').at(-1)), { libraryId: queue.library.id, sourceVersionId: source.id, expectedExtractionId: latest.extraction.id });
    await frame.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('Clipboard intentionally unavailable'); } } }));
    await frame.getByRole('button', { name: '复制补解析请求', exact: true }).click();
    const draft = frame.getByRole('dialog', { name: 'Agent 请求文本', exact: true });
    assert.equal(await draft.getByRole('textbox').inputValue(), enhanced);
    await draft.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await page.evaluate(() => globalThis.messages.length), 3);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: organization uses a real batch, host message and reviewable no-change commit', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ message: true });
  try {
    const { frame, page, client } = fixture;
    const source = await organizationSource(client);
    await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '尚未提取的 PDF', name: 'pending.pdf', mimeType: 'application/pdf', text: '%PDF synthetic unparsed source' });
    const library = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const pageId = randomUUID();
    const staged = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: library.library.revision, payload: { pages: [{ id: pageId, expectedRevision: 0, title: '原有阅读目标', markdown: '保留当前知识阅读。', citationIds: [], tags: [] }], relations: [] } });
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: staged.data.id, contentHash: staged.data.contentHash, baseRevision: staged.data.baseRevision });
    const target = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: pageId, revision: 1 } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), target);
    await frame.getByRole('heading', { name: '原有阅读目标', exact: true }).waitFor();
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '库内搜索', exact: true }).click();
    const search = frame.getByRole('searchbox'); await search.fill('保留未提交查询');
    const dialog = await openOrganization(frame);
    const rules = dialog.getByLabel('整理规则（可选）'); await rules.fill('优先归并已有主题，保留**未知范围**。');
    await rules.evaluate(node => node.setSelectionRange(2, 5));
    await page.evaluate(() => globalThis.updateContext({ theme: 'dark', locale: 'zh-CN' }));
    await frame.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await rules.inputValue(), '优先归并已有主题，保留**未知范围**。');
    assert.deepEqual(await rules.evaluate(node => [node.selectionStart, node.selectionEnd]), [2, 5]);
    await dialog.getByRole('button', { name: '准备批次', exact: true }).click();
    await dialog.getByRole('button', { name: '交给宿主', exact: true }).waitFor();
    assert.match(await dialog.innerText(), /私人资料标题|部分提取/);
    assert.doesNotMatch(await dialog.innerText(), /尚未提取的 PDF/);
    await page.evaluate(() => { globalThis.messageMode = 'defer'; });
    await dialog.getByRole('button', { name: '交给宿主', exact: true }).click();
    await page.waitForFunction(() => globalThis.messages.length === 1);
    assert.equal(await dialog.getByRole('button', { name: '交给宿主', exact: true }).isDisabled(), true);
    await dialog.getByRole('button', { name: '关闭整理面板', exact: true }).click();
    assert.equal(await search.inputValue(), '保留未提交查询');
    assert.equal(await frame.locator('.reader h2').textContent(), '原有阅读目标');
    await openOrganization(frame);
    assert.match(await dialog.innerText(), /等待宿主确认/);
    await page.evaluate(() => globalThis.respondMessage(true));
    await dialog.getByText('宿主已接收请求，请在宿主确认并发送；不代表 Agent 已运行。', { exact: true }).waitFor();
    const messages = await page.evaluate(() => globalThis.messages);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].role, 'user');
    const prompt = messages[0].content[0].text;
    assert.ok(prompt.length <= 3500); assert.doesNotMatch(prompt, /源正文秘标|私人资料标题/);
    const queue = await knowledgeCall(client, 'organization_queue', {});
    const batch = (await knowledgeCall(client, 'organization_batch', { action: 'read', id: queue.data.activeBatch.id })).data;
    assert.equal(batch.sourceRefs.length, 1); assert.equal(batch.sourceRefs[0].sourceVersionId, source.source.id);
    assert.match(prompt, new RegExp(batch.id)); assert.match(prompt, new RegExp(batch.manifestHash));
    await mkdir('test-results/ui', { recursive: true }); await page.screenshot({ path: 'test-results/ui/knowledge-wiki-organization.png' });
    await page.setViewportSize({ width: 320, height: 720 }); await page.emulateMedia({ reducedMotion: 'reduce' });
    const bounds = await dialog.boundingBox(); assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.height <= 720);
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-organization-320.png' });
    await page.setViewportSize({ width: 440, height: 720 });
    await dialog.getByRole('button', { name: '关闭整理面板', exact: true }).click();
    // Simulate the host Agent through the same public tools after user handoff.
    const current = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const noChange = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: current.library.revision, organization: { batchId: batch.id, manifestHash: batch.manifestHash, coveredRefs: batch.sourceRefs }, payload: { pages: [], relations: [], resolution: { kind: 'no_change', reason: '现有知识已覆盖，*部分提取*不能支持更多结论。', anchorIds: [source.anchors[0].id] } } });
    const review = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'changeSet', id: noChange.data.id, contentHash: noChange.data.contentHash } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), review);
    await frame.getByRole('button', { name: '确认整理结论', exact: true }).waitFor();
    assert.match(await frame.locator('.candidate-organization').innerText(), /优先归并已有主题/);
    assert.equal(await frame.locator('.candidate-organization .markdown strong').textContent(), '未知范围');
    assert.match(await frame.locator('.candidate-resolution').innerText(), /现有知识已覆盖/);
    assert.equal(await frame.locator('.candidate-resolution .markdown em').textContent(), '部分提取');
    await frame.getByRole('button', { name: '确认整理结论', exact: true }).click();
    await frame.getByText('更新已提交', { exact: true }).first().waitFor();
    const after = await knowledgeCall(client, 'organization_queue', {});
    assert.equal(after.data.ready, 0); assert.equal(after.data.awaitingExtraction, 1);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: unsupported and unknown organization handoffs stay honest and do not replay', { timeout: 90000 }, async () => {
  for (const mode of ['unsupported', 'unknown', 'reject']) {
    const message = mode !== 'unsupported';
    const fixture = await openKnowledgeFixture({ message });
    try {
      const { frame, page, client } = fixture;
      await organizationSource(client);
      await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
      await frame.locator('.status.loading').waitFor({ state: 'hidden' });
      const dialog = await openOrganization(frame);
      if (mode === 'unknown') fixture.dropNextResponse('organization_batch');
      await dialog.getByRole('button', { name: '准备批次', exact: true }).click();
      if (mode === 'unknown') {
        await dialog.getByText('批次操作结果未确认，请刷新核对；不会自动重试。', { exact: true }).waitFor();
        await dialog.getByRole('button', { name: '刷新队列', exact: true }).click();
        await page.waitForFunction(() => globalThis.organizationCalls.some(call => call.action === 'read'));
        assert.equal(await page.evaluate(() => globalThis.organizationCalls.filter(call => call.action === 'prepare').length), 1);
        await page.evaluate(() => { globalThis.messageMode = 'unknown'; });
        await dialog.getByRole('button', { name: '交给宿主', exact: true }).click();
        await dialog.getByText('发送结果未确认。请先检查宿主草稿，不要重复发送。', { exact: true }).waitFor();
        await dialog.getByRole('button', { name: '关闭整理面板', exact: true }).click();
        await openOrganization(frame);
        assert.equal(await dialog.getByRole('button', { name: '交给宿主', exact: true }).isDisabled(), true);
        assert.equal(await page.evaluate(() => globalThis.messages.length), 1);
        const oldBatch = (await knowledgeCall(client, 'organization_queue', {})).data.activeBatch;
        await dialog.getByRole('button', { name: '取消批次', exact: true }).click();
        await dialog.getByText('批次已取消', { exact: true }).waitFor();
        await dialog.getByRole('button', { name: '准备批次', exact: true }).click();
        await dialog.getByRole('button', { name: '交给宿主', exact: true }).waitFor();
        const newBatch = (await knowledgeCall(client, 'organization_queue', {})).data.activeBatch;
        assert.notEqual(newBatch.id, oldBatch.id); assert.equal(newBatch.manifestHash, oldBatch.manifestHash);
        assert.equal(await dialog.getByRole('button', { name: '交给宿主', exact: true }).isEnabled(), true, 'A newly prepared batch must not inherit the unknown state of a cancelled batch with the same manifest.');
        await page.evaluate(() => { globalThis.messageMode = 'accept'; });
        await dialog.getByRole('button', { name: '交给宿主', exact: true }).click();
        await dialog.getByText('宿主已接收请求，请在宿主确认并发送；不代表 Agent 已运行。', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => globalThis.messages.length), 2);
      } else if (mode === 'reject') {
        await page.evaluate(() => { globalThis.messageMode = 'reject'; });
        await dialog.getByRole('button', { name: '交给宿主', exact: true }).click();
        await dialog.getByText('宿主未接纳请求，准备好的批次已保留。', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => globalThis.messages.length), 1);
        assert.equal(await dialog.getByRole('button', { name: '交给宿主', exact: true }).isEnabled(), true);
        await page.evaluate(() => { globalThis.messageMode = 'accept'; });
        await dialog.getByRole('button', { name: '交给宿主', exact: true }).click();
        await dialog.getByText('宿主已接收请求，请在宿主确认并发送；不代表 Agent 已运行。', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => globalThis.messages.length), 2, 'Only an explicit retry after known rejection can send again.');
      } else {
        await dialog.getByText('宿主不支持消息请求。可复制下面已准备好的请求。', { exact: true }).waitFor();
        assert.equal(await dialog.getByRole('button', { name: '交给宿主', exact: true }).count(), 0);
        await dialog.getByText('请求内容', { exact: true }).click();
        const draft = dialog.getByLabel('请求内容'); assert.ok((await draft.inputValue()).includes('manifestHash'));
        assert.equal(await page.evaluate(() => globalThis.messages.length), 0);
      }
      assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
    } finally { await fixture.close(); }
  }
});

test('knowledge-wiki: changing a tool target replaces old search results and selection', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const seeded = await seedKnowledge(fixture.client);
    const search = await knowledgeCall(fixture.client, 'knowledge_view', { target: { kind: 'query', query: '知识' } });
    await fixture.page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), search);
    await fixture.frame.locator('.list .row').first().waitFor();
    const selected = seeded.pages[0];
    const page = await knowledgeCall(fixture.client, 'knowledge_view', { target: { kind: 'page', id: selected.id, revision: selected.revision } });
    await fixture.page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), page);
    await fixture.frame.locator('.reader h2').getByText(selected.title, { exact: true }).waitFor();
    assert.equal(await fixture.frame.locator('.list').count(), 0, 'A page tool target must replace the old search view.');
    await fixture.page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), search);
    await fixture.frame.locator('.list .row').first().waitFor();
    await fixture.frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    assert.equal(await fixture.frame.getByRole('button', { name: '同步上下文', exact: true }).count(), 0, 'A new query must not retain the previously selected article as its context.');
    assert.deepEqual(fixture.errors, []);
    assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: refreshing review detects an expired base revision and an externally applied candidate', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { page, frame, client } = fixture;
    const first = await knowledgeCall(client, 'wiki_commit', {
      operationId: randomUUID(), baseRevision: 0,
      payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title: '待审核的旧候选', markdown: '尚未应用的候选。', tags: [], citationIds: [] }], relations: [] },
    });
    const second = await knowledgeCall(client, 'wiki_commit', {
      operationId: randomUUID(), baseRevision: 0,
      payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title: '另一个窗口的知识', markdown: '其他客户端应用的更新。', tags: [], citationIds: [] }], relations: [] },
    });
    const opened = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'changeSet', id: first.data.id, contentHash: first.data.contentHash } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), opened);
    await frame.getByRole('button', { name: '确认更新', exact: true }).waitFor();
    assert.equal(await frame.getByRole('button', { name: '确认更新', exact: true }).isEnabled(), true);
    const applied = await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: second.data.id, contentHash: second.data.contentHash, baseRevision: second.data.baseRevision });
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await frame.getByRole('button', { name: '确认更新', exact: true }).isDisabled(), true);
    await frame.getByText('知识库已有新版本。可以驳回此候选，再基于当前知识库重新提交。', { exact: true }).waitFor();
    assert.equal(await frame.getByRole('button', { name: '驳回候选', exact: true }).isEnabled(), true);

    const current = await knowledgeCall(client, 'wiki_commit', {
      operationId: randomUUID(), baseRevision: applied.library.revision,
      payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title: '由 Agent 应用的候选', markdown: '同一候选由另一客户端确认应用。', tags: [], citationIds: [] }], relations: [] },
    });
    const currentView = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'changeSet', id: current.data.id, contentHash: current.data.contentHash } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), currentView);
    await frame.getByRole('button', { name: '确认更新', exact: true }).waitFor();
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: current.data.id, contentHash: current.data.contentHash, baseRevision: current.data.baseRevision });
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await frame.getByRole('button', { name: '确认更新', exact: true }).count(), 0);
    assert.equal(await frame.getByRole('button', { name: '驳回候选', exact: true }).count(), 0);
    assert.equal(await frame.locator('.reader>.reader-heading>.state-badge.state-committed').textContent(), '更新已提交');

    const latest = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const local = await knowledgeCall(client, 'wiki_commit', {
      operationId: randomUUID(), baseRevision: latest.library.revision,
      payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title: '确认后刷新失败', markdown: '提交结果应保留。', tags: [], citationIds: [] }], relations: [] },
    });
    const localView = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'changeSet', id: local.data.id, contentHash: local.data.contentHash } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), localView);
    await frame.getByRole('button', { name: '确认更新', exact: true }).waitFor();
    fixture.dropNextResponse('knowledge_read');
    await frame.getByRole('button', { name: '确认更新', exact: true }).click();
    await frame.getByText('更新已提交，但列表刷新失败。请刷新查看最新知识。', { exact: true }).waitFor();
    assert.equal(await frame.getByRole('button', { name: '确认更新', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'wiki_apply').length), 1);
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'wiki_apply').length), 1);
    assert.deepEqual(fixture.errors, []); assert.deepEqual(fixture.requests, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: empty library remains usable and responsive offline', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { page, frame } = fixture;
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.getByRole('heading', { name: '知识库已打开' }).waitFor();
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion });
      for (const width of [320, 360, 440, 520, 736]) {
        await page.setViewportSize({ width, height: 720 });
        await page.evaluate(() => globalThis.updateContext({ theme: 'dark', locale: 'zh-CN', 'ui/shared-header': null }));
        assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
    }
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: prepare_context only publishes a currently selected, explicitly shared reference', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const library = (await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).library;
    const articles = ['首篇知识', '另一篇知识'].map(title => ({
      id: randomUUID(), expectedRevision: 0, title, markdown: '正文不会放进模型上下文。', tags: [], citationIds: [],
    }));
    const staged = await knowledgeCall(client, 'wiki_commit', {
      operationId: randomUUID(), baseRevision: library.revision, payload: { pages: articles, relations: [] },
    });
    await knowledgeCall(client, 'wiki_apply', {
      operationId: randomUUID(), candidateId: staged.data.id, contentHash: staged.data.contentHash, baseRevision: staged.data.baseRevision,
    });
    const open = async article => {
      const view = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: article.id, revision: 1 } });
      await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), view);
      await frame.getByRole('heading', { name: article.title, exact: true }).waitFor();
      await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    };
    const share = async () => {
      await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
      await frame.getByRole('button', { name: '同步上下文', exact: true }).click();
    };
    const prepare = () => page.evaluate(() => globalThis.prepareContext());
    const noTarget = { prepared: true, status: 'no-target', snapshot: null };
    const synced = frame.getByText('当前知识引用已同步到对话', { exact: true });
    const { tools } = await page.evaluate(() => globalThis.listAppTools());
    const tool = tools.find(tool => tool.name === 'prepare_context');
    assert.equal(tool?._meta?.['workspace/prepare-context'], true);
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal((await client.listTools()).tools.some(({ name }) => name === 'prepare_context'), false);

    await open(articles[0]);
    assert.deepEqual((await prepare()).structuredContent, noTarget);
    assert.deepEqual(await page.evaluate(() => globalThis.modelContexts), []);

    await page.evaluate(() => { globalThis.modelContextMode = 'defer'; });
    await share();
    await page.waitForFunction(() => globalThis.modelContexts.length === 1);
    await open(articles[1]);
    await page.evaluate(() => {
      globalThis.modelContextMode = 'accept';
      globalThis.respondModelContext(true);
    });
    assert.deepEqual((await prepare()).structuredContent, noTarget);
    assert.deepEqual(await page.evaluate(() => globalThis.modelContexts.at(-1)), { content: [] });
    assert.equal(await synced.count(), 0);

    const reference = { libraryId: library.id, kind: 'page', id: articles[1].id, revision: 1 };
    const expected = { content: [{ type: 'text', text: `Knowledge selection: ${JSON.stringify(reference)}` }] };
    await page.evaluate(() => { globalThis.modelContextMode = 'defer'; });
    await share();
    await page.waitForFunction(() => globalThis.modelContexts.length === 3);
    await page.evaluate(() => {
      globalThis.preparePending = globalThis.prepareContext().then(result => { globalThis.prepareResult = result; });
    });
    assert.equal(await synced.count(), 0);
    assert.equal(await page.evaluate(() => globalThis.prepareResult), undefined);
    const prepared = await page.evaluate(async () => {
      globalThis.modelContextMode = 'accept';
      globalThis.respondModelContext(true);
      await globalThis.preparePending;
      return globalThis.prepareResult;
    });
    await synced.waitFor();
    const ready = { prepared: true, status: 'ready', snapshot: reference };
    assert.deepEqual(prepared.structuredContent, ready);
    assert.deepEqual((await prepare()).structuredContent, ready);
    assert.equal(await page.evaluate(() => globalThis.modelContexts.length), 3, 'Preparing the same reference does not publish it again.');
    assert.deepEqual(await page.evaluate(() => globalThis.modelContexts.at(-1)), expected);

    await open(articles[0]);
    await page.evaluate(() => { globalThis.modelContextMode = 'reject'; });
    assert.equal((await prepare()).isError, true);
    await page.evaluate(() => { globalThis.modelContextMode = 'accept'; });
    assert.deepEqual((await prepare()).structuredContent, noTarget);
    assert.deepEqual(await page.evaluate(() => globalThis.modelContexts.slice(3)), [{ content: [] }, { content: [] }]);
    assert.deepEqual((await prepare()).structuredContent, noTarget);
    assert.equal(await page.evaluate(() => globalThis.modelContexts.length), 5);
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: prepare_context leaves a host-discarded share empty', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ reflectContext: true });
  try {
    const { client, frame, page } = fixture;
    const source = await organizationSource(client);
    const view = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'source', id: source.source.id } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), view);
    await frame.getByRole('heading', { name: source.source.name, exact: true }).waitFor();
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '同步上下文', exact: true }).click();
    await frame.getByText('当前知识引用已同步到对话', { exact: true }).waitFor();
    const prepare = () => page.evaluate(() => globalThis.prepareContext());
    assert.equal((await prepare()).structuredContent.status, 'ready');
    await page.evaluate(() => globalThis.discardModelContext());
    assert.deepEqual((await prepare()).structuredContent, { prepared: true, status: 'no-target', snapshot: null });
    assert.equal(await page.evaluate(() => globalThis.modelContexts.length), 1);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: trash icons confirm cascading deletion and read the receipt after an unknown result', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ preview: true });
  try {
    const { frame, page, client } = fixture;
    const source = async (name, text) => {
      const imported = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: name, name, mimeType: 'text/plain', text });
      await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: imported.data.id });
      return (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: imported.data.id })).data;
    };
    const a = await source('待删资料.txt', '合成甲证据'), b = await source('保留资料.txt', '合成乙证据');
    const pages = [['专属文章', [a.anchors[0].id]], ['共用文章', [a.anchors[0].id,b.anchors[0].id]]].map(([title, citationIds]) => ({ id: randomUUID(), title, expectedRevision: 0, markdown: `合成文章 ${title}`, tags: [], citationIds }));
    const before = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const candidate = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: before.library.revision, payload: { pages, relations: [] } })).data;
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    await page.setViewportSize({ width: 1160, height: 720 });
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    const catalog = frame.locator('.wiki-workspace-catalog');
    await catalog.getByRole('button', { name: '资料', exact: true }).click();
    await catalog.locator('.row').filter({ hasText: '待删资料.txt' }).click();
    await frame.locator('.source-reader-heading').getByRole('heading', { name: '待删资料.txt', exact: true }).waitFor();
    await frame.getByRole('button', { name: '聚焦关联', exact: true }).click();
    await frame.getByRole('button', { name: '返回概览', exact: true }).waitFor();
    const remove = catalog.getByRole('button', { name: '删除资料版本 · 待删资料.txt', exact: true });
    await remove.press('Enter');
    const dialog = frame.getByRole('dialog', { name: '删除资料版本', exact: true });
    await dialog.getByText('待删资料.txt · v1', { exact: true }).waitFor();
    assert.match(await dialog.innerText(), /同时移除 1 篇文章/);
    assert.match(await dialog.innerText(), /专属文章/);
    assert.match(await dialog.innerText(), /1 篇文章会保留并更新引用/);
    const cancel = dialog.getByRole('button', { name: '取消', exact: true });
    assert.equal(await cancel.evaluate(node => node === document.activeElement), true);
    await cancel.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await frame.locator('.catalog-delete:focus').waitFor();
    assert.equal(await remove.evaluate(node => node === document.activeElement), true);
    await remove.press('Enter');
    const confirm = dialog.getByRole('button', { name: '确认删除', exact: true });
    await confirm.waitFor();
    const calls = await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_delete').length);
    fixture.dropNextResponse('knowledge_delete'); await confirm.click();
    await dialog.getByRole('button', { name: '核对删除结果', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await remove.waitFor({ state: 'detached' });
    await frame.getByText('已从知识库移除', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_delete').length), calls + 1);
    assert.equal(await frame.getByRole('button', { name: '返回概览', exact: true }).count(), 0);
    await catalog.getByRole('button', { name: '知识', exact: true }).click();
    const articleDelete = catalog.getByRole('button', { name: '删除知识文章 · 共用文章', exact: true });
    await articleDelete.waitFor();
    assert.equal(await catalog.getByRole('button', { name: '删除知识文章 · 专属文章', exact: true }).count(), 0);
    await articleDelete.press('Enter');
    const articleDialog = frame.getByRole('dialog', { name: '删除知识文章', exact: true });
    await articleDialog.getByRole('button', { name: '确认删除', exact: true }).click();
    await articleDialog.waitFor({ state: 'hidden' });
    await articleDelete.waitFor({ state: 'detached' });
    const history = (await knowledgeCall(client, 'knowledge_read', { kind: 'page', id: pages[0].id, revision: 1 })).data;
    assert.equal(history.removed, true);
    assert.equal(history.anchors[0].id, a.anchors[0].id);
    const raw = await client.readResource({ uri: a.source.resourceUri });
    assert.equal(Buffer.from(raw.contents[0].blob, 'base64').toString('utf8'), '合成甲证据');
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).data.totals.sources, 1);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: source-scoped catalog, direct authoring and article links use exact saved identities', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const imported = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '引用资料', name: '有出处.txt', mimeType: 'text/plain', text: '可核验的合成出处' });
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: imported.data.id });
    const source = (await knowledgeCall(client, 'knowledge_read', { kind: 'source', id: imported.data.id })).data;
    const article = (title, category, citationIds = []) => ({ id: randomUUID(), title, category, expectedRevision: 0, markdown: `合成主题 ${title}`, tags: [], citationIds });
    const target = article('关联目的地', 'entity', [source.anchors[0].id]);
    const unrelated = article('无关的概念', 'concept');
    const pages = [target, unrelated, article('同名条目', 'entity'), article('同名条目', 'other')];
    const candidate = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: imported.library.revision, payload: { pages } })).data;
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    await page.setViewportSize({ width: 1160, height: 680 });
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    const catalog = frame.locator('.wiki-workspace-catalog');
    await catalog.getByRole('button', { name: '资料', exact: true }).click();
    await catalog.locator('.row').filter({ hasText: '有出处.txt' }).click();
    await frame.getByRole('button', { name: '查看引用此资料的文章', exact: true }).click();
    await catalog.getByText('引用资料 · 有出处.txt', { exact: true }).waitFor();
    await catalog.locator('.row').filter({ hasText: '关联目的地' }).waitFor();
    assert.equal(await catalog.getByRole('button', { name: '概念', exact: true }).count(), 0);
    assert.equal(await catalog.locator('.row').filter({ hasText: '同名条目' }).count(), 0);
    await catalog.getByRole('button', { name: '清除资料筛选', exact: true }).click();
    await catalog.getByRole('button', { name: '概念', exact: true }).waitFor();

    const create = catalog.getByRole('button', { name: '新建知识文章', exact: true });
    await create.click();
    const editor = frame.getByRole('dialog', { name: '新建知识文章', exact: true });
    const content = `[[关联目的地|按标题打开]]　[固定链接](knowledge://pages/${target.id})\n\n[[同名条目|同名链接]]　[[已缺失|缺失链接]]`;
    await editor.getByLabel('文章标题', { exact: true }).fill('手写导航笔记');
    await editor.getByLabel('Markdown', { exact: true }).fill(content);
    await editor.getByRole('button', { name: '关闭并保留草稿', exact: true }).click();
    await create.click();
    assert.equal(await editor.getByLabel('文章标题', { exact: true }).inputValue(), '手写导航笔记');
    assert.equal(await editor.getByLabel('Markdown', { exact: true }).inputValue(), content);
    fixture.dropNextResponse('knowledge_edit');
    await editor.getByRole('button', { name: '保存正文', exact: true }).click();
    await editor.getByRole('button', { name: '核对保存结果', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    await frame.getByRole('heading', { name: '手写导航笔记', exact: true }).waitFor();
    const created = (await knowledgeCall(client, 'knowledge_list', { kind: 'page', exactTitle: '手写导航笔记' })).data;
    assert.equal(created.total, 1);
    assert.equal(created.items[0].revision, 1);
    await frame.getByRole('button', { name: '正文链接', exact: true }).click();
    const bodyLinks = frame.locator('.article-links');
    await bodyLinks.getByText('目标重名', { exact: true }).waitFor();
    await bodyLinks.getByText('目标缺失', { exact: true }).waitFor();
    assert.equal(await bodyLinks.getByRole('button', { name: /关联目的地/ }).count(), 2);
    assert.equal(await bodyLinks.getByRole('button', { name: '编辑正文', exact: true }).count(), 1);
    const health = await openLibraryTool(frame, '知识检查');
    await health.locator('[data-health-check="broken_links"]').click();
    await health.locator('[data-check-type="broken_links"]').getByText('缺失目标 1 · 重名目标 1', { exact: true }).waitFor();
    await health.getByRole('button', { name: '关闭', exact: true }).click();
    await frame.getByRole('button', { name: '同名链接', exact: true }).click();
    await frame.getByText('有多篇同名文章，请使用带文章 ID 的链接。', { exact: true }).waitFor();
    await frame.locator('.wiki-page-link:focus').filter({ hasText: '同名链接' }).waitFor();
    await frame.getByRole('button', { name: '缺失链接', exact: true }).click();
    await frame.getByText('链接指向的文章找不到或已移除。', { exact: true }).waitFor();
    await frame.getByRole('button', { name: '按标题打开', exact: true }).click();
    await frame.getByRole('heading', { name: '关联目的地', exact: true }).waitFor();
    await frame.getByRole('button', { name: '正文链接', exact: true }).click();
    await bodyLinks.getByRole('button', { name: /手写导航笔记.*指向当前/ }).first().waitFor();

    await knowledgeCall(client, 'knowledge_rename', { operationId: randomUUID(), kind: 'page', id: target.id, expectedRevision: 1, name: '改名后的目的地' });
    const opened = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'page', id: created.items[0].id, revision: 1 } } });
    assert.equal(opened.isError, undefined, JSON.stringify(opened));
    await page.evaluate(result => globalThis.sendResult(result), opened);
    await frame.getByRole('button', { name: '固定链接', exact: true }).click();
    await frame.getByRole('heading', { name: '改名后的目的地', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_edit').length), 1);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: backlinks pagination rejects a changed snapshot and hides on an old article version', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const article = { id: randomUUID(), expectedRevision: 0, title: '正文分页合成条目', markdown: Array.from({ length: 22 }, (_, index) => `[[目标${index}]]`).join(' ') };
    const target = { id: randomUUID(), expectedRevision: 0, title: '未匹配', markdown: '目标条目的合成正文' };
    const origin = { id: randomUUID(), expectedRevision: 0, title: '反链来源', markdown: `[合成反链](knowledge://pages/${article.id})` };
    const stage = async pages => {
      const { library } = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
      const { data: candidate } = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: library.revision, payload: { pages } });
      await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    };
    const openRevision = async revision => {
      const view = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'page', id: article.id, revision } });
      await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), view);
      await frame.getByRole('heading', { name: article.title, exact: true }).waitFor();
    };
    await stage([article, target, origin]);
    await openRevision(1);
    const toggle = frame.getByRole('button', { name: '正文链接', exact: true });
    await toggle.click();
    const results = frame.locator('.article-links');
    const more = results.getByRole('button', { name: '加载更多', exact: true });
    await more.waitFor();
    assert.equal(await results.locator('.article-link-issue').count(), 20);
    await knowledgeCall(client, 'knowledge_rename', { operationId: randomUUID(), kind: 'page', id: target.id, expectedRevision: 1, name: '目标0' });
    await more.click();
    await results.getByText('知识或链接目标已变化，请重新读取。', { exact: true }).waitFor();
    assert.equal(await results.locator('.article-link-issue').count(), 0);
    await results.getByRole('button', { name: '刷新', exact: true }).click();
    await results.getByRole('button', { name: /目标0.*由当前指向/ }).waitFor();
    await more.click();
    await results.getByText('目标21', { exact: true }).waitFor();
    assert.equal(await results.locator('.article-link-issue').count(), 21);
    await results.getByRole('button', { name: '反链', exact: true }).click();
    await results.getByRole('button', { name: /反链来源.*指向当前/ }).waitFor();
    assert.equal(await results.locator('.article-link-issue').count(), 0);
    await stage([{ ...article, expectedRevision: 1, markdown: '第二版合成正文' }]);
    await openRevision(1);
    await toggle.waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.current-links').count(), 0);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: exact organization selection survives paging and health handoff stays scoped', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ message: true });
  try {
    const { frame, page, client } = fixture;
    const sources = new Map();
    for (let index = 0; index < 22; index++) {
      const name = `批次资料-${String(index).padStart(2, '0')}.txt`;
      const imported = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: name, name, mimeType: 'text/plain', text: `资料 ${index} 的合成内容` });
      const extracted = await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: imported.data.id });
      sources.set(name, { sourceVersionId: imported.data.id, extractionId: extracted.data.extraction.id });
    }
    const pending = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '待检查原件', name: '待检查原件.bin', mimeType: 'application/octet-stream', text: '合成待提取资料' });
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    const organization = await openOrganization(frame);
    await organization.getByLabel('筛选资料状态', { exact: true }).selectOption('ready');
    const select = async () => {
      const first = organization.getByRole('checkbox').first();
      await first.check();
      const name = (await first.getAttribute('aria-label')).match(/选择资料 (.+)，版本 \d+/)[1];
      return sources.get(name);
    };
    const first = await select();
    await organization.getByRole('button', { name: '下一页', exact: true }).click();
    await organization.locator('.organization-queue-pagination').getByText('21–22', { exact: true }).waitFor();
    const next = await select();
    assert.notEqual(first.sourceVersionId, next.sourceVersionId);
    await organization.getByText('已选 2/10 份', { exact: true }).waitFor();
    await organization.getByRole('button', { name: '准备批次', exact: true }).click();
    await organization.getByRole('button', { name: '交给宿主', exact: true }).waitFor();
    const queue = (await knowledgeCall(client, 'knowledge_list', { mode: 'organization_queue' })).data;
    const batch = (await knowledgeCall(client, 'organization_batch', { action: 'read', id: queue.activeBatch.id })).data;
    assert.deepEqual(batch.sourceRefs, [first, next].sort((a, b) => a.sourceVersionId.localeCompare(b.sourceVersionId)));
    await organization.getByRole('button', { name: '关闭整理面板', exact: true }).click();

    const health = await openLibraryTool(frame, '知识检查');
    await health.locator('[data-health-check="awaiting_extraction"]').click();
    const report = health.locator('[data-check-type="awaiting_extraction"]');
    await report.waitFor();
    assert.equal(await health.locator('[data-health-check="awaiting_extraction"]').getAttribute('aria-pressed'), 'true');
    const handoff = report.getByRole('button', { name: '交给 Agent 检查', exact: true });
    await handoff.click();
    await report.getByText('检查请求已交给宿主。请在对话中确认并发送。', { exact: true }).waitFor();
    assert.equal(await handoff.isDisabled(), true);
    const requests = await page.evaluate(() => globalThis.messages);
    assert.equal(requests.length, 1);
    const prompt = requests[0].content[0].text;
    assert.ok(prompt.includes(pending.library.id) && prompt.includes(pending.data.id));
    assert.ok(!prompt.includes('合成待提取资料') && !prompt.includes('待检查原件.bin'));
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: a URL import is an explicit, deduplicated Agent request for the current library', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture({ message: true });
  try {
    const { frame, page, client } = fixture;
    const library = (await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).library;
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '从网址导入', exact: true }).click();
    const dialog = frame.getByRole('dialog', { name: '从网址导入', exact: true });
    const field = dialog.getByLabel('资料网址', { exact: true });
    const send = dialog.getByRole('button', { name: '交给 Agent 导入', exact: true });
    await field.fill('https://user@example.org/paper');
    assert.equal(await send.isDisabled(), true);
    await field.fill('https://example.org/paper\nhttps://example.org/paper\nhttps://example.org/data');
    assert.equal(await page.evaluate(() => globalThis.messages.length), 0);
    await page.evaluate(() => { globalThis.messageMode = 'unknown'; });
    await send.click();
    await dialog.getByText('交接结果未确认。请先检查对话草稿。', { exact: true }).waitFor();
    await field.fill('https://example.org/data\nhttps://example.org/paper');
    assert.equal(await send.isDisabled(), true);
    const messages = await page.evaluate(() => globalThis.messages);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].role, 'user');
    const wire = messages[0].content[0].text;
    assert.match(wire, /授权范围限归档和提取/);
    assert.deepEqual(JSON.parse(wire.split('\n').at(-1)), { libraryId: library.id, urls: ['https://example.org/paper', 'https://example.org/data'] });
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'library' })).data.totals.sources, 0);
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: real AppBridge renders formulas and exact archived image resources offline', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 8; canvas.height = 6;
      canvas.getContext('2d').fillRect(0, 0, 8, 6);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const original = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '合成插图', name: 'local.png', mimeType: 'IMAGE/PNG; format=original', base64: png });
    const originalResource = await client.readResource({ uri: `${original.data.resourceUri}?inline=image` });
    assert.equal(originalResource.contents[0].mimeType, 'image/png');
    assert.equal(originalResource.contents[0].blob, png);
    const bad = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: '伪图片', name: 'bad.png', mimeType: 'image/png', text: 'Not a PNG.' });
    const markdown = `$E=mc^2$\n\n![合成插图](${original.data.resourceUri})\n\n![格式错误](${bad.data.resourceUri})\n\n![外部图](https://example.org/synthetic.png)\n\n` +
      '```mermaid\nflowchart LR\nstart[开始] --> finish[完成]\n```';
    const id = randomUUID();
    const candidate = (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: original.library.revision, payload: { pages: [{ id, expectedRevision: 0, title: '离线公式与插图', markdown, tags: [], citationIds: [] }] } })).data;
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    const opened = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'page', id, revision: 1 } } });
    assert.equal(opened.isError, undefined, JSON.stringify(opened));
    await page.evaluate(result => globalThis.sendResult(result), opened);
    await frame.locator('.reader math').waitFor();
    await frame.locator('.reader .markdown-mermaid svg').waitFor();
    const image = frame.locator('.reader').getByRole('img', { name: '合成插图', exact: true });
    await image.waitFor();
    assert.match(await image.getAttribute('src'), /^blob:/);
    assert.equal(await image.getAttribute('width'), '8');
    assert.equal(await image.getAttribute('height'), '6');
    await frame.locator('.wiki-image-source').filter({ hasText: '格式错误' }).waitFor();
    assert.equal(await frame.locator('.reader img').count(), 1);
    const expected = [original.data.resourceUri, bad.data.resourceUri].map(uri => `${uri}?inline=image`).sort();
    await page.waitForFunction(() => globalThis.resourceRequests.length === 2);
    assert.deepEqual((await page.evaluate(() => globalThis.resourceRequests)).sort(), expected);
    await page.setViewportSize({ width: 320, height: 660 });
    await image.waitFor();
    assert.equal(await page.evaluate(() => globalThis.resourceRequests.length), 2);
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: a stale pending candidate can be discarded and verified without replay', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const draft = async title => (await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: 0, payload: { pages: [{ id: randomUUID(), expectedRevision: 0, title, markdown: '合成内容', tags: [], citationIds: [] }] } })).data;
    const rejected = await draft('待驳回文章');
    const published = await draft('正常发布文章');
    await knowledgeCall(client, 'wiki_apply', { operationId: randomUUID(), candidateId: published.id, contentHash: published.contentHash, baseRevision: published.baseRevision });
    const opened = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'changeSet', id: rejected.id, contentHash: rejected.contentHash } } });
    assert.equal(opened.isError, undefined, JSON.stringify(opened));
    await page.evaluate(result => globalThis.sendResult(result), opened);
    await frame.getByRole('button', { name: '驳回候选', exact: true }).click();
    const dialog = frame.getByRole('dialog', { name: '驳回候选', exact: true });
    fixture.dropNextResponse('wiki_apply');
    await dialog.getByRole('button', { name: '确认驳回', exact: true }).click();
    await dialog.getByRole('button', { name: '核对驳回结果', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await frame.getByText('候选已驳回', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'wiki_apply').length), 1);
    assert.equal((await knowledgeCall(client, 'knowledge_read', { kind: 'candidate', id: rejected.id })).data.status, 'cancelled');
    const overview = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    assert.equal(overview.library.revision, 1);
    assert.deepEqual(overview.data.pages.map(page => page.title), ['正常发布文章']);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: refreshing after an Agent delete closes the removed current source', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page, client } = fixture;
    const imported = await knowledgeCall(client, 'source_import', { operationId: randomUUID(), title: 'Agent 删除资料', name: 'agent-delete.txt', mimeType: 'text/plain', text: 'Synthetic source for Agent deletion.' });
    await page.setViewportSize({ width: 1160, height: 720 });
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    const catalog = frame.locator('.wiki-workspace-catalog');
    await catalog.getByRole('button', { name: '资料', exact: true }).click();
    const row = catalog.locator('.row').filter({ hasText: 'agent-delete.txt' });
    await row.click();
    const heading = frame.locator('.source-reader-heading').getByRole('heading', { name: 'agent-delete.txt', exact: true });
    await heading.waitFor();
    const target = { kind: 'source', id: imported.data.id, libraryId: imported.library.id };
    const plan = (await knowledgeCall(client, 'knowledge_delete', { action: 'preview', ...target })).data;
    await knowledgeCall(client, 'knowledge_delete', { action: 'delete', ...target, expectedChangeSequence: plan.changeSequence, impactHash: plan.impactHash, operationId: randomUUID() });
    await frame.locator('.wiki-graph-heading').getByRole('button', { name: '刷新', exact: true }).click();
    await heading.waitFor({ state: 'hidden' });
    await row.waitFor({ state: 'detached' });
    assert.equal(await frame.getByRole('button', { name: '删除资料版本', exact: true }).count(), 0);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: packaged first launch imports an explicit source offline', { timeout: 90000, skip: !process.env.KNOWLEDGE_WIKI_PACKAGE_DIR }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame } = fixture;
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    await frame.locator('input[type=file]').setInputFiles({ name: '首次启动.txt', mimeType: 'text/plain', buffer: Buffer.from('合成离线首次启动资料。\n只导入用户明确选择的字节。') });
    await frame.getByRole('heading', { name: '首次启动.txt', exact: true }).waitFor();
    await frame.locator('.source-reader-heading').getByRole('img', { name: '已解析', exact: true }).waitFor();
    assert.match(await frame.locator('.reader').innerText(), /只导入用户明确选择的字节/);
    assert.deepEqual(fixture.requests, []); assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});

test('knowledge-wiki: real import, evidence, candidate review and embedded graph work offline', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { page, frame, client } = fixture;
    await frame.getByRole('button', { name: '读取知识库', exact: true }).click();
    await frame.locator('input[type=file]').setInputFiles({ name: '记忆架构笔记.md', mimeType: 'text/markdown', buffer: Buffer.from('Agent 记忆架构\n短期记忆保存当前任务上下文。\n长期记忆需要来源引用与版本管理。') });
    await frame.getByRole('heading', { name: '记忆架构笔记.md', exact: true }).waitFor();
    await frame.locator('.source-reader-heading').getByRole('img', { name: '已解析', exact: true }).waitFor();
    const sourceResult = await client.callTool({ name: 'knowledge_read', arguments: { kind: 'library' } });
    assert.equal(sourceResult.isError, undefined);
    let library = sourceResult.structuredContent;
    assert.equal(library.data.sources.length, 1, 'Only the explicitly selected original is archived.');
    const sourceId = library.data.sources[0].id;
    const source = (await client.callTool({ name: 'knowledge_read', arguments: { kind: 'source', id: sourceId } })).structuredContent.data;
    assert.ok(source.anchors.length);
    const originalView = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'source', id: sourceId } } });
    await client.callTool({ name: 'source_extract', arguments: { operationId: randomUUID(), sourceVersionId: sourceId, action: 'attach', extraction: { method: 'synthetic-history-check', methodVersion: '1', status: 'complete', blocks: [{ id: 'new-block', text: '新版提取只用于历史边界核对。', locator: { kind: 'text', startLine: 1, endLine: 1 } }], warnings: [] } } });
    const beforeHistoryView = await page.evaluate(() => globalThis.calls.length);
    await page.evaluate(result => globalThis.sendResult(result), originalView);
    await frame.getByRole('heading', { name: '记忆架构笔记.md', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.calls.length), beforeHistoryView, 'A historical source result must be consumed without silently fetching a newer extraction.');
    assert.match(await frame.locator('.reader').innerText(), /长期记忆需要来源引用与版本管理/);
    assert.doesNotMatch(await frame.locator('.reader').innerText(), /新版提取只用于历史边界核对/);
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.match(await frame.locator('.reader').innerText(), /长期记忆需要来源引用与版本管理/);
    assert.doesNotMatch(await frame.locator('.reader').innerText(), /新版提取只用于历史边界核对/);
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '同步上下文', exact: true }).click();
    await page.waitForFunction(() => globalThis.modelContext);
    const modelContext = await page.evaluate(() => globalThis.modelContext);
    assert.match(JSON.stringify(modelContext), new RegExp(source.extraction.id));
    assert.doesNotMatch(JSON.stringify(modelContext), /长期记忆|base64/);
    library = (await client.callTool({ name: 'knowledge_read', arguments: { kind: 'library' } })).structuredContent;
    const pageId = randomUUID();
    const articleMarkdown = [
      '## 记忆层次', '', '短期记忆保存任务上下文，**长期记忆**需要可追溯引用。', '',
      '- *来源*：`source_id`', '', '> 核对引用的原始证据。', '', '```ts', 'const id = 1;', '```', '',
      '<img src="https://invalid.example/tracker">', '[外部链接](https://invalid.example/)',
    ].join('\n');
    const staged = await client.callTool({ name: 'wiki_commit', arguments: {
      operationId: randomUUID(), baseRevision: library.library.revision,
      payload: { pages: [{ id: pageId, expectedRevision: 0, title: '记忆架构', markdown: articleMarkdown, tags: ['Agent'], citationIds: [source.anchors[0].id] }], relations: [] },
    } });
    assert.ok(!staged.isError, JSON.stringify(staged));
    const receipt = staged.structuredContent.data;
    const viewResult = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'changeSet', id: receipt.id, contentHash: receipt.contentHash } } });
    await page.evaluate(result => globalThis.sendResult(result), viewResult);
    await frame.getByRole('button', { name: '确认更新', exact: true }).waitFor();
    assert.equal(await frame.locator('.candidate-review .badge').first().textContent(), '待审核');
    assert.equal(await frame.locator('.article-change .revision-before').count(), 0, 'New articles have no previous revision.');
    const proposed = frame.locator('.article-change .revision-after .markdown');
    assert.equal(await proposed.getByRole('heading', { name: '记忆层次', exact: true }).count(), 1);
    assert.equal(await proposed.locator('strong').textContent(), '长期记忆');
    assert.equal(await proposed.locator('li em').textContent(), '来源');
    assert.equal(await proposed.locator('li code').textContent(), 'source_id');
    assert.equal(await proposed.locator('blockquote').textContent(), '核对引用的原始证据。');
    assert.equal(await proposed.locator('pre code').textContent(), 'const id = 1;');
    assert.equal(await proposed.locator('img, script').count(), 0, 'Candidate Markdown cannot load images or execute raw HTML.');
    assert.equal(await proposed.locator('a').count(), 1, 'Only the explicit safe link is clickable.');
    assert.equal(await proposed.locator('a').getAttribute('rel'), 'noopener noreferrer');
    fixture.dropNextResponse('wiki_apply');
    await frame.getByRole('button', { name: '确认更新', exact: true }).click();
    await frame.getByText('操作结果未确认，请刷新核对；不会自动重试。', { exact: true }).waitFor({ timeout: 5000 }).catch(async error => {
      throw new Error(`${error.message}\nUI: ${await frame.locator('body').innerText()}\nCalls: ${JSON.stringify(await page.evaluate(() => globalThis.calls))}`);
    });
    assert.equal(await frame.getByRole('button', { name: '确认更新', exact: true }).isDisabled(), true);
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).click();
    await frame.getByText('更新已提交', { exact: true }).first().waitFor();
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'wiki_apply').length), 1, 'Unknown commits must be queried rather than replayed.');
    const savedPage = (await client.callTool({ name: 'knowledge_read', arguments: { kind: 'page', id: pageId } })).structuredContent.data;
    assert.equal(savedPage.page.revision, 1);
    assert.equal(await frame.locator('img').count(), 0, 'Knowledge markup must stay inert.');
    const open = await client.callTool({ name: 'open_knowledge', arguments: {} });
    await page.evaluate(result => globalThis.sendResult(result), open);
    await frame.locator('.graph-node').first().waitFor();
    assert.equal(await frame.locator('.graph-node').count(), 2);
    await frame.locator(`.graph-node[aria-label="记忆架构"] .graph-mark`).click();
    await frame.locator('.summary h2').getByText('记忆架构', { exact: true }).waitFor();
    await page.evaluate(result => globalThis.sendResult(result), open);
    assert.equal(await frame.locator('.summary h2').textContent(), '记忆架构', 'Repeated result notifications preserve current selection.');
    const callsBefore = await page.evaluate(() => globalThis.calls.length);
    await page.evaluate(() => globalThis.updateContext({ theme: 'dark', 'ui/shared-header': { height: 44, left: 60, right: 40 } }));
    await page.setViewportSize({ width: 320, height: 720 });
    assert.equal(await frame.locator('.summary h2').textContent(), '记忆架构');
    assert.equal(await page.evaluate(() => globalThis.calls.length), callsBefore, 'Presentation notifications must not fetch business data.');
    await frame.getByRole('button', { name: '拖动图谱', exact: true }).click();
    const graphBounds = await frame.locator('.graph').boundingBox();
    const callsBeforeDrag = await page.evaluate(() => globalThis.calls.length);
    await page.mouse.move(graphBounds.x + graphBounds.width / 2, graphBounds.y + graphBounds.height / 2);
    await page.mouse.down(); await page.mouse.move(graphBounds.x + graphBounds.width / 2 + 30, graphBounds.y + graphBounds.height / 2 + 20); await page.mouse.up();
    assert.equal(await page.evaluate(() => globalThis.calls.length), callsBeforeDrag, 'Dragging must not trigger node selection or a tool request.');
    const pan = await frame.locator('.graph svg[role="group"]').evaluate(node => [node.dataset.panX, node.dataset.panY]);
    await page.setViewportSize({ width: 440, height: 320 });
    await frame.waitForFunction(() => { const svg = document.querySelector('.graph svg[role="group"]'); return svg && Math.abs(svg.viewBox.baseVal.width - svg.clientWidth) < 1; });
    assert.deepEqual(await frame.locator('.graph svg[role="group"]').evaluate(node => [node.dataset.panX, node.dataset.panY]), pan, 'Resizing preserves graph pan while rebuilding a correctly sized layout.');
    const wheelTarget = await frame.locator('.graph').boundingBox();
    await page.mouse.move(wheelTarget.x + wheelTarget.width / 2, wheelTarget.y + 80);
    await page.mouse.wheel(0, 180);
    await frame.waitForFunction(() => document.querySelector('[data-app-content]').scrollTop > 0);
    await page.setViewportSize({ width: 320, height: 720 });
    await frame.evaluate(() => { document.querySelector('[data-app-content]').scrollTop = 0; });
    await frame.getByRole('button', { name: '库内搜索', exact: true }).click();
    const input = frame.getByRole('searchbox'); await input.fill('记忆'); await input.press('Enter');
    await frame.locator('.list .row').first().waitFor({ timeout: 5000 }).catch(async error => {
      throw new Error(`${error.message}\nUI: ${await frame.locator('body').innerText()}\nCalls: ${JSON.stringify(await page.evaluate(() => globalThis.calls))}`);
    });
    await page.evaluate(() => globalThis.updateContext({ theme: 'light', locale: 'en-US', 'ui/shared-header': null }));
    assert.equal(await input.inputValue(), '记忆');
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const seeded = await seedKnowledge(client);
    await page.evaluate(() => globalThis.updateContext({ locale: 'zh-CN' }));
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '全部知识', exact: true }).click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    const gate = fixture.holdNextResponse('knowledge_read', seeded.sources[0].id);
    await frame.locator(`.graph-node[data-node-id="${seeded.sources[0].id}"]`).focus();
    await frame.locator(`.graph-node[data-node-id="${seeded.sources[0].id}"]`).press('Enter');
    await gate.captured;
    await frame.locator(`.graph-node[data-node-id="${seeded.sources[1].id}"]`).focus();
    await frame.locator(`.graph-node[data-node-id="${seeded.sources[1].id}"]`).press('Enter');
    await frame.locator('.summary h2').getByText(seeded.sources[1].name, { exact: true }).waitFor();
    gate.release();
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await frame.locator('.summary h2').textContent(), seeded.sources[1].name, 'Late read A cannot clear or overwrite the completed read B.');
    const oldSearch = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'query', query: '知识组织 1' } });
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), oldSearch);
    await frame.locator('.list .row').first().waitFor();
    await knowledgeCall(client, 'source_extract', { operationId: randomUUID(), sourceVersionId: seeded.sources[0].id, action: 'attach', extraction: { method: 'synthetic-search-history', methodVersion: '1', status: 'complete', blocks: [{ id: 'replacement', text: '替换后的新提取，不能冒充先前搜索命中。', locator: { kind: 'text', startLine: 1, endLine: 1 } }], warnings: [] } });
    await frame.locator('.list .row').filter({ hasText: seeded.sources[0].name }).first().click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    assert.match(await frame.locator('.reader').innerText(), /保留来源、引用定位和版本/);
    assert.doesNotMatch(await frame.locator('.reader').innerText(), /替换后的新提取/);
    const latest = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    const relationCandidate = await knowledgeCall(client, 'wiki_commit', { operationId: randomUUID(), baseRevision: latest.library.revision, payload: { pages: [
      { id: randomUUID(), expectedRevision: 0, title: '补充资料', markdown: '新增文章内容。', citationIds: [], tags: [] },
      { id: pageId, expectedRevision: 1, title: '更新记忆架构', markdown: '更新后的 **正文**。', citationIds: savedPage.page.citationIds, tags: [] },
    ], relations: [{ from: pageId, to: seeded.pages[0].id, kind: 'contradicts', anchorIds: [seeded.anchors[0].id] }] } });
    const review = await client.callTool({ name: 'knowledge_view', arguments: { target: { kind: 'changeSet', id: relationCandidate.data.id, contentHash: relationCandidate.data.contentHash } } });
    const anchorGate = fixture.holdNextResponse('knowledge_read', seeded.anchors[0].id);
    await page.evaluate(result => globalThis.sendResult(result), review);
    await anchorGate.captured;
    const pendingApply = frame.getByRole('button', { name: '确认更新', exact: true });
    assert.ok(!(await pendingApply.count()) || await pendingApply.isDisabled(), 'Review cannot offer apply before all candidate evidence is loaded.');
    anchorGate.release();
    await frame.getByRole('button', { name: '确认更新', exact: true }).waitFor();
    assert.equal(await frame.getByRole('button', { name: '确认更新', exact: true }).isEnabled(), true);
    assert.match(await frame.locator('.relation-review').innerText(), /相反证据/);
    await mkdir('test-results/ui', { recursive: true });
    const articles = frame.locator('.article-change');
    assert.equal(await articles.count(), 2);
    assert.equal(await articles.first().locator('.revision-before').count(), 0);
    const original = articles.nth(1).locator('.revision-before');
    const update = articles.nth(1).locator('.revision-after');
    assert.equal(await original.locator('.revision-title').textContent(), '记忆架构');
    assert.equal(await original.locator('strong').textContent(), '长期记忆');
    assert.equal(await update.locator('strong').textContent(), '正文');
    await page.setViewportSize({ width: 960, height: 720 });
    const wideOriginal = await original.boundingBox(), wideUpdate = await update.boundingBox();
    assert.ok(wideUpdate.x >= wideOriginal.x + wideOriginal.width && Math.abs(wideUpdate.y - wideOriginal.y) <= 1);
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-review-960.png' });
    await page.setViewportSize({ width: 320, height: 720 });
    const narrowOriginal = await original.boundingBox(), narrowUpdate = await update.boundingBox();
    assert.ok(narrowUpdate.y >= narrowOriginal.y + narrowOriginal.height && Math.abs(narrowUpdate.x - narrowOriginal.x) <= 1);
    assert.ok(await frame.evaluate(() => document.querySelector('[data-app-content]').scrollWidth <= innerWidth));
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-review-320.png' });
    const screenshots = [
      ['light', 320, 'reduce'], ['dark', 440, 'no-preference'],
    ];
    for (const [theme, width, reducedMotion] of screenshots) {
      await page.setViewportSize({ width, height: 720 }); await page.emulateMedia({ reducedMotion });
      await page.evaluate(theme => globalThis.updateContext({ theme, locale: 'zh-CN' }), theme);
      await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
      await frame.getByRole('button', { name: '全部知识', exact: true }).click();
      await frame.locator('.graph-node').first().waitFor();
      await frame.locator('.status.loading').waitFor({ state: 'hidden' });
      if (await frame.getByRole('button', { name: '停止拖动', exact: true }).count()) {
        await frame.getByRole('button', { name: '适配图谱', exact: true }).click();
        await frame.getByRole('button', { name: '停止拖动', exact: true }).click();
      }
      await page.mouse.move(1, 1);
      await frame.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
      await page.screenshot({ path: `test-results/ui/knowledge-wiki-${theme}-${width}.png` });
    }
    await frame.getByRole('button', { name: '阅读全文', exact: true }).click();
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-reading.png' });
    await frame.locator('.article-reference').first().click();
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    await page.screenshot({ path: 'test-results/ui/knowledge-wiki-source.png' });
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.errors, []);
  } finally { await fixture.close(); }
});
