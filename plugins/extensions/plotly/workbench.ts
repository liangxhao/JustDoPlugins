import { base64FromBytes } from '../../../shared/file-contracts';
import { type Figure, validateFigure } from './figure';
import { tr, button } from './inspector';
import type { Resources } from './network';
import { runScript } from './script';
import { tablePlot } from './table';
import { publicUrl, tileSources } from './tiles';

async function imported(file: Blob, format: string, figure: Figure, signal: AbortSignal) {
  if (format === 'image') {
    const source = 'data:' + file.type + ';base64,' + base64FromBytes(new Uint8Array(await file.arrayBuffer()));
    const images = figure.layout?.images ?? [];
    if (!Array.isArray(images)) throw new Error('Invalid layout.images');
    return validateFigure({ ...figure, layout: { ...figure.layout, images: [...images, {
      source, xref: 'paper', yref: 'paper', x: 0, y: 1, sizex: 1, sizey: 1, layer: 'below',
    }] } });
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  if (format === 'csv' || format === 'tsv')
    return validateFigure(await tablePlot(text, format === 'csv' ? ',' : '\t', signal));
  if (format === 'geojson') {
    const geojson = JSON.parse(text);
    const list = geojson?.type === 'FeatureCollection' ? geojson.features : [geojson];
    if (!Array.isArray(list) || !list.length || list.length > 100000)
      throw new Error(tr('无效的 GeoJSON 要素集', 'Invalid GeoJSON features'));
    return validateFigure({ data: [{ type: 'choropleth', geojson,
      locations: list.map((f, i) => f.id ?? (f.id = i)), z: list.map((_, i) => i),
    }], layout: { geo: { fitbounds: 'locations' } } });
  }
  return validateFigure(JSON.parse(text));
}

export function sources(figure: Figure) {
  return Array.from(new Set(Object.entries(figure.layout ?? {}).flatMap(([name, map]) =>
    /^map\d*$/.test(name) ? tileSources(map as Record<string, unknown>) : [])));
}

export function workbench(root: HTMLElement, life: AbortSignal, allowed: Set<string>,
  request: Resources, dedicated: boolean,
  authorize: (urls: string[], signal: AbortSignal) => Promise<void>,
  current: () => Figure, apply: (next: Figure, current: () => boolean) => Promise<void>, redraw: () => Promise<void>) {
  const dialog = document.createElement('dialog');
  dialog.className = 'plot-workbench';
  const title = document.createElement('strong');
  const notice = document.createElement('p');
  const url = document.createElement('input');
  url.placeholder = 'https://…';
  url.type = 'url';
  url.autocomplete = 'off';
  const format = document.createElement('select');
  const code = document.createElement('textarea');
  code.spellcheck = false;
  code.maxLength = 64 * 1024;
  code.value = 'const x = Array.from({ length: 101 }, (_, i) => i / 10);\nconst y = x.map(t => Math.exp(-t / 3) * Math.cos(4 * t));\nPlotly.newPlot("plot", [{ x, y, mode: "lines" }], {\n  title: { text: "Damped oscillation" }\n});';
  const status = document.createElement('output');
  const controls = document.createElement('div');
  const list = document.createElement('pre');
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.js,.mjs,.txt';
  input.hidden = true;
  let active: AbortController | undefined;
  let base: Figure;
  const close = button('dismiss', '', () => dialog.close());
  const run = button('execute', '', () => start(async signal => {
    const result = await runScript(code.value, base, signal);
    await update(result, signal);
  }));
  const load = button('fetch', '', () => start(async signal => {
    const kind = format.value;
    if (!publicUrl(url.value.trim()))
      throw new Error(tr('请输入不含凭据的 HTTPS 网址', 'Enter an HTTPS URL without credentials'));
    const file = await request.download(url.value.trim(), kind === 'js' ? code.maxLength : 8 * 1024 * 1024,
      AbortSignal.any([signal, AbortSignal.timeout(dedicated ? 80000 : 20000)]));
    if (kind === 'js') await showCode(file, signal);
    else await update(await imported(file, kind, base, signal), signal);
  }));
  const local = button('local-script', '', () => input.click());
  input.onchange = () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) start(signal => showCode(file, signal));
  };
  const tiles = button('tiles', '', () => start(async signal => {
    check(signal);
    const before = Array.from(allowed);
    const templates = before.length ? [] : sources(base);
    await authorize(templates, signal);
    check(signal);
    allowed.clear();
    for (const template of templates) allowed.add(template);
    try { await redraw(); check(signal); }
    catch (error) {
      allowed.clear();
      for (const template of before) allowed.add(template);
      if (!life.aborted) await redraw();
      throw error;
    }
    dialog.close();
  }));
  async function showCode(file: Blob, signal: AbortSignal) {
    if (file.size > code.maxLength) throw new Error('JavaScript > 64 KiB');
    const text = await file.text();
    check(signal);
    code.value = text;
    show(true);
    status.textContent = tr('请检查脚本后再运行', 'Review the script before running it');
  }
  function check(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!dialog.open || base !== current()) throw new Error(tr('图表已变化，请重新打开', 'Figure changed. Reopen the dialog.'));
  }
  async function update(next: Figure, signal: AbortSignal) {
    check(signal);
    const original = base;
    await apply(next, () => dialog.open && !signal.aborted && original === current());
    if (!signal.aborted) dialog.close();
  }
  function start(task: (signal: AbortSignal) => Promise<void>) {
    if (active || !dialog.open) return;
    const controller = active = new AbortController();
    const signal = AbortSignal.any([controller.signal, life]);
    status.textContent = tr('处理中…', 'Working…');
    controls.inert = true;
    code.readOnly = true;
    url.disabled = format.disabled = true;
    void task(signal).catch(error => {
      if (!signal.aborted) status.textContent = error instanceof TypeError && code.hidden
        ? tr('加载失败，请检查地址、代理、跨域权限和资源格式。', 'Failed to load. Check the URL, proxy, CORS permissions and format.')
        : String(error.message ?? error).slice(0, 320);
    }).finally(() => {
      if (active !== controller) return;
      active = undefined;
      controls.inert = code.readOnly = url.disabled = format.disabled = false;
    });
  }
  controls.append(local, run, load, tiles);
  dialog.append(title, close, notice, format, url, list, code, input, status, controls);
  dialog.onclose = () => {
    if (dialog.open) return;
    base = { data: [] };
    active?.abort();
    url.value = '';
  };
  root.append(dialog);
  function show(script: boolean) {
    if (!dialog.open && active) return;
    base = current();
    const templates = sources(base);
    title.textContent = script ? 'JavaScript' : tr('网络资源', 'Online resources');
    notice.textContent = script
      ? tr('在隔离环境中编辑 figure 副本。返回图表或调用 Plotly.newPlot / react。', 'Edit a copy of figure in isolation. Return a figure or call Plotly.newPlot / react.')
      : (dedicated
        ? tr('使用宿主的浏览器专属代理设置。', 'Uses the host’s dedicated browser proxy settings. ')
        : tr('宿主未提供专属代理，将使用窗口网络设置。', 'No dedicated proxy support. Uses window network settings. ')) +
        tr('请使用支持跨域的 HTTPS 地址。导入数据会替换当前图表，图片会添加为背景。', 'Use a CORS-enabled HTTPS URL. Imported data replaces the plot. Images add a background.');
    code.hidden = local.hidden = run.hidden = !script;
    url.hidden = format.hidden = load.hidden = script;
    list.hidden = tiles.hidden = script || (!templates.length && !allowed.size);
    list.textContent = tr('浏览或导出时向以下服务发送瓦片坐标。', 'Viewing or exporting sends tile coordinates to these services.') + '\n' + templates.join('\n');
    format.replaceChildren();
    for (const [value, label] of [['json', 'Figure JSON'], ['csv', 'CSV'], ['tsv', 'TSV'], ['geojson', 'GeoJSON'],
      ['image', 'PNG / JPEG / WebP'], ['js', 'JavaScript']]) format.add(new Option(label, value));
    tiles.textContent = allowed.size ? tr('断开底图', 'Disconnect tiles') : tr('连接以上瓦片', 'Connect tiles');
    local.textContent = tr('打开脚本', 'Open script');
    load.textContent = tr('加载网址', 'Load URL');
    close.textContent = tr('关闭', 'Close');
    run.textContent = tr('运行并应用', 'Run and apply');
    code.setAttribute('aria-label', 'JavaScript');
    url.setAttribute('aria-label', 'URL');
    format.setAttribute('aria-label', tr('资源类型', 'Resource type'));
    status.textContent = '';
    if (!dialog.open) dialog.showModal();
    (script ? code : url).focus();
  }
  return show;
}
