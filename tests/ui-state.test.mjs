import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

// Exercise the real shared App lifecycle with a small editor. Real Univer and
// Perspective behavior is covered separately by the browser checks.
const bundle = await build({
  define: { __APP_VERSION__: '"0.1.0"' },
  stdin: {
    contents: `import {mountApp} from './shared/ui'; import {z} from 'zod';
globalThis.startFixture = () => mountApp('Univer', async (container, changed) => {
  container.append(document.createElement('fixture-editor-lifetime'));
  const input = document.createElement('input'); input.dataset.editor = '';
  container.append(input); let model = '';
  input.oninput = () => {
    if (!globalThis.draftOnly) { model = input.value; changed(); }
  };
  return {
    async load(doc) {
      if (globalThis.failNextLoad) { globalThis.failNextLoad = false; throw new Error('Fixture load failure'); }
      model = input.value = doc.data.workbook.sheets.sheet1.cellData[0][0].v;
    },
    async commitEdit() {
      globalThis.commitLocks.push(container.inert === true);
      if (model !== input.value) { model = input.value; changed(); }
    },
    async snapshot() {
      if (globalThis.failSnapshots) throw new Error('Fixture snapshot failure');
      globalThis.snapshotCount++;
      if (globalThis.holdSnapshot || (globalThis.queueMode && globalThis.snapshotCount === 2)) {
        globalThis.holdSnapshot = false;
        await new Promise(resolve => globalThis.releaseSnapshot = resolve);
      }
      return {workbook:{id:'book',sheetOrder:['sheet1'],sheets:{sheet1:{
        id:'sheet1',rowCount:2,columnCount:2,cellData:{0:{0:{v:model,t:1}}}
      }}}};
    },
    async describe() {
      const selection = globalThis.selectedCell;
      if (globalThis.holdDescription) {
        globalThis.holdDescription = false;
        await new Promise(resolve => globalThis.releaseDescription = resolve);
      }
      if (globalThis.queueMode && !globalThis.scheduled) {
        globalThis.scheduled = true;
        const next = n => queueMicrotask(() => n ? next(n - 1) : globalThis.startConcurrent());
        next(globalThis.queueDelay);
      }
      return {selection};
    },
    async apply() {},
    async exportFile() { return {text:'',extension:'csv',mimeType:'text/csv'}; },
    async dispose() {}
  };
}, {kind:'univer',spreadsheet:true,accept:'.csv',applySchema:z.object({}),async importFile(){
  return globalThis.filePreviewFixture ? {preview:globalThis.filePreviewFixture} : {data:{}};
}});`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  write: false,
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'fixture-transport',
      setup(builder) {
        builder.onResolve({ filter: /app-presentation$/ }, () => ({
          path: 'fixture',
          namespace: 'transport',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'transport' }, () => ({
          contents:
            'export const createApp=(_info,capabilities)=>{globalThis.declaredCapabilities=capabilities;return globalThis.fixtureApp;}; export const applySharedHeader=()=>{}; export const isReadOnlyAppView=(app)=>app.getHostContext()?.["ui/view-read-only"]===true;',
          loader: 'js',
        }));
      },
    },
  ],
});
const until = async predicate => {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('Fixture did not reach the expected state.');
};
async function fixture({ draftOnly = false, queueMode = false, queueDelay = 3, contextEnabled = false, holdDescription = false, holdContextUpdate = false, hostProfile, contextDenied = false, screen = 'document', readOnly = false, historyReader } = {}) {
  const dom = new JSDOM('<!doctype html>', { url: 'http://127.0.0.1', runScripts: 'outside-only' });
  const w = dom.window;
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  Object.defineProperty(w, 'crypto', { value: crypto });
  Object.assign(w, {
    draftOnly,
    queueMode,
    queueDelay,
    snapshotCount: 0,
    commitLocks: [],
    readSecond: 0,
    disconnectedEditors: 0,
    selectedCell: 'A1',
    holdDescription,
    holdContextUpdate,
    sharedContexts: [],
    hostProfile,
    contextDenied,
    contextAttempts: 0,
  });
  w.customElements.define(
    'fixture-editor-lifetime',
    class extends w.HTMLElement {
      disconnectedCallback() {
        w.disconnectedEditors++;
      }
    },
  );
  const original = {
    id: crypto.randomUUID(),
    kind: 'univer',
    title: 'Original',
    revision: 1,
    updatedAt: '',
    data: {
      workbook: {
        id: 'book',
        sheetOrder: ['sheet1'],
        sheets: {
          sheet1: {
            id: 'sheet1',
            rowCount: 2,
            columnCount: 2,
            cellData: { 0: { 0: { v: 'before', t: 1 } } },
          },
        },
      },
    },
  };
  const second = { ...original, id: crypto.randomUUID(), title: 'Second' };
  const tools = new Map();
  let concurrent;
  w.fixtureApp = {
    registerTool(name, config, handler) {
      tools.set(name, handler);
    },
    getHostCapabilities() {
      return {
        ...(contextEnabled ? { updateModelContext: { text: {} } } : {}),
        experimental: {
          ...(w.hostProfile === undefined ? {} : { 'workspace/live-editor': w.hostProfile }),
          ...(historyReader ? { 'ui/read-history-document': { version: 1 } } : {}),
        },
      };
    },
    getHostContext() {
      return { locale: 'zh-CN', 'ui/view-read-only': readOnly };
    },
    async connect() {},
    async sendSizeChanged() {},
    request: historyReader,
    async updateModelContext(params) {
      w.contextAttempts++;
      if (w.contextDenied) throw new Error('Native context grant denied');
      w.sharedContexts.push(params.content.length ? JSON.parse(params.content[0].text) : null);
      if (w.holdContextUpdate) {
        w.holdContextUpdate = false;
        await new Promise(resolve => { w.releaseContextUpdate = resolve; });
      }
    },
    async downloadFile(params) {
      w.downloadAttempts = (w.downloadAttempts ?? 0) + 1;
      w.lastDownload = params;
      return w.downloadResult;
    },
    async callServerTool({ name, arguments: input }) {
      if (readOnly) throw new Error(`Read-only fixture rejected live tool ${name}`);
      if (name === 'list_documents') {
        if (w.holdLibrary) await new Promise(resolve => { w.releaseLibrary = resolve; });
        if (w.failLibrary)
          return { isError: true, content: [{ type: 'text', text: 'Library read failed' }] };
        const page = w.libraryPages?.find(page => page.offset === (input.offset ?? 0));
        return { structuredContent: page ?? { documents: [] } };
      }
      if (name === 'new_document') {
        w.createdDocuments = (w.createdDocuments ?? 0) + 1;
        const { data, ...reference } = second;
        return { structuredContent: structuredClone(reference) };
      }
      if (name === 'read_document') {
        if (input.id === second.id) {
          w.readSecond++;
          if (w.holdReadSecond) await new Promise(resolve => (w.releaseRead = resolve));
        }
        return { structuredContent: structuredClone(input.id === second.id ? second : original) };
      }
      if (name === 'import_document' || name === 'save_document') {
        w.saving = true;
        await new Promise(resolve => (w.releaseSave = resolve));
        w.persisted = {
          ...original,
          id: input.id ?? crypto.randomUUID(),
          revision: input.id ? 2 : 1,
          title: input.title,
          data: input.data,
        };
        return { structuredContent: structuredClone(w.persisted) };
      }
      throw new Error(name);
    },
  };
  w.startConcurrent = () => {
    concurrent = tools.get('spreadsheet_snapshot')({});
  };
  w.eval(bundle.outputFiles[0].text);
  w.startFixture();
  if (screen === 'document') {
    w.fixtureApp.ontoolresult({ structuredContent: { id: original.id, revision: 1 } });
    await until(
      () => w.document.querySelector('[data-editor]')?.value === 'before' &&
        !w.document.querySelector('.title').disabled,
    );
  } else if (screen === 'library') {
    w.fixtureApp.ontoolresult({ structuredContent: { library: true } });
    await until(() => w.document.querySelector('.title').value === 'Univer');
  }
  return {
    w,
    tools,
    second,
    original,
    concurrent: () => concurrent,
    async close() {
      w.releaseSnapshot?.();
      w.releaseSave?.();
      w.releaseRead?.();
      w.releaseDescription?.();
      w.releaseLibrary?.();
      await w.fixtureApp.onteardown();
      w.close();
    },
  };
}

