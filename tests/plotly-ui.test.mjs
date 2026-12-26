import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';
import { chromium } from 'playwright';

import { verifyVector } from './plotly-vector.mjs';
import { verifyOnline } from './plotly-online.mjs';
import { listenLoopback } from './loopback-host.mjs';
import { assertFreshAppBuild } from '../scripts/apps.mjs';

const figure = {
  data: [{
    type: 'scatter', mode: 'lines+markers', x: [1, 2, 3], y: [2, 5, 4],
    error_y: { type: 'data', array: [0.3, 0.4, 0.5], visible: true },
  }],
  layout: { title: { text: 'Measured' } },
};
const operation = snapshot => ({
  documentId: snapshot.documentId,
  operationId: crypto.randomUUID(),
  baseContentStamp: snapshot.contentStamp,
});

async function verifyScientificFigures({ app, page, canvas, openFigure, read, live, exportFile, capturePlot, scripts }) {
  await openFigure({ title: 'Direct editing', ...figure });
  await app.locator('.plot-edit').click();
  await canvas.locator('.gtitle').click();
  const direct = canvas.locator('[contenteditable="true"]');
  await direct.fill('Edited on the plot');
  await read('prepare_context');
  assert.equal((await read('plot_query', { path: ['layout', 'title', 'text'] })).value, 'Edited on the plot');
  await app.locator('.plot-undo').click();
  await canvas.locator('.gtitle').filter({ hasText: 'Measured' }).waitFor();
  await canvas.locator('.gtitle').click();
  await direct.fill('https://example.invalid/unsupported');
  assert.equal((await live('prepare_context')).isError, true);
  await canvas.locator('.gtitle').filter({ hasText: 'Measured' }).waitFor();
  assert.equal((await read('plot_query', { path: ['layout', 'title', 'text'] })).value, 'Measured');

  await openFigure({
    title: 'Equation', data: figure.data,
    layout: { title: { text: '$E=mc^2$' } },
  });
  await canvas.locator('.gtitle-math-group svg').first().waitFor();
  assert.ok(scripts.includes('mathjax.js'));
  const svg = await exportFile('svg');
  const xml = svg.text ?? Buffer.from(svg.blob, 'base64').toString();
  assert.match(xml, /gtitle-math-group/);
  assert.match(xml, /<path\b/);
  await capturePlot('equation');

  await openFigure({
    title: 'Sampling sites',
    data: [
      { type: 'choropleth', locations: ['FRA', 'BRA', 'CAN'], z: [2, 3, 5] },
      { type: 'scattergeo', mode: 'markers', lon: [2, -47], lat: [49, -15], marker: { size: 11 } },
    ],
    layout: { title: { text: 'Sampling sites' }, geo: { scope: 'world', resolution: 110 } },
  });
  await canvas.locator('path.choroplethlocation').first().waitFor();
  assert.equal(await canvas.locator('path.choroplethlocation[d]').count(), 3);
  assert.equal(await canvas.locator('.scattergeo path.point').count(), 2);
  assert.ok(scripts.includes('world_110m.js'));
  await capturePlot('world');

  await openFigure({
    title: 'Local coordinates',
    data: [{
      type: 'scattermap', lat: [0, 15], lon: [0, 15], mode: 'markers',
      marker: { size: 30, color: '#e71520' },
    }],
    layout: { map: { style: 'white-bg', zoom: 2, center: { lat: 8, lon: 8 } } },
  });
  const map = canvas.locator('canvas.maplibregl-canvas');
  await map.waitFor();
  await capturePlot('maplibre');
  const bitmap = await map.screenshot();
  assert.ok(await page.evaluate(async image => {
    const picture = new Image();
    picture.src = 'data:image/png;base64,' + image;
    await picture.decode();
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(picture, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let red = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] > 200 && data[i + 1] < 50 && data[i + 2] < 60) red++;
    return red > 800;
  }, bitmap.toString('base64')), 'The offline map must render both red markers');
}

