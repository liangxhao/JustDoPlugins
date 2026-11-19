import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { workbookFeatureResources } from './workbook-features';

const stable = (value: unknown): string => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().filter(key => item[key] !== undefined).map(key => [key, item[key]]))
    : item);

/** Plain source saves must preserve the editable document, not flatten it silently. */
export function assertDelimitedSourceSupport(before: IWorkbookData, current: IWorkbookData): void {
  const reject = () => {
    throw new Error('CSV/TSV source saving supports values only. Save a local copy or export workbook JSON to preserve formulas, formatting and rules. / CSV/TSV 源文件仅支持保存单元格值，请保存本地副本或工作簿 JSON 以保留公式、格式和规则。');
  };
  if (current.sheetOrder.length !== 1 || before.sheetOrder.length !== 1) reject();
  if (stable(workbookFeatureResources(before)) !== stable(workbookFeatureResources(current))) reject();
  const baseline = before.sheets[before.sheetOrder[0]], sheet = current.sheets[current.sheetOrder[0]];
  for (const key of ['name', 'mergeData', 'freeze', 'rowData', 'columnData', 'defaultStyle', 'defaultColumnWidth', 'defaultRowHeight', 'hidden', 'rightToLeft'] as const) {
    if (stable(baseline[key]) !== stable(sheet[key])) reject();
  }
  const style = (book: IWorkbookData, value: unknown) =>
    typeof value === 'string' ? book.styles?.[value] ?? {} : value ?? {};
  for (const [row, cells] of Object.entries(sheet.cellData ?? {})) {
    for (const [column, cell] of Object.entries(cells ?? {}) as [string, ICellData | null][]) {
      if (!cell) continue;
      if (cell.f || cell.si) reject();
      const original = baseline.cellData?.[Number(row)]?.[Number(column)];
      if (stable(style(before, original?.s)) !== stable(style(current, cell.s))) reject();
      if (cell.p?.body?.textRuns?.some(run => run.ts && Object.keys(run.ts).length > 0)) reject();
    }
  }
}

/** Bound scans by stored cells, without spreading a large sheet into call arguments. */
export function usedSheetBounds(cells: IWorksheetData['cellData'] | undefined) {
  let lastRow = -1, lastColumn = -1;
  for (const [row, values] of Object.entries(cells ?? {})) {
    lastRow = Math.max(lastRow, Number(row));
    for (const column of Object.keys(values ?? {})) lastColumn = Math.max(lastColumn, Number(column));
  }
  return { lastRow, lastColumn };
}