test('closing while an interactive file preview is being prepared disposes the late result', async () => {
  const f = await fixture();
  const { w } = f;
  const resourceUri = 'openclaw-file://preview-fixture';
  let signal;
  let disposals = 0;
  let finishPreview;
  w.fixtureApp.readServerResource = async () => ({ contents: [{ uri: resourceUri, text: 'preview' }] });
  w.filePreviewFixture = {
    async render(stage, requestSignal) {
      signal = requestSignal;
      stage.dataset.interactiveFixture = '';
      await new Promise(resolve => { finishPreview = resolve; });
      return { localize() {}, dispose() { disposals++; } };
    },
  };
  try {
    w.fixtureApp.ontoolresult({ structuredContent: { file: { name: 'test.csv', resourceUri } } });
    await until(() => Boolean(finishPreview));
    assert.equal(w.document.querySelector('[data-editor]').value, 'before');
    assert.equal(w.document.querySelector('[data-interactive-fixture]'), null);

    await w.fixtureApp.onteardown();
    assert.equal(signal.aborted, true);
    finishPreview();
    await until(() => disposals === 1);
    assert.equal(w.document.querySelector('[data-interactive-fixture]'), null);
  } finally {
    finishPreview?.();
    await f.close();
  }
});

test('history without a saved reference describes the actual source without requesting library data', async () => {
  const f = await fixture({ screen: 'empty', readOnly: true, historyReader: () => assert.fail('No saved document reference') });
  const { w } = f;
  try {
    for (const [result, expected] of [
      [{ structuredContent: { library: true } }, '这是插件入口的历史卡片'],
      [{ structuredContent: { file: { name: 'budget.csv', resourceUri: 'openclaw-file://fixture' } } }, '未保留源文件'],
      [{ content: [{ type: 'text', text: 'An unverified saved document' }] }, '没有可恢复的结果'],
    ]) {
      w.fixtureApp.ontoolresult(result);
      await until(() => w.document.querySelector('.history-result p').textContent.includes(expected));
      assert.equal(w.document.querySelector('.history-result button').hidden, true);
    }
  } finally { await f.close(); }
});

