import { PLOT_TRACE_TYPES } from './figure';

type Trace = Record<string, unknown>;
const groups: [string, string, Record<string, string>][] = [
  ['常用', 'Common', {
    scatter: '散点与折线', bar: '柱形图', pie: '饼图', scattergl: '散点与折线 (WebGL)', table: '表格',
    heatmap: '热力图', contour: '等值线', quiver: '矢量场', image: '像素图',
  }],
  ['统计', 'Statistics', {
    histogram: '直方图', histogram2d: '二维直方图', histogram2dcontour: '密度等高线', box: '箱线图',
    violin: '小提琴图', splom: '散点矩阵', parcoords: '平行坐标', parcats: '平行分类',
  }],
  ['三维', '3D', {
    scatter3d: '三维散点与折线', surface: '曲面', mesh3d: '三角网格', cone: '锥形矢量场',
    streamtube: '流管', isosurface: '等值面', volume: '体绘制',
  }],
  ['特殊坐标', 'Coordinates', {
    scatterpolar: '极坐标散点', scatterpolargl: '极坐标散点 (WebGL)', barpolar: '极坐标柱形',
    scatterternary: '三元图', scatterternarygl: '三元图 (WebGL)', scattersmith: '史密斯圆图',
    carpet: '地毯图', scattercarpet: '地毯散点图', contourcarpet: '地毯等值线',
  }],
  ['地图', 'Maps', {
    scattergeo: '地理散点图', choropleth: '分级设色地图',
    scattermap: '坐标点图', densitymap: '密度地图', choroplethmap: '区域着色图',
  }],
  ['层级与流向', 'Hierarchy and flow', {
    treemap: '矩形树图', sunburst: '旭日图', icicle: '冰柱图', sankey: '桑基图',
    funnel: '漏斗图', funnelarea: '面积漏斗图',
  }],
  ['金融与指标', 'Finance and indicators', {
    candlestick: '蜡烛图', ohlc: '开高低收图', waterfall: '瀑布图', indicator: '指标',
  }],
];

export function traceChoices(select: HTMLSelectElement) {
  const zh = document.documentElement.lang === 'zh';
  for (const [cn, en, labels] of groups) {
    const group = document.createElement('optgroup');
    group.label = zh ? cn : en;
    for (const [type, name] of Object.entries(labels)) {
      if (!(PLOT_TRACE_TYPES as readonly string[]).includes(type)) continue;
      group.append(new Option(zh ? name + ' · ' + type : type, type));
    }
    select.append(group);
  }
}

