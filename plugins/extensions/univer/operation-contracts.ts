import type { ICellData, IRange, IWorkbookData } from '@univerjs/core';
import { z } from 'zod';

import { MAX_COLUMNS, MAX_ROWS } from '../../../shared/contracts';
import { cellEditsSchema } from '../../../shared/spreadsheet';

const sheetId = z.string().min(1).max(128).refine(value => !['__proto__', 'constructor', 'prototype'].includes(value), 'Invalid worksheet ID.');
const sheetName = z.string().min(1).max(31).refine(value => !/[\\/?*\[\]:\x00-\x1f]/.test(value) && !value.startsWith("'") && !value.endsWith("'"), 'Invalid worksheet name.');
export const spreadsheetRangeSchema = z.object({
  startRow: z.number().int().min(0).max(MAX_ROWS),
  endRow: z.number().int().min(0).max(MAX_ROWS),
  startColumn: z.number().int().min(0).max(MAX_COLUMNS - 1),
  endColumn: z.number().int().min(0).max(MAX_COLUMNS - 1),
}).strict();
const flag = z.union([z.literal(0), z.literal(1)]);
const color = z.object({ rgb: z.string().regex(/^#[\da-f]{6}$/i) }).strict();
const decoration = z.object({ s: flag }).strict();
const border = z.object({ s: z.number().int().min(0).max(13), cl: color }).strict();
export const spreadsheetStyleSchema = z.object({
  ff: z.string().min(1).max(128).regex(/^[\p{L}\p{N} _,-]+$/u).nullable().optional(),
  fs: z.number().finite().min(1).max(200).optional(),
  bl: flag.optional(), it: flag.optional(), ul: decoration.optional(), st: decoration.optional(),
  bg: color.nullable().optional(), cl: color.nullable().optional(),
  n: z.object({ pattern: z.string().min(1).max(256) }).strict().nullable().optional(),
  ht: z.number().int().min(0).max(6).nullable().optional(),
  vt: z.number().int().min(0).max(3).nullable().optional(),
  tb: z.number().int().min(0).max(3).nullable().optional(),
  stf: flag.optional(),
  tr: z.object({ a: z.number().finite().min(-90).max(90), v: flag.optional() }).strict().nullable().optional(),
  bd: z.object({ t: border.nullable().optional(), r: border.nullable().optional(), b: border.nullable().optional(), l: border.nullable().optional() }).strict().nullable().optional(),
}).strict().refine(value => Object.keys(value).length > 0, 'Provide at least one style field.');
const rangeFields = { sheetId, range: spreadsheetRangeSchema };
const axisFields = { sheetId, start: z.number().int().min(0).max(MAX_ROWS), count: z.number().int().min(1).max(MAX_ROWS) };
export const spreadsheetOperationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cells'), sheetId, cells: cellEditsSchema }).strict(),
  z.object({ type: z.literal('format_range'), ...rangeFields, style: spreadsheetStyleSchema }).strict(),
  z.object({ type: z.literal('clear_range'), ...rangeFields, mode: z.enum(['contents', 'formats', 'all']).default('contents') }).strict(),
  z.object({ type: z.literal('merge'), ...rangeFields, discardValues: z.boolean().default(false) }).strict(),
  z.object({ type: z.literal('unmerge'), ...rangeFields }).strict(),
  z.object({ type: z.literal('insert_rows'), ...axisFields }).strict(),
  z.object({ type: z.literal('delete_rows'), ...axisFields }).strict(),
  z.object({ type: z.literal('insert_columns'), ...axisFields }).strict(),
  z.object({ type: z.literal('delete_columns'), ...axisFields }).strict(),
  z.object({ type: z.literal('resize_rows'), ...axisFields, size: z.number().finite().min(1).max(1000) }).strict(),
  z.object({ type: z.literal('resize_columns'), ...axisFields, size: z.number().finite().min(1).max(2000) }).strict(),
  z.object({ type: z.literal('set_rows_hidden'), ...axisFields, hidden: z.boolean() }).strict(),
  z.object({ type: z.literal('set_columns_hidden'), ...axisFields, hidden: z.boolean() }).strict(),
  z.object({ type: z.literal('freeze'), sheetId, rows: z.number().int().min(0).max(MAX_ROWS), columns: z.number().int().min(0).max(MAX_COLUMNS) }).strict(),
  z.object({ type: z.literal('add_sheet'), sheetId, name: sheetName, index: z.number().int().min(0).max(19).optional(), rowCount: z.number().int().min(1).max(MAX_ROWS).default(200), columnCount: z.number().int().min(1).max(MAX_COLUMNS).default(26) }).strict(),
  z.object({ type: z.literal('rename_sheet'), sheetId, name: sheetName }).strict(),
  z.object({ type: z.literal('delete_sheet'), sheetId }).strict(),
  z.object({ type: z.literal('copy_sheet'), sheetId }).strict(),
  z.object({ type: z.literal('move_sheet'), sheetId, index: z.number().int().min(0).max(19) }).strict(),
  z.object({ type: z.literal('set_sheet_hidden'), sheetId, hidden: z.boolean() }).strict(),
  z.object({ type: z.literal('sort_range'), ...rangeFields, hasTitle: z.boolean().default(false), orderRules: z.array(z.object({ column: z.number().int().min(0).max(MAX_COLUMNS - 1), direction: z.enum(['asc', 'desc']) }).strict()).min(1).max(10) }).strict(),
  z.object({ type: z.literal('set_filter'), sheetId, range: spreadsheetRangeSchema.nullable() }).strict(),
]);
export type SpreadsheetOperation = z.infer<typeof spreadsheetOperationSchema>;
export const univerApplySchema = z.object({
  sheetId: sheetId.optional(), cells: cellEditsSchema.optional(), operation: spreadsheetOperationSchema.optional(),
}).strict().refine(value => value.operation !== undefined
  ? value.sheetId === undefined && value.cells === undefined
  : value.sheetId !== undefined && value.cells !== undefined,
  'Provide either operation or the legacy sheetId and cells.');
export const spreadsheetInspectSchema = z.object({
  kind: z.enum(['capabilities', 'range', 'sheets', 'resources']).default('sheets'),
  sheetId: sheetId.optional(), range: spreadsheetRangeSchema.optional(),
}).strict();
export type SpreadsheetInspect = z.infer<typeof spreadsheetInspectSchema>;
type Sheet = IWorkbookData['sheets'][string];
export function getOperationSheet(book: IWorkbookData, id: string): Sheet {
  if (!book.sheetOrder.includes(id) || !Object.hasOwn(book.sheets, id)) throw new Error('Worksheet not found.');
  return book.sheets[id];
}
const contains = (a: IRange, b: IRange) => a.startRow <= b.startRow && a.endRow >= b.endRow && a.startColumn <= b.startColumn && a.endColumn >= b.endColumn;
export const overlaps = (a: IRange, b: IRange) => a.startRow <= b.endRow && a.endRow >= b.startRow && a.startColumn <= b.endColumn && a.endColumn >= b.startColumn;
export const isStructuralSpreadsheetOperation = (operation: SpreadsheetOperation) =>
  !['cells', 'format_range', 'clear_range', 'freeze', 'resize_rows', 'resize_columns',
    'set_rows_hidden', 'set_columns_hidden'].includes(operation.type);

/** Check operation bounds and data preservation against a validated workbook. */
export function validateSpreadsheetOperation(book: IWorkbookData, untrusted: unknown): SpreadsheetOperation {
  const operation = spreadsheetOperationSchema.parse(untrusted);
  const target = operation.type === 'add_sheet' ? undefined : getOperationSheet(book, operation.sheetId);
  if (operation.type === 'add_sheet') {
    if (Object.hasOwn(book.sheets, operation.sheetId)) throw new Error('Worksheet ID already exists.');
    if (book.sheetOrder.length >= 20) throw new Error('At most 20 worksheets are supported.');
    if (operation.index !== undefined && operation.index > book.sheetOrder.length) throw new Error('Worksheet index is out of bounds.');
  }
  if (operation.type === 'add_sheet' || operation.type === 'rename_sheet') {
    if (Object.entries(book.sheets).some(([id, sheet]) => id !== operation.sheetId && sheet.name?.toLowerCase() === operation.name.toLowerCase()))
      throw new Error('Worksheet name already exists.');
  }
  if (operation.type === 'copy_sheet' && book.sheetOrder.length >= 20) throw new Error('At most 20 worksheets are supported.');
  if (operation.type === 'move_sheet' && operation.index >= book.sheetOrder.length) throw new Error('Worksheet index is out of bounds.');
  if (operation.type === 'delete_sheet' || (operation.type === 'set_sheet_hidden' && operation.hidden)) {
    if (book.sheetOrder.filter(id => id !== operation.sheetId && !book.sheets[id].hidden).length === 0)
      throw new Error('Keep at least one visible worksheet.');
  }
  const checkRange = (range: IRange) => {
    if (range.startRow > range.endRow || range.startColumn > range.endColumn || range.endRow >= target!.rowCount! || range.endColumn >= target!.columnCount!)
      throw new Error('Range is outside existing worksheet bounds.');
    if ((range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1) > 10000)
      throw new Error('Operate on at most 10000 cells at a time.');
  };
  if ('range' in operation && operation.range) checkRange(operation.range);
  if (operation.type === 'cells') for (const cell of operation.cells) {
    if (cell.row >= target!.rowCount! || cell.column >= target!.columnCount!) throw new Error('Cell edit is outside existing worksheet bounds.');
  }
  if ('start' in operation) {
    const rows = operation.type.includes('rows'), capacity = rows ? MAX_ROWS + 1 : MAX_COLUMNS;
    const size = rows ? target!.rowCount! : target!.columnCount!;
    if (operation.start >= size || (!operation.type.startsWith('insert') && operation.start + operation.count > size))
      throw new Error('Row or column range is outside worksheet bounds.');
    if (operation.type.startsWith('insert') && size + operation.count > capacity) throw new Error('Row or column insertion exceeds worksheet capacity.');
    if (operation.type.startsWith('delete') && operation.count >= size) throw new Error('Keep at least one row and column.');
  }
  if (operation.type === 'freeze' && (operation.rows >= target!.rowCount! || operation.columns >= target!.columnCount!))
    throw new Error('Freeze must leave a scrollable row and column.');
  if (operation.type === 'sort_range') {
    if (new Set(operation.orderRules.map(rule => rule.column)).size !== operation.orderRules.length ||
      operation.orderRules.some(rule => rule.column < operation.range.startColumn || rule.column > operation.range.endColumn))
      throw new Error('Sort columns must be unique and inside the range.');
  }
  if ('range' in operation && operation.range) {
    const range = operation.range;
    for (const merge of target!.mergeData ?? []) {
      if (overlaps(range, merge) && (operation.type === 'sort_range' || !contains(range, merge)))
        throw new Error('The operation crosses a merged range. Unmerge it first.');
    }
    if (operation.type === 'merge' && !operation.discardValues) {
      for (let row = range.startRow; row <= range.endRow; row++)
        for (let column = range.startColumn; column <= range.endColumn; column++) {
          if (row === range.startRow && column === range.startColumn) continue;
          const cell = target!.cellData?.[row]?.[column];
          if (cell && (cell.v != null || cell.f || cell.p || cell.si)) throw new Error('Merge would discard existing cells. Set discardValues=true to request that explicitly.');
        }
    }
  }
  // Array, OOXML shared/data-table and dynamic-array metadata cannot safely be
  // resized by this operation contract. Ordinary runtime si groups use the engine.
  const changesStructure = isStructuralSpreadsheetOperation(operation);
  if (!changesStructure && operation.type !== 'cells' &&
      (operation.type !== 'clear_range' || operation.mode === 'formats')) return operation;
  for (const [id, sheet] of Object.entries(book.sheets))
    for (const [r, row] of Object.entries(sheet.cellData ?? {}))
      for (const [c, cell] of Object.entries(row ?? {}) as [string, ICellData | null][]) {
        if (!cell || !(cell.ft || cell.fd || cell.ref)) continue;
        const changesContent = id === operation.sheetId && (operation.type === 'cells'
          ? operation.cells.some(edit => edit.row === Number(r) && edit.column === Number(c))
          : operation.type === 'clear_range' && operation.mode !== 'formats' && contains(operation.range,
            { startRow: Number(r), endRow: Number(r), startColumn: Number(c), endColumn: Number(c) }));
        if (changesStructure || changesContent) throw new Error('This operation cannot change shared, array or data-table formula metadata.');
      }
  return operation;
}
