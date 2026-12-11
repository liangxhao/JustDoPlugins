import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ExcelJS from 'exceljs';
import { spreadsheetFixture } from './xlsx-fixture.mjs';

const output = await build({
  stdin: { contents: "export * from './plugins/extensions/univer/xlsx'; export { createWorkbook } from './shared/contracts';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['exceljs'],
  write: false,
});
const compiled = { exports: {} };
new Function('require', 'module', 'exports', output.outputFiles[0].text)(
  createRequire(import.meta.url),
  compiled,
  compiled.exports,
);
const { importXlsx, exportXlsx, validateXlsxArchive, createWorkbook } = compiled.exports;

test('generated workbook titles retain their identity while worksheet names remain exportable', async () => {
  for (const title of ['预算[2026]:汇总', "'引用标题'", 'History', '*?:[]/', 'a'.repeat(30) + "'尾部"]) {
    const data = createWorkbook(title, ['Item'], [['Fixture']]);
    assert.equal(data.name, title);
    const bytes = await exportXlsx(data);
    const restored = await importXlsx(bytes, 'Restored.xlsx');
    assert.equal(restored.sheets[restored.sheetOrder[0]].cellData[1][0].v, 'Fixture');
    assert.equal(restored.sheets[restored.sheetOrder[0]].name, data.sheets.sheet1.name);
  }
});

test('real XLSX preserves sheets, formulas, cached values, merges, styles, sizes and dates', async () => {
  for (const date1904 of [false, true]) {
    const bytes = await spreadsheetFixture(date1904);
    const data = await importXlsx(bytes, '预算.xlsx');
    const sheet = data.sheets['sheet-1'];
    assert.equal(data.sheetOrder.length, 2);
    assert.equal(sheet.name, '部门预算');
    assert.equal(sheet.cellData[4][2].f, '=SUM(C3:C4)');
    assert.equal(sheet.cellData[4][2].v, 125000);
    assert.equal(data.styles[sheet.cellData[1][0].s].bg.rgb, '#2563EB');
    assert.equal(data.styles[sheet.cellData[2][2].s].n.pattern, '¥#,##0.00');
    assert.deepEqual(sheet.mergeData, [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 3 }]);
    assert.equal(sheet.rowData[0].h, 48);
    assert.equal(sheet.columnData[0].w, 145);
    assert.equal(sheet.freeze.ySplit, 2);
    assert.equal(sheet.rowData[6].hd, 1);
    assert.equal(data.sheets['sheet-2'].cellData[0][1].v, 46313);
    assert.equal(data.sheets['sheet-2'].cellData[1][0].v, '预算说明');
    const exported = new ExcelJS.Workbook();
    await exported.xlsx.load(await exportXlsx(data));
    const restored = exported.getWorksheet('部门预算');
    assert.equal(exported.worksheets.length, 2);
    assert.equal(restored.getCell('C5').formula, 'SUM(C3:C4)');
    assert.equal(restored.getCell('C5').result, 125000);
    assert.equal(restored.getCell('C3').numFmt, '¥#,##0.00');
    assert.equal(restored.getCell('A2').fill.fgColor.argb, 'FF2563EB');
    assert.equal(restored.getCell('D1').master.address, 'A1');
    assert.equal(
      exported.getWorksheet('说明').getCell('B1').value.toISOString(),
      '2026-10-18T00:00:00.000Z',
    );
  }
});

test('XLSX exchange preserves hidden and resized blank rows without adding cell contents', async () => {
  const data = await importXlsx(await spreadsheetFixture(), 'Blank metadata.xlsx');
  const source = data.sheets[data.sheetOrder[0]];
  source.rowData[10] = { hd: 1 };
  source.rowData[11] = { h: 40 };
  source.columnData[9] = { hd: 1 };
  const before = structuredClone(data);
  const bytes = await exportXlsx(data);
  assert.deepEqual(data, before, 'Export must not add placeholder cells to the editable workbook');
  const decoded = new ExcelJS.Workbook();
  await decoded.xlsx.load(bytes);
  const sheet = decoded.worksheets[0];
  assert.equal(sheet.getRow(11).hidden, true);
  assert.equal(sheet.getRow(12).height, 30);
  assert.equal(sheet.getColumn(10).hidden, true);
  assert.equal(sheet.getCell('A11').value, null);
  const restored = await importXlsx(bytes, 'Restored metadata.xlsx');
  const result = restored.sheets[restored.sheetOrder[0]];
  assert.equal(result.rowData[10].hd, 1);
  assert.equal(result.rowData[11].h, 40);
  assert.equal(result.columnData[9].hd, 1);
  assert.equal(result.cellData[10], undefined);
  assert.equal(result.cellData[11], undefined);
});

test('imports a valid XLSX above the former file size limit', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Large source');
  const text = randomBytes(11 * 1024 * 1024).toString('base64');
  const width = 24 * 1024;
  for (let offset = 0; offset < text.length; offset += width)
    sheet.addRow([text.slice(offset, offset + width)]);
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  assert.ok(bytes.byteLength > 10 * 1024 * 1024);
  const imported = await importXlsx(bytes, 'Large source.xlsx');
  const data = imported.sheets[imported.sheetOrder[0]];
  assert.equal(data.cellData[0][0].v, text.slice(0, width));
  assert.equal(Object.keys(data.cellData).length, Math.ceil(text.length / width));
});

test('rejects invalid, oversized, macro and forged ZIP sizes before parsing workbook XML', async () => {
  assert.throws(() => validateXlsxArchive(new Uint8Array(10)), /Invalid/);
  assert.throws(() => validateXlsxArchive(new Uint8Array(64 * 1024 * 1024 + 1)), /64 MiB/);
  const bytes = await spreadsheetFixture();
  const forged = Buffer.from(bytes);
  const directory = forged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  forged.writeUInt32LE(0, directory + 24);
  await assert.rejects(importXlsx(forged, 'bad.xlsx'), /declared size/);
  forged.writeUInt32LE(65 * 1024 * 1024, directory + 24);
  assert.doesNotThrow(() => validateXlsxArchive(forged));
  forged.writeUInt32LE(257 * 1024 * 1024, directory + 24);
  assert.throws(() => validateXlsxArchive(forged), /expanded content exceeds 256 MiB/);
  const nameLength = forged.readUInt16LE(directory + 28);
  forged.writeUInt32LE(0, directory + 24);
  forged.fill(' ', directory + 46, directory + 46 + nameLength);
  forged.write('vbaProject.bin', directory + 46 + nameLength - 14);
  assert.throws(() => validateXlsxArchive(forged), /Macro/);
});

test('XLSX reports unsupported archive features separately from invalid entry headers', async () => {
  const bytes = Buffer.from(await spreadsheetFixture());
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const directory = bytes.readUInt32LE(end + 16);
  const split = Buffer.from(bytes);
  split.writeUInt16LE(1, end + 4);
  assert.throws(() => validateXlsxArchive(split), /Split XLSX archives/);

  const unsupportedCompression = Buffer.from(bytes);
  unsupportedCompression.writeUInt16LE(99, directory + 10);
  assert.throws(() => validateXlsxArchive(unsupportedCompression), /compression method/);
  unsupportedCompression.writeUInt16LE(bytes.readUInt16LE(directory + 8) | 1, directory + 8);
  assert.throws(() => validateXlsxArchive(unsupportedCompression), /Encrypted XLSX ZIP entries/);

  const invalidHeader = Buffer.from(bytes);
  invalidHeader.writeUInt32LE(bytes.length, directory + 42);
  assert.throws(() => validateXlsxArchive(invalidHeader), /Invalid XLSX entry header/);
});
