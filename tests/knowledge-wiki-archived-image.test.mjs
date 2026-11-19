import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const moduleScript = await build({
  stdin: {
    contents: `export * from './plugins/extensions/knowledge-wiki/archived-image';
      export * from './plugins/extensions/knowledge-wiki/ui/archived-inline-images';`,
    resolveDir: process.cwd(),
  },
  loader: { '.css': 'empty' }, bundle: true, platform: 'browser', format: 'iife', globalName: 'ImageFixture', write: false,
});

test('archived inline images validate formats, scope, resource identity, and bounded concurrency in Chrome', { timeout: 90000 }, async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src blob:"><main></main>`);
    await page.addScriptTag({ content: moduleScript.outputFiles[0].text });
    await page.evaluate(() => {
      const { archivedImageUri, inspectArchivedImage, ArchivedInlineImages } = ImageFixture;
      const canvas = document.createElement('canvas'); canvas.width = 8; canvas.height = 6;
      canvas.getContext('2d').fillRect(0, 0, 8, 6);
      const png = canvas.toDataURL('image/png').split(',')[1];
      const jpeg = canvas.toDataURL('image/jpeg').split(',')[1];
      const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
      const oversized = decode(png);
      const header = new DataView(oversized.buffer); header.setUint32(16, 10000); header.setUint32(20, 10000);
      const animated = new Uint8Array(decode(png).length + 12);
      animated.set(decode(png).subarray(0, 33));
      new DataView(animated.buffer).setUint32(37, 0x6163544c); // acTL
      animated.set(decode(png).subarray(33), 45);
      const valid = key => `401139df-0f03-4795-8835-${String(key).padStart(12, '0')}`;
      let announced = false;
      const calls = [];
      const app = {
        getHostCapabilities: () => announced ? { serverResources: {} } : {},
        readServerResource: ({ uri }, { signal }) => new Promise(resolve => calls.push({ uri, signal, resolve })),
      };
      const images = new ArchivedInlineImages(app);
      const root = document.querySelector('main');
      const show = (scope, keys) => {
        root.replaceChildren(...keys.map(key => {
          const node = document.createElement('span'); node.className = 'wiki-image-source';
          node.dataset.wikiImageSource = valid(key); node.textContent = `Original title ${key}`;
          return node;
        }));
        images.update(root, scope);
      };
      const resolve = (index, kind, uri = calls[index].uri) => calls[index].resolve({ contents: [{ uri, mimeType: `image/${kind}`, blob: kind === 'png' ? png : jpeg }] });
      globalThis.imageTest = {
        calls, images, show, resolve, archivedImageUri, valid,
        verified: [inspectArchivedImage('image/png', decode(png)), inspectArchivedImage('image/jpeg', decode(jpeg))],
        rejected: [inspectArchivedImage('image/jpeg', decode(png)), inspectArchivedImage('image/svg+xml', decode(png)), inspectArchivedImage('image/png', oversized), inspectArchivedImage('image/png', animated), inspectArchivedImage('image/jpeg', decode(jpeg).subarray(0, 80))].every(value => value === undefined),
        enable: () => { announced = true; },
      };
    });
    const format = await page.evaluate(() => ({ verified: imageTest.verified, rejected: imageTest.rejected, rejectedPath: imageTest.archivedImageUri('https://example.invalid/') === undefined }));
    assert.deepEqual(format.verified, [{ mimeType: 'image/png', width: 8, height: 6 }, { mimeType: 'image/jpeg', width: 8, height: 6 }]);
    assert.ok(format.rejected && format.rejectedPath);
    await page.evaluate(() => imageTest.show('library-A:page:1', Array.from({ length: 10 }, (_, index) => index)));
    assert.equal(await page.evaluate(() => imageTest.calls.length), 0, 'The host must advertise standard resource reads.');
    await page.evaluate(() => { imageTest.enable(); imageTest.show('library-A:page:1', Array.from({ length: 10 }, (_, index) => index)); });
    assert.equal(await page.evaluate(() => imageTest.calls.length), 2, 'Only two resources begin loading.');
    assert.equal(await page.evaluate(() => imageTest.calls[0].uri), 'knowledge://sources/401139df-0f03-4795-8835-000000000000?inline=image');
    await page.evaluate(() => imageTest.resolve(0, 'png'));
    await page.getByRole('img', { name: 'Original title 0' }).waitFor();
    await page.waitForFunction(() => imageTest.calls.length === 3);
    await page.evaluate(() => imageTest.resolve(1, 'jpeg', imageTest.calls[0].uri));
    await page.waitForFunction(() => imageTest.calls.length === 4);
    assert.equal(await page.getByText('Original title 1', { exact: true }).count(), 1);
    await page.evaluate(() => imageTest.show('library-A:page:1', Array.from({ length: 10 }, (_, index) => index)));
    assert.equal(await page.getByRole('img', { name: 'Original title 0' }).count(), 1);
    assert.equal(await page.evaluate(() => imageTest.calls.length), 4, 'A re-render of the same article reuses pending and decoded resources.');
    await page.evaluate(() => imageTest.show('library-B:page:1', [50]));
    assert.ok(await page.evaluate(() => imageTest.calls.slice(2).every(call => call.signal.aborted)));
    assert.equal(await page.evaluate(() => imageTest.calls.length), 4, 'Aborted reads still count until their replies settle.');
    await page.evaluate(() => { imageTest.resolve(2, 'png'); imageTest.resolve(3, 'png'); });
    await page.waitForFunction(() => imageTest.calls.length === 5);
    assert.equal(await page.getByRole('img').count(), 0, 'Late content from the old library must not render.');
    await page.evaluate(() => imageTest.resolve(4, 'jpeg'));
    await page.getByRole('img', { name: 'Original title 50' }).waitFor();
    await page.evaluate(() => imageTest.images.dispose());
    assert.equal(await page.getByText('Original title 50', { exact: true }).count(), 1);
    assert.equal(await page.getByRole('img').count(), 0);
  } finally { await browser.close(); }
});
