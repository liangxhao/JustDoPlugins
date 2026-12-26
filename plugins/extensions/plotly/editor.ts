import type { App } from '@modelcontextprotocol/ext-apps';
import type { Plot } from 'plotly.js-strict-dist-min';

import { isReadOnlyAppView } from '../../../shared/app-presentation';
import { base64FromBytes } from '../../../shared/file-contracts';
import type { Editor } from '../../../shared/ui';
import { applyPlotPatch, cloneFigureValue, type Figure, figureBytes, queryFigure, summarizeFigure, validateFigure } from './figure';
import { engine, prepareMaps, prepareResources } from './engine';
import { button, inspector, type Panel, tr } from './inspector';
import { vectorSvg } from './vector';
import { authorizeTiles, resourceFetch, usesBrowserProxy } from './network';
import { sources, workbench } from './workbench';
import './app.css';

type Dict = Record<string, unknown>;

// Read only attributes named by the public event. Plotly mutates its own input,
// including implicit defaults that should never be serialized as user edits.
function capture(target: Dict, source: Dict, changes: Dict) {
  for (const key of new Set(Object.keys(changes).map(key => key.split(/[.[]/)[0]))) {
    if (!key || key.startsWith('_') || key === 'constructor' || key === 'prototype') continue;
    if (source[key] === undefined) delete target[key];
    else {
      const copy = JSON.parse(JSON.stringify(source[key]));
      if (/^map\d*$/.test(key) && copy) {
        const original = target[key] as Dict | undefined;
        for (const field of ['style', 'layers']) {
          if (original?.[field] === undefined) delete copy[field];
          else copy[field] = original[field];
        }
      }
      target[key] = copy;
    }
  }
}

export async function createPlotEditor(
  container: HTMLElement, changed: (phase?: 'draft' | 'cancel') => void, app: App, signal: AbortSignal,
): Promise<Editor> {
  const request = resourceFetch(app);
  const Plotly = await engine(request);
  signal.throwIfAborted();
  const readOnly = () => isReadOnlyAppView(app);
  const root = document.createElement('section');
  root.className = 'plot-editor';
  const tools = document.createElement('div');
  tools.className = 'plot-tools';
  const view = document.createElement('div');
  view.className = 'plot-view';
  const graph = document.createElement('div') as Plot;
  graph.className = 'plot-canvas';
  view.append(graph);
  const aside = document.createElement('aside');
  const fields = document.createElement('div');
  const actions = document.createElement('div');
  actions.className = 'plot-actions';
  const message = document.createElement('div');
  message.className = 'plot-message';
  message.setAttribute('role', 'alert');
  aside.append(fields, actions);
  root.append(tools, view, aside, message);
  container.append(root);

  let figure: Figure = { data: [] };
  let panel: Panel | undefined;
  let index = 0;
  let readDraft: (() => unknown) | undefined;
  let pending = false, disposed = false, busy = false, mounted = false;
  let editing = false, playing = false, directInput = false;
  let endPlayback: (() => void) | undefined;
  let rejectedEdit: Error | undefined;
  let resizing: Promise<void> | undefined;
  let renderedLocale = '';
  let resizeFrame = 0, resizePending = false;
  const back: Figure[] = [], forward: Figure[] = [];
  function remember(stack: Figure[], value: Figure) {
    // Aim for a small working set even for dense arrays and large surfaces.
    stack.push(value);
    let total = 0;
    for (let i = stack.length - 1; i >= 0; i--) {
      total += figureBytes(stack[i]) * 2;
      if (stack.length - i > 30 || total > 32 * 1024 * 1024) {
        stack.splice(0, i + 1);
        break;
      }
    }
  }
  function check() {
    signal.throwIfAborted();
    if (disposed) throw new Error('Editor closed.');
  }
  function writable() {
    check();
    if (readOnly()) throw new Error('Read only.');
  }
  function feedback(error: unknown) {
    if (!disposed) message.textContent = error instanceof Error ? error.message.slice(0, 240) : tr('绘图失败', 'Plot failed');
  }
  function run(task: () => Promise<void>) {
    void task().catch(feedback);
  }
  function refresh() {
    aside.hidden = !panel || readOnly();
    tools.hidden = readOnly();
    graph.inert = pending || busy || playing;
    edit.disabled = script.disabled = online.disabled = pending || playing;
    const urls = sources(figure);
    online.textContent = tr('网络', 'Online') + (urls.some(url => !allowed.has(url)) ? ' •' : '');
    online.setAttribute('aria-pressed', String(allowed.size > 0));
    edit.setAttribute('aria-pressed', String(editing));
    play.hidden = !figure.frames?.length;
    play.disabled = pending;
    play.textContent = playing ? tr('停止', 'Stop') : tr('播放', 'Play');
    tools.inert = busy;
    aside.inert = busy || playing;
    undo.disabled = pending || playing || !back.length;
    redo.disabled = pending || playing || !forward.length;
    for (const [key, el] of tabs) {
      el.setAttribute('aria-pressed', String(panel === key));
      el.disabled = pending || playing;
    }
    for (const el of fields.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button:not([data-field]),select:not([name])')) {
      if (pending && !el.disabled) { el.disabled = true; el.dataset.pending = ''; }
      else if (!pending && el.hasAttribute('data-pending')) { el.disabled = false; delete el.dataset.pending; }
    }
  }
  function rebuild() {
    check();
    const scroll = fields.scrollTop;
    readDraft = undefined;
    fields.replaceChildren();
    if (panel && !readOnly()) {
      index = Math.max(0, Math.min(index, figure.data.length - 1));
      readDraft = inspector(fields, panel, figure, index, i => {
        index = i;
        rebuild();
      }, (data, selectedIndex) => run(async () => {
        index = selectedIndex ?? data.length - 1;
        await replace(validateFigure({ ...figure, data }));
      }));
      fields.scrollTop = scroll;
    }
    refresh();
  }
  function tab(key: Panel) {
    if (pending) return;
    panel = panel === key ? undefined : key;
    fields.scrollTop = 0;
    rebuild();
  }
  const allowed = new Set<string>();
  const show = workbench(root, signal, allowed, request, usesBrowserProxy(app),
    (templates, signal) => authorizeTiles(app, templates, signal), () => figure, (next, unchanged) => {
    if (pending || playing || directInput) throw new Error(tr('请先完成编辑', 'Finish editing first'));
    return replace(next, 'edit', unchanged);
  }, () => exclusive(async () => {
    writable();
    mounted = false;
    await draw(figure);
  }));
  const script = button('script', 'JS', () => show(true));
  const online = button('online', '', () => show(false));
  const undo = button('undo', '', () => run(() => replace(back.at(-1)!, 'undo')));
  const redo = button('redo', '', () => run(() => replace(forward.at(-1)!, 'redo')));
  const edit = button('edit', '', () => run(async () => {
    writable();
    editing = !editing;
    await exclusive(() => draw(figure));
  }));
  const play = button('play', '', () => run(async () => {
    writable();
    if (playing) {
      endPlayback?.();
      return;
    }
    const stop = new Promise<void>(resolve => { endPlayback = resolve; });
    playing = true;
    refresh();
    try {
      await resizing;
      check();
      await Promise.race([stop, Plotly.animate(graph, null, {
        mode: 'immediate', transition: { duration: 200 }, frame: { duration: 400, redraw: true },
      })]);
    } finally {
      endPlayback = undefined;
      playing = false;
      // Frames preview a saved timeline. Return to its base data before allowing edits.
      if (!disposed && !signal.aborted) await exclusive(() => draw(figure));
    }
  }));
  const tabs = (['traces', 'layout', 'json'] as const).map(key => [key, button(key, '', () => tab(key))] as const);
  const apply = button('apply', '', () => run(async () => {
    await commit();
    if (root.clientWidth <= 620) { panel = undefined; rebuild(); }
  }));
  const cancel = button('cancel', '', () => {
    if (pending) changed('cancel');
    pending = false;
    panel = undefined;
    message.textContent = '';
    rebuild();
  });
  actions.append(cancel, apply);
  tools.append(...tabs.map(([, el]) => el), edit, play, script, online, undo, redo);
  root.onkeydown = event => {
    if (busy || pending || readOnly() || event.isComposing || !(event.ctrlKey || event.metaKey) ||
        (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]'))) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    (key === 'y' || event.shiftKey ? redo : undo).click();
  };
  function localize() {
    tabs[0][1].textContent = tr('数据系列', 'Traces');
    tabs[1][1].textContent = tr('排版', 'Layout');
    tabs[2][1].textContent = 'JSON';
    edit.textContent = tr('图内编辑', 'Edit in plot');
    edit.title = tr('直接修改图题、轴标题、图例和标注', 'Edit titles, legend labels and annotations on the plot');
    undo.textContent = tr('撤销', 'Undo');
    redo.textContent = tr('重做', 'Redo');
    apply.textContent = tr('应用', 'Apply');
    cancel.textContent = tr('取消', 'Cancel');
  }
  fields.oninput = event => {
    if (event.target instanceof HTMLSelectElement && !event.target.name) return;
    pending = true;
    rejectedEdit = undefined;
    message.textContent = '';
    refresh();
    changed('draft');
  };
  graph.oninput = () => {
    if (editing && !readOnly() && !busy && graph.querySelector('[contenteditable]:focus')) {
      directInput = true;
      rejectedEdit = undefined;
      changed('draft');
    }
  };
  graph.onkeydown = e => {
    if (e.key === 'Escape') {
      if (directInput) changed('cancel');
      directInput = false;
      if (resizePending) resize();
    }
  };
  function record(next: Figure, mode: 'undo' | 'redo' | 'edit' | 'agent') {
    if (mode === 'undo') back.pop();
    else if (mode === 'redo') forward.pop();
    else forward.length = 0;
    remember(mode === 'undo' ? forward : back, figure);
    figure = next;
    const urls = sources(next);
    for (const url of allowed) if (!urls.includes(url)) allowed.delete(url);
    pending = false;
    message.textContent = '';
    rebuild();
    if (mode !== 'agent') changed();
  }
  function native(edit: (next: Figure) => void) {
    if (disposed || busy || playing || pending || readOnly() || signal.aborted) return;
    try {
      const next = { ...figure, layout: { ...figure.layout }, data: [...figure.data] };
      edit(next);
      record(validateFigure(next), 'edit');
      directInput = false;
      rejectedEdit = undefined;
      if (resizePending) resize();
    } catch (error) {
      if (directInput) {
        changed('cancel');
        rejectedEdit = error instanceof Error ? error : new Error('Invalid plot edit.');
      }
      directInput = false;
      mounted = false;
      feedback(error);
      run(() => exclusive(() => draw(figure)));
    }
  }
  async function draw(next: Figure) {
    await prepareResources(next);
    check();
    const locale = tr('zh-CN', 'en');
    const full = !mounted || Boolean(figure.frames?.length || next.frames?.length);
    const layout: Dict = { ...next.layout };
    prepareMaps(next, layout, allowed);
    if (!layout.margin) layout.margin = { t: 64, b: 55, l: 60, r: 38 };
    // A single explicit dimension must not freeze the other on sidebar resize.
    if (layout.width && !layout.height) layout.height = Math.max(10, view.clientHeight);
    if (layout.height && !layout.width) layout.width = Math.max(10, view.clientWidth);
    const config = {
      displaylogo: false, responsive: false, showLink: false, showSendToCloud: false,
      topojsonURL: location.origin + location.pathname + '/',
      locale, displayModeBar: 'hover', editable: editing && !readOnly(),
      ...next.config,
      modeBarButtonsToRemove: ['toImage', 'sendDataToCloud'],
      modeBarButtonsToAdd: readOnly() ? [] : ['drawline', 'drawrect', 'drawcircle', 'drawopenpath', 'drawclosedpath', 'eraseshape'],
      edits: { annotationPosition: !readOnly(), legendPosition: !readOnly(), shapePosition: !readOnly() },
    };
    const sameData = !full && next.data.length === figure.data.length &&
      next.data.every((trace, i) => trace === figure.data[i]);
    // Keep Plotly's mutable copy separate. Reusing its unchanged data lets react
    // retain calculated arrays, WebGL buffers and the current native selection.
    const spec = { layout: cloneFigureValue(layout), config,
      data: sameData ? graph.data : cloneFigureValue(next.data),
      frames: next.frames && cloneFigureValue(next.frames) };
    await (full ? Plotly.newPlot(graph, spec) : Plotly.react(graph, spec));
    check();
    renderedLocale = locale;
    mounted = true;
    if (full) {
      graph.on('plotly_relayout', changes => {
        if (Object.keys(changes).every(key => key === 'autosize' || key === 'width' || key === 'height')) return;
        native(next => capture(next.layout!, graph.layout, changes));
      });
      function restyle(next: Figure, update?: [Dict, number[]]) {
        if (update) {
          const [changes, indices] = update;
          for (const i of indices) capture(next.data[i] = { ...next.data[i] }, graph.data[i], changes);
        } else {
          graph.data.forEach((trace, i) => {
            if (trace.type === 'table') capture(next.data[i] = { ...next.data[i] }, trace, { columnorder: true });
          });
        }
      }
      graph.on('plotly_restyle', update => native(next => restyle(next, update)));
      graph.on('plotly_update', update => native(next => {
        if (update.data) restyle(next, update.data);
        if (update.layout) capture(next.layout!, graph.layout, update.layout);
      }));
    }
  }
  function resize() {
    if (disposed || !mounted || !view.clientWidth || !view.clientHeight) return;
    if (busy || directInput || playing || resizing) { resizePending = true; return; }
    resizePending = false;
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      if (disposed) return;
      if (busy || directInput || playing) { resizePending = true; return; }
      const { width, height } = figure.layout ?? {};
      if (width && height) return;
      const dimensions = !width && !height ? { autosize: true } :
        width ? { height: view.clientHeight } : { width: view.clientWidth };
      resizing = Plotly.relayout(graph, dimensions).then(() => {}, feedback).finally(() => {
        resizing = undefined;
        if (resizePending) resize();
      });
    });
  }
  async function exclusive<T>(work: () => Promise<T>): Promise<T> {
    check();
    if (busy) throw new Error(tr('请等待绘图完成', 'Wait for the plot to finish'));
    busy = true;
    refresh();
    try {
      await resizing;
      check();
      const result = await work();
      check();
      return result;
    } finally {
      busy = false;
      if (disposed) Plotly.purge(graph);
      else {
        refresh();
        if (resizePending) { resizePending = false; resize(); }
      }
    }
  }
  async function replace(next: Figure, mode: 'undo' | 'redo' | 'edit' | 'agent' = 'edit', unchanged = () => true) {
    writable();
    await exclusive(async () => {
      try {
        await draw(next);
        writable();
        if (!unchanged()) throw new Error('CONFLICT: Editor changed while rendering.');
      } catch (error) {
        if (!disposed && !signal.aborted) {
          mounted = false;
          await draw(figure);
        }
        throw error;
      }
      record(next, mode);
    });
  }
  async function commit() {
    check();
    if (playing) throw new Error(tr('请先停止播放', 'Stop playback first'));
    if (rejectedEdit) {
      const error = rejectedEdit;
      rejectedEdit = undefined;
      throw error;
    }
    if (busy) throw new Error(tr('请等待绘图完成', 'Wait for the plot to finish'));
    if (directInput) {
      const input = graph.querySelector<HTMLElement>('[contenteditable]:focus');
      input?.blur();
      await new Promise(resolve => setTimeout(resolve, 0));
      check();
      if (rejectedEdit) {
        const error = rejectedEdit;
        rejectedEdit = undefined;
        throw error;
      }
      if (directInput) throw new Error(tr('请先完成图内文字编辑', 'Finish editing the plot text first'));
    }
    if (pending && readDraft) await replace(validateFigure(readDraft()));
  }
  const size = new ResizeObserver(resize);
  let language = document.documentElement.lang;
  const locale = new MutationObserver(() => {
    if (language === document.documentElement.lang) return;
    language = document.documentElement.lang;
    localize();
    if (!pending && !busy && !disposed && !directInput && !playing) {
      rebuild();
      if (renderedLocale !== tr('zh-CN', 'en')) run(() => exclusive(() => draw(figure)));
    }
  });
  return {
    async load(doc) {
      figure = validateFigure(doc.data);
      if (!figure.data.length && !readOnly()) panel = 'traces';
      localize();
      rebuild();
      await exclusive(() => draw(figure));
      size.observe(view);
      locale.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    },
    commitEdit: commit,
    async snapshot() { await commit(); return figure; },
    async describe(snapshot) { return summarizeFigure(snapshot ?? figure); },
    async query(input) { await commit(); return queryFigure(figure, input); },
    async apply(patch, unchanged) {
      if (pending || playing || directInput || root.querySelector('dialog[open]') || !unchanged()) throw new Error('CONFLICT: Read the current figure again.');
      await replace(applyPlotPatch(figure, patch), 'agent', unchanged);
    },
    async exportFile(format = 'svg') {
      await commit();
      if (format === 'json') return { text: JSON.stringify(figure), extension: 'json', mimeType: 'application/json' };
      if (!['svg', 'svg-vector', 'png', 'jpeg', 'webp'].includes(format)) throw new Error('Invalid image format.');
      return exclusive(async () => {
        const options = {
          format: format === 'svg-vector' ? 'svg' : format,
          width: figure.layout?.width ?? Math.min(4096, Math.max(320, view.clientWidth)),
          height: figure.layout?.height ?? Math.min(4096, Math.max(240, view.clientHeight)),
          scale: 1, imageDataOnly: true,
        };
        const image = format === 'svg-vector'
          ? await vectorSvg(Plotly, graph, figure, options, check)
          : await Plotly.toImage(graph, options);
        return options.format === 'svg'
          ? { blob: base64FromBytes(new TextEncoder().encode(image)), extension: 'svg', mimeType: 'image/svg+xml' }
          : { blob: image, extension: format, mimeType: 'image/' + format };
      });
    },
    async dispose() {
      disposed = true;
      root.querySelector('dialog')?.close();
      endPlayback?.();
      size.disconnect();
      locale.disconnect();
      cancelAnimationFrame(resizeFrame);
      Plotly.purge(graph);
      root.remove();
      back.length = forward.length = 0;
    },
  };
}