test('closing while reading a historical result cancels the request before any document can open', async () => {
  const requests = [];
  let release;
  let requestSignal;
  const f = await fixture({
    screen: 'empty', readOnly: true,
    historyReader({ method, params }, _schema, { signal }) {
      requests.push(params);
      assert.equal(method, 'ui/read-history-document');
      assert.equal(params.mode, 'latest');
      requestSignal = signal;
      return new Promise(resolve => { release = resolve; });
    },
  });
  const { w } = f;
  try {
    const { data, ...reference } = f.original;
    reference.updatedAt = new Date().toISOString();
    w.fixtureApp.ontoolresult({ structuredContent: { id: reference.id, kind: reference.kind } });
    await until(() => Boolean(release));
    await w.fixtureApp.onteardown();
    assert.equal(requestSignal.aborted, true);
    release({ status: 'available', document: { ...reference, dataBytes: Buffer.byteLength(JSON.stringify(data)) } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 1);
    assert.equal(w.document.querySelector('[data-editor]'), null);
  } finally { await f.close(); }
});

test('a read failure is retryable and a missing saved document has its own message', async () => {
  let reads = 0;
  const f = await fixture({
    screen: 'empty', readOnly: true,
    async historyReader() {
      if (++reads === 1) throw new Error('Could not open the library');
      return { status: 'unavailable' };
    },
  });
  const { w } = f;
  try {
    const { data: _data, ...reference } = f.original;
    reference.updatedAt = new Date().toISOString();
    w.fixtureApp.ontoolresult({ structuredContent: reference });
    const message = w.document.querySelector('.history-result p');
    const retry = w.document.querySelector('.history-result button');
    await until(() => !retry.hidden && !retry.disabled);
    assert.equal(message.textContent, '暂时无法读取保存的结果。');
    retry.click();
    await until(() => message.textContent === '找不到已保存的数据。');
    assert.equal(retry.hidden, true);
    assert.equal(w.document.querySelector('.title').value, reference.title);
    assert.equal(w.document.querySelector('[data-editor]'), null);
  } finally { await f.close(); }
});

test('a concurrent save restarts the historical read and renders the current data without a retry prompt', async () => {
  const requests = [];
  let version;
  const f = await fixture({
    screen: 'empty', readOnly: true,
    async historyReader({ params }) {
      requests.push(params);
      if (params.offset === undefined) {
        const { blob, ...document } = version;
        return { status: 'available', document };
      }
      if (params.revision === 1) {
        version = { ...version, title: 'New saved version', revision: 2 };
        throw new Error('The version changed while reading.');
      }
      return { offset: params.offset, blob: version.blob };
    },
  });
  const { w } = f;
  try {
    const { data, ...reference } = f.original;
    const bytes = Buffer.from(JSON.stringify(data));
    version = { ...reference, updatedAt: new Date().toISOString(), dataBytes: bytes.length, blob: bytes.toString('base64') };
    w.fixtureApp.ontoolresult({ structuredContent: { ...reference, updatedAt: version.updatedAt } });
    await until(() => w.document.querySelector('[data-editor]')?.value === 'before' &&
      w.document.querySelector('.title').value === 'New saved version');
    assert.deepEqual(requests.map(({ mode, offset, revision }) => [mode, offset, revision]), [
      ['latest', undefined, undefined], ['latest', 0, 1], ['latest', undefined, undefined], ['latest', 0, 2],
    ]);
    assert.equal(w.document.querySelector('.history-result p').textContent, '正在查看当前保存版本。');
    assert.equal(w.document.querySelector('.history-result button').hidden, true);
  } finally { await f.close(); }
});

test('the shared UI advertises actual live editor roles and conservative native dependencies', async () => {
  const f = await fixture();
  try {
    const profile = JSON.parse(JSON.stringify(f.w.declaredCapabilities.experimental['workspace/live-editor']));
    assert.deepEqual(profile, {
      version: 1,
      tools: { prepare: 'prepare_document', snapshot: 'spreadsheet_snapshot', apply: 'spreadsheet_apply', save: 'spreadsheet_save' },
      dependencies: { prepare: [], snapshot: [], apply: ['native-tools'], save: ['native-tools'] },
    });
    for (const name of Object.values(profile.tools)) assert.ok(f.tools.has(name));
  } finally { await f.close(); }
});

test('snapshot negotiation suppresses only automatic native context publishing while preparing real input locally', async () => {
  const f = await fixture({
    draftOnly: true, contextEnabled: true, contextDenied: true,
    hostProfile: { version: 1, preparation: 'snapshot' },
  });
  const { w, tools } = f;
  try {
    const input = w.document.querySelector('[data-editor]');
    const original = input.parentElement;
    input.value = 'uncommitted draft';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    const prepared = await tools.get('prepare_document')({});
    assert.equal(prepared.structuredContent.status, 'ready');
    assert.equal(prepared.structuredContent.snapshot.dirty, true);
    assert.equal(w.document.querySelector('[data-editor]').parentElement, original);
    assert.ok(w.commitLocks.every(Boolean));
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(w.contextAttempts, 0, 'Explicit snapshot mode must not publish background native context');
    const legacy = await tools.get('prepare_context')({});
    assert.equal(legacy.isError, true, 'Explicit legacy preparation still waits for a real native acknowledgement');
    assert.equal(w.contextAttempts, 1);
    assert.equal(input.value, 'uncommitted draft');
    assert.equal(w.disconnectedEditors, 0);
  } finally { await f.close(); }
});

test('missing and unsupported snapshot negotiations retain default automatic sharing', async () => {
  for (const hostProfile of [undefined, { version: 2, preparation: 'snapshot' },
    { version: 1, preparation: 'model-context' }, { version: 1, preparation: 'snapshot', unknown: true }]) {
    const f = await fixture({ contextEnabled: true, hostProfile });
    try {
      await until(() => f.w.contextAttempts > 0);
      assert.ok(f.w.sharedContexts.length > 0);
    } finally { await f.close(); }
  }
});

test('a pending background description honors an accepted snapshot mode before dispatch', async () => {
  const f = await fixture({ contextEnabled: true, holdDescription: true });
  try {
    await until(() => f.w.releaseDescription);
    f.w.hostProfile = { version: 1, preparation: 'snapshot' };
    f.w.releaseDescription();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.w.contextAttempts, 0);
  } finally { await f.close(); }
});

