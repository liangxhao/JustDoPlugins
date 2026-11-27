import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { knowledgeCall } from './knowledge-wiki-fixture.mjs';
import { openKnowledgeFixture } from './knowledge-wiki-ui-fixture.mjs';

const settleView = frame => frame.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function assertOpened(frame) {
  await frame.getByRole('heading', { name: '知识库已打开', exact: true }).waitFor();
  const importSource = frame.getByRole('button', { name: '导入资料', exact: true });
  const refresh = frame.getByRole('button', { name: '刷新知识库', exact: true });
  await importSource.waitFor();
  await refresh.waitFor();
  await frame.page().mouse.move(0, 0);
  const buttons = await frame.locator('.wiki-home-actions button').evaluateAll(controls => controls.map(control => {
    const style = getComputedStyle(control);
    return [style.backgroundColor, style.color, style.border, style.borderRadius, style.width, style.height];
  }));
  assert.equal(buttons.length, 2);
  assert.deepEqual(buttons[0], buttons[1], 'The two homepage actions must share the same visual style and size.');
  assert.equal(await frame.getByRole('button', { name: '读取知识库', exact: true }).count(), 0);
}

test('knowledge-wiki home: the actual manual entry opens an empty library without follow-up tools', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    await page.setViewportSize({ width: 1180, height: 760 });
    const opened = await client.callTool({ name: 'open_knowledge', arguments: {} });
    assert.ok(!opened.isError);
    assert.equal(opened.structuredContent.data.totals.sources, 0);
    assert.equal(opened.structuredContent.data.totals.pages, 0);
    await page.evaluate(result => globalThis.sendResult(result), opened);

    await assertOpened(frame);
    await settleView(frame);
    assert.deepEqual(await page.evaluate(() => globalThis.calls), []);
    assert.deepEqual(fixture.errors, []);
  } finally {
    await fixture.close();
  }
});

test('knowledge-wiki home: held fallback reads coalesce and an empty refresh reads only the overview', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page } = fixture;
    const load = frame.getByRole('button', { name: '读取知识库', exact: true });
    const gate = fixture.holdNextResponse('knowledge_read', undefined);
    await load.click();
    await gate.captured;

    const loading = frame.getByRole('button', { name: '正在读取知识库…', exact: true });
    await loading.waitFor();
    assert.equal(await loading.isDisabled(), true);
    const bounds = await loading.boundingBox();
    assert.ok(bounds);
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { clickCount: 2 });
    await loading.evaluate(button => {
      button.click();
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settleView(frame);
    assert.deepEqual(await page.evaluate(() => globalThis.calls), ['knowledge_read']);

    gate.release();
    await assertOpened(frame);
    const refresh = frame.getByRole('button', { name: '刷新知识库', exact: true });
    const refreshGate = fixture.holdNextResponse('knowledge_read', undefined);
    await refresh.click();
    await refreshGate.captured;
    const completed = page.waitForResponse(response =>
      response.url().endsWith('/tool') && response.request().postDataJSON()?.name === 'knowledge_read');
    refreshGate.release();
    await completed;
    await frame.locator('.status.loading').waitFor({ state: 'hidden' });
    await assertOpened(frame);
    await settleView(frame);
    assert.deepEqual(await page.evaluate(() => globalThis.calls), ['knowledge_read', 'knowledge_read']);
    assert.deepEqual(fixture.errors, []);
  } finally {
    await fixture.close();
  }
});

test('knowledge-wiki home: a host request limit is readable and the read is not retried', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { frame, page } = fixture;
    await page.evaluate(() => {
      const send = globalThis.fetch;
      globalThis.fetch = (input, options) => {
        if (input === '/tool' && JSON.parse(options.body).name === 'knowledge_read') {
          globalThis.fetch = send;
          return Promise.reject(new Error('MCP App request rate limit reached'));
        }
        return send.call(globalThis, input, options);
      };
    });

    const load = frame.getByRole('button', { name: '读取知识库', exact: true });
    await load.click();
    await frame.getByText('请求太频繁，请稍后再试。', { exact: true }).waitFor();
    await settleView(frame);
    assert.deepEqual(await page.evaluate(() => globalThis.calls), ['knowledge_read']);
    assert.equal(await load.isEnabled(), true);
    await load.click();
    await assertOpened(frame);
    assert.deepEqual(await page.evaluate(() => globalThis.calls), ['knowledge_read', 'knowledge_read']);
    assert.deepEqual(fixture.errors, []);
  } finally {
    await fixture.close();
  }
});

test('knowledge-wiki home: a refreshed catalog ignores the initial stale groups response', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    await page.setViewportSize({ width: 1180, height: 760 });
    const library = (await knowledgeCall(client, 'open_knowledge')).library;
    const createArticle = (title, category) => knowledgeCall(client, 'knowledge_edit', {
      action: 'create', operationId: randomUUID(), id: randomUUID(), libraryId: library.id,
      title, category, markdown: `Synthetic article: ${title}.`,
    });
    await createArticle('Existing categorized article', 'entity');
    const opening = await client.callTool({ name: 'open_knowledge', arguments: {} });
    assert.ok(!opening.isError);
    const oldSequence = opening.structuredContent.library.changeSequence;
    const staleGroups = fixture.holdNextResponse('knowledge_groups', undefined);
    await page.evaluate(result => globalThis.sendResult(result), opening);
    await staleGroups.captured;

    const updated = await createArticle('Externally added categorized article', 'concept');
    assert.ok(updated.library.changeSequence > oldSequence);
    await frame.locator('[data-app-toolbar]').getByRole('button', { name: '更多', exact: true }).click();
    await frame.getByRole('button', { name: '刷新', exact: true }).and(frame.locator('.menu-action')).click();
    const catalog = frame.locator('.wiki-workspace-catalog');
    const entity = catalog.locator('.catalog-group-toggle[data-group-key="entity"]');
    const concept = catalog.locator('.catalog-group-toggle[data-group-key="concept"]');
    await concept.waitFor();
    assert.equal(await entity.locator('.catalog-group-count').textContent(), '1');
    assert.equal(await concept.locator('.catalog-group-count').textContent(), '1');

    const received = page.waitForResponse(async response => {
      if (!response.url().endsWith('/tool') || response.request().postDataJSON()?.name !== 'knowledge_groups') return false;
      return (await response.json()).structuredContent.library.changeSequence === oldSequence;
    });
    staleGroups.release();
    await received;
    await settleView(frame);
    assert.equal(await concept.isVisible(), true);
    assert.equal(await concept.locator('.catalog-group-count').textContent(), '1');
    assert.deepEqual(fixture.errors, []);
  } finally {
    await fixture.close();
  }
});