/** Each example supplies the native data coordinates for its family. */
export function example(type: string): Trace[] {
  const x = [0, 1, 2, 3, 4], y = [1, 2.8, 2.3, 4.1, 5], z = [1, 3, 4, 6, 10];
  const labels = ['A', 'B', 'C', 'D', 'E'];
  const mode = 'lines+markers';
  const colorscale = 'Viridis';
  const dimensions = [{ label: 'X', values: x }, { label: 'Y', values: y }, { label: 'Z', values: z }];
  const carpet = {
    type: 'carpet', carpet: 'a', a: [0, 1, 2], b: [0, 1, 2],
    y: [[1, 2, 3], [2, 3, 5], [3, 6, 7]],
  };
  switch (type) {
    case 'scatter':
    case 'scattergl':
      return [{ type, x, y, mode, error_y: { type: 'data', array: [.2, .3, .25, .4, .2] } }];
    case 'quiver':
      return [{ type, x, y, u: [1, .5, 0, -.5, -1], v: [0, .5, 1, .5, 0] }];
    case 'table':
      return [{ type, header: { values: ['X', 'Y', 'Z'] }, cells: { values: [x, y, z] } }];
    case 'image':
      return [{ type, z: [[[50, 94, 180], [85, 168, 177]], [[255, 183, 82], [213, 96, 79]]] }];
    case 'surface':
    case 'heatmap':
    case 'contour': {
      const grid = Array.from({ length: 41 }, (_, i) => (i - 20) / 4);
      return [{ type, x: grid, y: grid, z: grid.map(a => grid.map(b => Math.cos(Math.hypot(a, b)))), colorscale }];
    }
    case 'box':
    case 'violin':
    case 'histogram':
      return [{ type, y: [...y, 2, 3, 3.2, 5, 3.1, 2.4] }];
    case 'splom':
    case 'parcoords':
    case 'parcats':
      return [{ type, dimensions }];
    case 'scatter3d':
      return [{ type, x, y, z, mode }];
    case 'mesh3d':
      return [{ type, x: [0, 1, 0, 0], y: [0, 0, 1, 0], z: [0, 0, 0, 1],
        i: [0, 0, 0, 1], j: [1, 1, 2, 2], k: [2, 3, 3, 3], intensity: [0, 1, 2, 3], colorscale }];
    case 'cone':
    case 'streamtube':
    case 'volume':
    case 'isosurface': {
      const x: number[] = [], y: number[] = [], z: number[] = [];
      for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) for (let k = -3; k <= 3; k++) {
        x.push(i); y.push(j); z.push(k);
      }
      if (type === 'cone' || type === 'streamtube')
        return [{ type, x, y, z, u: y.map(a => -a), v: x, w: z.map(() => 1), colorscale }];
      return [{ type, x, y, z, value: x.map((a, i) => a * a + y[i] ** 2 + z[i] ** 2),
        isomin: 2, isomax: 9, opacity: type === 'volume' ? 0.1 : 0.5, colorscale }];
    }
    case 'scatterpolar':
    case 'scatterpolargl':
    case 'barpolar':
      return [{ type, r: y, theta: [0, 72, 144, 216, 288], ...(type !== 'barpolar' && { mode }) }];
    case 'scatterternary':
    case 'scatterternarygl':
      return [{ type, a: [1, 2, 3], b: [2, 3, 1], c: [3, 1, 2], mode: 'markers' }];
    case 'scattersmith':
      return [{ type, real: y, imag: [-1, -.5, 0, .5, 1], mode }];
    case 'carpet': return [carpet];
    case 'scattercarpet': return [carpet, { type, carpet: 'a', a: [0, 1, 2], b: [1, 2, 1], mode }];
    case 'contourcarpet': return [carpet, { type, carpet: 'a', a: carpet.a, b: carpet.b, z: carpet.y, colorscale }];
    case 'scattergeo':
      return [{ type, lon: [-0.13, 2.35, 121.47, 139.69], lat: [51.51, 48.86, 31.23, 35.68],
        text: ['London', 'Paris', 'Shanghai', 'Tokyo'], mode: 'markers', marker: { size: 9 } }];
    case 'choropleth': return [{ type, locations: ['CAN', 'BRA', 'AUS', 'FRA', 'JPN'], z, colorscale }];
    case 'scattermap':
    case 'densitymap': {
      const lon = [-44, -27, -20, -8, 12, 15, 18, 33, 42];
      const lat = [16, -8, -2, 12, 8, 10, 4, -19, -25];
      return [type === 'densitymap'
        ? { type, lon, lat, radius: 65, colorscale }
        : { type, lon, lat, mode: 'markers', marker: { size: 18, color: '#3851bd' } }];
    }
    case 'choroplethmap': {
      const features = [
        [[-48, -22], [-12, -30], [5, -4], [-6, 28], [-41, 16], [-48, -22]],
        [[5, -4], [28, -14], [55, 8], [25, 24], [-6, 28], [5, -4]],
      ].map((ring, index) => ({
        type: 'Feature', id: index ? 'B' : 'A', properties: {},
        geometry: { type: 'Polygon', coordinates: [ring] },
      }));
      return [{ type, locations: ['A', 'B'], z: [2, 7], colorscale, geojson: { type: 'FeatureCollection', features } }];
    }
    case 'pie':
    case 'funnelarea':
      return [{ type, labels, values: y }];
    case 'treemap':
    case 'sunburst':
    case 'icicle':
      return [{ type, labels, values: y, parents: ['', 'A', 'A', 'B', 'B'] }];
    case 'sankey':
      return [{ type, node: { label: labels }, link: { source: [0, 0, 1, 2], target: [1, 2, 3, 4], value: [5, 3, 5, 3] } }];
    case 'funnel': return [{ type, x: [25, 19, 14, 10, 6], y: labels }];
    case 'candlestick':
    case 'ohlc':
      return [{ type, x, open: [4, 5, 6, 5, 8], high: [7, 8, 7, 9, 9], low: [2, 3, 4, 3, 6], close: [5, 6, 5, 8, 7] }];
    case 'indicator': return [{ type, mode: 'number+delta', value: 72.5, delta: { reference: 68 } }];
    case 'waterfall': return [{ type, x: labels, y: [10, -3, 6, -2, 0], measure: ['absolute', 'relative', 'relative', 'relative', 'total'] }];
    default: return [{ type, x, y }];
  }
}