test('document readiness distinguishes an initialized library from loading and teardown', async () => {
  const f = await fixture({ screen: 'loading', contextEnabled: true });
  const { w, tools } = f;
  try {
    assert.equal((await tools.get('prepare_document')({})).isError, true);
    assert.equal((await tools.get('prepare_context')({})).isError, true);
    w.failLibrary = true;
    w.fixtureApp.ontoolresult({ structuredContent: { library: true } });
    await until(() => w.document.querySelector('#status').textContent.includes('Library read failed'));
    assert.equal((await tools.get('prepare_context')({})).isError, true);
    w.failLibrary = false;
    w.holdLibrary = true;
    w.fixtureApp.ontoolresult({ structuredContent: { library: true } });
    await until(() => w.releaseLibrary);
    assert.equal((await tools.get('prepare_document')({})).isError, true, 'A pending library read is not no-target readiness');
    assert.equal((await tools.get('prepare_context')({})).isError, true);
    assert.equal(w.contextAttempts, 0);
    w.releaseLibrary();
    await until(() => w.document.querySelector('.title').value === 'Univer');
    for (const name of ['prepare_document', 'prepare_context']) {
      const result = await tools.get(name)({});
      assert.deepEqual(JSON.parse(JSON.stringify(result.structuredContent)), {
        prepared: true, status: 'no-target', snapshot: null,
      });
    }
    assert.equal(w.sharedContexts.at(-1), null);
    await w.fixtureApp.onteardown();
    assert.equal((await tools.get('prepare_document')({})).isError, true);
    assert.equal((await tools.get('prepare_context')({})).isError, true);
  } finally { await f.close(); }
});

