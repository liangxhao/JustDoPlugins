import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { knowledgeCall } from './knowledge-wiki-fixture.mjs';
import { openKnowledgeFixture } from './knowledge-wiki-ui-fixture.mjs';

test('knowledge-wiki bibliography opens its exact root and follows typed links to a paper and its evidence', { timeout: 90000 }, async () => {
  const fixture = await openKnowledgeFixture();
  try {
    const { client, frame, page } = fixture;
    const call = (name, args) => knowledgeCall(client, name, args);
    const title = 'Synthetic Literature Index';
    const paper = 'Synthetic Memory Study';
    const fileName = 'literature-manifest.json';
    const libraryId = (await call('knowledge_read', { kind: 'library' })).library.id;
    const source = (await call('source_import', {
      operationId: randomUUID(), libraryId, title, name: fileName, mimeType: 'application/json',
      text: JSON.stringify({ schemaVersion: 1, collection: 'synthetic-libraries', title, entries: [
        { title: paper, doi: '10.5555/wiki.browser', groups: [['Memory Studies']] },
      ] }),
    })).data;
    const { manifestHash, expectedChangeSequence } = (await call('knowledge_bibliography', {
      action: 'preview', libraryId, sourceVersionId: source.id,
    })).data;
    const published = (await call('knowledge_bibliography', {
      action: 'publish', operationId: randomUUID(), libraryId, sourceVersionId: source.id, manifestHash, expectedChangeSequence,
    })).data;
    const result = await client.callTool({ name: 'knowledge_view', arguments: { target: published.target } });
    assert.ok(!result.isError);
    assert.deepEqual(result.structuredContent.initialTarget, published.target);
    await page.evaluate(value => globalThis.sendResult(value), result);

    const heading = name => frame.locator('.reader-heading').getByRole('heading', { name, exact: true });
    const links = frame.locator('.current-links');
    await heading(title).waitFor();
    await frame.locator('.reader-metadata').filter({ hasText: new RegExp(`^v${published.target.revision}\\b`) }).waitFor();
    await links.getByRole('button', { name: /Memory Studies.*下级分类/ }).click();
    await heading(/Memory Studies/).waitFor();
    await links.getByRole('button', { name: /Synthetic Memory Study.*收录于/ }).click();
    await heading(paper).waitFor();
    await frame.getByRole('button', { name: /\/entries\/0\/title/ }).waitFor();

    const membership = links.getByRole('button', { name: /Memory Studies.*收录于/ });
    await membership.waitFor();
    const evidence = membership.locator('xpath=following-sibling::details[1]');
    await evidence.locator('summary').click();
    const attachment = evidence.getByRole('button', { name: '查看出处' });
    const anchorId = await attachment.getAttribute('data-reference-id');
    assert.ok(anchorId);
    const anchor = (await call('knowledge_read', { kind: 'anchor', id: anchorId })).data;
    assert.equal(anchor.sourceVersionId, source.id);
    assert.deepEqual(anchor.locator, { kind: 'json', pointer: '/entries/0/groups/0' });
    await attachment.click();
    await heading(fileName).waitFor();
    assert.deepEqual(fixture.errors, []);
    assert.deepEqual(fixture.requests, []);
  } finally {
    await fixture.close();
  }
});