async function verifyPlayback({ app, page, canvas, openFigure, live, read, capturePlot }) {
  await openFigure({
    title: 'Time series',
    data: [{ type: 'scatter', mode: 'markers', x: [0, 1], y: [0, 1] }],
    layout: { yaxis: { range: [-1, 4] } },
    frames: [{ name: 'sample', data: [{ y: [3, 2] }] }, { name: 'return', data: [{ y: [1, 0] }] }],
  });
  const play = app.locator('button.plot-play');
  await play.waitFor();
  const original = await read('plot_snapshot');
  const attempts = await page.evaluate(() => globalThis.nativeToolAttempts);
  const stop = play.filter({ hasText: 'Stop' });
  const start = play.filter({ hasText: 'Play' });
  for (const reducedMotion of ['reduce', 'no-preference']) {
    await page.emulateMedia({ reducedMotion });
    await canvas.evaluate(graph => {
      globalThis.frameNames = [];
      graph.on('plotly_animatingframe', event => globalThis.frameNames.push(event.name));
    });
    await start.click();
    await stop.waitFor();
    await page.setViewportSize({ width: reducedMotion === 'reduce' ? 870 : 1280, height: 760 });
    await start.waitFor();
    await capturePlot('animation-' + reducedMotion);
    assert.deepEqual(await canvas.evaluate(() => globalThis.frameNames.splice(0)), ['sample', 'return']);
    assert.equal((await read('plot_snapshot')).contentStamp, original.contentStamp);
    assert.deepEqual(await canvas.evaluate(graph => graph.data[0].y), [0, 1]);
  }
  await start.click();
  await stop.waitFor();
  const rejected = await live('plot_apply', {
    ...operation(original),
    patch: { operations: [{ op: 'set', path: ['data', 0, 'y'], value: [8, 9] }] },
  });
  assert.equal(rejected.isError, true);
  await stop.click();
  await start.waitFor();
  assert.deepEqual((await read('plot_query', { path: ['data', 0, 'y'] })).value, [0, 1]);
  assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), attempts);
  await start.click();
  await stop.waitFor();
  await page.evaluate(() => globalThis.bridge.teardownResource({}));
  assert.equal(await canvas.count(), 0);
}

