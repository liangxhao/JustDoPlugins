import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';

test('Plotly immutable figures retain native JSON, isolation and exact UTF-8 sizes across patches', async () => {
  const { outputFiles } = await build({
    entryPoints: ['plugins/extensions/plotly/figure.ts'], platform: 'node', bundle: true, format: 'esm', write: false,
  });
  const { validateFigure, applyPlotPatch, figureBytes, figureHasMath, isValidatedFigure, cloneFigureValue } =
    await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  const input = {
    data: [{ type: 'scatter', x: [1, 2], y: [3, 4] }],
    layout: { title: { text: '实验 📐' } },
    config: { scrollZoom: true, displayModeBar: 'hover' },
    frames: [{ name: 'A', traces: [0], data: [{ x: [2, 4] }] }],
  };
  const original = validateFigure(input);
  assert.ok(Object.isFrozen(original.config));
  assert.throws(() => validateFigure({ ...input, config: { topojsonURL: 'https://example.invalid' } }));
  assert.ok(isValidatedFigure(original));
  assert.equal(isValidatedFigure(Object.freeze(input)), false);
  const edited = applyPlotPatch(original, { operations: [
    { op: 'set', path: ['layout', 'title', 'text'], value: '$y = 2x$' },
    { op: 'set', path: ['layout', 'width'], value: 720 },
  ] });
  assert.equal(edited.data[0], original.data[0]);
  assert.equal(edited.frames, original.frames);
  assert.equal(figureHasMath(original), false);
  assert.equal(figureHasMath(edited), true);
  for (const value of [original, edited]) assert.equal(figureBytes(value), Buffer.byteLength(JSON.stringify(value)));
  assert.throws(() => { edited.data[0].x[0] = 99; }, TypeError);
  input.data[0].x[0] = 55;
  const mutable = cloneFigureValue(edited);
  mutable.data[0].x[0] = 42;
  assert.equal(edited.data[0].x[0], 1);
  assert.throws(() => applyPlotPatch(edited, { operations: [{ op: 'remove', path: ['data', 0] }] }), /Frame/);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWJiYGD4DwAAAP//cGajQwAAAAZJREFUAwABDgEC81VxbAAAAABJRU5ErkJggg==';
  const source = 'data:image/png;base64,' + png;
  validateFigure({ data: [{ type: 'image', source }], layout: { images: [{ source }] } });
  const oversized = Buffer.from(png, 'base64');
  oversized.writeUInt32BE(65536, 16);
  for (const invalid of [source.replace('png', 'jpeg'), 'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/png;base64,' + oversized.toString('base64')]) {
    assert.throws(() => validateFigure({ data: [{ type: 'image', source: invalid }] }), /embedded/);
  }
  assert.throws(() => validateFigure({ data: [{ type: 'scatter', name: source }] }), /External/);
  for (const type of ['scattermap', 'densitymap', 'choroplethmap']) {
    const trace = { type, subplot: 'map2' };
    validateFigure({ data: [trace], layout: { map2: { style: 'white-bg', zoom: 3 } } });
    for (const map2 of [{ style: 'streets' }, { style: { sources: {} } }])
      assert.throws(() => validateFigure({ data: [trace], layout: { map2 } }), /white-bg/);
    validateFigure({ data: [trace], layout: { map2: { style: 'open-street-map' } } });
    const layer = source => validateFigure({ data: [trace], layout: { map2: {
      layers: [{ type: 'raster', sourcetype: 'raster', source: [source] }],
    } } });
    layer('https://tiles.example.org/{z}/{x}/{y}.png');
    for (const host of ['localhost', '127.0.0.1', 'user@example.org', 'host.local', 'example.org:121'])
      assert.throws(() => layer('https://' + host + '/{z}/{x}/{y}.png'));
    assert.throws(() => validateFigure({ data: [{ ...trace, subplot: 'mapbox' }] }), /subplot/);
    assert.throws(() => validateFigure({ data: [trace], frames: [{ data: [{ mode: 'text' }] }] }), /frames/);
  }
  for (const field of [{ mode: 'markers+text' }, { marker: { symbol: 'star' } }, { cluster: { enabled: true } }])
    assert.throws(() => validateFigure({ data: [{ type: 'scattermap', ...field }] }), /circle/);
});

