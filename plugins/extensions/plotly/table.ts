import { MAX_DOCUMENT_BYTES } from '../../../shared/contracts';
import { csvRows } from '../../../shared/csv';
function message(zh: string, en: string) {
  return new Error(document.documentElement.lang === 'zh' ? zh : en);
}

export async function tablePlot(text: string, separator: ',' | '\t', signal: AbortSignal) {
  const rows = csvRows(text, MAX_DOCUMENT_BYTES, separator);
  const headers = rows.next().value;
  if (!headers || headers.length < 2 || headers.some(name => !name.trim()) ||
      new Set(headers).size !== headers.length)
    throw message('表格需要至少两列且表头非空、唯一。', 'Provide at least two columns with distinct, nonempty headers.');
  const columns = headers.map(() => [] as (number | string | null)[]);
  const x = columns[0];
  const numeric = /^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  for (const row of rows) {
    if (row.length > headers.length) throw message('数据列数超过表头。', 'Row has more columns than the header.');
    if ((x.length + 1) * columns.length > 2_000_000)
      throw message('请将表格缩减至 200 万个数据单元格以内。', 'Limit the table to two million data cells.');
    for (let i = 0; i < columns.length; i++) {
      const cell = row[i]?.trim();
      const value = Number(cell);
      columns[i].push(!cell ? null : numeric.test(cell) && Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value)) ? value : cell);
    }
    // Keep long imports cancellable without holding a second row-oriented copy.
    if (x.length % 4096 === 0) {
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
    }
  }
  if (!x.length) throw message('表格至少需要一行数据。', 'Include at least one data row.');
  if (new TextEncoder().encode(JSON.stringify(x)).length * (headers.length - 1) > MAX_DOCUMENT_BYTES)
    throw message('展开横轴数据后图表过大，请减少列数。', 'Repeated x values exceed the figure size limit. Import fewer columns.');
  return {
    data: headers.slice(1).map((name, i) => ({
      type: 'scatter', mode: x.length <= 100 ? 'lines+markers' : 'lines', name, x, y: columns[i + 1],
    })),
    layout: { xaxis: { title: { text: headers[0] }, automargin: true } },
  };
}