async function verifyDensePlot({ app, page, canvas, openFigure, live, read }) {
  const y = Array.from({ length: 100000 }, (_, i) => Math.round(1000 * Math.sin(i / 420)));
  const id = await openFigure({
    title: 'Sensor record',
    data: [{ type: 'scattergl', mode: 'markers', y }],
    layout: { title: { text: 'Sensor record' } },
  });
  await canvas.locator('canvas').first().waitFor();
  const before = await read('plot_snapshot');
  assert.equal(before.documentId, id);
  assert.ok(Buffer.byteLength(JSON.stringify(before)) <= 16000);
  const tail = { path: ['data', 0, 'y'], offset: 99997, limit: 10 };
  const last = await read('plot_query', tail);
  assert.deepEqual(last.value, y.slice(-3));
  assert.equal(last.total, y.length);
  assert.equal(last.hasMore, false);

  await canvas.hover();
  await canvas.locator('[data-title="Zoom in"]').click();
  const range = { path: ['layout', 'xaxis', 'range'] };
  const zoom = await read('plot_query', range);
  assert.ok(zoom.value[1] - zoom.value[0] < y.length);
  assert.ok(zoom.editVersion > last.editVersion);
  const patch = { operations: [{ op: 'set', path: ['layout', 'title', 'text'], value: 'Detail' }] };
  assert.equal((await live('plot_apply', { ...operation(before), patch })).isError, true);
  const result = await read('plot_apply', { ...operation(await read('plot_snapshot')), patch });
  await canvas.locator('.gtitle').filter({ hasText: 'Detail' }).waitFor();
  assert.deepEqual((await read('plot_query', range)).value, zoom.value);
  assert.deepEqual((await read('plot_query', tail)).value, y.slice(-3));

  await app.locator('.plot-traces').click();
  const input = app.locator('textarea[name="y"]');
  const firstPage = y.slice(0, 100);
  firstPage[0] = 22;
  await input.fill(JSON.stringify(firstPage));
  await app.getByLabel('y next page', { exact: true }).click();
  assert.deepEqual(JSON.parse(await input.inputValue()), y.slice(100, 200));
  await input.fill('[3]');
  assert.equal((await live('prepare_context')).isError, true, 'Partial edits must retain the page size');
  const secondPage = y.slice(100, 200);
  secondPage[0] = 33;
  await input.fill(JSON.stringify(secondPage));
  await app.getByLabel('y previous page', { exact: true }).click();
  assert.deepEqual(JSON.parse(await input.inputValue()), firstPage);
  await read('prepare_context');
  const head = await read('plot_query', { path: tail.path, limit: 201 });
  assert.deepEqual(head.value, [...firstPage, ...secondPage, y[200]]);
  assert.equal(head.total, y.length);

  await app.locator('[data-action="library"]').click();
  await app.locator('dialog button').last().click();
  await app.locator('[data-document-id="' + id + '"]').click();
  await canvas.locator('.gtitle').filter({ hasText: 'Sensor record' }).waitFor();
  assert.equal((await live('plot_apply', { ...operation(result.snapshot), patch })).isError, true);
  assert.equal((await read('plot_snapshot')).dirty, false);
  await page.evaluate(() => globalThis.bridge.teardownResource({}));
  assert.equal(await app.locator('.plot-canvas, canvas').count(), 0);
  assert.equal((await live('plot_snapshot')).isError, true);
}

