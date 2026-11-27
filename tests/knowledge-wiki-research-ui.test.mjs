import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { knowledgeCall } from './knowledge-wiki-fixture.mjs';
import { openKnowledgeFixture } from './knowledge-wiki-ui-fixture.mjs';

test('knowledge-wiki: a scoped paper graph exposes evidence and verifies an unknown publication once', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, page, frame } = fixture;
    const call = (name, args) => knowledgeCall(client, name, args);
    const write = (name, args) => call(name, { ...args, operationId: randomUUID() });
    async function addSource(title, text, reported = false) {
      const imported = await write('source_import', { title, name: `${title}.txt`, mimeType: 'text/plain', text });
      const extraction = reported ? {
        action: 'attach',
        extraction: {
          method: 'synthetic-reported', methodVersion: '1', status: 'partial',
          warnings: ['Incomplete text', 'No tables', 'No figures', 'Fourth note'],
          blocks: [{ id: 'line-1', locator: { kind: 'text', startLine: 1, endLine: 1 }, text }],
        },
      } : { action: 'run' };
      await write('source_extract', { ...extraction, sourceVersionId: imported.data.id });
      return imported.data.id;
    }
    const firstQuote = 'Indexing reduced median lookup time by 20 percent.';
    const secondQuote = 'Caching reduced median lookup time by 35 percent.';
    const firstId = await addSource('Indexing paper', firstQuote);
    const secondId = await addSource('Caching paper', secondQuote, true);
    await addSource('Unrelated paper', 'Excluded scope.');
    const started = (await write('research_start', { sourceIds: [firstId, secondId] })).data;
    const { id } = started;
    const firstEvidence = { ref: '1:1', quote: firstQuote }, secondEvidence = { ref: '2:1', quote: secondQuote };
    const firstNode = { key: 'indexing', kind: 'paper', title: '索引研究', claims: [{ text: '索引减少中位查询耗时。', evidence: [firstEvidence] }] };
    const secondNode = { key: 'caching', kind: 'paper', title: '缓存研究', claims: [{ text: '缓存减少中位查询耗时。', evidence: [secondEvidence] }] };
    const comparison = { key: 'latency', from: firstNode.key, to: secondNode.key, kind: 'compares', text: '两篇论文报告的中位耗时降幅不同。', evidence: [firstEvidence, secondEvidence] };
    const send = async target => {
      const response = await call('knowledge_view', { target });
      await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), response);
    };

    const first = (await write('research_draft', { action: 'save', id, version: started.version, nodes: [firstNode] })).data;
    await page.setViewportSize({ width: 320, height: 700 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await send(first.target);
    const scope = frame.locator('.research-graph');
    await scope.locator('.graph-node').waitFor();
    assert.match(await scope.locator('.research-missing-sources').textContent(), /Caching paper/);
    assert.equal(await scope.locator('.graph-node').count(), 1);
    const publish = scope.getByRole('button', { name: '发布论文图谱', exact: true });
    assert.equal(await publish.isDisabled(), true, 'Every selected paper requires a cited claim before publication.');
    assert.equal(await scope.getByText(/本地提取/).count(), 1);
    assert.equal(await scope.getByText(/外部提取报告/).count(), 1);
    await scope.getByText('提取说明', { exact: true }).click();
    await scope.getByText('部分诊断已省略。', { exact: true }).waitFor();

    const complete = (await write('research_draft', { action: 'save', id, version: first.version, nodes: [secondNode], relations: [comparison] })).data;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const toolbar = frame.locator('[data-app-toolbar]');
    const refresh = toolbar.getByRole('button', { name: '刷新', exact: true });
    await refresh.click();
    await scope.getByText('版本已失效', { exact: true }).waitFor();
    assert.equal(await publish.isDisabled(), true);
    await toolbar.getByRole('button', { name: '查看最新图谱草稿', exact: true }).click();
    const graph = scope.locator('.graph-canvas svg');
    const edge = graph.locator('path.graph-edge-target');
    await edge.waitFor({ state: 'attached' });
    const nodes = graph.locator('.graph-node');
    assert.deepEqual((await nodes.evaluateAll(items => items.map(node => node.getAttribute('aria-label')))).sort(), [firstNode.title, secondNode.title].sort());
    assert.equal(await scope.getByText('Unrelated paper').count(), 0);
    assert.equal(await scope.locator('.research-missing-sources').count(), 0);
    assert.ok(await graph.locator('path.graph-edge.compares').getAttribute('marker-end'));
    const relation = scope.locator('.research-relation');
    const edgePoint = await edge.evaluate(path => {
      const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
      const bounds = path.ownerSVGElement.getBoundingClientRect();
      return { x: point.x - bounds.x, y: point.y - bounds.y };
    });
    await graph.click({ position: edgePoint });
    assert.equal(await relation.evaluate(node => node.open), true, 'Clicking an actual edge must reveal its evidence.');
    assert.deepEqual(await relation.locator('blockquote').allTextContents(), [firstQuote, secondQuote]);
    assert.deepEqual(await relation.locator('.research-evidence .meta').allTextContents(), ['Indexing paper · 第 1 行', 'Caching paper · 第 1 行']);
    assert.equal(await frame.locator('[data-app-content]').evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await page.setViewportSize({ width: 1080, height: 760 });
    assert.equal(await relation.evaluate(node => node.open), true);
    const nodeIds = await nodes.evaluateAll(items => items.map(node => node.dataset.nodeId));
    assert.equal((await call('knowledge_search', { query: firstNode.title, kinds: ['page'] })).data.hits.length, 0);

    fixture.dropNextResponse('research_publish');
    await publish.click();
    await frame.getByText(/不会自动重试/).waitFor();
    assert.equal(await publish.isDisabled(), true);
    await refresh.click();
    await scope.locator('.badge').getByText('已发布', { exact: true }).waitFor();
    assert.equal(await publish.count(), 0);
    assert.match(await scope.locator('.research-graph-snapshot').textContent(), /发布快照/);
    assert.equal(await relation.evaluate(node => node.open), true);
    assert.deepEqual(await nodes.evaluateAll(items => items.map(node => node.dataset.nodeId)), nodeIds);
    assert.equal((await call('research_draft', { action: 'read', id })).data.version, complete.version);
    assert.ok((await call('knowledge_search', { query: firstNode.title, kinds: ['page'] })).data.hits.length);
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'research_publish').length), 1);
    assert.equal(await page.evaluate(() => globalThis.calls.filter(name => name === 'knowledge_changes').length), 1);
    assert.equal(await page.evaluate(() => globalThis.calls.includes('knowledge_read')), false, 'Scoped results must not load the entire library.');
    assert.deepEqual(fixture.errors, []);
    assert.deepEqual(fixture.requests, []);
  } finally {
    await fixture.close();
  }
});

