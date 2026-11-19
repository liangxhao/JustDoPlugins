import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ stdin: { contents: `export * from './plugins/extensions/univer/workbook-features'; export * from './plugins/extensions/univer/text-exchange';`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false });
const { assertXlsxFeatureSupport, workbookFeatureResources, usedSheetBounds, assertDelimitedSourceSupport } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('Univer plain source saves reject formulas and document features before flattening', () => {
  const before = { sheetOrder: ['sheet1'], sheets: { sheet1: { name: 'Source', cellData: { 0: { 0: { v: 'Item', t: 1 } } } } } };
  const changed = structuredClone(before);
  changed.sheets.sheet1.cellData[0][0] = { v: 7, t: 2 };
  assert.doesNotThrow(() => assertDelimitedSourceSupport(before, changed));
  for (const mutate of [
    book => { book.sheets.sheet1.cellData[0][0] = { v: 3, f: '=1+2' }; },
    book => { book.sheets.sheet1.cellData[0][0].s = { bl: 1 }; },
    book => { book.sheets.sheet1.rowData = { 0: { h: 42 } }; },
    book => { book.sheets.sheet1.mergeData = [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }]; },
    book => { book.resources = [{ name: 'SHEET_FILTER_PLUGIN', data: '{"sheet1":{"ref":{"startRow":0,"endRow":1}}}' }]; },
  ]) {
    const draft = structuredClone(before);
    mutate(draft);
    assert.throws(() => assertDelimitedSourceSupport(before, draft), /values only/);
  }
});

test('Univer refuses XLSX export that would silently drop active local rules', () => {
  for (const name of ['SHEET_FILTER_PLUGIN', 'SHEET_DATA_VALIDATION_PLUGIN', 'SHEET_CONDITIONAL_FORMATTING_PLUGIN']) {
    const workbook = { resources: [{ name, data: JSON.stringify({ sheet1: [{ range: { startRow: 0, endRow: 2 } }] }) }] };
    assert.throws(() => assertXlsxFeatureSupport(workbook), /workbook JSON/);
    assert.deepEqual(workbook.resources[0].data, JSON.stringify({ sheet1: [{ range: { startRow: 0, endRow: 2 } }] }), 'failed conversion must preserve the editable project');
  }
  assert.doesNotThrow(() => assertXlsxFeatureSupport({ resources: [{ name: 'SHEET_FILTER_PLUGIN', data: '{}' }, { name: 'SHEET_DATA_VALIDATION_PLUGIN', data: '{"sheet1":[]}' }] }));
  const before = { resources: [{ name: 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', data: '' }] };
  const after = { resources: [{ name: 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', data: '{"sheet1":[]}' }] };
  assert.doesNotThrow(() => assertXlsxFeatureSupport(before));
  assert.deepEqual(workbookFeatureResources(before), workbookFeatureResources(after), 'removing the last rule restores source-save compatibility');
});

test('Univer scans a large supported sheet without overflowing call arguments', () => {
  const cells = Object.fromEntries(Array.from({ length: 2000 }, (_, row) => [row, Object.fromEntries(Array.from({ length: 100 }, (_, column) => [column, { v: 'x' }]))]));
  assert.deepEqual(usedSheetBounds(cells), { lastRow: 1999, lastColumn: 99 });
  assert.deepEqual(usedSheetBounds({}), { lastRow: -1, lastColumn: -1 });
});