test('closing the export dialog preserves the status and only actual failures report an error', async () => {
  const f = await fixture();
  const { w } = f;
  try {
    const button = w.document.querySelector('[data-action="export"]');
    const status = w.document.querySelector('#status');
    const title = w.document.querySelector('.title');
    title.value = 'Unsaved edit';
    title.dispatchEvent(new w.Event('input'));
    const before = status.textContent;
    w.downloadResult = { isError: true, _meta: { canceled: true } };
    button.click();
    await until(() => w.downloadAttempts === 1 && !button.disabled);
    assert.equal(status.textContent, before);
    assert.equal(status.classList.contains('error'), false);
    assert.equal(title.value, 'Unsaved edit');
    w.downloadResult = { isError: true };
    button.click();
    await until(() => w.downloadAttempts === 2 && !button.disabled);
    assert.equal(status.textContent, '导出失败');
    assert.equal(status.classList.contains('error'), true);
    assert.equal(title.value, 'Unsaved edit');
  } finally { await f.close(); }
});

for (const action of ['save', 'saveCopy']) {
  for (const draftOnly of [false, true]) {
    test(`${action} preserves ${draftOnly ? 'uncommitted' : 'committed'} input made while waiting`, async () => {
      const f = await fixture({ draftOnly }),
        { w } = f;
      try {
        w.document.querySelector(`[data-action="${action}"]`).click();
        await until(() => w.saving);
        const input = w.document.querySelector('[data-editor]');
        assert.notEqual(
          input.parentElement.inert,
          true,
          'Canvas stays editable during the save request',
        );
        input.value = 'after';
        input.dispatchEvent(new w.Event('input', { bubbles: true }));
        w.releaseSave();
        await until(() => !w.document.querySelector('.title').disabled);
        assert.equal(w.persisted.data.workbook.sheets.sheet1.cellData[0][0].v, 'before');
        assert.equal(w.document.querySelector('[data-editor]').value, 'after');
        assert.match(w.document.querySelector('#status').textContent, /未保存/);
        assert.ok(
          w.commitLocks.every(Boolean),
          'Capture and finalization must commit with input locked',
        );
      } finally {
        await f.close();
      }
    });
  }
}

