import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise rejected responses in an isolated page. Chromium emits a network
// diagnostic for a blocked redirect, which must not mask editor errors.
async function verifyTileLimits(browser) {
  const probe = await browser.newPage();
  try {
    const { outputFiles } = await build({
      entryPoints: ['plugins/extensions/plotly/network.ts'], bundle: true, write: false,
      format: 'iife', globalName: 'tileTransport',
    });
    await probe.addScriptTag({ content: outputFiles[0].text });
    const attempts = [];
    await probe.route('https://tiles.invalid/**', async route => {
      const { pathname } = new URL(route.request().url());
      attempts.push(pathname);
      const headers = { 'Access-Control-Allow-Origin': '*' };
      if (pathname === '/redirect')
        return route.fulfill({ status: 302, headers: { ...headers, Location: '/other' } });
      await route.fulfill({ headers, body: 'invalid' });
    });
    const results = await probe.evaluate(async () => {
      const { resourceFetch } = globalThis.tileTransport;
      const fallback = resourceFetch({ getHostCapabilities: () => ({}) });
      const url = 'https://tiles.invalid/redirect';
      const rejected = await fallback.plotly(url).then(() => false, () => true);
      const tile = document.createElement('canvas');
      let bytes;
      const route = resourceFetch({
        getHostCapabilities: () => ({ experimental: { 'ui/browser-get': { version: 1 } } }),
        request: async (_, schema) => schema.parse({ bytes, contentType: 'application/octet-stream' }),
      });
      const load = async (type, size) => {
        tile.width = tile.height = size;
        const blob = await new Promise(resolve => tile.toBlob(resolve, type));
        bytes = new Uint8Array(await blob.arrayBuffer());
        return route.plotly(url).then(response => response.headers.get('content-type'), error => error.message);
      };
      return [rejected, await load('image/png', 1025), await load('image/png', 256),
        await load('image/jpeg', 512), await load('image/webp', 256)];
    });
    assert.deepEqual(attempts, ['/redirect']);
    assert.deepEqual(results, [true, 'Tile exceeds 1,048,576 pixels.', 'image/png', 'image/jpeg', 'image/webp']);
  } finally { await probe.close(); }
}

