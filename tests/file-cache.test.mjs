import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const built = await build({
  entryPoints: ['plugins/extensions/univer/file-cache.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const { workspaceFileCache } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

test('spreadsheet writeback descriptors retain only names and opaque URIs and expire with the native grant', () => {
  let time = 0;
  const cache = workspaceFileCache(() => time);
  const stageTool = cache.tools.find(tool => tool.name === 'stage_workspace_file');
  const stage = input => stageTool.run(stageTool.schema.parse(input));
  const open = token => cache.tools.find(tool => tool.name === 'open_workspace_file').run({ token });
  const token = 'a'.repeat(64);
  const input = { token, name: '预算.xlsx' };
  const descriptor = stage(input);
  assert.deepEqual(descriptor, open(token));
  assert.equal(descriptor.file.resourceUri, `app-file://${token}`);
  assert.deepEqual(descriptor, { file: { name: input.name, resourceUri: `app-file://${token}` } });
  assert.equal('readResource' in cache, false);
  assert.throws(() => stage(input), /already exists/);
  assert.equal(stageTool.schema.safeParse({ ...input, blob: 'dGVzdA==' }).success, false);
  const newToken = index => index.toString(16).padStart(64, '0');
  for (let index = 1; index <= 63; index++) stage({ ...input, token: newToken(index) });
  assert.deepEqual(descriptor, open(token));
  stage({ ...input, token: newToken(64) });
  assert.throws(() => open(token), /expired/);
  const approve = cache.tools.find(tool => tool.name === 'authorize_workspace_file_save');
  const write = { ...input, token: newToken(64), ifMatch: 'b'.repeat(64), blob: 'dGVzdA==' };
  assert.deepEqual(approve.run(approve.schema.parse(write)), { authorized: true });
  assert.throws(() => approve.run({ ...write, blob: 'not base64' }), /Invalid/);
  time = 10 * 60 * 1000;
  assert.throws(() => open(newToken(64)), /expired/);
  assert.throws(() => approve.run(write), /expired/);
});