test('live reads lock editor input before committing and release it after asynchronous capture', async () => {
  const f = await fixture({ draftOnly: true }),
    { w, tools } = f;
  try {
    const input = w.document.querySelector('[data-editor]');
    input.value = 'draft';
    w.holdSnapshot = true;
    const reading = tools.get('spreadsheet_snapshot')({});
    await until(() => w.releaseSnapshot);
    assert.equal(input.parentElement.inert, true);
    assert.equal(w.commitLocks.at(-1), true);
    w.releaseSnapshot();
    const result = await reading;
    assert.ok(!result.isError);
    assert.notEqual(input.parentElement.inert, true);
    assert.equal(result.structuredContent.dirty, true);
  } finally {
    await f.close();
  }
});

test('incoming documents survive another operation acquiring the editor after idle resolves', async () => {
  // Different promise depths ensure the notification waits on both the first
  // operation and a newly acquired operation, including the old loss window.
  for (let queueDelay = 0; queueDelay < 8; queueDelay++) {
    const f = await fixture({ queueMode: true, queueDelay }),
      { w, tools } = f;
    try {
      const first = tools.get('spreadsheet_snapshot')({});
      w.fixtureApp.ontoolresult({ structuredContent: { id: f.second.id, revision: 1 } });
      await new Promise(resolve => setTimeout(resolve, 20));
      w.releaseSnapshot?.();
      await first;
      await f.concurrent();
      await until(() => w.document.querySelector('.title').value === 'Second');
      assert.equal(w.readSecond, 1);
    } finally {
      await f.close();
    }
  }
});

test('a staged editor stays connected when it replaces the previous document', async () => {
  const f = await fixture(),
    { w } = f;
  try {
    assert.equal(
      w.disconnectedEditors,
      0,
      'Initial presentation must not tear down the new renderer',
    );
    w.fixtureApp.ontoolresult({ structuredContent: { id: f.second.id, revision: 1 } });
    await until(() => w.document.querySelector('.title').value === 'Second');
    assert.equal(w.disconnectedEditors, 1, 'Only the previous editor may disconnect');
  } finally {
    await f.close();
  }
});

test('navigation locks the old editor between leave confirmation and the arriving document', async () => {
  const f = await fixture(),
    { w } = f;
  try {
    const originalInput = w.document.querySelector('[data-editor]');
    w.holdReadSecond = true;
    w.fixtureApp.ontoolresult({ structuredContent: { id: f.second.id, revision: 1 } });
    await until(() => w.releaseRead);
    assert.equal(
      originalInput.parentElement.inert,
      true,
      'No new draft may be lost during navigation',
    );
    w.releaseRead();
    await until(() => w.document.querySelector('.title').value === 'Second');
    assert.notEqual(w.document.querySelector('[data-editor]').parentElement.inert, true);
  } finally {
    await f.close();
  }
});

