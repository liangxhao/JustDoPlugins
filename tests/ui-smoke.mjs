import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, truncate, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import ExcelJS from 'exceljs';
import { spreadsheetFixture } from './xlsx-fixture.mjs';
import { verifyLiveApp } from './live-app-checks.mjs';
import { listenLoopback } from './loopback-host.mjs';

async function setSharedHeader(page, editor, left) {
  await page.evaluate(left => {
    globalThis.bridge.setHostContext({ 'ui/shared-header': { height: 44, left, right: 96 } });
  }, left);
  await editor.locator(`html[data-shared-header][style*="--app-header-left: ${left}px"]`).waitFor();
}

async function visibleToolbarButtonCenter(button) {
  const layout = await button.evaluate(element => {
    const toolbar = element.closest('[data-app-toolbar]');
    const toolbarBounds = toolbar.getBoundingClientRect();
    const style = getComputedStyle(toolbar);
    const availableLeft = toolbarBounds.left + parseFloat(style.paddingLeft);
    const availableRight = toolbarBounds.right - parseFloat(style.paddingRight);
    const bounds = element.getBoundingClientRect();
    const y = bounds.top + bounds.height / 2;
    return {
      label: element.getAttribute('aria-label'),
      availableLeft,
      availableRight,
      left: bounds.left,
      right: bounds.right,
      reachable: !element.disabled && [bounds.left + 1, bounds.right - 1].every(x =>
        element.contains(document.elementFromPoint(x, y)),
      ),
    };
  });
  assert.ok(
    layout.left >= layout.availableLeft && layout.right <= layout.availableRight && layout.reachable,
    `Toolbar action must be fully visible and clickable before any scrolling: ${JSON.stringify(layout)}`,
  );
  const bounds = await button.boundingBox();
  assert.ok(bounds);
  return [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2];
}

