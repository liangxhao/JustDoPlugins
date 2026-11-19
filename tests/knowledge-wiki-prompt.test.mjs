import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { build } from 'esbuild';

const result = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/organization-prompt.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { buildOrganizationPrompt } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));

test('organization handoff: a maximum batch and escape-heavy rules fit host text admission without source content', () => {
  const library = { id: randomUUID(), title: 'Private library title', revision: 0, changeSequence: 0 };
  const batch = {
    id: randomUUID(), revision: 1, baseRevision: 0, status: 'open',
    sourceRefs: Array.from({ length: 10 }, () => ({ sourceVersionId: randomUUID(), extractionId: randomUUID() })),
    rulesText: '\0'.repeat(800), rulesHash: 'a'.repeat(64), manifestHash: 'b'.repeat(64),
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  for (const locale of ['zh', 'en']) {
    const prompt = buildOrganizationPrompt(library, batch, locale);
    assert.ok(prompt.length <= 3500);
    assert.doesNotMatch(prompt, /^[!/]/);
    assert.ok(!prompt.includes(library.title));
    assert.ok(!prompt.includes('\\u0000'));
    assert.match(prompt, /rulesText/);
    assert.match(prompt, locale === 'zh' ? /明确确认该候选后再调用 wiki_apply/ : /explicit confirmation of this candidate before calling wiki_apply/);
    const reference = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
    assert.deepEqual(reference, { libraryId: library.id, batchId: batch.id, manifestHash: batch.manifestHash, sourceRefs: batch.sourceRefs, rulesHash: batch.rulesHash });
  }
});