test('a late background description cannot replace explicitly prepared context after a selection change', async () => {
  const f = await fixture({ contextEnabled: true, holdDescription: true }), { w, tools } = f;
  try {
    await until(() => w.releaseDescription);
    w.selectedCell = 'B2';
    const prepared = await tools.get('prepare_context')({});
    assert.ok(!prepared.isError);
    assert.equal(w.sharedContexts.length, 1);
    assert.equal(w.sharedContexts[0].selection, 'B2');
    assert.equal(w.sharedContexts[0].contentStamp, prepared.structuredContent.contentStamp);
    w.releaseDescription();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(w.sharedContexts.length, 1, 'The old A1 summary must not overwrite a confirmed B2 preparation');
  } finally { await f.close(); }
});

test('a queued automatic update cannot overwrite the explicit preparation after its acknowledgement', async () => {
  const f = await fixture({ contextEnabled: true, holdContextUpdate: true }), { w, tools } = f;
  try {
    await until(() => w.releaseContextUpdate);
    const input = w.document.querySelector('[data-editor]');
    input.value = 'edit while context is in flight';
    input.dispatchEvent(new w.Event('input'));
    // Wait for the change's debounce to request an automatic update while the first is held.
    await new Promise(resolve => w.setTimeout(resolve, 351));
    assert.equal(w.sharedContexts.length, 1);
    const preparing = tools.get('prepare_context')({});
    await new Promise(resolve => setTimeout(resolve, 0));
    w.releaseContextUpdate();
    const prepared = await preparing;
    assert.ok(!prepared.isError);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(w.sharedContexts.length, 2);
    assert.equal(w.sharedContexts.at(-1).contentStamp, prepared.structuredContent.contentStamp);
  } finally { await f.close(); }
});

test('a confirmed copy reports its failed opening while retaining the previous editor', async () => {
  const f = await fixture(), { w, tools } = f;
  try {
    const before = (await tools.get('spreadsheet_snapshot')({})).structuredContent;
    const saving = tools.get('spreadsheet_save')({ operationId: 'copy-open', documentId: before.documentId,
      baseContentStamp: before.contentStamp, mode: 'copy' });
    await until(() => w.saving);
    w.failNextLoad = true;
    w.releaseSave();
    const result = await saving;
    assert.ok(!result.isError);
    assert.equal(result.structuredContent.status, 'copied');
    assert.notEqual(result.structuredContent.savedDocument.id, before.documentId);
    assert.equal(result.structuredContent.snapshot.documentId, before.documentId);
    assert.equal(w.document.querySelector('[data-editor]').value, 'before');
    assert.equal(w.document.querySelector('#status').classList.contains('error'), true);
    assert.match(w.document.querySelector('#status').textContent, /副本已保存/);
    assert.equal(w.document.querySelector('.title').disabled, false);
  } finally { await f.close(); }
});

test('manual creation resolves a view reference without replaying the creation tool', async () => {
  const f = await fixture(), { w, tools } = f;
  try {
    w.document.querySelector('[data-action="new"]').click();
    await until(() => w.document.querySelector('.title').value === 'Second' && !w.document.querySelector('.title').disabled);
    assert.equal(w.createdDocuments, 1);
    assert.equal(w.readSecond, 1);
    const current = (await tools.get('spreadsheet_snapshot')({})).structuredContent;
    assert.equal(current.documentId, f.second.id);
    assert.equal(current.dirty, false);
  } finally { await f.close(); }
});