test('Plotly paginates saved traces and atomically applies versioned patches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'plotly-service-'));
  const clients = [];
  const connect = async () => {
    const client = new Client({ name: 'plotly-service-test', version: '1' });
    clients.push(client);
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(root, 'app', 'server.cjs')],
      cwd: root,
      env: { PLUGIN_DATA: join(root, 'data') },
      stderr: 'pipe',
    }));
    return (name, args) => client.callTool({ name, arguments: args });
  };
  const success = async request => {
    const result = await request;
    assert.ok(!result.isError, result.content[0]?.text);
    return result.structuredContent;
  };
  try {
    await cp('plugins/extensions/plotly/dist', join(root, 'app'), { recursive: true });
    const script = join(root, 'app', 'mathjax.js');
    const originalScript = await readFile(script);
    await writeFile(script, 'tampered');
    const call = await connect();
    const { tools } = await clients[0].listTools();
    const resource = await clients[0].readResource({ uri: 'ui://plotly/app.html' });
    const editor = resource.contents[0].text.match(/src="([^"]+\/editor)"/)[1];
    const status = async () => (await fetch(editor + '/mathjax.js', { method: 'HEAD' })).status;
    assert.equal(await status(), 500);
    await writeFile(script, originalScript);
    assert.equal(await status(), 200);
    const creation = tools.find(tool => tool.name === 'create_plot');
    const scopes = await success(call('list_plot_types', {}));
    assert.equal(scopes.types.length, 48);
    const reference = args => success(call('describe_plot_attributes', args));
    assert.ok((await reference({ scope: 'scatter', path: ['error_y', 'type'] })).values.includes('data'));
    assert.equal((await reference({ scope: 'layout', path: ['annotations', 'text'] })).valType, 'string');
    assert.ok((await reference({ scope: 'layout', path: ['polar', 'barmode'] })).values.includes('overlay'));
    assert.ok((await reference({ scope: 'scatter', path: ['mode'] })).flags.includes('markers'));
    assert.equal((await reference({ scope: 'layout', limit: 2 })).keys.length, 2);
    assert.equal((await call('describe_plot_attributes', { scope: 'layout', path: ['__proto__'] })).isError, true);
    assert.equal(creation._meta.ui.resourceUri, 'ui://plotly/app.html');
    assert.equal(creation.annotations.readOnlyHint, false);
    assert.equal(tools.find(tool => tool.name === 'read_plot').annotations.readOnlyHint, true);
    const entry = tools.find(tool => tool.name === 'preview_file')._meta['openai/ui'].entrypoints;
    assert.ok(entry.some(item => item.type === 'file' && item.extensions.includes('.plotly')));
    const values = new Float64Array([-3, 1.25, 2.5, NaN, Infinity, -Infinity]);
    const typed = await success(call('create_plot', {
      title: 'Native JSON',
      data: [{
        type: 'heatmap',
        z: { dtype: 'f8', shape: '2, 3', bdata: Buffer.from(values.buffer).toString('base64') },
      }, {
        type: 'choropleth', locations: ['A'], z: [1],
        geojson: { type: 'FeatureCollection', features: [{
          type: 'Feature', id: 'A', properties: {},
          geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
        }] },
      }],
      layout: { template: {
        data: { scattermap: [{ type: 'scattermap' }], scattergeo: [{ type: 'scattergeo' }] },
        layout: { map: { style: 'light' }, geo: { showland: true } },
      } },
    }));
    assert.deepEqual(typed.data.layout.template, {
      data: { scattergeo: [{ type: 'scattergeo' }] }, layout: { geo: { showland: true } },
    });
    const decoded = await success(call('read_plot', {
      id: typed.id, path: ['data', 0, 'z'], mode: 'decoded', offset: 1, limit: 4,
    }));
    assert.deepEqual(decoded.shape, [2, 3]);
    assert.equal(decoded.dtype, 'f8');
    assert.deepEqual(decoded.value, [1.25, 2.5, 'NaN', 'Infinity']);
    assert.equal(decoded.hasMore, true);
    const y = Array.from({ length: 25000 }, (_, index) => index);
    const created = await success(call('create_plot', {
      title: 'Measurements',
      data: [{ type: 'scattergl', y }],
      layout: { title: { text: '振幅' } },
    }));
    assert.equal(created.revision, 1);
    assert.equal(created.historySnapshot, 1);
    assert.equal(created.data, undefined, 'Large arrays must stay out of the UI receipt');
    const { id } = created;
    const summary = await success(call('read_document', { id }));
    assert.ok(summary.dataBytes > 16 * 1024);
    assert.equal(summary.data, undefined);
    const oversized = await call('read_plot', { id, path: ['data'] });
    assert.equal(oversized.isError, true);
    assert.match(oversized.content[0].text, /64 KiB/);
    const path = ['data', 0, 'y'];
    const page = await success(call('read_plot', { id, path, offset: 24998, limit: 4 }));
    assert.deepEqual(page.value, [24998, 24999]);
    assert.equal(page.total, y.length);
    assert.equal(page.hasMore, false);
    const keys = await success(call('read_plot', { id, path: ['data', 0], mode: 'keys' }));
    assert.ok(keys.value.includes('y'));
    const update = (send, operations) => send('update_plot', {
      id, expectedRevision: 1, patch: { operations },
    });
    const append = { op: 'append', path, value: [25000, 25001] };
    for (const operation of [
      { op: 'set', path: ['layout', '__proto__', 'invalid'], value: true },
      { op: 'set', path: ['data', 0, 'type'], value: 'scattermapbox' },
      { op: 'set', path: ['data', 0, 'geojson'], value: 'some-local-file.geojson' },
      { op: 'set', path: ['data', 0], value: {
        type: 'histogram2d', x: ['2026-01-01', '2026-02-01'], y: [1, 2], xbins: { size: '1' },
      } },
      { op: 'set', path: ['data', 0], value: {
        type: 'histogram2d', x: ['0', '1e3'], y: [1, 2], xbins: { size: 0.001 },
      } },
      { op: 'set', path: ['layout', 'sliders'], value: [{ steps: [
        { method: 'update', args: [{ geojson: ['external.geojson'] }] },
      ] }] },
      { op: 'set', path: ['layout', 'images'], value: [{ source: 'https://example.invalid/remote.png' }] },
      { op: 'set', path: ['data', 0, 'x'], value: { dtype: 'u1', bdata: 'AAAA', shape: '2000000,3' } },
      { op: 'set', path: ['layout', 'grid'], value: { rows: 10000000 } },
      { op: 'set', path: ['layout', 'updatemenus'], value: [{
        buttons: [{ method: 'restyle', args: ['type', ['scattermap']] }],
      }] },
    ]) {
      assert.equal((await update(call, [append, operation])).isError, true);
    }
    const other = await connect();
    const contenders = await Promise.all([update(call, [append]), update(other, [append])]);
    const failure = contenders.find(result => result.isError);
    assert.match(failure.content[0].text, /conflict/i);
    assert.equal(contenders.find(result => !result.isError).structuredContent.revision, 2);
    const reread = await success(other('read_plot', { id, path, offset: 24999 }));
    assert.equal(reread.revision, 2);
    assert.equal((await success(call('read_plot', { id, path, offset: 25000 }))).revision, 2);
    assert.deepEqual(reread.value, [24999, 25000, 25001]);
    assert.deepEqual((await success(other('read_plot', { id, path: ['layout', 'title', 'text'] }))).value, '振幅');
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await rm(root, { recursive: true, force: true });
  }
});
