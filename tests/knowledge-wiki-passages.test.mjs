import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const compiled = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository/passages.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { findPassages } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const block = (text, id = 'first') => ({ id, text, locator: { kind: 'text', startLine: 1, endLine: text.split('\n').length } });

test('knowledge passages: body in the same block outranks repeated outline links', () => {
  const terms = ['application domains', 'memory operations'];
  const outline = Array.from({ length: 8 }, (_, index) => [
    `- [Application domains](#application-domains-${index})`, `  - [Memory operations](#memory-operations-${index})`,
  ]).flat().join('\n');
  const divider = 'Context for the synthetic survey. '.repeat(10);
  const text = `${outline}\n\n🧭 Application domains include robots, archives, and assistants.\n\n${divider}\n\n` +
    '🧪 Memory operations include writing, consolidation, and forgetting.';
  const results = findPassages(1, [block(text)], terms);
  assert.equal(results.length, 2);
  assert.ok(results.some(passage => passage.text.includes('robots, archives, and assistants')));
  assert.ok(results.some(passage => passage.text.includes('writing, consolidation, and forgetting')));
  assert.deepEqual(results.flatMap(passage => passage.matchedTerms).sort(), terms);
  const points = [...text];
  for (const passage of results) {
    assert.doesNotMatch(passage.text, /\]\(#/);
    assert.ok(passage.text.length <= 180);
    const [, start, length] = /^1:1@(\d+)\+(\d+)$/.exec(passage.ref);
    assert.equal(Number(start), passage.offset);
    assert.equal(points.slice(Number(start), Number(start) + Number(length)).join(''), passage.text);
  }
});

test('knowledge passages: title and bibliographic link matches remain usable', () => {
  const records = block('\t- [Study A (revisited)](https://example.invalid/paper-a)');
  const headings = block('- [Survey chapter](#survey-chapter)', 'headings');
  const results = findPassages(2, [headings, records], ['study a (revisited)', 'survey chapter']);
  assert.deepEqual(results.map(result => [result.block, result.matchedTerms]), [
    [2, ['study a (revisited)']], [1, ['survey chapter']],
  ]);
});