test('the saved document library loads older pages and preserves a typed filter', async () => {
  const f = await fixture(), { w } = f;
  try {
    w.libraryPages = [
      { offset: 0, hasMore: true, documents: [{ id: 'recent', title: 'Recent report', updatedAt: new Date().toISOString() }] },
      { offset: 1, hasMore: false, documents: [{ id: 'older', title: 'Older budget', updatedAt: new Date().toISOString() }] },
    ];
    w.fixtureApp.ontoolresult({ structuredContent: { library: true } });
    await until(() => w.document.querySelector('[data-library-action="loadMore"]') &&
      !w.document.querySelector('[data-action="library"]').disabled);
    const search = w.document.querySelector('[data-document-search]');
    search.value = 'Older';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.equal(w.document.querySelectorAll('.document').length, 0);
    w.document.querySelector('[data-library-action="loadMore"]').click();
    await until(() => w.document.querySelector('[data-document-id="older"]'));
    assert.equal(w.document.querySelector('[data-document-search]').value, 'Older');
    assert.equal(w.document.querySelector('[data-document-id="recent"]'), null);
    assert.equal(w.document.querySelector('[data-library-action="loadMore"]'), null);
  } finally { await f.close(); }
});

test('export uses a safe filename for Windows device names and trims source suffixes', async () => {
  const f = await fixture(), { w } = f;
  try {
    w.downloadResult = {};
    const title = w.document.querySelector('.title');
    for (const [input, expected] of [['CON', 'Univer.csv'], ['预算. ', '预算.csv'], ['分析.json', '分析.csv']]) {
      title.value = input;
      const attempts = w.downloadAttempts ?? 0;
      w.document.querySelector('[data-action="export"]').click();
      await until(() => w.downloadAttempts === attempts + 1 && !title.disabled);
      const resource = w.lastDownload.contents[0].resource;
      assert.equal(decodeURIComponent(new URL(resource.uri).pathname).split('/').pop(), expected);
    }
  } finally { await f.close(); }
});

test('live save permits later uncommitted typing and reports that draft as still unsaved', async () => {
  const f = await fixture({ draftOnly: true }), { w, tools } = f;
  try {
    const before = (await tools.get('spreadsheet_snapshot')({})).structuredContent;
    const saving = tools.get('spreadsheet_save')({ operationId: 'live-save-draft', documentId: before.documentId,
      baseContentStamp: before.contentStamp });
    await until(() => w.saving);
    const input = w.document.querySelector('[data-editor]');
    assert.notEqual(input.parentElement.inert, true, 'Live saving must release the canvas during persistence');
    input.value = 'later draft';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    w.releaseSave();
    const result = await saving;
    assert.ok(!result.isError);
    assert.equal(result.structuredContent.status, 'saved');
    assert.equal(result.structuredContent.snapshot.dirty, true);
    assert.equal(result.structuredContent.snapshot.documentId, before.documentId);
    assert.equal(w.persisted.data.workbook.sheets.sheet1.cellData[0][0].v, 'before');
    assert.equal(input.value, 'later draft');
  } finally { await f.close(); }
});

test('a confirmed live save remains successful when the current draft cannot be read afterwards', async () => {
  const f = await fixture(), { w, tools } = f;
  try {
    const before = (await tools.get('spreadsheet_snapshot')({})).structuredContent;
    const saving = tools.get('spreadsheet_save')({ operationId: 'saved-unreadable', documentId: before.documentId,
      baseContentStamp: before.contentStamp });
    await until(() => w.saving);
    w.failSnapshots = true;
    w.releaseSave();
    const result = await saving;
    assert.ok(!result.isError);
    assert.equal(result.structuredContent.status, 'saved');
    assert.equal(result.structuredContent.savedDocument.revision, 2);
    assert.equal(result.structuredContent.snapshotUnavailable, true);
    assert.equal(w.persisted.data.workbook.sheets.sheet1.cellData[0][0].v, 'before');
    assert.match(w.document.querySelector('#status').textContent, /已保存/);
    assert.equal(w.document.querySelector('.title').disabled, false);
  } finally { await f.close(); }
});