export async function verifyOnline({ app, page, canvas, openFigure, read, scripts }) {
  if (!process.env.PLOTLY_PACKAGE_DIR) await verifyTileLimits(page.context().browser());
  const origin = 'https://resources.invalid';
  const requests = [];
  const tile = await page.evaluate(() => {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 256;
    const ctx = tile.getContext('2d');
    ctx.fillStyle = '#3b9381';
    ctx.fillRect(0, 0, 256, 256);
    return tile.toDataURL().split(',')[1];
  });
  await page.route(origin + '/**', async route => {
    const { pathname } = new URL(route.request().url());
    const headers = await route.request().allHeaders();
    requests.push({ pathname, headers });
    const result = pathname.endsWith('.png')
      ? { contentType: 'image/png', body: Buffer.from(tile, 'base64') }
      : pathname.endsWith('.js')
        ? { contentType: 'text/javascript', body: 'Plotly.newPlot("chart", [{y:[17,18]}], {title:{text:"Script result"}});' }
        : { contentType: 'text/csv', body: 'time,v\n1,42\n2,21' };
    await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, ...result });
  });
  await openFigure({ title: 'Public tiles', data: [{ type: 'scattermap', lat: [10], lon: [15] }],
    layout: { map: { zoom: 1, layers: [{ type: 'raster', sourcetype: 'raster',
      source: [origin + '/{z}/{x}/{y}.png'], below: 'traces' }] } } });
  const dialog = app.locator('dialog.plot-workbench');
  await app.locator('.plot-online').click();
  assert.equal(requests.length, 0);
  const loaded = page.waitForResponse(r => r.url().startsWith(origin + '/') && r.url().endsWith('.png'));
  await dialog.locator('.plot-tiles').click();
  await loaded;
  await dialog.waitFor({ state: 'hidden' });
  await page.screenshot({ path: 'test-results/ui/plotly/tiles.png' });
  assert.equal((await read('plot_snapshot')).dirty, false);
  await app.locator('.plot-online').click();
  await dialog.locator('.plot-tiles').click();
  await dialog.waitFor({ state: 'hidden' });
  const load = async kind => {
    await app.locator('.plot-online').click();
    await dialog.locator('select').selectOption(kind === 'deny' ? 'csv' : kind);
    await dialog.locator('input[type=url]').fill(origin + '/file.' + kind);
    await dialog.locator('.plot-fetch').click();
  };
  await load('csv');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual((await read('plot_query', { path: ['data', 0, 'y'] })).value, [42, 21]);
  const before = await read('plot_snapshot');
  await load('js');
  const code = dialog.locator('textarea');
  await code.waitFor();
  assert.ok(!scripts.includes('script-worker.js'));
  assert.equal((await read('plot_snapshot')).contentStamp, before.contentStamp);
  await page.screenshot({ path: 'test-results/ui/plotly/script.png' });
  await dialog.locator('.plot-execute').click();
  await canvas.locator('.gtitle').filter({ hasText: 'Script result' }).waitFor();
  assert.deepEqual((await read('plot_query', { path: ['data', 0, 'y'] })).value, [17, 18]);
  await app.locator('.plot-script').click();
  await code.fill('while (true) {}');
  await dialog.locator('.plot-execute').click();
  await dialog.locator('.plot-dismiss').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual((await read('plot_query', { path: ['data', 0, 'y'] })).value, [17, 18]);
  await app.locator('.plot-script').click();
  await code.fill('while (true) {}');
  await dialog.locator('.plot-execute').click();
  await dialog.locator('output').filter({ hasText: /error|failed|timed out/i }).waitFor();
  await code.fill('return { data: [{y: [typeof fetch,typeof window,typeof process,typeof importScripts]}] };');
  await dialog.locator('.plot-execute').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual((await read('plot_query', { path: ['data', 0, 'y'] })).value, Array(4).fill('undefined'));
  // Older hosts use their normal window network. A negotiated browser route
  // must carry both MapLibre tiles and imports, including after a failed GET.
  const direct = requests.length;
  const routed = [];
  const approvals = [];
  await page.exposeFunction('testBrowserGet', (url, authorizeOnly) => {
    if (authorizeOnly) {
      approvals.push(url);
      if (approvals.length === 1) throw new Error('Browser request denied');
      return {};
    }
    assert.equal(new URL(url).origin, origin);
    routed.push(url);
    if (url.endsWith('deny')) throw new Error('Proxy unavailable');
    if (url.endsWith('.png')) return { contentType: 'image/png', bytes: [...Buffer.from(tile, 'base64')] };
    return { contentType: 'text/csv', bytes: [...Buffer.from('x,y\n1,77')] };
  });
  await page.reload();
  await canvas.locator('.main-svg').first().waitFor();
  await app.locator('.plot-online').click();
  assert.equal(await page.evaluate(() => globalThis.appCapabilities.experimental['ui/browser-get'].version), 1);
  assert.match(await dialog.locator('p').innerText(), /dedicated browser proxy/);
  assert.equal(routed.length, 0);
  await dialog.locator('.plot-tiles').click();
  await dialog.locator('output').filter({ hasText: /denied/i }).waitFor();
  assert.deepEqual(approvals, [origin]);
  assert.equal(routed.length, 0);
  await dialog.locator('.plot-tiles').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(approvals, [origin, origin]);
  assert.ok(routed.some(url => url.endsWith('.png')));
  await load('deny');
  await dialog.locator('output').filter({ hasText: /proxy unavailable/i }).waitFor();
  await dialog.locator('.plot-dismiss').click();
  await load('csv');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual((await read('plot_query', { path: ['data', 0, 'y'] })).value, [77]);
  assert.equal(routed.filter(url => url.endsWith('deny')).length, 1);
  assert.equal(requests.length, direct);
  for (const { headers } of requests) {
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.referer, undefined);
    assert.equal(headers.origin, 'null');
  }
}
