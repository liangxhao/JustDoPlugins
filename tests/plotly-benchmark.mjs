import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';

// PLOTLY_BENCHMARK=1 node --test tests/plotly-ui.test.mjs
// Report observations without machine-specific pass/fail timing thresholds.
async function elapsed(work) {
  const start = performance.now();
  await work();
  return Math.round(performance.now() - start);
}

async function measureZoom(graph) {
  const zoom = ['Zoom in', 'Zoom out'].map(title => graph.querySelector('[data-title="' + title + '"]'));
  const durations = [];
  for (let i = 0; i < 8; i++) {
    const event = Promise.withResolvers();
    graph.once('plotly_relayout', event.resolve);
    const start = performance.now();
    zoom[i % 2].click();
    await event.promise;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    durations.push(Math.round(performance.now() - start));
  }
  return durations;
}

export async function benchmarkPlots({ app, page, canvas, read, call, operation, start }) {
  const library = app.locator('[data-library-action="sample"]');
  await library.waitFor();
  const libraryMs = Math.round(performance.now() - start);
  const frame = await (await library.elementHandle()).ownerFrame();
  const memory = () => frame.evaluate(async () => {
    for (let i = 0; i < 2; i++) {
      globalThis.gc();
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return {
      heapMiB: Math.round(performance.memory.usedJSHeapSize / 1048576 * 10) / 10,
      nodes: document.querySelectorAll('*').length,
      canvases: document.querySelectorAll('canvas').length,
    };
  });
  const report = {
    browser: page.context().browser().version(), libraryMs, library: await memory(), plots: [],
  };
  const x = Array.from({ length: 100000 }, (_, i) => i);
  const y = x.map(i => Math.round((Math.sin(i / 420) + Math.sin(i / 35) / 3) * 1e4) / 1e4);
  for (const type of ['scattergl', 'scatter']) {
    const entry = await call('create_plot', {
      title: type, layout: { title: { text: type } },
      data: [{ type, mode: type === 'scatter' ? 'lines' : 'markers', x, y }],
    });
    const open = () => elapsed(async () => {
      await page.evaluate(result => globalThis.bridge.sendToolResult(result), entry);
      await canvas.locator('.gtitle').filter({ hasText: type }).waitFor();
      await frame.waitForFunction(() => {
        const view = document.querySelector('.plot-view');
        const svg = view?.querySelector('.main-svg');
        return svg && view.clientHeight > 500 && Math.abs(svg.getBoundingClientRect().height - view.clientHeight) < 2;
      });
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    });
    const plot = {
      type, points: x.length, openMs: await open(), initial: await memory(),
      queryMs: [], snapshotMs: [], applyMs: [], closes: [], reopenMs: [],
    };
    for (let i = 0; i < 5; i++) {
      const offset = 98765 + i * 10;
      plot.queryMs.push(await elapsed(async () => {
        const data = await read('plot_query', { path: ['data', 0, 'y'], offset, limit: 25 });
        assert.equal(data.total, y.length);
        assert.deepEqual(data.value, y.slice(offset, offset + 25));
      }));
      let snapshot;
      plot.snapshotMs.push(await elapsed(async () => { snapshot = await read('plot_snapshot'); }));
      plot.applyMs.push(await elapsed(async () => {
        const result = await read('plot_apply', {
          ...operation(snapshot),
          patch: { operations: [{ op: 'set', path: ['layout', 'title', 'text'], value: type + ' round ' + i }] },
        });
        assert.equal(result.status, 'applied');
      }));
    }
    plot.zoomMs = await canvas.evaluate(measureZoom);
    plot.postZoom = await memory();
    for (let i = 0; i < 8; i++) {
      if (i) plot.reopenMs.push(await open());
      const ms = await elapsed(async () => {
        await app.locator('button[data-action="library"]').click();
        if (!i) await app.locator('dialog button').last().click();
        await library.waitFor();
      });
      const end = await memory();
      assert.equal(end.canvases, 0);
      plot.closes.push({ ms, ...end });
    }
    report.plots.push(plot);
  }
  await page.evaluate(() => globalThis.bridge.teardownResource({}));
  report.teardown = await memory();
  assert.equal(report.teardown.canvases, 0);
  await mkdir('test-results/ui/plotly', { recursive: true });
  await writeFile('test-results/ui/plotly/benchmark.json', JSON.stringify(report, null, 2));
}
