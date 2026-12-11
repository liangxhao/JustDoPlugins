import type { ICellData, IStyleData, IWorkbookData } from '@univerjs/core';
import { Direction } from '@univerjs/core';
import {
  SetRangeValuesCommand, ClearSelectionContentCommand, ClearSelectionFormatCommand, ClearSelectionAllCommand,
  AddWorksheetMergeCommand, RemoveWorksheetMergeCommand, InsertSheetCommand, SetWorksheetNameCommand,
  RemoveSheetCommand, CopySheetCommand, SetWorksheetOrderCommand, SetWorksheetHideCommand, SetWorksheetShowCommand,
  SetFrozenCommand, CancelFrozenCommand, InsertRowCommand, InsertColCommand, RemoveRowCommand, RemoveColCommand,
  SetRowHeightCommand, SetColWidthCommand, SetRowHiddenCommand, SetColHiddenCommand,
  SetSpecificRowsVisibleCommand, SetSpecificColsVisibleCommand,
} from '@univerjs/sheets';
import { SortRangeCommand } from '@univerjs/sheets-sort';
import { SetSheetFilterRangeCommand, RemoveSheetFilterCommand } from '@univerjs/sheets-filter';
import { z } from 'zod';

import { boundedQueryResult, MAX_COLUMNS, MAX_ROWS, MAX_SPREADSHEET_BYTES, validateData } from '../../../shared/contracts';
import { editValues, readRange, readRangeSchema } from '../../../shared/spreadsheet';
import {
  getOperationSheet, overlaps, spreadsheetInspectSchema, spreadsheetOperationSchema,
  type SpreadsheetOperation,
} from './operation-contracts';

export interface SpreadsheetCommandAPI {
  executeCommand(id: string, params?: object): Promise<unknown>;
  getActiveWorkbook(): { getId(): string; save(): IWorkbookData;
    getSheetBySheetId(id: string): { getRange(row: number, column: number, rows?: number, columns?: number): { getFormula(): string } } | null;
  } | null;
}

/** Expand sparse shared-formula followers only in a detached export snapshot. */
export function materializeWorkbook(api: SpreadsheetCommandAPI): IWorkbookData {
  const workbook = api.getActiveWorkbook();
  if (!workbook) throw new Error('No active workbook.');
  const snapshot = structuredClone(workbook.save());
  const encoder = new TextEncoder();
  const maxMiB = MAX_SPREADSHEET_BYTES / 1024 / 1024;
  let bytes = encoder.encode(JSON.stringify(snapshot)).byteLength;
  if (bytes > MAX_SPREADSHEET_BYTES) throw new Error(`Workbook exceeds ${maxMiB} MiB.`);
  for (const id of snapshot.sheetOrder) {
    let facade: ReturnType<typeof workbook.getSheetBySheetId> | undefined;
    for (const [row, cells] of Object.entries(snapshot.sheets[id].cellData ?? {}))
      for (const [column, cell] of Object.entries(cells ?? {}) as [string, ICellData | null][]) {
        if (!cell?.si) continue;
        facade ??= workbook.getSheetBySheetId(id);
        const formula = cell.f || facade?.getRange(Number(row), Number(column), 1, 1).getFormula();
        if (!formula) throw new Error('Shared formula could not be resolved.');
        bytes += encoder.encode(JSON.stringify({ ...cell, f: formula, si: undefined })).byteLength
          - encoder.encode(JSON.stringify(cell)).byteLength;
        if (bytes > MAX_SPREADSHEET_BYTES)
          throw new Error(`Expanded shared formulas exceed ${maxMiB} MiB. Split the workbook before continuing.`);
        cell.f = formula;
        delete cell.si;
      }
  }
  return snapshot;
}