test('knowledge-wiki: an unresolved graph publication still allows another scoped review to load', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, page, frame } = fixture;
    const write = (name, args) => knowledgeCall(client, name, { ...args, operationId: randomUUID() });
    const text = 'Synthetic research evidence.';
    const source = (await write('source_import', { title: 'Synthetic paper', name: 'paper.txt', mimeType: 'text/plain', text })).data;
    await write('source_extract', { action: 'run', sourceVersionId: source.id });
    async function createDraft(title) {
      const started = (await write('research_start', { sourceIds: [source.id] })).data;
      const nodes = [{ key: 'paper', kind: 'paper', title, claims: [{ text, evidence: [{ ref: '1:1', quote: text }] }] }];
      return (await write('research_draft', { action: 'save', id: started.id, version: started.version, nodes })).data;
    }
    const first = await createDraft('初次评审'), second = await createDraft('另一项研究');
    const show = async draft => {
      const response = await knowledgeCall(client, 'knowledge_view', { target: draft.target });
      await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), response);
    };
    await show(first);
    const publish = frame.getByRole('button', { name: '发布论文图谱', exact: true });
    fixture.dropNextResponse('research_publish', { beforeExecution: true });
    await publish.click();
    const unknown = frame.getByText(/不会自动重试/);
    await unknown.waitFor();
    await show(second);
    const panel = frame.locator('.research-graph');
    await panel.locator('.graph-node[aria-label="另一项研究"]').waitFor();
    await unknown.waitFor();
    assert.equal(await panel.locator('.graph-node[aria-label="初次评审"]').count(), 0);
    assert.equal(await publish.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => globalThis.calls.filter(name => ['research_publish', 'knowledge_changes'].includes(name))), ['research_publish', 'knowledge_changes']);
    assert.deepEqual(fixture.errors, []);
    assert.deepEqual(fixture.requests, []);
  } finally {
    await fixture.close();
  }
});

