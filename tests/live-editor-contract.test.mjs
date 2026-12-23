import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { assertFreshAppBuild, discoverApps } from '../scripts/apps.mjs';
import { verifySnapshotPreparation } from './live-editor-contract-checks.mjs';
import { listenLoopback } from './loopback-host.mjs';

const registeredApps = await discoverApps();
// These two domain fixtures exercise the shared optional profile. Other Apps
// may implement only the required presentation contract.
const apps = ['univer', 'perspective'];
for (const name of apps) assert.ok(registeredApps.includes(name), `Missing live editor fixture: ${name}`);
const host = (await build({ entryPoints: ['tests/host.ts'], bundle: true, write: false,
  format: 'esm', platform: 'browser' })).outputFiles[0].text;
let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(name, mode, requestLimit) {
  await assertFreshAppBuild(name);
  const directory = await mkdtemp(join(tmpdir(), 'live-editor-contract-'));
  const client = new Client({ name: 'Live editor contract fixture', version: '1' });
  let server, context;
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [resolve('plugins', 'extensions', name, 'dist/server.cjs')],
      env: { PLUGIN_DATA: directory }, stderr: 'pipe' }));
    const initial = await client.callTool({ name: 'open_editor', arguments: {} });
    const resource = await client.readResource({ uri: `ui://${name}/app.html` });
    const wrapper = resource.contents[0].text;
    const errors = [], external = [], toolRequests = [];
    server = createServer(async (request, response) => {
      const path = new URL(request.url, 'http://127.0.0.1').pathname;
      try {
        if (path === '/host.js') {
          response.setHeader('Content-Type', 'application/javascript'); response.end(host);
        } else if (path === '/wrapper') {
          response.setHeader('Content-Type', 'text/html'); response.end(wrapper);
        } else if (path === '/context' || path === '/initial') {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify(path === '/context' ? {} : initial));
        } else if (path === '/tool' || path === '/resource') {
          const buffers = [];
          for await (const chunk of request) buffers.push(chunk);
          const body = Buffer.concat(buffers);
          const input = JSON.parse(body.toString('utf8'));
          if (path === '/tool' && requestLimit) {
            toolRequests.push({ name: input.name, bytes: body.length, documentDataType: typeof input.arguments?.data });
            if (body.length > requestLimit) throw new Error('Tool request exceeds the fixture transport budget.');
          }
          const value = path === '/tool' ? await client.callTool(input) : await client.readResource(input);
          response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(value));
        } else if (path === '/') {
          response.setHeader('Content-Type', 'text/html');
          response.end('<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:720px}</style><iframe sandbox="allow-scripts allow-same-origin"></iframe><script type="module" src="/host.js"></script>');
        } else response.writeHead(404).end();
      } catch (error) { response.writeHead(500).end(String(error)); }
    });
    await listenLoopback(server);
    context = await browser.newContext({ viewport: { width: 1360, height: 790 } });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol))
        return route.continue();
      external.push(url.origin); return route.abort();
    });
    const page = await context.newPage();
    if (name === 'perspective') await page.addInitScript(() => {
      globalThis.wasmCompilations = 0;
      for (const name of ['instantiate', 'instantiateStreaming', 'compile', 'compileStreaming']) {
        const original = WebAssembly[name];
        WebAssembly[name] = (...args) => {
          globalThis.wasmCompilations++;
          return original(...args);
        };
      }
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/?liveEditor=${mode}`);
    await page.waitForFunction(() => globalThis.appCapabilities, undefined, { timeout: 45000 });
    const frame = page.frameLocator('iframe').frameLocator('iframe');
    await frame.locator('#library .library-empty').waitFor({ timeout: 45000 });
    return { page, frame, client, errors, external, toolRequests, close: async () => {
      await context.close();
      await new Promise(resolve => server.close(resolve));
      await client.close();
      await rm(directory, { recursive: true, force: true });
    } };
  } catch (error) {
    await context?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await client.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function openDocument(f, name, analysisRows = [{ 项目: 'baseline', 金额: 5 }, { 项目: 'next', 金额: 10 }], sheetRows = [['baseline', 5], ['next', 10]]) {
  const document = await f.client.callTool(name === 'univer'
    ? { name: 'create_spreadsheet', arguments: { title: 'Live contract workbook',
      columns: ['项目', '数量'], rows: sheetRows } }
    : { name: 'analyze_data', arguments: { title: 'Live contract analysis',
      rows: analysisRows } });
  assert.ok(!document.isError, JSON.stringify(document));
  await f.page.evaluate(result => globalThis.bridge.sendToolResult(result), document);
  await f.frame.locator('#editor:not([hidden])').waitFor({ timeout: 45000 });
  await f.frame.locator('.title:not(:disabled)').waitFor();
  return document;
}

for (const name of apps) {
  test(`${name}: the initialized library acknowledges neutral send preparation`, { timeout: 120000 }, async () => {
    const f = await fixture(name, 'legacy');
    try {
      const callPreparation = () => f.page.evaluate(() =>
        globalThis.bridge.callTool({ name: 'prepare_context', arguments: {} }));
      const initial = await callPreparation();
      assert.deepEqual(initial.structuredContent, { prepared: true, status: 'no-target', snapshot: null });
      assert.deepEqual((await f.page.evaluate(() => globalThis.context)).content, []);
      const wasmCompilations = () => f.frame.locator('html').evaluate(() => globalThis.wasmCompilations);
      if (name === 'perspective') assert.equal(await wasmCompilations(), 0);
      await openDocument(f, name, [1, 2, 3, 4, 5].map(value => ({ 'A "quoted"': value * 10, '金额\\总额': value })));
      if (name === 'perspective') {
        assert.ok(await wasmCompilations() > 0);
        await f.frame.locator('[data-analysis-action="create"]').click();
        await f.frame.locator('[data-analysis-chart]').selectOption('Box');
        await f.frame.locator('[data-analysis-action="add"]').click();
        const option = f.frame.locator('[data-analysis-panel] option').nth(1);
        const error = f.frame.locator('#status.error');
        await option.or(error).first().waitFor({ state: 'attached' });
        if (await error.count()) assert.fail(await error.textContent());
        const describe = await f.page.evaluate(() =>
          globalThis.bridge.callTool({ name: 'analysis_snapshot', arguments: {} }));
        assert.ok(!describe.isError, JSON.stringify(describe));
        const config = describe.structuredContent.config;
        assert.equal(config.plugin, 'Box');
        assert.equal(config.columns[0], 'A "quoted"');
        assert.equal(config.group_by.length, 1);
        const result = await f.page.evaluate(() =>
          globalThis.bridge.callTool({ name: 'analysis_query', arguments: {} }));
        assert.ok(!result.isError, JSON.stringify(result));
        const expected = [30, 20, 40, 10, 50];
        assert.ok(result.structuredContent.rows.some(row =>
          config.columns.every((column, index) => row[column] === expected[index])), JSON.stringify(result));
      }
      const prepared = await callPreparation();
      assert.equal(prepared.structuredContent.prepared, true);
      assert.ok(prepared.structuredContent.documentId);
      assert.ok((await f.page.evaluate(() => globalThis.context)).content.length);
      if (name === 'perspective') {
        const close = f.frame.locator('[data-analysis-action="close"]');
        const more = f.frame.locator('[data-analysis-action="more"]');
        const options = f.frame.locator('[data-analysis-panel] option');
        await more.click();
        await close.click();
        await options.nth(1).waitFor({ state: 'detached' });
        await more.click();
        await close.click();
        await options.first().waitFor({ state: 'detached' });
        const empty = await f.page.evaluate(() =>
          globalThis.bridge.callTool({ name: 'analysis_snapshot', arguments: {} }));
        assert.ok(!empty.isError, JSON.stringify(empty));
        assert.equal(empty.structuredContent.activePanelId, null);
        assert.deepEqual(empty.structuredContent.workspace.panels, {});
        await f.frame.locator('[data-action="save"]').click();
        await f.frame.locator('#status').filter({ hasText: /^(已保存|Saved)$/ }).waitFor();
      }
      await f.frame.locator('[data-action="library"]').click();
      await f.frame.locator('#library:not([hidden])').waitFor();
      await f.frame.locator('.title:not(:disabled)').waitFor();
      const returned = await callPreparation();
      assert.deepEqual(returned.structuredContent, { prepared: true, status: 'no-target', snapshot: null });
      assert.deepEqual((await f.page.evaluate(() => globalThis.context)).content, []);
      await f.page.evaluate(() => { globalThis.fixtureGrants.modelContext = false; });
      assert.equal((await callPreparation()).isError, true);
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally { await f.close(); }
  });

  test(`${name}: negotiated local preparation preserves real unsaved content after native grants are revoked`, { timeout: 150000 }, async () => {
    const f = await fixture(name, 'snapshot');
    try {
      const library = await f.page.evaluate(() => globalThis.bridge.callTool({ name: 'prepare_document', arguments: {} }));
      assert.deepEqual(library.structuredContent, { prepared: true, status: 'no-target', snapshot: null });
      await openDocument(f, name);
      await verifySnapshotPreparation(f.page, f.frame, f.client, name);
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally { await f.close(); }
  });

  test(`${name}: missing native text context keeps legacy preparation strict and local preparation available`, { timeout: 120000 }, async () => {
    const f = await fixture(name, 'missing-context');
    try {
      await openDocument(f, name);
      await f.frame.locator('.title').fill('No native context draft');
      const local = await f.page.evaluate(() => globalThis.bridge.callTool({ name: 'prepare_document', arguments: {} }));
      assert.ok(!local.isError, JSON.stringify(local));
      assert.equal(local.structuredContent.snapshot.title, 'No native context draft');
      const legacy = await f.page.evaluate(() => globalThis.bridge.callTool({ name: 'prepare_context', arguments: {} }));
      assert.equal(legacy.isError, true);
      assert.match(legacy.content[0].text, /does not support text context/);
      assert.equal(await f.page.evaluate(() => globalThis.modelContextAttempts), 0);
      assert.equal(await f.frame.locator('.title').inputValue(), 'No native context draft');
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally { await f.close(); }
  });

  test(`${name}: an opened large document stays usable through bounded live validation`, { timeout: 120000 }, async () => {
    const requestLimit = 5 * 1024 * 1024;
    const f = await fixture(name, 'snapshot', requestLimit);
    try {
      const text = '文'.repeat(32000);
      const rows = Array.from({ length: 58 }, (_, index) => [text, index]);
      assert.ok(Buffer.byteLength(JSON.stringify(rows)) > requestLimit);
      await openDocument(f, name, rows.map(([项目, 金额]) => ({ 项目, 金额 })), rows);
      const call = (tool, args = {}) => f.page.evaluate(input => globalThis.bridge.callTool(input), {
        name: tool, arguments: args,
      });
      const prepared = await call('prepare_document');
      assert.equal(prepared.structuredContent?.status, 'ready', JSON.stringify(prepared));
      const { documentId, contentStamp } = prepared.structuredContent.snapshot;
      const sheet = name === 'univer';
      const changed = await call(sheet ? 'spreadsheet_apply' : 'analysis_apply', {
        documentId, baseContentStamp: contentStamp, operationId: crypto.randomUUID(),
        patch: sheet ? { sheetId: 'sheet1', cells: [{ row: 1, column: 1, value: 999 }] }
          : { cells: [{ row: 0, column: '金额', value: 999 }] },
      });
      assert.equal(changed.structuredContent?.status, 'applied', JSON.stringify(changed));
      const query = await call(sheet ? 'spreadsheet_query' : 'analysis_query', sheet
        ? { sheetId: 'sheet1', startRow: 1, startColumn: 1, rowCount: 1, columnCount: 1 }
        : { limit: 1, columnOffset: 1, columnLimit: 1 });
      assert.equal(sheet ? query.structuredContent?.cells[0][0].value : query.structuredContent?.rows[0].金额,
        999, JSON.stringify(query));

      const nativeTool = sheet ? 'preview_spreadsheet_edit' : 'inspect_analysis';
      if (!sheet) {
        const inspected = await call('analysis_inspect', { kind: 'style', section: 'configuration', limit: 1 });
        assert.ok(!inspected.isError, JSON.stringify(inspected));
      }
      const preflights = f.toolRequests.filter(request => request.name === nativeTool);
      assert.equal(preflights.length, sheet ? 1 : 2);
      assert.ok(preflights.every(request => request.documentDataType === 'string'));
      assert.ok(f.toolRequests.filter(request => request.name === 'stage_document_chunk').length >= 2);
      assert.ok(f.toolRequests.every(request => request.bytes <= requestLimit));
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally { await f.close(); }
  });
}