/** Exactly one native, undoable command. No document replacement or formula regex. */
export async function executeSpreadsheetOperation(api: SpreadsheetCommandAPI, operation: SpreadsheetOperation): Promise<void> {
  const workbook = api.getActiveWorkbook();
  if (!workbook) throw new Error('No active workbook.');
  const book = workbook.save(), unitId = workbook.getId(), subUnitId = operation.sheetId;
  const common = { unitId, subUnitId };
  let id: string, params: object;
  const range = 'range' in operation ? operation.range : undefined;
  switch (operation.type) {
    case 'cells': id = SetRangeValuesCommand.id; params = { ...common,
      range: { startRow: Math.min(...operation.cells.map(cell => cell.row)), endRow: Math.max(...operation.cells.map(cell => cell.row)),
        startColumn: Math.min(...operation.cells.map(cell => cell.column)), endColumn: Math.max(...operation.cells.map(cell => cell.column)) },
      value: editValues(operation.cells) }; break;
    case 'format_range': id = SetRangeValuesCommand.id; params = { ...common, range, value: { s: operation.style } }; break;
    case 'clear_range':
      id = operation.mode === 'contents' ? ClearSelectionContentCommand.id
        : operation.mode === 'formats' ? ClearSelectionFormatCommand.id : ClearSelectionAllCommand.id;
      params = { ...common, ranges: [range] }; break;
    case 'merge': id = AddWorksheetMergeCommand.id; params = { ...common, selections: [range], defaultMerge: true }; break;
    case 'unmerge': id = RemoveWorksheetMergeCommand.id; params = { ...common, ranges: [range] }; break;
    case 'add_sheet': id = InsertSheetCommand.id; params = { unitId, index: operation.index ?? book.sheetOrder.length,
      sheet: { id: subUnitId, name: operation.name, rowCount: operation.rowCount, columnCount: operation.columnCount, cellData: {} } }; break;
    case 'rename_sheet': id = SetWorksheetNameCommand.id; params = { ...common, name: operation.name }; break;
    case 'delete_sheet': id = RemoveSheetCommand.id; params = common; break;
    case 'copy_sheet': id = CopySheetCommand.id; params = common; break;
    case 'move_sheet': id = SetWorksheetOrderCommand.id; params = { ...common, order: operation.index }; break;
    case 'set_sheet_hidden': id = operation.hidden ? SetWorksheetHideCommand.id : SetWorksheetShowCommand.id; params = common; break;
    case 'freeze': id = operation.rows || operation.columns ? SetFrozenCommand.id : CancelFrozenCommand.id;
      params = { ...common, xSplit: operation.columns, ySplit: operation.rows, startRow: operation.rows || -1, startColumn: operation.columns || -1 }; break;
    case 'sort_range': id = SortRangeCommand.id; params = { ...common, range, hasTitle: operation.hasTitle,
      orderRules: operation.orderRules.map(rule => ({ colIndex: rule.column, type: rule.direction })) }; break;
    case 'set_filter': id = operation.range ? SetSheetFilterRangeCommand.id : RemoveSheetFilterCommand.id; params = operation.range ? { ...common, range } : common; break;
    default: {
      const rows = operation.type.includes('rows');
      const sheet = book.sheets[subUnitId];
      const axisRange = rows
        ? { startRow: operation.start, endRow: operation.start + operation.count - 1, startColumn: 0, endColumn: sheet.columnCount! - 1 }
        : { startRow: 0, endRow: sheet.rowCount! - 1, startColumn: operation.start, endColumn: operation.start + operation.count - 1 };
      if (operation.type.startsWith('insert')) {
        id = rows ? InsertRowCommand.id : InsertColCommand.id;
        params = { ...common, range: axisRange, direction: rows ? Direction.UP : Direction.LEFT };
      } else if (operation.type.startsWith('delete')) {
        id = rows ? RemoveRowCommand.id : RemoveColCommand.id; params = { ...common, range: axisRange };
      } else if ('size' in operation) {
        id = rows ? SetRowHeightCommand.id : SetColWidthCommand.id;
        params = { ...common, ranges: [axisRange], value: operation.size };
      } else {
        id = 'hidden' in operation && operation.hidden ? rows ? SetRowHiddenCommand.id : SetColHiddenCommand.id
          : rows ? SetSpecificRowsVisibleCommand.id : SetSpecificColsVisibleCommand.id;
        params = { ...common, ranges: [axisRange] };
      }
    }
  }
  if (!(await api.executeCommand(id, params))) throw new Error('The spreadsheet rejected this operation.');
}

