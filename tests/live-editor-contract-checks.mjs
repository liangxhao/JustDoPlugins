import assert from 'node:assert/strict';

/** Local preparation is an AppBridge capability, not a replacement for native write grants. */
export async function verifySnapshotPreparation(page, frame, client, name) {
  const prefix = name === 'univer' ? 'spreadsheet' : 'analysis';
  const call = (tool, args = {}) => page.evaluate(input => globalThis.bridge.callTool(input), {
    name: tool, arguments: args,
  });
  const profile = await page.evaluate(() => globalThis.appCapabilities.experimental['workspace/live-editor']);
  assert.equal(profile.version, 1);
  assert.deepEqual(profile.tools, {
    prepare: 'prepare_document', snapshot: `${prefix}_snapshot`, query: `${prefix}_query`,
    inspect: `${prefix}_inspect`, apply: `${prefix}_apply`, save: `${prefix}_save`,
  });
  assert.deepEqual(profile.dependencies, {
    prepare: [], snapshot: [], query: [], inspect: ['native-tools'], apply: ['native-tools'], save: ['native-tools'],
  });
  const { tools } = await page.evaluate(() => globalThis.bridge.listTools({}));
  assert.equal(tools.find(tool => tool.name === 'prepare_document').annotations.readOnlyHint, true);
  assert.equal(tools.find(tool => tool.name === 'prepare_document')._meta?.['workspace/prepare-context'], undefined);
  await assert.rejects(call('prepare_document', { ignored: true }), /Invalid input.*Unrecognized key/,
    'Local preparation accepts only its declared empty input');

  const before = (await call(`${prefix}_snapshot`)).structuredContent;
  const saved = (await client.callTool({ name: 'read_document', arguments: { id: before.documentId } })).structuredContent;
  await page.evaluate(() => { globalThis.originalLiveFrame = document.querySelector('iframe'); });
  await frame.locator('#editor').evaluate(element => { globalThis.originalLiveEditor = element.firstElementChild; });
  if (name === 'univer') {
    await frame.locator('.title').fill('Negotiated unsaved draft');
    const nameBox = frame.locator('[data-u-comp="defined-name"] input');
    await nameBox.fill('B2');
    await nameBox.press('Enter');
    await page.keyboard.type('345');
  } else {
    assert.equal(before.dirty, false, 'The source-table edit starts from a saved document');
    await frame.locator('perspective-viewer').evaluate(async element => {
      const table = await element.getTable();
      await table.update([{ __INDEX__: 0, 金额: 345 }]);
      await element.flush();
    });
    // The viewer can finish rendering before the App receives its source-view
    // update callback. Observe that acknowledgement before introducing a title
    // edit, which would otherwise make the same status appear prematurely.
    await frame.locator('#status').filter({ hasText: /^(?:未保存|Unsaved)$/ }).waitFor({ timeout: 5000 });
    await frame.locator('.title').fill('Negotiated unsaved draft');
  }
  const queryInput = name === 'univer'
    ? { sheetId: 'sheet1', startRow: 1, startColumn: 1, rowCount: 1, columnCount: 1 }
    : { offset: 0, limit: 10, columnOffset: 0, columnLimit: 10 };
  const denied = await page.evaluate(() => {
    const before = { tools: globalThis.nativeToolAttempts, contexts: globalThis.modelContextAttempts };
    globalThis.fixtureGrants.nativeTools = false;
    globalThis.fixtureGrants.modelContext = false;
    return before;
  });
  try {
    const prepared = await call('prepare_document');
    assert.ok(!prepared.isError, JSON.stringify(prepared));
    assert.equal(prepared.structuredContent.status, 'ready');
    assert.equal(prepared.structuredContent.prepared, true);
    assert.equal(prepared.structuredContent.snapshot.documentId, before.documentId);
    assert.equal(prepared.structuredContent.snapshot.title, 'Negotiated unsaved draft');
    assert.equal(prepared.structuredContent.snapshot.dirty, true);
    const query = await call(`${prefix}_query`, queryInput);
    assert.ok(!query.isError, JSON.stringify(query));
    assert.equal(name === 'univer' ? query.structuredContent.cells[0][0].value : query.structuredContent.rows[0]['金额'], 345,
      name === 'univer' ? 'Local preparation commits the active cell input before returning'
        : 'Local preparation reads the unsaved source-table edit');
    const local = await call(`${prefix}_snapshot`);
    assert.ok(!local.isError, JSON.stringify(local));
    assert.deepEqual(await page.evaluate(() => ({
      tools: globalThis.nativeToolAttempts, contexts: globalThis.modelContextAttempts,
    })), denied, 'Negotiated local reads do not depend on native model context or MCP tools');

    const applyInput = {
      documentId: local.structuredContent.documentId,
      baseContentStamp: local.structuredContent.contentStamp,
      operationId: crypto.randomUUID(),
      patch: name === 'univer' ? { sheetId: 'sheet1', cells: [{ row: 1, column: 1, value: 999 }] }
        : { config: { group_by: ['项目'], columns: ['金额'], settings: false } },
    };
    const applied = await call(`${prefix}_apply`, applyInput);
    assert.equal(applied.isError, true, 'Native-dependent apply cannot claim success after its grant is revoked');
    assert.deepEqual((await call(`${prefix}_query`, queryInput)).structuredContent, query.structuredContent,
      'Rejected apply leaves the actual editor data unchanged');
    const applyAttempts = await page.evaluate(() => globalThis.nativeToolAttempts);
    assert.equal(applyAttempts, denied.tools + 1, 'The valid apply reaches its native preflight exactly once');
    assert.equal((await call(`${prefix}_apply`, applyInput)).isError, true);
    assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), applyAttempts,
      'A repeated failed operation cannot dispatch a second native request');

    const current = (await call(`${prefix}_snapshot`)).structuredContent;
    const saveInput = {
      documentId: current.documentId, baseContentStamp: current.contentStamp,
      operationId: crypto.randomUUID(), mode: 'document',
    };
    assert.equal((await call(`${prefix}_save`, saveInput)).isError, true);
    const saveAttempts = await page.evaluate(() => globalThis.nativeToolAttempts);
    assert.equal(saveAttempts, applyAttempts + 1, 'The dirty-document save reaches its native write exactly once');
    assert.equal((await call(`${prefix}_save`, saveInput)).isError, true);
    assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), saveAttempts);
    assert.deepEqual((await client.callTool({ name: 'read_document', arguments: { id: current.documentId } })).structuredContent, saved,
      'Denied live writes never mutate the persistent document');
    const latest = (await call('prepare_document')).structuredContent.snapshot;
    assert.equal(latest.title, 'Negotiated unsaved draft');
    assert.equal(latest.dirty, true);
    assert.equal(await page.evaluate(() => document.querySelector('iframe') === globalThis.originalLiveFrame), true);
    assert.equal(await frame.locator('#editor').evaluate(element => element.firstElementChild === globalThis.originalLiveEditor), true,
      'Revoking native capabilities retains the original editor instance');

    const legacy = await call('prepare_context');
    assert.equal(legacy.isError, true, 'The legacy native-context tool retains its strict confirmation requirement');
    assert.equal(await page.evaluate(() => globalThis.modelContextAttempts), denied.contexts + 1);
    return { localPreparation: true, originalEditorRetained: true, deniedWritesNotReplayed: true };
  } finally {
    await page.evaluate(() => {
      globalThis.fixtureGrants.nativeTools = true;
      globalThis.fixtureGrants.modelContext = true;
    });
  }
}