test('knowledge-wiki: research history reopens exact saved results and historical cards avoid live tools', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, page, frame } = fixture;
    const call = (name, args) => knowledgeCall(client, name, args);
    const write = (name, args) => call(name, { ...args, operationId: randomUUID() });
    const papers = new Map();
    for (let index = 0; index < 7; index++) {
      const title = `Paper source ${index}`, nodeTitle = `Evidence topic ${index}`;
      const quote = `Synthetic evidence number ${index}.`;
      const source = (await write('source_import', { title, name: `${title}.txt`, mimeType: 'text/plain', text: quote })).data;
      await write('source_extract', { action: 'run', sourceVersionId: source.id });
      const start = (await write('research_start', { sourceIds: [source.id] })).data;
      const nodes = [{ key: 'paper', kind: 'paper', title: nodeTitle, claims: [{ text: quote, evidence: [{ ref: '1:1', quote }] }] }];
      const draft = (await write('research_draft', { action: 'save', id: start.id, version: start.version, nodes })).data;
      papers.set(start.id, { title, nodeTitle, draft });
    }
    const firstDraft = papers.values().next().value.draft;
    const published = (await write('research_publish', { id: firstDraft.id, version: firstDraft.version })).data;
    const firstPage = (await call('research_draft', { action: 'list', limit: 6 })).data;
    assert.equal(firstPage.items.length, 6);
    assert.equal(firstPage.hasMore, true);
    const lastPage = (await call('research_draft', { action: 'list', offset: firstPage.items.length, limit: 6 })).data;
    assert.equal(lastPage.items.length, 1);
    const lastItem = lastPage.items[0], lastPaper = papers.get(lastItem.id);

    const overview = await call('open_knowledge', {});
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), overview);
    const toolbar = frame.locator('[data-app-toolbar]');
    await toolbar.getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '研究记录', exact: true }).click();
    const history = frame.getByRole('dialog', { name: '研究记录', exact: true });
    await history.getByRole('button', { name: '下一页', exact: true }).click();
    assert.equal(await history.getByRole('button', { name: '下一页', exact: true }).count(), 0);
    await history.getByRole('button', { name: new RegExp(lastPaper.title) }).click();
    const panel = frame.locator('.research-graph');
    await panel.locator(`.graph-node[aria-label="${lastPaper.nodeTitle}"]`).waitFor();
    assert.equal(await panel.getAttribute('data-status'), lastItem.status);
    assert.equal(await history.count(), 0);
    assert.equal(await page.evaluate(() => globalThis.calls.includes('knowledge_view')), false, 'Opening a stored research scope needs only its exact App read.');

    const held = fixture.holdNextResponse('research_draft', undefined);
    await toolbar.getByRole('button', { name: '全部知识', exact: true }).click();
    await toolbar.getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '研究记录', exact: true }).click();
    await held.captured;
    const otherLibrary = await fixture.alternateLibrary();
    const otherOverview = await knowledgeCall(otherLibrary.client, 'open_knowledge', {});
    otherLibrary.activate();
    await page.evaluate(result => globalThis.sendResult({ content: [], structuredContent: result }), otherOverview);
    await history.waitFor({ state: 'hidden' });
    const drained = page.waitForResponse(response => response.url().endsWith('/tool') && response.request().postDataJSON()?.name === 'research_draft');
    held.release();
    await drained;
    assert.equal(await frame.locator('#history-heading + .list').count(), 0, 'A reply for the previous library cannot populate the closed dialog.');

    const pastCard = await call('knowledge_view', { target: published.target });
    const callsBefore = await page.evaluate(() => globalThis.calls.length);
    await page.evaluate(result => {
      globalThis.updateContext({ 'ui/view-read-only': true });
      return globalThis.sendResult({ content: [], structuredContent: result });
    }, pastCard);
    await frame.getByText(/更多 → 研究记录/).waitFor();
    assert.equal(await frame.getByRole('button', { name: '发布论文图谱', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => globalThis.calls.length), callsBefore);
    assert.deepEqual(fixture.errors, []);
    assert.deepEqual(fixture.requests, []);
  } finally {
    await fixture.close();
  }
});
