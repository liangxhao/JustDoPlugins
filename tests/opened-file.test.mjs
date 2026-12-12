import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const built = await build({
  entryPoints: ['shared/opened-file.ts'], bundle: true, write: false, platform: 'node', format: 'esm',
});
const { readOpenedFile, openedFile } = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`
);
const method = 'ui/read-opened-file';
const file = { version: 1, name: 'data.csv', byteLength: 12 * 1024 * 1024 + 7, maxChunkBytes: 4 * 1024 * 1024 };
const messages = { reopen: 'reopen', invalid: 'invalid', tooLarge: () => new Error('too large') };

test('opened files above the MCP response budget are read sequentially through the view', async () => {
  let offset = 0;
  const app = {
    getHostCapabilities: () => ({ experimental: { [method]: file } }),
    async request(request) {
      const length = Math.min(file.byteLength - offset, file.maxChunkBytes);
      assert.deepEqual(request, { method, params: { offset, length } });
      offset += length;
      return { bytes: new Uint8Array(length).fill(offset % 256) };
    },
  };
  const bytes = await readOpenedFile(app, openedFile(app), new AbortController().signal, messages);
  assert.equal(bytes.length, file.byteLength);
  assert.equal(bytes.at(-1), 7);
  assert.equal(offset, file.byteLength);
});

test('expired, truncated and cancelled transfers never deliver partial file data', async () => {
  const small = { ...file, byteLength: 4, maxChunkBytes: 2 };
  for (const [last, expected] of [[{ error: 'reopen_required' }, /reopen/], [{ bytes: new Uint8Array(1) }, /invalid/]]) {
    const app = { request: async ({ params }) => params.offset ? last : { bytes: new Uint8Array(2) } };
    await assert.rejects(readOpenedFile(app, small, new AbortController().signal, messages), expected);
  }
  const controller = new AbortController();
  const app = { request: async () => {
    controller.abort();
    return { bytes: new Uint8Array(2) };
  } };
  await assert.rejects(readOpenedFile(app, small, controller.signal, messages), { name: 'AbortError' });
});