function styleOf(book: IWorkbookData, value: unknown): IStyleData {
  return (typeof value === 'string' ? book.styles?.[value] : value) as IStyleData ?? {};
}
export function inspectSpreadsheet(workbook: unknown, untrusted: unknown): Record<string, unknown> {
  const book = validateData('univer', { workbook }).workbook as unknown as IWorkbookData;
  const options = spreadsheetInspectSchema.parse(untrusted);
  if (options.kind === 'capabilities') return boundedQueryResult({ operations: z.toJSONSchema(spreadsheetOperationSchema),
    limits: { maxWorksheets: 20, maxRows: MAX_ROWS, legacyRowsWithHeader: MAX_ROWS + 1, maxColumns: MAX_COLUMNS,
      maxDocumentBytes: MAX_SPREADSHEET_BYTES, maxCellsPerOperation: 1000, maxRangeCells: 10000 },
    formulaPolicy: 'Native commands maintain references. Array/data-table/OOXML shared metadata changes are rejected.',
    sourcePolicy: 'Source files support cell contents and basic formatting only; save a copy for structural changes.' });
  if (options.kind === 'resources') return boundedQueryResult({ resources: (book.resources ?? []).map(item => ({ name: item.name,
    bytes: new TextEncoder().encode(item.data).byteLength })) });
  if (options.kind === 'sheets') return boundedQueryResult({ sheets: book.sheetOrder.map(id => ({ id, name: book.sheets[id].name,
    rowCount: book.sheets[id].rowCount, columnCount: book.sheets[id].columnCount, hidden: book.sheets[id].hidden ?? 0,
    freeze: book.sheets[id].freeze, tabColor: book.sheets[id].tabColor, mergeCount: book.sheets[id].mergeData?.length ?? 0 })) });
  if (!options.sheetId) throw new Error('Range inspection requires sheetId.');
  const sheet = getOperationSheet(book, options.sheetId);
  const range = options.range ?? { startRow: 0, endRow: Math.min(19, sheet.rowCount! - 1), startColumn: 0, endColumn: Math.min(9, sheet.columnCount! - 1) };
  if (range.startRow > range.endRow || range.startColumn > range.endColumn || range.endRow >= sheet.rowCount! || range.endColumn >= sheet.columnCount!) throw new Error('Range is outside worksheet bounds.');
  const values = readRange(book, readRangeSchema.parse({ sheetId: options.sheetId, startRow: range.startRow, startColumn: range.startColumn,
    rowCount: range.endRow - range.startRow + 1, columnCount: range.endColumn - range.startColumn + 1 }));
  const styles = values.cells.map((row, r) => row.map((_cell, c) => {
    const rowIndex = range.startRow + r, column = range.startColumn + c;
    return { ...styleOf(book, sheet.defaultStyle),
      ...styleOf(book, sheet.rowData?.[rowIndex]?.s), ...styleOf(book, sheet.columnData?.[column]?.s),
      ...styleOf(book, sheet.cellData?.[rowIndex]?.[column]?.s) };
  }));
  return boundedQueryResult({ ...values, styles, styleResolution: 'Base styles: sheet, row, column, cell. Conditional formatting and dynamic range themes are excluded.',
    mergeData: (sheet.mergeData ?? []).filter(merge => overlaps(range, merge)), freeze: sheet.freeze,
    rowData: Object.fromEntries(Object.entries(sheet.rowData ?? {}).filter(([index]) => Number(index) >= range.startRow && Number(index) <= range.endRow)),
    columnData: Object.fromEntries(Object.entries(sheet.columnData ?? {}).filter(([index]) => Number(index) >= range.startColumn && Number(index) <= range.endColumn)),
    hidden: sheet.hidden ?? 0 });
}
