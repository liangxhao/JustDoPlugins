import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// PLOTLY_GALLERY=1 node --test tests/plotly-ui.test.mjs
// Use the built App's picker rather than importing its sample definitions.
export async function verifyPlotGallery({ app, page, canvas, openFigure, read, call }) {
  const directory = 'test-results/ui/plotly-gallery';
  await mkdir(directory, { recursive: true });
  await openFigure({ title: 'Plotly examples', data: [] });
  const picker = app.getByLabel('Sample type');
  const types = await picker.locator('option').evaluateAll(elements => elements.map(option => option.value));
  const available = (await call('list_plot_types')).structuredContent.types;
  assert.deepEqual(types.toSorted(), available.toSorted());
  const report = [];
  for (const type of types) {
    if (process.env.PLOTLY_CASE && type !== process.env.PLOTLY_CASE) continue;
    await picker.selectOption(type);
    await app.locator('.plot-add').click();
    await app.locator('.plot-fields select[name="type"], .plot-message:not(:empty)').first().waitFor();
    const error = await app.locator('.plot-message').textContent();
    assert.equal(error, '', type + ' failed: ' + error);
    const snapshot = await read('plot_snapshot');
    assert.equal(snapshot.preview.at(-1).type, type);
    if (process.env.PLOTLY_CASE) {
      await page.screenshot({ path: join(directory, type + '-editor.png') });
      const viewport = page.viewportSize();
      await app.locator('.plot-layout').click();
      await page.setViewportSize({ width: 365, height: 680 });
      await page.evaluate(() => globalThis.bridge.setHostContext({ theme: 'dark' }));
      await app.locator('html[data-theme="dark"]').waitFor();
      await page.screenshot({ path: join(directory, type + '-narrow.png') });
      await page.setViewportSize(viewport);
      await page.evaluate(() => globalThis.bridge.setHostContext({ theme: 'light' }));
      await app.locator('.plot-traces').click();
      assert.equal((await read('plot_snapshot')).contentStamp, snapshot.contentStamp);
    }
    const png = await canvas.screenshot({ path: join(directory, type + '.png') });
    const pixels = await page.evaluate(async data => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const surface = document.createElement('canvas');
      surface.width = image.width;
      surface.height = image.height;
      const context = surface.getContext('2d');
      context.drawImage(image, 0, 0, surface.width, surface.height);
      // Measure at native resolution to preserve subpixel grid lines and translucent surfaces.
      const rgba = context.getImageData(image.width * .12, image.height * .14, image.width * .76, image.height * .72).data;
      let plotted = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const low = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
        if (low < 155 || Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - low > 24) plotted++;
      }
      return plotted;
    }, png.toString('base64'));
    report.push({ type, pixels });
    await app.locator('.plot-undo').click();
    await app.locator('.plot-fields select[name="type"]').waitFor({ state: 'detached' });
    assert.equal((await read('plot_snapshot')).traceCount, 0);
  }
  assert.ok(report.length, 'Unknown Plotly example');
  if (!process.env.PLOTLY_CASE) await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(report.filter(item => item.pixels < 80), [], 'Inspect plots with an empty center');
}