test('Plotly renders offline, commits edits and exports native plots in the opaque sandbox', {
  timeout: process.env.PLOTLY_GALLERY === '1' ? 480000 : 120000,
}, async () => {
  const benchmark = process.env.PLOTLY_BENCHMARK === '1';
  const source = process.env.PLOTLY_PACKAGE_DIR ?? 'plugins/extensions/plotly';
  if (!process.env.PLOTLY_PACKAGE_DIR) await assertFreshAppBuild('plotly');
  const host = (await build({
    entryPoints: ['tests/host.ts'], bundle: true, write: false, format: 'esm', platform: 'browser',
  })).outputFiles[0].text;
  const root = await mkdtemp(join(tmpdir(), 'plotly-ui-'));
  const client = new Client({ name: 'plotly-ui-test', version: '1' });
  let browser, server;
  try {
    await cp(join(source, 'dist'), join(root, 'dist'), { recursive: true });
    // The stdio service only listens for the local editor. Record even rejected
    // connection attempts so a fallback cannot silently pass an offline test.
    const guard = join(root, 'offline.cjs');
    await writeFile(guard, `
      const reject = () => {
        require('node:fs').writeFileSync('outbound-attempt', '');
        throw new Error('Unexpected outbound connection');
      };
      require('node:net').Socket.prototype.connect = reject;
      require('node:dgram').Socket.prototype.send = reject;
    `);
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ['--require', guard, join(root, 'dist', 'server.cjs')], cwd: root,
      env: {
        PLUGIN_DATA: join(root, 'data'), npm_config_offline: 'true',
        HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, NODE_DISABLE_COMPILE_CACHE: '1',
      },
      stderr: 'pipe',
    }));
    const call = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0]?.text);
      return result;
    };
    const { contents: [wrapper] } = await client.readResource({ uri: 'ui://plotly/app.html' });
    const { frameDomains, connectDomains } = wrapper._meta.ui.csp;
    assert.deepEqual(connectDomains, []);
    assert.equal(frameDomains.length, 1);
    assert.match(frameDomains[0], /^http:\/\/127\.0\.0\.1:\d+$/);
    const created = await call('create_plot', { title: 'Experiment', ...figure });
    const id = created.structuredContent.id;
    let initial = benchmark ? await call('open_editor') : created;
    let context = { locale: 'en', theme: 'light' };
    let file;
    const errors = [];
    const args = ['--enable-unsafe-swiftshader'];
    if (benchmark) args.push('--enable-precise-memory-info', '--js-flags=--expose-gc');
    browser = await chromium.launch({ channel: 'chrome', headless: true, args });
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text().slice(0, 240));
    });
    server = createServer(async (request, response) => {
      try {
        const rpc = ['/tool', '/opened-file-chunk'].includes(request.url);
        if (request.headers.host !== '127.0.0.1:' + server.address().port ||
            request.method !== (rpc ? 'POST' : 'GET') ||
            (rpc && request.headers.origin !== 'http://' + request.headers.host))
          return response.writeHead(403).end();
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
        const send = (body, type = 'application/json') =>
          response.writeHead(200, { 'Content-Type': type }).end(type === 'application/json' ? JSON.stringify(body) : body);
        switch (request.url) {
          case '/': return send('<style>html,body,iframe{width:100%;height:100%;margin:0;border:0}</style>' +
            '<iframe sandbox="allow-scripts"></iframe><script type="module" src="/host.js"></script>', 'text/html');
          case '/host.js': return send(host, 'text/javascript');
          case '/wrapper': return send(wrapper.text, 'text/html');
          case '/context': return send(context);
          case '/initial': return send(initial);
          case '/tool': return send(await client.callTool(input));
          case '/opened-file-chunk':
            return send(file.subarray(input.offset, input.offset + input.length), 'application/octet-stream');
          default: return response.writeHead(404).end();
        }
      } catch (error) {
        errors.push(error.message);
        response.writeHead(500).end();
      }
    });
    await listenLoopback(server);
    const origin = 'http://127.0.0.1:' + server.address().port;
    const scripts = [];
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === frameDomains[0] && url.pathname.includes('/editor/')) scripts.push(url.pathname.split('/').at(-1));
      if (url.origin === origin || url.origin === frameDomains[0] || ['blob:', 'data:'].includes(url.protocol))
        return route.continue();
      errors.push('Unexpected request to ' + url.origin);
      return route.abort();
    });
    const app = page.frameLocator('iframe').frameLocator('iframe');
    const live = (name, args = {}) => page.evaluate(
      input => globalThis.bridge.callTool(input), { name, arguments: args },
    );
    const read = async (...args) => {
      const result = await live(...args);
      assert.ok(!result.isError, result.content[0]?.text);
      return result.structuredContent;
    };
    const exportFile = async format => {
      await page.evaluate(() => { globalThis.download = null; });
      await app.locator('[data-export-menu]').click();
      await app.locator('[data-export-format]').selectOption(format);
      await app.locator('button[data-action="export"]').click();
      return (await page.waitForFunction(() => globalThis.download?.contents[0].resource)).jsonValue();
    };
    const canvas = app.locator('.plot-canvas');
    const openFigure = async spec => {
      initial = await call('create_plot', spec);
      await page.reload();
      await canvas.locator('.main-svg').first().waitFor();
      return initial.structuredContent.id;
    };
    const capturePlot = async name => {
      const view = await app.locator('.plot-view').elementHandle();
      const frame = await view.ownerFrame();
      await frame.waitForFunction(element => {
        const svg = element.querySelector('.main-svg');
        return svg && element.clientHeight > 500 &&
          Math.abs(svg.getBoundingClientRect().height - element.clientHeight) < 2 &&
          Math.abs(svg.getBoundingClientRect().width - element.clientWidth) < 2;
      }, view);
      await page.screenshot({ path: 'test-results/ui/plotly/' + name + '.png' });
    };
    // Avoid DevTools retaining SDK debug messages with the complete test data.
    if (benchmark) await page.addInitScript(() => { console.debug = () => {}; });
    const firstResponse = page.waitForResponse(response => response.url().startsWith(frameDomains[0] + '/'));
    const start = performance.now();
    await page.goto(origin);
    const policy = (await firstResponse).headers()['content-security-policy'];
    assert.match(policy, /(?:^|;\s*)connect-src blob: https:(?:;|$)/);
    assert.match(policy, /(?:^|;\s*)worker-src blob:(?: data:)?(?:;|$)/);
    assert.doesNotMatch(policy, /'unsafe-eval'/);
    if (benchmark || process.env.PLOTLY_GALLERY === '1') {
      if (benchmark) {
        const { benchmarkPlots } = await import('./plotly-benchmark.mjs');
        await benchmarkPlots({ app, page, canvas, read, call, operation, start });
      } else {
        const { verifyPlotGallery } = await import('./plotly-gallery.mjs');
        await verifyPlotGallery({ app, page, canvas, openFigure, read, call });
      }
      assert.deepEqual(errors, []);
      assert.ok(!(await readdir(root)).includes('outbound-attempt'));
      return;
    }
    await canvas.locator('.errorbar').first().waitFor({ state: 'visible' });
    assert.equal(await canvas.evaluate(() => globalThis.origin), 'null');
    await capturePlot('error-bars');
    assert.ok(scripts.includes('plotly.js'));
    assert.ok(!scripts.includes('mathjax.js') && !scripts.includes('world_110m.js'));
    const before = await read('plot_snapshot');
    await app.locator('.plot-json').click();
    const editor = app.locator('textarea.plot-source');
    await editor.fill('{"data":[');
    assert.equal((await live('prepare_context')).isError, true);
    assert.equal(await editor.inputValue(), '{"data":[');
    assert.equal(await canvas.locator('.errorbar').count(), 3);
    const modified = structuredClone(figure);
    modified.data[0].y[1] = 8;
    await editor.fill(JSON.stringify(modified));
    const prepared = await read('prepare_context');
    assert.equal(prepared.prepared, true);
    assert.notEqual(prepared.contentStamp, before.contentStamp);
    const summary = await page.evaluate(() => globalThis.context.content[0].text);
    assert.equal(JSON.parse(summary).contentStamp, prepared.contentStamp);
    assert.ok(Buffer.byteLength(summary) <= 16000);
    const query = { path: ['data', 0, 'y'], offset: 1, limit: 1 };
    const edited = await read('plot_query', query);
    assert.deepEqual(edited.value, [8]);
    assert.equal((await read('plot_query', { ...query, offset: 2 })).editVersion, edited.editVersion);
    const patch = { operations: [{ op: 'set', path: ['layout', 'title', 'text'], value: 'Adjusted' }] };
    assert.equal((await live('plot_apply', { ...operation(before), patch })).isError, true);
    const change = { ...operation(prepared), patch };
    const applied = await read('plot_apply', change);
    assert.equal(applied.status, 'applied');
    assert.ok((await read('plot_query', query)).editVersion > edited.editVersion);
    await canvas.locator('.gtitle').filter({ hasText: 'Adjusted' }).waitFor();
    assert.equal((await live('plot_apply', { ...change, baseContentStamp: applied.snapshot.contentStamp })).isError, true);
    assert.equal((await call('read_document', { id })).structuredContent.revision, 1);
    await app.locator('.plot-undo').click();
    await canvas.locator('.gtitle').filter({ hasText: 'Measured' }).waitFor();
    await app.locator('.plot-redo').click();
    await canvas.locator('.gtitle').filter({ hasText: 'Adjusted' }).waitFor();
    const saved = await read('plot_save', operation(await read('plot_snapshot')));
    assert.equal(saved.savedDocument.revision, 2);
    const svg = await exportFile('svg');
    assert.equal(svg.mimeType, 'image/svg+xml');
    const xml = svg.text ?? Buffer.from(svg.blob, 'base64').toString();
    assert.match(xml, /<svg\b/);
    assert.match(xml, /<path\b/);
    assert.match(xml, /Adjusted/);
    const json = await exportFile('json');
    assert.equal(JSON.parse(json.text).data[0].y[1], 8);
    for (const [format, signature] of [['jpeg', 'ffd8ff'], ['webp', '52494646']]) {
      const image = await exportFile(format);
      assert.equal(image.mimeType, 'image/' + format);
      assert.ok(Buffer.from(image.blob, 'base64').toString('hex').startsWith(signature));
    }

    initial = await call('open_document', { id });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await canvas.locator('.gtitle').filter({ hasText: 'Adjusted' }).waitFor();
    assert.deepEqual((await read('plot_query', query)).value, [8]);
    await read('plot_apply', {
      ...operation(await read('plot_snapshot')),
      patch: { operations: [{ op: 'set', path: ['data'], value: [
        { type: 'surface', z: [[1, 2, 3], [3, 4, 1], [4, 5, 6]] },
      ] }] },
    });
    await canvas.locator('canvas').first().waitFor();
    await capturePlot('surface');
    const png = await exportFile('png');
    assert.equal(png.mimeType, 'image/png');
    assert.ok(await page.evaluate(async blob => {
      const picture = new Image();
      picture.src = 'data:image/png;base64,' + blob;
      await picture.decode();
      const c = document.createElement('canvas');
      c.width = c.height = 100;
      const ctx = c.getContext('2d');
      ctx.drawImage(picture, 0, 0, 100, 100);
      const pixels = ctx.getImageData(0, 0, 100, 100).data;
      let colored = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (Math.abs(pixels[i] - pixels[i + 2]) > 50) colored++;
      return colored > 100;
    }, png.blob), 'The exported surface must have a visible color field');
    await verifyVector({ app, canvas, read, exportFile, operation });

    context = { locale: 'zh-CN', theme: 'dark', 'ui/view-read-only': true };
    initial = created;
    await page.reload();
    await canvas.locator('.gtitle').filter({ hasText: 'Measured' }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), 0);
    assert.equal(await app.locator('.plot-apply:visible:enabled').count(), 0);

    file = Buffer.from(JSON.stringify(figure));
    context = {
      locale: 'en', theme: 'light',
      'openai/deepLink': { url: '/workspace-file/' + 'a'.repeat(64) },
      openedFile: { name: 'trial.plotly', byteLength: file.length, maxChunkBytes: 1024 * 1024 },
    };
    initial = await call('open_editor');
    await page.reload();
    await canvas.locator('.gtitle').filter({ hasText: 'Measured' }).waitFor();
    const preview = await read('plot_snapshot');
    assert.equal((await live('plot_save', operation(preview))).isError, true);
    const copy = await read('plot_save', { ...operation(preview), mode: 'copy' });
    assert.notEqual(copy.savedDocument.id, id);

    context = { locale: 'en', theme: 'light' };
    scripts.length = 0;
    await page.reload();
    await app.locator('[data-library-action="sample"]').waitFor();
    assert.deepEqual(scripts, [], 'Opening the library must not load the graph engine');
    await page.screenshot({ path: 'test-results/ui/plotly/library.png' });
    await app.locator('[data-library-action="sample"]').click();
    await canvas.locator('.js-fill').first().waitFor({ state: 'attached' });
    assert.equal((await read('plot_query', { path: ['data', 1, 'fill'] })).value, 'tonexty');
    await capturePlot('calibration');
    const pristine = await read('plot_snapshot');
    assert.equal(pristine.dirty, false);
    await app.locator('.plot-traces').click();
    await app.getByLabel('Sample type').selectOption('heatmap');
    await app.locator('.plot-fields select:not([name])').nth(1).selectOption('3');
    assert.equal(await app.locator('input[name="name"]').inputValue(), 'Measurements');
    assert.equal((await read('plot_snapshot')).contentStamp, pristine.contentStamp);
    await app.locator('.plot-layout').click();
    await app.locator('input[name="title"]').fill('Discard this draft');
    await app.locator('.plot-cancel').click();
    assert.equal((await read('plot_snapshot')).dirty, false);
    await app.locator('.plot-layout').click();
    await app.locator('input[name="title"]').fill('Calibration at 20 °C');
    await app.locator('input[name="title.font.size"]').fill('25');
    await page.setViewportSize({ width: 380, height: 680 });
    await page.evaluate(() => globalThis.bridge.setHostContext({
      theme: 'dark', displayMode: 'inline', containerDimensions: { width: 380, height: 680 },
    }));
    await app.locator('html[data-theme="dark"]').waitFor();
    assert.equal(await app.locator('input[name="title"]').inputValue(), 'Calibration at 20 °C');
    await app.locator('.plot-apply').click();
    await canvas.locator('.gtitle').filter({ hasText: 'Calibration at 20 °C' }).waitFor();
    assert.equal((await read('plot_query', { path: ['layout', 'title', 'font', 'size'] })).value, 25);
    assert.equal((await read('plot_snapshot')).dirty, true);
    await page.setViewportSize({ width: 1280, height: 760 });
    await canvas.locator('.legendtoggle').last().click();
    const visible = { path: ['data', 3, 'visible'] };
    await page.waitForFunction(async args => {
      const result = await globalThis.bridge.callTool({ name: 'plot_query', arguments: args });
      return result.structuredContent?.value === 'legendonly';
    }, visible, { polling: 100, timeout: 5000 });
    await page.reload();
    await app.locator('[data-library-action="new"]').click();
    await app.getByLabel('Sample type').selectOption('bar');
    await app.locator('.plot-add').click();
    await canvas.locator('.barlayer .point').first().waitFor();
    assert.equal((await read('plot_query', { path: ['data', 0, 'type'] })).value, 'bar');
    await page.reload();
    const fileChooser = page.waitForEvent('filechooser');
    await app.locator('[data-library-action="import"]').click();
    await (await fileChooser).setFiles({
      name: 'calibration.csv', mimeType: 'text/csv',
      buffer: Buffer.from('t,B,A\n0,2e-3,1\n1,,3\n2,0,4\n'),
    });
    await canvas.locator('.scatterlayer .point').first().waitFor();
    const imported = (await read('plot_query', { path: ['data'] })).value;
    assert.deepEqual(imported.map(trace => trace.name), ['B', 'A']);
    assert.deepEqual(imported[0].y, [0.002, null, 0]);
    await page.reload();
    const tsvChooser = page.waitForEvent('filechooser');
    await app.locator('[data-library-action="import"]').click();
    const rows = Array.from({ length: 10001 }, (_, i) => i + '\t' + (i * 2));
    await (await tsvChooser).setFiles({
      name: 'samples.tsv', mimeType: 'text/tab-separated-values',
      buffer: Buffer.from('time\treading\n' + rows.join('\n')),
    });
    await canvas.locator('.main-svg').first().waitFor();
    const samples = await read('plot_query', { path: ['data', 0, 'y'], offset: 9999, limit: 3 });
    assert.equal(samples.total, rows.length);
    assert.deepEqual(samples.value, [19998, 20000]);
    await verifyScientificFigures({ app, page, canvas, openFigure, live, read, exportFile, capturePlot, scripts });
    await verifyPlayback({ app, page, canvas, openFigure, live, read, capturePlot });
    await verifyDensePlot({ app, page, canvas, openFigure, live, read });
    await verifyOnline({ app, page, canvas, openFigure, read, scripts });
    assert.ok(!(await readdir(root)).includes('outbound-attempt'));
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server?.close();
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});