const host = await build({
  entryPoints: ['tests/host.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const reports = resolve('test-results/ui');
await mkdir(join(reports, 'screenshots'), { recursive: true });
try {
  const modes = [
    'univer', 'perspective', 'univer-file', 'univer-write', 'perspective-file',
    'perspective-graph-file', 'perspective-json-file', 'univer-history',
    'univer-history-saved', 'perspective-history-saved',
  ];
  if (process.argv[2] && !modes.includes(process.argv[2])) throw new Error('Unknown UI test mode');
  for (const mode of process.argv[2] ? [process.argv[2]] : modes) {
    const graphFile = mode === 'perspective-graph-file';
    const rawJsonFile = mode === 'perspective-json-file';
    const analysisFile = mode === 'perspective-file' || graphFile || rawJsonFile;
    const name = mode.startsWith('univer-') ? 'univer' : mode.startsWith('perspective-') ? 'perspective' : mode;
    const historyMode = mode.includes('-history');
    const savedHistory = mode.endsWith('-history-saved');
    const changedHistory = savedHistory && name === 'perspective';
    const fileMode = mode === 'univer-file' || mode === 'univer-write';
    const chunkedFile = fileMode || (analysisFile && !rawJsonFile);
    const writable = mode === 'univer-write';
    const fixture = fileMode
      ? await spreadsheetFixture(false, true)
      : graphFile
        ? Buffer.from(JSON.stringify({
            nodes: [{ id: 'a', label: 'Graph Alpha' }, { id: 'b', label: 'Graph Beta' }],
            edges: [{ source: 'a', target: 'b', relation: 'Graph Link' }],
            stats: { edgeCount: 1 },
          }, null, 2) + '\n')
        : rawJsonFile
          ? Buffer.from(`{\n  "rows": [{ "id": 1 }],\n  "nested": { "id": 9007199254740993, "literal": "<img src='https://example.invalid/preview.png'>" }\n}\n`)
          : analysisFile
            ? Buffer.from('编号\t金额\n001\t120\n002\t240')
            : undefined;
    const openedFileName = fileMode ? '预算.xlsx' : graphFile ? 'graph.json' : rawJsonFile ? 'preview.json' : '分析.tsv';
    const maxChunkBytes = fileMode ? 64 * 1024 : 5;
    const chunkReads = [];
    const resourceReads = [];
    const historyReads = [];
    let sourceBytes = fixture;
    let missingFileContent = false;
    let writeUnknown = false;
    const sourceWrites = [];
    const etag = () => createHash('sha256').update(sourceBytes).digest('hex');
    const fileToken = 'b'.repeat(64);
    const fileUri = rawJsonFile ? 'openclaw-file://analysis-fixture' : `app-file://${fileToken}`;
    const dir = await mkdtemp(join(tmpdir(), 'mcp-app-ui-'));
    const client = new Client({ name: 'offline-ui-test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('plugins', 'extensions', name, 'dist/server.cjs')],
        env: { PLUGIN_DATA: dir },
        stderr: 'pipe',
      }),
    );
    if (fileMode) {
      assert.ok(fixture.length > 256 * 1024);
      const staged = await client.callTool({
        name: 'stage_workspace_file',
        arguments: {
          token: fileToken,
          name: openedFileName,
        },
      });
      assert.ok(!staged.isError, JSON.stringify(staged));
    }
    const initial = await client.callTool(
      rawJsonFile
        ? { name: 'preview_file', arguments: { file: { name: openedFileName, resourceUri: fileUri } } }
        : chunkedFile
          ? { name: 'open_editor', arguments: {} }
          : name === 'univer'
            ? {
                name: 'create_spreadsheet',
                arguments: {
                  title: '项目预算',
                  columns: ['部门', '项目', '预算', '实际'],
                  rows: [
                    ['研发', '平台升级', 80000, 75000],
                    ['市场', '客户活动', 45000, 42000],
                    ['研发', '测试设备', 20000, 18500],
                    ['运营', '培训', 12000, 9800],
                    ...(savedHistory ? Array.from({ length: 96 }, (_, i) =>
                      ['测试', `历史卡片 ${i} ${'表格数据'.repeat(30)}`, 100 + i, 90 + i]) : []),
                  ],
                },
              }
            : {
                name: 'analyze_data',
                arguments: {
                  title: '部门预算分析',
                  rows: [
                    { 部门: '研发', 项目: '平台升级', 预算: 80000, 实际: 75000 },
                    { 部门: '市场', 项目: '客户活动', 预算: 45000, 实际: 42000 },
                    { 部门: '研发', 项目: '测试设备', 预算: 20000, 实际: 18500 },
                    { 部门: '运营', 项目: '培训', 预算: 12000, 实际: 9800 },
                    ...(savedHistory ? Array.from({ length: 96 }, (_, i) =>
                      ({ 部门: '测试', 项目: `历史卡片 ${i} ${'分析数据'.repeat(30)}`, 预算: 100 + i, 实际: 90 + i })) : []),
                  ],
                },
              },
    );
    let historyDocument, historyBytes;
    if (savedHistory) {
      assert.ok(!initial.isError && initial.structuredContent?.id);
      assert.equal(initial.structuredContent.data, undefined, 'Large creation results carry only a saved reference');
      const saved = await client.callTool({ name: 'read_document', arguments: { id: initial.structuredContent.id } });
      let { data, ...document } = saved.structuredContent;
      assert.ok(data);
      if (changedHistory) {
        data.rows[0].项目 = '仅在当前保存版本中出现';
        const update = await client.callTool({
          name: 'save_document',
          arguments: { id: document.id, expectedRevision: document.revision, title: '部门预算分析已更新', data },
        });
        assert.equal(update.structuredContent.revision, document.revision + 1);
        ({ data, ...document } = update.structuredContent);
      }
      historyBytes = Buffer.from(JSON.stringify(data));
      historyDocument = { ...document, dataBytes: historyBytes.length };
      assert.ok(historyBytes.length > 6 * 1024);
    } else if (historyMode) {
      assert.ok(initial.structuredContent.data, 'The create result must contain the historical workbook');
      const { id, revision, title, data } = structuredClone(initial.structuredContent);
      data.workbook.sheets.sheet1.cellData[1][2].v = 81000;
      const update = await client.callTool({
        name: 'save_document',
        arguments: { id, expectedRevision: revision, title, data },
      });
      assert.equal(update.structuredContent.revision, revision + 1);
    }
    const resource = await client.readResource({
      uri: `ui://${name}/app.html`,
    });
    const wrapper = resource.contents[0].text;
    const errors = [],
      requests = [];
    function assertChunkedRead(from = 0) {
      const chunks = chunkReads.slice(from);
      assert.ok(chunks.length > 1, 'The opened file must use more than one AppBridge chunk');
      let offset = 0;
      for (const chunk of chunks) {
        assert.equal(chunk.offset, offset);
        assert.ok(chunk.length <= maxChunkBytes);
        offset += chunk.length;
      }
      assert.equal(offset, fixture.byteLength);
      if (fileMode) assert.ok(resourceReads.every(read => read === fileUri), 'Univer may only look up write metadata');
      else assert.deepEqual(resourceReads, [], 'Perspective must not request the file as a resource');
    }
    const server = createServer(async (req, res) => {
      if (req.url === '/wrapper') {
        res.setHeader('Content-Type', 'text/html');
        res.end(wrapper);
      } else if (req.url === '/host.js') {
        res.setHeader('Content-Type', 'application/javascript');
        res.end(host.outputFiles[0].text);
      } else if (req.url === '/context') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify(
            historyMode ? { 'ui/view-read-only': true, historyDocuments: savedHistory }
              : chunkedFile ? {
                'openai/deepLink': { url: `/workspace-file/${fileToken}` },
                openedFile: { name: openedFileName, byteLength: fixture.byteLength, maxChunkBytes },
              } : {},
          ),
        );
      } else if (req.url === '/initial') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(initial));
      } else if (req.url === '/history-document' && req.method === 'POST' && savedHistory) {
        const buffers = [];
        for await (const data of req) buffers.push(data);
        const params = JSON.parse(Buffer.concat(buffers).toString());
        historyReads.push(params);
        res.setHeader('Content-Type', 'application/json');
        if (params.offset === undefined) {
          res.end(JSON.stringify({ status: 'available', document: historyDocument }));
        } else {
          assert.equal(params.revision, historyDocument.revision);
          const { offset } = params;
          const blob = historyBytes.subarray(offset, offset + 3 * 1024 * 1024).toString('base64');
          res.end(JSON.stringify({ offset, blob }));
        }
      } else if (req.url === '/opened-file-chunk' && req.method === 'POST') {
        const buffers = [];
        for await (const data of req) buffers.push(data);
        const { offset, length } = JSON.parse(Buffer.concat(buffers).toString());
        if (!chunkedFile || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
            offset < 0 || length <= 0 || length > maxChunkBytes || offset + length > sourceBytes.byteLength) {
          res.writeHead(400).end();
          return;
        }
        chunkReads.push({ offset, length });
        res.setHeader('Content-Type', 'application/octet-stream');
        res.end(sourceBytes.subarray(offset, offset + length));
      } else if (req.url === '/resource') {
        const buffers = [];
        for await (const data of req) buffers.push(data);
        const params = JSON.parse(Buffer.concat(buffers).toString());
        resourceReads.push(params.uri);
        if ((!fileMode && !rawJsonFile) || params.uri !== fileUri) {
          res.writeHead(404).end();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify(
            missingFileContent ? { contents: [] }
            : rawJsonFile
              ? {
                  contents: [
                    {
                      uri: fileUri,
                      text: sourceBytes.toString('utf8'),
                      mimeType: 'application/json',
                      _meta: { 'openai/resource': { writable: true, etag: etag() } },
                    },
                  ],
                }
              : {
                  contents: [{
                    uri: fileUri,
                    blob: '',
                    mimeType: 'application/octet-stream',
                    _meta: { 'openai/resource': { writable } },
                  }],
                },
          ),
        );
      } else if (req.url === '/write') {
        const buffers = [];
        for await (const data of req) buffers.push(data);
        const params = JSON.parse(Buffer.concat(buffers).toString());
        sourceWrites.push(params);
        if (!writable || params.uri !== fileUri || writeUnknown) {
          res.writeHead(503).end();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        if (params.ifMatch !== etag()) res.end(JSON.stringify({ outcome: 'conflict' }));
        else if (sourceWrites.length === 1) res.end(JSON.stringify({ outcome: 'not-written' }));
        else {
          sourceBytes = Buffer.from(params.blob, 'base64');
          res.end(JSON.stringify({ outcome: 'saved', etag: etag() }));
        }
      } else if (req.url === '/tool') {
        if (historyMode) return res.writeHead(403).end();
        const buffers = [];
        for await (const data of req) buffers.push(data);
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify(await client.callTool(JSON.parse(Buffer.concat(buffers).toString()))),
        );
      } else {
        res.setHeader('Content-Type', 'text/html');
        res.end(
          '<!doctype html><iframe style="width:100%;height:720px;border:0" sandbox="allow-scripts allow-same-origin"></iframe><script type="module" src="/host.js"></script>',
        );
      }
    });
    await listenLoopback(server);
    const context = await browser.newContext({
      viewport: { width: 1360, height: 790 },
    });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      requests.push(url.href);
      if (
        ['127.0.0.1', 'localhost'].includes(url.hostname) ||
        ['data:', 'blob:'].includes(url.protocol)
      )
        return route.continue();
      errors.push(`External request: ${url.origin}`);
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const wrapperFrame = page.frameLocator('iframe');
      const editor = wrapperFrame.frameLocator('iframe');
      if (historyMode) {
        await editor.locator('#status').filter({ hasText: '只读预览' }).waitFor({ timeout: 90000 });
        await editor.locator('.title:not(:disabled)').waitFor();
        assert.equal(await editor.locator('.title').inputValue(), changedHistory ? '部门预算分析已更新' : '项目预算');
        assert.equal(await editor.locator('.title').getAttribute('readonly'), '');
        assert.ok(await editor.locator('[data-action="save"]').isDisabled());
        const snapshotTool = name === 'univer' ? 'spreadsheet_snapshot' : 'analysis_snapshot';
        assert.ok((await page.evaluate(tool => globalThis.bridge.callTool({ name: tool, arguments: {} }),
          snapshotTool)).isError, 'History must not register an active edit target');
        if (name === 'univer') {
          const nameBox = editor.locator('[data-u-comp="defined-name"] input');
          await nameBox.fill('C2');
          await nameBox.press('Enter');
          await page.keyboard.type('99999', { delay: 40 });
          await page.keyboard.press('Enter');
          await editor.getByRole('button', { name: '导出 XLSX', exact: true }).click();
          await page.waitForFunction(() => globalThis.download);
          const download = await page.evaluate(() => globalThis.download);
          const exported = new ExcelJS.Workbook();
          await exported.xlsx.load(Buffer.from(download.contents[0].resource.blob, 'base64'));
          assert.equal(exported.getWorksheet('项目预算').getCell('C2').value, 80000,
            'The restored result must preserve its data and reject keyboard edits');
        } else {
          await editor.getByText('正在查看当前保存版本。', { exact: true }).waitFor();
          await editor.locator('perspective-viewer regular-table').getByText('仅在当前保存版本中出现', { exact: true }).waitFor();
        }
        assert.deepEqual(historyReads, savedHistory ? [
          { mode: 'latest' },
          { mode: 'latest', revision: historyDocument.revision, offset: 0 },
        ] : []);
        assert.deepEqual(await page.evaluate(() => ({
          tools: globalThis.nativeToolAttempts,
          context: globalThis.modelContextAttempts,
        })), { tools: 0, context: 0 });
        assert.deepEqual(errors, []);
        console.log(`${mode}: historical data rendered read-only with no live tool or context calls`);
        continue;
      }
      if (rawJsonFile) {
        const toolbar = editor.locator('[data-app-toolbar]');
        const preview = editor.locator('[data-file-preview]');
        const action = name => toolbar.locator(`[data-action="${name}"]`);
        const appTool = name => page.evaluate(name => globalThis.bridge.callTool({ name, arguments: {} }), name);
        const documents = async () => (await client.callTool({ name: 'list_documents', arguments: {} }))
          .structuredContent.documents;
        const assertPreview = async (raw, marker, notice) => {
          await preview.getByRole('heading', { name: 'JSON 原文', exact: true }).waitFor({ timeout: 90000 });
          const source = preview.locator('pre').filter({ hasText: marker });
          await source.waitFor();
          assert.equal(await source.textContent(), raw);
          if (notice) await editor.getByText(notice).first().waitFor();
          assert.equal(await toolbar.locator('#status.error').count(), 0);
          for (const name of ['save', 'saveCopy', 'export']) assert.equal(await action(name).isVisible(), false);
          assert.equal(await source.locator('img, script').count(), 0);
          await toolbar.locator('.title:not(:disabled)').waitFor({ state: 'attached' });
        };
        const pickFile = async (name, raw, mimeType = 'application/json') => {
          const choosing = page.waitForEvent('filechooser');
          await action('import').click();
          await (await choosing).setFiles({ name, mimeType, buffer: Buffer.from(raw) });
        };
        const noTarget = { prepared: true, status: 'no-target', snapshot: null };
        await assertPreview(fixture.toString('utf8'), '9007199254740993');
        assert.deepEqual(resourceReads, [fileUri], 'The standard preview_file entry still reads its resource');
        assert.deepEqual(chunkReads, [], 'The standard preview_file entry has no chunk capability');
        assert.equal(await action('sourceView').isVisible(), false);
        assert.equal(await preview.getAttribute('data-preview-appearance'), 'source');
        assert.equal(await preview.locator('.file-preview-icon svg[aria-hidden="true"]').count(), 1);
        assert.equal(await preview.locator('.file-preview-notice').isVisible(), false);
        await page.setViewportSize({ width: 420, height: 790 });
        await page.evaluate(() => globalThis.bridge.setHostContext({ theme: 'dark', locale: 'en-US' }));
        await preview.getByRole('heading', { name: 'JSON source', exact: true }).waitFor();
        assert.equal(await preview.locator('pre').evaluate(element => element.getBoundingClientRect().right <= innerWidth), true);
        await page.evaluate(() => globalThis.bridge.setHostContext({ theme: 'light', locale: 'zh-CN' }));
        await page.setViewportSize({ width: 1360, height: 790 });
        await preview.locator('pre').focus();
        assert.ok(await preview.locator('pre').evaluate(element => element === document.activeElement));
        assert.equal((await appTool('analysis_snapshot')).isError, true);
        assert.deepEqual((await appTool('prepare_document')).structuredContent, noTarget);
        assert.equal((await documents()).length, 0);

        await page.setViewportSize({ width: 420, height: 790 });
        await setSharedHeader(page, editor, 146);
        missingFileContent = true;
        await action('reload').click();
        const fileAlert = editor.getByRole('alert').filter({ hasText: '宿主没有返回该文件的内容' });
        await fileAlert.waitFor();
        assert.match(await fileAlert.textContent(), /preview\.json/);
        assert.equal(await fileAlert.evaluate(element => element.scrollWidth <= element.clientWidth), true);
        assert.equal(await preview.locator('pre').textContent(), fixture.toString('utf8'));
        await page.evaluate(() => globalThis.bridge.setHostContext({ locale: 'en-US' }));
        await fileAlert.getByText('Could not open the file', { exact: true }).waitFor();
        missingFileContent = false;
        await page.evaluate(() => globalThis.bridge.setHostContext({ 'ui/shared-header': null, locale: 'zh-CN' }));
        await editor.locator('html:not([data-shared-header])').waitFor();
        await page.setViewportSize({ width: 1360, height: 790 });
        const malformed = '{"message":"Workspace draft",\n';
        sourceBytes = Buffer.from(malformed);
        await action('reload').click();
        await assertPreview(malformed, 'Workspace draft', 'JSON 格式不完整或有语法问题');
        assert.equal(await fileAlert.isVisible(), false);
        assert.equal(await preview.getAttribute('data-preview-appearance'), 'warning');
        assert.equal(await preview.locator('.file-preview-notice svg[aria-hidden="true"]').count(), 1);
        await page.setViewportSize({ width: 360, height: 790 });
        const geometry = await preview.evaluate(element => ({
          headerHeight: element.querySelector('.file-preview-header').getBoundingClientRect().height,
          bodyOffset: element.querySelector('pre').getBoundingClientRect().top - element.getBoundingClientRect().top,
        }));
        assert.ok(geometry.headerHeight <= 30 && geometry.bodyOffset <= 32, JSON.stringify(geometry));
        await page.setViewportSize({ width: 1360, height: 790 });
        assert.deepEqual(sourceWrites, []);

        const oversizedPath = join(dir, 'oversized.csv');
        await writeFile(oversizedPath, 'A');
        await truncate(oversizedPath, 64 * 1024 * 1024 + 1);
        const oversizedChooser = page.waitForEvent('filechooser');
        await action('import').click();
        await (await oversizedChooser).setFiles(oversizedPath);
        const oversizedAlert = editor.getByRole('alert').filter({ hasText: 'oversized.csv' });
        await oversizedAlert.waitFor();
        assert.match(await oversizedAlert.textContent(), /exceeds 64 MiB/);
        assert.equal(await preview.locator('pre').textContent(), malformed);
        assert.equal((await documents()).length, 0);

        const invalidFormat = JSON.stringify({ rows: [{ x: 1 }], config: { columns_config: {
          x: { number_format: { useGrouping: 'false' } },
        } } });
        await pickFile('invalid-format.json', invalidFormat);
        await assertPreview(invalidFormat, 'useGrouping', /UseGrouping/i);
        assert.equal((await documents()).length, 0);

        const grid = editor.locator('perspective-viewer regular-table');
        const longText = 'x'.repeat(24576);
        const records = JSON.stringify([{ id: '001', label: 'Tabular import', notes: '' },
          ...Array.from({ length: 100 }, (_, index) => ({ id: String(index + 2), label: 'Detail', notes: longText }))], null, 2);
        assert.ok(Buffer.byteLength(records) > 2 * 1024 * 1024);
        await pickFile('records.json', records);
        await grid.getByText('Tabular import', { exact: true }).waitFor();
        await toolbar.locator('.title:not(:disabled)').waitFor();
        assert.equal(await preview.isVisible(), false);
        const [saved] = await documents();
        assert.equal(saved.title, 'records');
        const persisted = (await client.callTool({ name: 'read_document', arguments: { id: saved.id } })).structuredContent;
        assert.equal(persisted.data.rows.at(-1).notes, longText);
        assert.equal((await appTool('prepare_context')).structuredContent.prepared, true);
        assert.match(JSON.stringify(await page.evaluate(() => globalThis.context)), /Tabular import/);

        await toolbar.locator('.title').fill('Unsaved title');
        await setSharedHeader(page, editor, 456);
        await toolbar.getByRole('button', { name: '查看原文', exact: true }).click();
        await assertPreview(records, 'Tabular import');
        assert.equal(await action('rename').isVisible(), false);
        await toolbar.getByRole('button', { name: '返回分析', exact: true }).click();
        await grid.getByText('Tabular import', { exact: true }).waitFor();
        assert.equal(await action('rename').isVisible(), true);
        await page.evaluate(() => globalThis.bridge.setHostContext({ 'ui/shared-header': null }));
        await editor.locator('html:not([data-shared-header])').waitFor();
        assert.equal(await toolbar.locator('.title').inputValue(), 'Unsaved title');
        assert.equal(await preview.isVisible(), false);

        const localDraft = '{"notes":["Local draft",';
        await pickFile('draft.json', localDraft);
        await editor.getByRole('button', { name: '取消', exact: true }).click();
        assert.equal(await toolbar.locator('.title').inputValue(), 'Unsaved title');
        assert.equal(await grid.getByText('Tabular import', { exact: true }).isVisible(), true);
        await pickFile('draft.json', localDraft);
        await editor.getByRole('button', { name: '放弃修改', exact: true }).click();
        await assertPreview(localDraft, 'Local draft', 'JSON 格式不完整或有语法问题');
        assert.ok(!(await action('reload').isVisible()) || await action('reload').isDisabled());
        assert.equal((await appTool('analysis_snapshot')).isError, true);
        assert.deepEqual((await appTool('prepare_context')).structuredContent, noTarget);
        assert.deepEqual((await page.evaluate(() => globalThis.context)).content, []);
        assert.equal((await documents()).length, 1);

        await pickFile('empty.json', '[]');
        await assertPreview('[]', '[]');
        await pickFile('blank.json', '');
        await preview.getByText('文件为空。', { exact: true }).waitFor();
        assert.equal(await preview.getAttribute('data-preview-appearance'), 'empty');
        assert.equal(await preview.locator('pre').isVisible(), false);
        const rawPadding = (' '.repeat(511) + '\n').repeat(8 * 1024 * 1024 / 512);
        await pickFile('large.json', '{"large":true}\n' + rawPadding);
        await preview.getByText(/开头 8 MiB/).waitFor();
        const rawPrefix = await preview.locator('pre').evaluate(element => ({
          length: element.textContent.length, start: element.textContent.slice(0, 15),
        }));
        assert.deepEqual(rawPrefix, { length: 8 * 1024 * 1024, start: '{"large":true}\n' });
        assert.equal(await preview.getAttribute('data-preview-appearance'), 'partial');
        await action('library').click();
        await editor.locator('#library .document').getByText('records', { exact: true }).click();
        await grid.getByText('Tabular import', { exact: true }).waitFor();
        assert.equal(await preview.isVisible(), false);
        assert.equal(await action('sourceView').isVisible(), false);
        assert.equal(sourceBytes.toString('utf8'), malformed);
        assert.deepEqual(sourceWrites, []);
        assert.deepEqual(errors, []);
        console.log('perspective: valid and malformed JSON preview, source reload and file chooser passed');
        continue;
      }
      if (graphFile) {
        await editor.locator('[data-app-toolbar] #status').filter({ hasText: '只读预览' }).waitFor({ timeout: 90000 });
        const viewer = editor.locator('perspective-viewer');
        const grid = panel => viewer.locator(`perspective-viewer-datagrid[slot="${panel}"] regular-table`);
        const tab = panel => viewer.locator(`perspective-viewer-tab[slot="tab-${panel}"]`);
        await grid('nodes').getByText('Graph Alpha', { exact: true }).waitFor();
        await grid('nodes').getByText('Graph Beta', { exact: true }).waitFor();
        assertChunkedRead();
        await page.setViewportSize({ width: 420, height: 790 });
        const chartTools = editor.getByRole('toolbar', { name: '图表面板' });
        const addChart = chartTools.getByRole('button', { name: '新增图表', exact: true });
        await addChart.focus();
        assert.equal(await addChart.evaluate(element => {
          const bounds = element.getBoundingClientRect();
          return element === document.activeElement && bounds.right <= innerWidth;
        }), true);
        assert.equal(await addChart.locator('svg[aria-hidden="true"]').count(), 1);
        assert.equal(await chartTools.getByRole('combobox', { name: '面板布局' }).inputValue(), 'tabs');
        await page.setViewportSize({ width: 1360, height: 790 });
        await chartTools.getByRole('combobox', { name: '当前面板' }).selectOption('edges');
        await grid('edges').getByText('Graph Link', { exact: true }).waitFor();
        await viewer.evaluate(element => { globalThis.graphFileViewer = element; });
        const tool = name => page.evaluate(name => globalThis.bridge.callTool({ name, arguments: {} }), name);
        const readsBefore = chunkReads.length;
        const callsBefore = await page.evaluate(() => globalThis.businessCalls);
        const toolbar = editor.locator('[data-app-toolbar]');
        const action = name => toolbar.locator(`[data-action="${name}"]`);
        const readyToggle = toolbar.locator('[data-action="sourceView"]:not(:disabled)');
        await page.setViewportSize({ width: 420, height: 790 });
        await setSharedHeader(page, editor, 146);
        await readyToggle.waitFor();
        const [sourceX, sourceY] = await visibleToolbarButtonCenter(
          toolbar.getByRole('button', { name: '查看原文', exact: true }),
        );
        await page.mouse.click(sourceX, sourceY);
        const pre = editor.locator('[data-file-preview] pre');
        await pre.waitFor();
        assert.equal(await pre.textContent(), fixture.toString('utf8'));
        assert.equal(await viewer.isVisible(), false);
        for (const name of ['save', 'saveCopy', 'export']) assert.equal(await action(name).isVisible(), false);
        await readyToggle.waitFor();
        assert.equal((await tool('analysis_snapshot')).isError, true);
        const noTarget = { prepared: true, status: 'no-target', snapshot: null };
        assert.deepEqual((await tool('prepare_document')).structuredContent, noTarget);
        assert.deepEqual((await tool('prepare_context')).structuredContent, noTarget);
        assert.deepEqual((await page.evaluate(() => globalThis.context)).content, []);
        const [backX, backY] = await visibleToolbarButtonCenter(
          toolbar.getByRole('button', { name: '返回分析', exact: true }),
        );
        await page.mouse.click(backX, backY);
        await grid('edges').getByText('Graph Link', { exact: true }).waitFor();
        assert.equal(await pre.isVisible(), false);
        assert.equal(await viewer.evaluate(element => element === globalThis.graphFileViewer), true);
        assert.equal(chunkReads.length, readsBefore);
        assert.deepEqual(resourceReads, []);
        assert.equal(await page.evaluate(() => globalThis.businessCalls), callsBefore);
        await page.evaluate(() => globalThis.bridge.setHostContext({ 'ui/shared-header': null }));
        await editor.locator('html:not([data-shared-header])').waitFor();
        await page.setViewportSize({ width: 1360, height: 790 });
        await tab('metadata').click();
        await grid('metadata').getByText('{"edgeCount":1}', { exact: true }).waitFor();
        await editor.getByRole('button', { name: '保存副本', exact: true }).click();
        await editor.locator('[data-app-toolbar] #status').filter({ hasText: '已保存' }).waitFor();
        assert.equal(await action('sourceView').isVisible(), false);
        const { documents } = (await client.callTool({ name: 'list_documents', arguments: {} })).structuredContent;
        assert.equal(documents.length, 1);
        const copy = (await client.callTool({ name: 'read_document', arguments: { id: documents[0].id } })).structuredContent;
        assert.equal(copy.data.rows.length, 4);
        assert.deepEqual(copy.data.workspace.layout.tabs, ['nodes', 'edges', 'metadata']);
        assert.deepEqual(sourceWrites, []);
        assert.equal(sourceBytes.equals(fixture), true);
        assert.deepEqual(errors, []);
        console.log('perspective: graph file preview, panel switching and saved copy passed');
        continue;
      }
      if (analysisFile) {
        await editor
          .locator('[data-app-toolbar] #status')
          .filter({ hasText: '只读预览' })
          .waitFor({ timeout: 90000 });
        await editor.locator('.title:not(:disabled)').waitFor();
        assertChunkedRead();
        await page.setViewportSize({ width: 420, height: 790 });
        assert.equal(
          await editor.locator('[data-app-toolbar] #status').isVisible(),
          true,
          'Read-only state must remain visible in narrow layouts',
        );
        // The desktop shared row reserves roughly 40% of card width for the App.
        await setSharedHeader(page, editor, 146);
        assert.equal(
          await editor.getByRole('button', { name: '保存', exact: true }).isVisible(),
          false,
        );
        assert.equal(
          (await client.callTool({ name: 'list_documents', arguments: {} })).structuredContent
            .documents.length,
          0,
        );
        await editor
          .locator('perspective-viewer')
          .evaluate(async element =>
            element.restore({ group_by: ['编号'], columns: ['金额'], settings: false }),
          );
        await page.setViewportSize({ width: 366, height: 790 });
        await page.evaluate(() => globalThis.bridge.setHostContext({ locale: 'en-US' }));
        await setSharedHeader(page, editor, 114);
        const [saveCopyX, saveCopyY] = await visibleToolbarButtonCenter(
          editor.getByRole('button', { name: 'Save copy', exact: true }),
        );
        await page.mouse.click(saveCopyX, saveCopyY);
        await editor.locator('[data-app-toolbar] #status').filter({ hasText: 'Saved' }).waitFor();
        await page.evaluate(() =>
          globalThis.bridge.setHostContext({ 'ui/shared-header': null, locale: 'zh-CN' }),
        );
        await editor.locator('html:not([data-shared-header])').waitFor();
        await page.setViewportSize({ width: 1360, height: 790 });
        await editor.locator('.title:not(:disabled)').waitFor();
        const docs = (await client.callTool({ name: 'list_documents', arguments: {} }))
          .structuredContent.documents;
        assert.equal(docs.length, 1);
        const copy = (
          await client.callTool({ name: 'read_document', arguments: { id: docs[0].id } })
        ).structuredContent;
        assert.deepEqual(copy.data.rows, [
          { 编号: '001', 金额: 120 },
          { 编号: '002', 金额: 240 },
        ]);
        assert.deepEqual(copy.data.config.group_by, ['编号']);
        assert.equal(sourceBytes.equals(fixture), true);
        assert.equal(sourceWrites.length, 0);
        const bounds = await editor.locator('perspective-viewer').boundingBox();
        assert.ok(
          bounds && bounds.height > 300 && bounds.width > 250,
          'Saving a file copy must retain a visible analysis viewer',
        );
        await page.screenshot({ path: join(reports, 'screenshots', 'perspective-file.png') });
        await verifyLiveApp(page, editor, client, name);
        assert.deepEqual(errors, []);
        await writeFile(
          join(reports, 'perspective-file-proof.json'),
          JSON.stringify({ sourceReadOnly: true, savedCopy: true, chunks: chunkReads.length, requests, errors }, null, 2),
        );
        console.log(
          'perspective: TSV file preview, configuration and saved copy passed; source unchanged',
        );
        continue;
      }
      if (writable) {
        await editor
          .locator('[data-app-toolbar] #status')
          .filter({ hasText: '已保存' })
          .waitFor({ timeout: 90000 });
        await editor.locator('.title:not(:disabled)').waitFor();
        assertChunkedRead();
        assert.deepEqual(resourceReads, [fileUri], 'The writable preview fetches only its write permission metadata');
        assert.equal(
          await editor.getByRole('button', { name: '保存副本', exact: true }).isVisible(),
          true,
          'Writable file previews retain the separate save-copy action',
        );
        const nameBox = editor.locator('[data-u-comp="defined-name"] input');
        await nameBox.fill('C3');
        await nameBox.press('Enter');
        await page.keyboard.type('90000', { delay: 40 });
        await editor
          .getByRole('button', { name: '保存', exact: true })
          .evaluate(button => button.click());
        await editor.locator('#status.error').filter({ hasText: '当前编辑已保留，可以再次保存' }).waitFor();
        await editor.locator('.title:not(:disabled)').waitFor();
        assert.equal(sourceWrites.length, 1);
        assert.deepEqual(sourceBytes, fixture);
        const unsaved = await page.evaluate(() => globalThis.bridge.callTool({
          name: 'spreadsheet_snapshot',
          arguments: {},
        }));
        assert.equal(unsaved.structuredContent?.dirty, true);
        await editor.getByRole('button', { name: '保存', exact: true }).click();
        await editor.locator('[data-app-toolbar] #status').filter({ hasText: '已保存' }).waitFor();
        await editor.locator('.title:not(:disabled)').waitFor();
        assert.equal(sourceWrites.length, 2);
        const saved = new ExcelJS.Workbook();
        await saved.xlsx.load(sourceBytes);
        assert.equal(
          saved.getWorksheet('部门预算').getCell('C3').value,
          90000,
          'An active cell edit must reach the source XLSX',
        );
        assert.equal(
          saved.getWorksheet('部门预算').getCell('C5').result,
          135000,
          'Source saves include applied formula results',
        );
        assert.ok(
          saved.getWorksheet('说明').getCell('A2').value.richText,
          'Unchanged rich text remains in the original package',
        );
        sourceBytes = Buffer.concat([sourceBytes, Buffer.from('external edit')]);
        await page.setViewportSize({ width: 420, height: 790 });
        await editor.getByRole('button', { name: '保存', exact: true }).click();
        await editor
          .locator('#status.error')
          .filter({ hasText: '文件已被其他程序修改' })
          .waitFor({ state: 'visible' });
        assert.equal(sourceWrites.length, 3);
        const beforeUnknown = sourceBytes;
        writeUnknown = true;
        await editor.getByRole('button', { name: '保存', exact: true }).click();
        await editor
          .locator('#status.error')
          .filter({ hasText: 'unknown' })
          .waitFor({ state: 'visible' });
        await editor.getByRole('button', { name: '保存', exact: true }).click();
        await editor
          .locator('#status.error')
          .filter({ hasText: '保存结果未确认' })
          .waitFor({ state: 'visible' });
        assert.equal(
          sourceWrites.length,
          4,
          'An uncertain source save must not be automatically retried',
        );
        assert.deepEqual(sourceBytes, beforeUnknown);
        await page.screenshot({
          path: join(reports, 'screenshots', 'univer-source-conflict.png'),
        });
        assert.deepEqual(
          errors.filter(error => !error.includes('503')),
          [],
        );
        await writeFile(
          join(reports, 'univer-source-write-proof.json'),
          JSON.stringify(
            {
              activeCellCommitted: true,
              savedAfterUnapprovedAttempt: true,
              formulaResult: saved.getWorksheet('部门预算').getCell('C5').result,
              unchangedRichText: true,
              sourceConflictVisibleAt420px: true,
              uncertainWriteNotRetried: true,
              writeRequests: sourceWrites.length,
              chunks: chunkReads.length,
              host: 'Isolated AppBridge chunk fixture; filesystem admission is covered separately',
              requests,
              errors,
            },
            null,
            2,
          ),
        );
        console.log(
          'univer: writable XLSX commits the active cell, preserves source parts, shows narrow conflicts and blocks uncertain retries; no public requests',
        );
        continue;
      }
      if (fileMode) {
        await editor
          .locator('[data-app-toolbar] #status')
          .filter({ hasText: '只读预览' })
          .waitFor({ timeout: 90000 });
        await editor.locator('.title:not(:disabled)').waitFor();
        assertChunkedRead();
        assert.equal(await editor.locator('.title').getAttribute('readonly'), '');
        const modelContext = await page.evaluate(() => JSON.stringify(globalThis.context));
        assert.ok(
          !modelContext.includes(fileToken),
          'Snapshot bearer tokens must never reach the model',
        );
        const documents = await client.callTool({
          name: 'list_documents',
          arguments: {},
        });
        assert.equal(documents.structuredContent.documents.length, 0);
        const nameBox = editor.locator('[data-u-comp="defined-name"] input');
        await nameBox.fill('C3');
        await nameBox.press('Enter');
        await page.keyboard.type('99999', { delay: 40 });
        await page.keyboard.press('Enter');
        await editor.getByRole('button', { name: '导出 XLSX', exact: true }).click();
        await page.waitForFunction(() => globalThis.download);
        const download = await page.evaluate(() => globalThis.download);
        const exported = new ExcelJS.Workbook();
        await exported.xlsx.load(Buffer.from(download.contents[0].resource.blob, 'base64'));
        assert.equal(exported.worksheets.length, 2);
        assert.equal(
          exported.getWorksheet('部门预算').getCell('C3').value,
          80000,
          'Read-only previews must reject typing',
        );
        assert.equal(exported.getWorksheet('部门预算').getCell('C5').formula, 'SUM(C3:C4)');
        assert.equal(exported.getWorksheet('部门预算').getCell('C5').result, 125000);
        const initialChunks = chunkReads.length;
        const lastReloadChunk = page.waitForResponse(response => {
          if (new URL(response.url()).pathname !== '/opened-file-chunk' || !response.ok()) return false;
          const { offset, length } = response.request().postDataJSON();
          return offset + length === fixture.byteLength;
        });
        await editor.getByRole('button', { name: '重新读取', exact: true }).click();
        await lastReloadChunk;
        await editor
          .locator('[data-app-toolbar] #status')
          .filter({ hasText: '只读预览' })
          .waitFor();
        await editor.locator('.title:not(:disabled)').waitFor();
        assertChunkedRead(initialChunks);
        await page.screenshot({
          path: join(reports, 'screenshots', 'univer-xlsx-preview.png'),
        });
        assert.equal(await editor.getByRole('button', { name: /编辑副本|Edit a copy/ }).count(), 0);
        assert.equal(await editor.getByRole('button', { name: '保存', exact: true }).count(), 0);
        await editor.locator('.title:not(:disabled)').waitFor();
        await editor.locator('#file').setInputFiles({
          name: '损坏.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          buffer: Buffer.from('not an XLSX archive'),
        });
        const alert = editor.getByRole('alert').filter({ hasText: '损坏.xlsx' });
        await alert.waitFor();
        assert.match(await alert.textContent(), /ZIP directory|invalid XLSX/i);
        assert.equal(await editor.locator('.title').inputValue(), '预算.xlsx');
        await editor.locator('#file').setInputFiles({
          name: '本机导入.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          buffer: fixture,
        });
        await editor.locator('.title').filter().waitFor();
        await page.waitForFunction(() =>
          globalThis.context?.content?.some(item => item.text.includes('本机导入')),
        );
        await editor.locator('.title:not(:disabled)').waitFor();
        assert.equal(await editor.locator('.title').inputValue(), '本机导入');
        assert.equal(await alert.isVisible(), false);
        await mkdir(join(reports, 'fixtures'), { recursive: true });
        await writeFile(join(reports, 'fixtures', '预算.xlsx'), fixture);
        await page.setViewportSize({ width: 560, height: 790 });
        await page.screenshot({
          path: join(reports, 'screenshots', 'univer-xlsx-sidebar.png'),
        });
        const cell = 'x'.repeat(28000);
        const workbook = {
          id: 'large', name: '大工作簿', appVersion: '1.6.3', locale: 'zhCN', styles: {},
          sheetOrder: ['sheet1'], sheets: { sheet1: { id: 'sheet1', name: '数据',
            rowCount: 500, columnCount: 26, cellData: Object.fromEntries(
              Array.from({ length: 400 }, (_, index) => [index + 100, { 0: { v: cell, t: 1 } }]),
            ),
          } },
        };
        const largeWorkbook = Buffer.from(JSON.stringify({ workbook }));
        assert.ok(largeWorkbook.byteLength > 10 * 1024 * 1024);
        await editor.locator('#file').setInputFiles({
          name: '大工作簿.json', mimeType: 'application/json', buffer: largeWorkbook,
        });
        await page.waitForFunction(() => globalThis.context?.content?.some(item => item.text.includes('大工作簿')));
        const library = (await client.callTool({ name: 'list_documents', arguments: {} })).structuredContent;
        const largeDocument = library.documents.find(item => item.title === '大工作簿');
        assert.ok(largeDocument);
        const savedLarge = (await client.callTool({ name: 'read_document', arguments: { id: largeDocument.id } })).structuredContent;
        assert.ok(savedLarge.dataBytes > 10 * 1024 * 1024);
        assert.equal(savedLarge.data, undefined);
        await editor.getByRole('button', { name: '文档', exact: true }).click();
        await editor.locator('#library .document').getByText('大工作簿', { exact: true }).click();
        await editor.locator('#editor:not([hidden]) canvas[id^="univer-sheet-main-canvas"]').waitFor();
        assert.equal(await editor.locator('.title').inputValue(), '大工作簿');
        const reloaded = await page.evaluate(() => globalThis.bridge.callTool({ name: 'spreadsheet_query', arguments: {
          sheetId: 'sheet1', startRow: 499, startColumn: 0, rowCount: 1, columnCount: 1,
        } }));
        assert.equal(reloaded.structuredContent?.cells?.[0]?.[0]?.value, cell);
        assert.deepEqual(errors, []);
        await writeFile(
          join(reports, 'univer-xlsx-proof.json'),
          JSON.stringify(
            {
              readOnly: true,
              sourceBytes: fixture.length,
              chunks: initialChunks,
              reloadChunks: chunkReads.length - initialChunks,
              sourceEditingRequiresNativeHost: true,
              xlsxImported: true,
              xlsxExported: true,
              largeWorkbookImportedAndReopened: largeWorkbook.byteLength,
              requests,
              errors,
            },
            null,
            2,
          ),
        );
        console.log(
          'univer: real XLSX read-only fallback, reload, import/export passed; no public requests',
        );
        continue;
      }
      await editor
        .locator('[data-app-toolbar] #status')
        .filter({ hasText: '已保存' })
        .waitFor({ timeout: 90000 });
      await editor.locator('.title:not(:disabled)').waitFor();
      if (name === 'univer') {
        const canvas = editor.locator('canvas[id^="univer-sheet-main-canvas"]');
        await canvas.click({ position: { x: 260, y: 55 } });
        await canvas.evaluate(
          () =>
            new Promise(resolve =>
              globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)),
            ),
        );
        await page.keyboard.type('90000', { delay: 40 });
        await canvas.evaluate(
          () =>
            new Promise(resolve =>
              globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)),
            ),
        );
        // Click without blurring/Enter: an active cell editor is not a saved snapshot.
        await editor
          .getByRole('button', { name: '保存', exact: true })
          .evaluate(button => button.click());
        await editor.locator('[data-app-toolbar] #status').filter({ hasText: '已保存' }).waitFor();
        await editor.locator('.title:not(:disabled)').waitFor();
        const committed = await client.callTool({
          name: 'read_document',
          arguments: { id: initial.structuredContent.id },
        });
        assert.equal(
          committed.structuredContent.data.workbook.sheets.sheet1.cellData[1][2].v,
          90000,
        );
      } else {
        const viewer = editor.locator('perspective-viewer');
        await viewer.evaluate(async element =>
          element.restore({
            group_by: ['部门'],
            columns: ['预算', '实际'],
            plugin: 'Y Bar',
            settings: false,
          }),
        );
      }
      await editor.locator('.title').fill(`${name} edited`);
      await editor.getByRole('button', { name: '保存', exact: true }).click();
      await editor.locator('[data-app-toolbar] #status').filter({ hasText: '已保存' }).waitFor();
      const persisted = await client.callTool({
        name: 'read_document',
        arguments: { id: initial.structuredContent.id },
      });
      assert.equal(persisted.structuredContent.title, `${name} edited`);
      if (name === 'univer')
        assert.equal(
          persisted.structuredContent.data.workbook.sheets.sheet1.cellData[1][2].v,
          90000,
        );
      else assert.deepEqual(persisted.structuredContent.data.config.group_by, ['部门']);
      await page.evaluate(() => globalThis.bridge.setHostContext({ theme: 'dark' }));
      await editor.locator('html[data-theme="dark"]').waitFor();
      if (name === 'perspective')
        await editor.locator('perspective-viewer').evaluate(element => element.flush());
      assert.equal(
        await editor.locator('[data-app-toolbar] #status').textContent(),
        '已保存',
        'A host theme change is not a document edit',
      );
      await page.evaluate(() => globalThis.bridge.setHostContext({ theme: 'light' }));
      await editor.locator('html[data-theme="light"]').waitFor();
      if (name === 'perspective')
        await editor.locator('perspective-viewer').evaluate(element => element.flush());
      await editor
        .getByRole('button', {
          name: name === 'univer' ? '导出 XLSX' : '导出 CSV',
          exact: true,
        })
        .click();
      await page.waitForFunction(() => globalThis.download);
      await page.screenshot({
        path: join(reports, 'screenshots', `${name}.png`),
      });
      await page.reload();
      await editor
        .locator('[data-app-toolbar] #status')
        .filter({ hasText: '已保存' })
        .waitFor({ timeout: 90000 });
      assert.equal(await editor.locator('.title').inputValue(), `${name} edited`);
      await editor.locator('.title:not(:disabled)').waitFor();
      await editor.locator('.title').fill('Unsaved title');
      await editor.getByRole('button', { name: '文档', exact: true }).click();
      await editor.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await editor.locator('.title').inputValue(), 'Unsaved title');
      await editor.getByRole('button', { name: '文档', exact: true }).click();
      await editor
        .getByRole('dialog')
        .getByRole('button', { name: '放弃修改', exact: true })
        .click();
      await editor.locator('#library .document').first().waitFor();
      await editor.locator('.title:not(:disabled)').waitFor();
      await editor.locator('#file').setInputFiles({
        name: '.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('编号,金额\n001,120\n002,240'),
      });
      await editor.locator('[data-app-toolbar] #status').filter({ hasText: '已保存' }).waitFor();
      await editor.locator('.title:not(:disabled)').waitFor();
      assert.equal(await editor.locator('.title').inputValue(), '未命名');
      await page.setViewportSize({ width: 420, height: 790 });
      await editor.locator('#file').setInputFiles({
        name: '无效.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('编号,金额\n"unterminated,120'),
      });
      const fileOpenError = editor.getByRole('alert').filter({ hasText: '无效.csv' });
      await fileOpenError.waitFor({ state: 'visible' });
      assert.match(await fileOpenError.textContent(), /Unclosed CSV quote/);
      assert.equal(await editor.locator('.title').inputValue(), '未命名');
      const headerFits = await editor
        .locator('body > header')
        .evaluate(element => element.scrollWidth <= element.clientWidth);
      assert.ok(headerFits, 'An error must remain visible without hiding narrow-screen actions');
      await page.screenshot({
        path: join(reports, 'screenshots', `${name}-narrow-error.png`),
      });
      await page.setViewportSize({ width: 936, height: 790 });
      await editor.locator('#editor').evaluate(element => {
        globalThis.originalEditor = element.firstElementChild;
      });
      const calls = await page.evaluate(() => globalThis.businessCalls);
      const toolbar = editor.locator('[data-app-toolbar]');
      const status = toolbar.locator('#status');
      const errorText = await fileOpenError.textContent();
      const saveButton = toolbar.getByRole('button', { name: '保存', exact: true });
      if (name === 'perspective') {
        assert.equal(await saveButton.locator('svg[aria-hidden="true"]').count(), 1);
        assert.equal(await saveButton.getAttribute('title'), '保存');
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        await setSharedHeader(page, editor, 456);
      }
      assert.equal(await editor.locator('.title').isVisible(), false);
      assert.equal(await toolbar.evaluate(el => el.offsetHeight), 44);
      assert.equal(await fileOpenError.isVisible(), true);
      assert.equal(await fileOpenError.textContent(), errorText);
      await visibleToolbarButtonCenter(saveButton);
      await editor
        .locator('[data-app-toolbar]')
        .getByRole('button', { name: '重命名', exact: true })
        .click();
      await editor.getByRole('dialog').getByRole('textbox').fill('取消的重命名');
      await editor.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await editor.locator('.title').inputValue(), '未命名');
      await editor
        .locator('[data-app-toolbar]')
        .getByRole('button', { name: '重命名', exact: true })
        .click();
      await editor.getByRole('dialog').getByRole('textbox').fill('共享标题栏验证');
      await editor.getByRole('dialog').getByRole('button', { name: '确定', exact: true }).click();
      assert.equal(await editor.locator('.title').inputValue(), '共享标题栏验证');
      assert.equal(await status.textContent(), '未保存');
      assert.equal(await page.evaluate(() => globalThis.businessCalls), calls);
      await page.setViewportSize({ width: 420, height: 790 });
      await setSharedHeader(page, editor, 146);
      const [saveX, saveY] = await visibleToolbarButtonCenter(saveButton);
      await page.mouse.click(saveX, saveY);
      await status.filter({ hasText: '已保存' }).waitFor();
      const library = await client.callTool({ name: 'list_documents', arguments: {} });
      assert.ok(library.structuredContent.documents.some(item => item.title === '共享标题栏验证'));
      await page.setViewportSize({ width: 936, height: 790 });
      await setSharedHeader(page, editor, 456);
      await page.screenshot({
        path: join(reports, 'screenshots', `${name}-shared-header.png`),
      });
      await page.evaluate(() => globalThis.bridge.setHostContext({ 'ui/shared-header': null }));
      await editor.locator('html:not([data-shared-header])').waitFor();
      assert.equal(await editor.locator('.title').isVisible(), true);
      assert.equal(await editor.locator('.title').inputValue(), '共享标题栏验证');
      assert.ok(
        await editor
          .locator('#editor')
          .evaluate(el => el.firstElementChild === globalThis.originalEditor),
        'Shared header transitions must preserve the live editor instance',
      );
      await verifyLiveApp(page, editor, client, name);
      assert.deepEqual(errors, []);
      await writeFile(
        join(reports, `${name}-ui-proof.json`),
        JSON.stringify(
          {
            name,
            persistedRevision: persisted.structuredContent.revision,
            requests,
            errors,
          },
          null,
          2,
        ),
      );
      console.log(`${name}: real UI loaded, saved, exported and restored; no public requests`);
    } catch (error) {
      await page.screenshot({
        path: join(reports, 'screenshots', `${name}-failure.png`),
      });
      console.error(name, errors);
      throw error;
    } finally {
      await context.close();
      await new Promise(resolve => server.close(resolve));
      await client.close();
      assert.ok(resolve(dir).startsWith(join(tmpdir(), 'mcp-app-ui-')));
      await rm(dir, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
