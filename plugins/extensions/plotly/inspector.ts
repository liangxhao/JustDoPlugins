import { arrayField } from './array-field';
import type { Figure } from './figure';
import { example, traceChoices } from './trace-catalog';

type Dict = Record<string, unknown>;
type FieldKind = 'text' | 'number' | 'array' | 'color' | 'boolean' | 'trace' | 'interval' | string[];
export type Panel = 'traces' | 'layout' | 'json';
export const tr = (zh: string, en: string) => document.documentElement.lang === 'zh' ? zh : en;
const openSections = new WeakMap<HTMLElement, Map<string, boolean>>();

function object(value: unknown): Dict {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Dict : {};
}

export function button(name: string, label: string, click: () => void) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'plot-' + name;
  element.textContent = label;
  element.onclick = click;
  return element;
}

const coordinates: Record<string, string> = {
  scatter3d: 'x y z', surface: 'x y z', heatmap: 'x y z', contour: 'x y z', image: 'z',
  mesh3d: 'x y z i j k intensity', cone: 'x y z u v w', streamtube: 'x y z u v w',
  isosurface: 'x y z value', volume: 'x y z value', quiver: 'x y u v',
  pie: 'labels values', funnelarea: 'labels values', treemap: 'labels parents values',
  sunburst: 'labels parents values', icicle: 'labels parents values', waterfall: 'x y measure',
  table: 'header.values cells.values', sankey: 'node.label link.source link.target link.value',
  candlestick: 'x open high low close', ohlc: 'x open high low close', indicator: '',
  scattergeo: 'lon lat text', choropleth: 'locations z', scatterpolar: 'r theta',
  scattermap: 'lon lat', densitymap: 'lon lat z', choroplethmap: 'locations z',
  scatterpolargl: 'r theta', barpolar: 'r theta', scatterternary: 'a b c',
  scatterternarygl: 'a b c', scattersmith: 'real imag', carpet: 'a b x y',
  scattercarpet: 'a b', contourcarpet: 'a b z', splom: 'dimensions', parcoords: 'dimensions', parcats: 'dimensions',
};
const spatial = new Set(['scatter3d', 'surface', 'mesh3d', 'cone', 'streamtube', 'isosurface', 'volume']);
const cartesian = new Set(['scatter', 'scattergl', 'bar', 'box', 'violin', 'quiver', 'heatmap', 'contour',
  'histogram', 'histogram2d', 'histogram2dcontour', 'candlestick', 'ohlc', 'image', 'funnel', 'waterfall', 'carpet']);

