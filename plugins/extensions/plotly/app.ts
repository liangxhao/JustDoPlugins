import { MAX_DOCUMENT_BYTES } from '../../../shared/contracts';
import { tablePlot } from './table';
import { mountApp } from '../../../shared/ui';
import { createPlotEditor } from './editor';
import { isValidatedFigure, PLOT_FILE_EXTENSIONS, plotPatchSchema, plotQuerySchema, validateFigure } from './figure';
import { calibrationPlot } from './sample';
import './library.css';

function message(zh: string, en: string) {
  return new Error(document.documentElement.lang === 'zh' ? zh : en);
}

mountApp('Plotly', (container, changed, app, _initial, _context, _run, signal) =>
  createPlotEditor(container, changed, app, signal), {
  kind: 'plotly',
  browserProxy: true,
  parseDocument: validateFigure,
  immutableSnapshot: isValidatedFigure,
  applySchema: plotPatchSchema,
  querySchema: plotQuerySchema,
  accept: PLOT_FILE_EXTENSIONS.join(','),
  maxFileBytes: MAX_DOCUMENT_BYTES,
  sample: calibrationPlot,
  exportFormats: [
    { value: 'svg', zh: 'SVG · 原生', en: 'SVG · Native' },
    { value: 'svg-vector', zh: '纯矢量 SVG · 按输出分辨率描摹嵌图', en: 'Vector SVG · Trace images at output resolution' },
    { value: 'png', zh: 'PNG', en: 'PNG' },
    { value: 'jpeg', zh: 'JPEG', en: 'JPEG' },
    { value: 'webp', zh: 'WebP', en: 'WebP' },
    { value: 'json', zh: 'JSON · 完整图表', en: 'JSON · Full figure' },
  ],
  async importFile(file, signal) {
    const extension = PLOT_FILE_EXTENSIONS.find(item => file.name.toLowerCase().endsWith(item));
    if (!extension) throw message('不支持的图表文件格式。', 'Unsupported figure file format.');
    signal.throwIfAborted();
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw message('请导入 UTF-8 编码的文件。', 'Import a UTF-8 encoded file.');
    }
    if (extension === '.csv' || extension === '.tsv')
      return { data: await tablePlot(text, extension === '.csv' ? ',' : '\t', signal) };
    // mountApp validates both picker and authorized workspace inputs with validateData.
    try {
      return { data: JSON.parse(text) };
    } catch {
      throw message('无法解析图表 JSON，请检查格式。', 'Could not parse figure JSON. Check its syntax.');
    }
  },
});