// Copy only paths edited in this panel. Untouched arrays and traces remain immutable and shared.
export function inspector(
  host: HTMLElement, panel: Panel, figure: Figure, index: number,
  select: (index: number) => void, replace: (data: Dict[], selectedIndex?: number) => void,
) {
  const body = document.createElement('div');
  body.className = 'plot-fields';
  host.replaceChildren(body);
  if (panel === 'json') {
    const source = document.createElement('textarea');
    source.className = 'plot-source';
    source.spellcheck = false;
    source.setAttribute('aria-label', 'Plotly JSON');
    const raw = JSON.stringify(figure);
    source.value = raw.length < 200000 ? JSON.stringify(figure, null, 2) : raw;
    body.append(source);
    return () => JSON.parse(source.value);
  }
  const target = panel === 'layout' ? figure.layout ?? {} : figure.data[index];
  const edits = new Map<string, () => unknown>();
  const states = openSections.get(host) ?? new Map<string, boolean>();
  openSections.set(host, states);
  let group = body;
  function section(zh: string, en: string, initial = false) {
    const key = panel + '.' + en;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = tr(zh, en);
    group = document.createElement('div');
    details.open = states.get(key) ?? initial;
    details.ontoggle = () => { if (details.isConnected) states.set(key, details.open); };
    details.append(summary, group);
    body.append(details);
  }
  function label(text: string, child: HTMLElement) {
    const row = document.createElement('label');
    const caption = document.createElement('span');
    caption.textContent = text;
    row.append(caption, child);
    group.append(row);
    return row;
  }
  function field(path: string, title: string, kind: FieldKind = 'text', name = path) {
    const value = path.split('.').reduce<unknown>((obj, key) => object(obj)[key], target);
    if (kind === 'array' || Array.isArray(value) || (value && typeof value === 'object')) {
      const { box, read } = arrayField(name, title, value, tr);
      if (read) box.oninput = () => edits.set(path, read);
      group.append(box);
      return;
    }
    const choice = Array.isArray(kind) || kind === 'boolean' || kind === 'trace';
    const control = choice ? document.createElement('select') : document.createElement('input');
    control.name = name;
    if (control instanceof HTMLSelectElement) {
      if (kind === 'trace') traceChoices(control);
      else {
        control.add(new Option(tr('自动', 'Auto'), ''));
        if (kind === 'boolean') {
          control.add(new Option(tr('是', 'Yes'), 'true'));
          control.add(new Option(tr('否', 'No'), 'false'));
        } else if (Array.isArray(kind)) {
          for (const option of kind) control.add(new Option(option, option));
        }
      }
    } else if (kind === 'number') {
      control.type = 'number';
      control.step = 'any';
      if (path === 'opacity' || path === 'title.x' || path === 'hole') {
        control.min = '0'; control.max = '1';
      }
      if (path === 'width' || path === 'height') {
        control.min = '10'; control.max = '4096';
      }
    }
    control.value = String(value ?? (kind === 'trace' ? 'scatter' : ''));
    control.oninput = () => edits.set(path, () => {
      const raw = control.value.trim();
      if (!control.checkValidity()) throw new Error(title + ' · ' + control.validationMessage);
      if (!raw) return undefined;
      if (kind === 'number' || (kind === 'interval' && Number.isFinite(Number(raw)))) return Number(raw);
      if (kind === 'boolean' || (path === 'visible' && raw !== 'legendonly')) return raw === 'true';
      return raw;
    });
    const row = label(title, control);
    if (kind === 'color' && control instanceof HTMLInputElement) {
      const color = document.createElement('input');
      color.type = 'color';
      color.setAttribute('aria-label', title + tr(' 拾色器', ' picker'));
      color.value = /^#[\da-f]{6}$/i.test(control.value) ? control.value : '#3851bd';
      color.oninput = event => {
        event.stopPropagation();
        control.value = color.value;
        control.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const wrapper = document.createElement('div');
      wrapper.className = 'plot-color-row';
      row.before(wrapper);
      wrapper.append(row, color);
    }
  }
  function number(path: string, zh: string, en: string) { field(path, tr(zh, en), 'number'); }
  function color(path: string, zh: string, en: string) { field(path, tr(zh, en), 'color'); }
  function yesNo(path: string, zh: string, en: string) { field(path, tr(zh, en), 'boolean'); }
  if (panel === 'layout') {
    section('标题与字体', 'Title and font', true);
    field('title.text', tr('标题', 'Title'), 'text', 'title');
    number('title.font.size', '标题字号', 'Title size');
    number('title.x', '标题位置', 'Title x');
    field('font.family', tr('字体', 'Font family'));
    number('font.size', '字号', 'Font size');
    color('font.color', '文字颜色', 'Text color');
    section('图例与背景', 'Legend and background');
    yesNo('showlegend', '显示图例', 'Show legend');
    field('legend.orientation', tr('图例方向', 'Orientation'), ['h', 'v']);
    number('legend.x', '图例 X', 'Legend x');
    number('legend.y', '图例 Y', 'Legend y');
    color('paper_bgcolor', '纸张颜色', 'Paper color');
    color('plot_bgcolor', '绘图区颜色', 'Plot color');
    if (figure.data.some(t => ['bar','histogram'].includes(String(t.type))))
      field('barmode', tr('柱形排列', 'Bar mode'), ['group','stack','overlay','relative']);
    const hasScene = figure.data.some(t => spatial.has(String(t.type)));
    if (hasScene) {
      section('三维场景', '3D scene', true);
      field('scene.aspectmode', tr('比例', 'Aspect'), ['auto', 'cube', 'data', 'manual']);
      field('scene.camera.projection.type', tr('投影', 'Projection'), ['orthographic', 'perspective']);
      for (const axis of ['x', 'y', 'z']) {
        field('scene.' + axis + 'axis.title.text', axis.toUpperCase() + tr(' 轴标题', ' title'));
        field('scene.camera.eye.' + axis, tr('视点 ', 'Eye ') + axis, 'number');
        field('scene.aspectratio.' + axis, tr('轴比例 ', 'Ratio ') + axis, 'number');
      }
    }
    if (figure.data.some(t => ['scattergeo', 'choropleth'].includes(String(t.type)))) {
      section('地理底图', 'Geographic base', true);
      field('geo.scope', tr('区域', 'Scope'), ['world','usa','asia','africa','europe','north america','south america','oceania','antarctica']);
      field('geo.projection.type', tr('投影', 'Projection'), ['equirectangular','mercator','natural earth','orthographic','robinson']);
      yesNo('geo.showland', '显示陆地', 'Show land');
      color('geo.landcolor', '陆地颜色', 'Land color');
      yesNo('geo.showcountries', '国界', 'Borders');
    }
    if (figure.data.some(t => ['scattermap', 'densitymap', 'choroplethmap'].includes(String(t.type)))) {
      section('地图视角', 'Map view', true);
      field('map.style', tr('底图', 'Basemap'), ['white-bg', 'open-street-map', 'carto-positron', 'carto-darkmatter', 'carto-voyager']);
      number('map.center.lon', '中心经度', 'Center longitude');
      number('map.center.lat', '中心纬度', 'Center latitude');
      number('map.zoom', '缩放级别', 'Zoom');
      number('map.pitch', '俯仰角', 'Pitch');
      number('map.bearing', '方位角', 'Bearing');
    }
    if (!figure.data.length || figure.data.some(t => cartesian.has(String(t.type ?? 'scatter')))) {
      for (const axis of ['x', 'y']) {
        const prefix = axis + 'axis.';
        section(axis.toUpperCase() + ' 轴', axis.toUpperCase() + ' axis');
        field(prefix + 'title.text', tr('标题与单位', 'Title and unit'));
        number(prefix + 'title.font.size', '标题字号', 'Title size');
        field(prefix + 'type', tr('刻度', 'Scale'), ['linear', 'log', 'date', 'category']);
        field(prefix + 'range', tr('范围 [最小,最大]', 'Range [min,max]'), 'array');
        field(prefix + 'tickformat', tr('数值格式', 'Tick format'));
        field(prefix + 'dtick', tr('刻度间隔', 'Tick interval'), 'interval');
        number(prefix + 'tickangle', '刻度角度', 'Tick angle');
        yesNo(prefix + 'showgrid', '网格线', 'Grid lines');
        color(prefix + 'gridcolor', '网格颜色', 'Grid color');
        yesNo(prefix + 'zeroline', '零线', 'Zero line');
      }
    }
    section('标注与图形', 'Annotations and shapes');
    field('annotations', tr('标注', 'Annotations'), 'array');
    field('shapes', tr('图形', 'Shapes'), 'array');
    section('画布尺寸与边距 (px)', 'Canvas and margins (px)');
    for (const [path, zh, en] of [['width','宽度','Width'],['height','高度','Height'],['margin.l','左','Left'],
      ['margin.r','右','Right'],['margin.t','上','Top'],['margin.b','下','Bottom']])
      number(path, zh, en);
  } else {
    const choices = document.createElement('select');
    traceChoices(choices);
    label(tr('示例类型', 'Sample type'), choices);
    body.append(button('add', tr('＋ 添加示例系列', '+ Add sample trace'), () => replace([...figure.data, ...example(choices.value)])));
    if (!target) {
      const hint = document.createElement('p');
      hint.textContent = tr('选择图种并添加示例，再将示例数据替换为测量值。', 'Add a sample, then replace the example data with your measurements.');
      body.append(hint);
      return () => figure;
    }
    const traces = document.createElement('select');
    figure.data.forEach((item, i) => traces.add(new Option((i + 1) + ' · ' + String(item.name || item.type || 'scatter').slice(0, 80), String(i))));
    traces.value = String(index);
    traces.onchange = () => select(Number(traces.value));
    label(tr('当前系列', 'Trace'), traces);
    const actions = document.createElement('div');
    actions.className = 'plot-layers';
    if (!figure.frames?.length) {
      for (const step of [-1, 1]) {
        const dest = index + step;
        if (!figure.data[dest]) continue;
        actions.append(button('move', step < 0 ? tr('↑ 上移', '↑ Earlier') : tr('↓ 下移', '↓ Later'), () => {
          const data = figure.data.slice();
          [data[index], data[dest]] = [data[dest], data[index]];
          replace(data, dest);
        }));
      }
      actions.append(button('remove', tr('移除', 'Remove'), () => replace(figure.data.filter((_, i) => i !== index), Math.max(0, index - 1))));
    }
    actions.prepend(button('duplicate', tr('复制', 'Duplicate'), () => {
      const copy = { ...target };
      delete copy.uid;
      replace([...figure.data, copy]);
    }));
    body.append(actions);
    section('系列', 'Series', true);
    field('name', tr('名称', 'Name'));
    field('type', tr('图表类型', 'Type'), 'trace');
    field('visible', tr('可见性', 'Visibility'), ['true','legendonly','false']);
    number('opacity', '不透明度', 'Opacity');
    const type = String(target.type ?? 'scatter');
    const scatter = type.startsWith('scatter');
    const keys = coordinates[type] ?? 'x y';
    section('数据 · JSON 数组', 'Data · JSON arrays', true);
    if (type === 'indicator') {
      number('value', '数值', 'Value');
      number('delta.reference', '参考值', 'Reference');
      field('mode', tr('模式', 'Mode'), ['number','number+delta','gauge+number','gauge+number+delta']);
    } else {
      for (const key of keys.split(' ')) field(key, key, 'array');
    }
    if (['scattermap','densitymap','choroplethmap'].includes(type))
      field('hovertext', tr('悬停文字', 'Hover labels'), 'array');
    if (scatter || ['bar','barpolar','histogram','box','violin','pie','funnel'].includes(type)) {
      section('线条与标记', 'Lines and markers');
      if (scatter) {
        field('mode', tr('绘制方式', 'Mode'), type === 'scattermap'
          ? ['markers','lines','lines+markers'] : ['markers','lines','lines+markers','text','lines+markers+text']);
        number('marker.size', '标记大小', 'Marker size');
        color('line.color', '线条颜色', 'Line color');
        number('line.width', '线宽', 'Line width');
        if (type !== 'scattermap')
          field('line.dash', tr('线型', 'Line style'), ['solid','dot','dash','longdash','dashdot','longdashdot']);
      }
      if (type === 'pie') {
        number('hole', '内径比例', 'Hole');
        field('marker.colors', tr('扇区颜色', 'Slice colors'), 'array');
      } else color('marker.color', '标记颜色', 'Marker color');
      if (['scatter','scattergl'].includes(type)) {
        field('fill', tr('填充至', 'Fill'), ['none','tozeroy','tozerox','tonexty','tonextx','toself','tonext']);
        color('fillcolor', '填充颜色', 'Fill color');
      }
    }
    if (type === 'densitymap') number('radius', '影响半径', 'Radius');
    if (['surface','heatmap','contour','volume','mesh3d','isosurface','histogram2d','histogram2dcontour','cone','streamtube','choropleth','contourcarpet','densitymap','choroplethmap'].includes(type)) {
      section('色标', 'Color scale');
      field('colorscale', tr('配色', 'Palette'), ['Viridis','Cividis','Plasma','RdBu','Blues','Portland','Hot','Jet']);
      yesNo('reversescale', '反转', 'Reverse');
      yesNo('showscale', '显示色条', 'Color bar');
    }
    if (['scatter', 'scattergl', 'scatter3d', 'bar', 'histogram'].includes(type)) {
      for (const axis of type === 'scatter3d' ? ['x','y','z'] : ['x','y']) {
        const error = 'error_' + axis;
        section(axis.toUpperCase() + ' 误差棒', axis.toUpperCase() + ' error bars');
        yesNo(error + '.visible', '显示', 'Visible');
        field(error + '.type', tr('类型', 'Type'), ['constant','percent','sqrt','data']);
        number(error + '.value', '值', 'Value');
        field(error + '.array', tr('误差数组', 'Error array'), 'array');
        yesNo(error + '.symmetric', '对称', 'Symmetric');
        number(error + '.valueminus', '负向值', 'Lower value');
        field(error + '.arrayminus', tr('负向误差数组', 'Lower errors'), 'array');
        color(error + '.color', '颜色', 'Color');
      }
    }
  }
  return () => {
    const result = { ...target };
    for (const [path, read] of edits) {
      const parts = path.split('.');
      let parent = result;
      for (const part of parts.slice(0, -1)) {
        const nested = { ...object(parent[part]) };
        parent[part] = nested;
        parent = nested;
      }
      const key = parts.at(-1)!;
      const value = read();
      if (key === 'range' && Array.isArray(value)) {
        if (value.length !== 0 && value.length !== 2) throw new Error(tr('范围需包含两个端点。', 'A range requires two endpoints.'));
        parent.autorange = value.length === 0;
        if (!value.length) { delete parent.range; continue; }
      }
      if (value === undefined) delete parent[key];
      else parent[key] = value;
    }
    if (panel === 'layout') return { ...figure, layout: result };
    const data = figure.data.slice();
    data[index] = result;
    return { ...figure, data };
  };
}
