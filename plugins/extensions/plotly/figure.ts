import { presets, tileLayers } from './tiles';
import { z } from 'zod';
import { MAX_FILE_BYTES } from '../../../shared/file-contracts';
import { embeddedImagePixels } from './embedded-image';

export { PLOT_FILE_EXTENSIONS } from './file-types';

// Geo subplots use bundled TopoJSON. Map subplots use a local, tile-free style.
export const PLOT_TRACE_TYPES = [
  'bar', 'barpolar', 'box', 'candlestick', 'carpet', 'choropleth', 'choroplethmap', 'cone', 'contour', 'contourcarpet',
  'densitymap',
  'funnel', 'funnelarea', 'heatmap', 'histogram', 'histogram2d', 'histogram2dcontour',
  'icicle', 'image', 'indicator', 'isosurface', 'mesh3d', 'ohlc', 'parcats', 'parcoords',
  'pie', 'quiver', 'sankey', 'scatter', 'scattergl', 'scatter3d', 'scattercarpet', 'scatterpolar',
  'scattergeo', 'scattermap', 'scatterpolargl', 'scattersmith', 'scatterternary', 'scatterternarygl', 'splom',
  'streamtube', 'sunburst', 'surface', 'table', 'treemap', 'violin', 'volume', 'waterfall',
] as const;

const attributes = z.record(z.string(), z.unknown());
const traces = z.array(attributes).max(256);
const frame = z.object({
  name: z.string().optional(), group: z.string().optional(), baseframe: z.string().optional(),
  traces: z.array(z.number().int().min(0).max(255)).max(256).optional(),
  data: traces.optional(), layout: attributes.optional(),
}).strict();
// Allow interaction preferences, never resource URLs, callbacks, cloud buttons,
// authentication or overrides of the host's download and lifecycle paths.
const interactionConfig = z.object({
  scrollZoom: z.union([z.boolean(), z.string().max(32).regex(/^(cartesian|gl3d|geo|map)(\+(cartesian|gl3d|geo|map))*$/)]),
  doubleClick: z.union([z.literal(false), z.enum(['reset', 'autosize', 'reset+autosize'])]),
  doubleClickDelay: z.number().int().min(0).max(3000),
  showAxisDragHandles: z.boolean(),
  showAxisRangeEntryBoxes: z.boolean(),
  showTips: z.boolean(),
  displayModeBar: z.union([z.boolean(), z.literal('hover')]),
  editSelection: z.boolean(),
  typesetMath: z.boolean(),
  plotGlPixelRatio: z.number().min(1).max(2),
}).partial().strict();
export const figureSchema = z.object({
  data: traces,
  layout: attributes.optional(),
  frames: z.array(frame).max(500).optional(),
  config: interactionConfig.optional(),
}).strict();
export type Figure = z.infer<typeof figureSchema>;

const unsafePart = /(?:^|[.[])(?:_|prototype\b|constructor\b)/i;
const mapAttribute = /(?:^|\.)map(?:box)?\d*(?:\.|\[|$)/i;
const mapTrace = /^(?:scatter|density|choropleth)map(?:box)?$/i;
const mapId = /^map(?:[2-9]|[1-9]\d{1,2})?$/;
const mapLayoutKeys = new Set(['layers', 'style', 'center', 'domain', 'bearing', 'pitch', 'zoom', 'bounds', 'uirevision']);

function checkMapLayout(key: string, value: unknown) {
  if (!mapId.test(key) || !value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !mapLayoutKeys.has(k)) ||
      ('style' in value && value.style !== 'white-bg' && (typeof value.style !== 'string' || !Object.hasOwn(presets, value.style))))
    throw new Error('Use map or map2 etc. with white-bg, open-street-map or a CARTO preset.');
}

function checkMapTrace(trace: Attributes) {
  if (trace.subplot !== undefined && (typeof trace.subplot !== 'string' || !mapId.test(trace.subplot)))
    throw new Error('Use a map subplot such as map or map2.');
  const symbol = (trace.marker as Attributes | undefined)?.symbol;
  if ((symbol !== undefined && symbol !== 'circle') || trace.cluster !== undefined ||
      (trace.mode !== undefined && !['lines', 'markers', 'lines+markers', 'markers+lines', 'none'].includes(String(trace.mode))) ||
      trace.text !== undefined || trace.textfont !== undefined || trace.texttemplate !== undefined)
    throw new Error('Offline maps support lines and circle markers without text or clustering. Use hovertext for labels.');
}
const unsafeText = /(?:<\s*(?:a\b|image\b|img\b|script\b|iframe\b|style\b|svg\b|object\b)|\b(?:javascript|file|https?|blob|ftp)\s*:|\bdata\s*:(?:image|text|application)\/|\burl\s*\()/i;

function safeKey(key: string) {
  return key.length > 0 && key.length <= 256 && !unsafePart.test(key) && !Object.hasOwn(Object.prototype, key);
}

type Attributes = Record<string, unknown>;
const typedArrays = {
  u1c: Uint8ClampedArray, uint8c: Uint8ClampedArray,
  u1: Uint8Array, uint8: Uint8Array, i1: Int8Array, int8: Int8Array,
  u2: Uint16Array, uint16: Uint16Array, i2: Int16Array, int16: Int16Array,
  u4: Uint32Array, uint32: Uint32Array, i4: Int32Array, int32: Int32Array,
  f4: Float32Array, float32: Float32Array, f8: Float64Array, float64: Float64Array,
};

// Native decoding allocates a typed view for every row. Validate the dimensions
// before passing the figure to Plotly, without decoding the entire buffer twice.
function checkTypedArray({ dtype, bdata, shape }: Attributes) {
  if (typeof dtype !== 'string' || !Object.hasOwn(typedArrays, dtype) ||
      typeof bdata !== 'string' || bdata.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(bdata))
    throw new Error('Invalid typed array dtype or Base64 data.');
  const Type = typedArrays[dtype as keyof typeof typedArrays];
  const width = Type.BYTES_PER_ELEMENT;
  const padding = bdata.endsWith('==') ? 2 : bdata.endsWith('=') ? 1 : 0;
  const length = (bdata.length / 4 * 3 - padding) / width;
  if (!Number.isInteger(length) || length > 2_000_000)
    throw new Error('Invalid typed array byte length or more than 2,000,000 values.');
  if (shape === undefined) return { Type, width, dtype, bdata, length, dimensions: [length] };
  if ((typeof shape !== 'string' && typeof shape !== 'number') || String(shape).length > 64)
    throw new Error('Invalid typed array shape.');
  const dimensions = String(shape).split(',').map(Number);
  if (dimensions.length > 3 || dimensions.some(n => !Number.isSafeInteger(n) || n <= 0) ||
      dimensions.reduce((a, b) => a * b) !== length || length / dimensions.at(-1)! > 100_000)
    throw new Error('Typed array shape must match its data and have at most 100,000 rows.');
  return { Type, width, dtype, bdata, length, dimensions };
}

// Decode only the Base64 groups overlapping the requested row-major window.
function decodePage(spec: ReturnType<typeof checkTypedArray>, offset: number, limit: number) {
  const { width, length, bdata, Type } = spec;
  const start = Math.min(length, offset) * width;
  const stop = Math.min(length, offset + limit) * width;
  const fragment = atob(bdata.slice(Math.floor(start / 3) * 4, Math.ceil(stop / 3) * 4));
  const bytes = new Uint8Array(stop - start);
  for (let i = 0; i < bytes.length; i++) bytes[i] = fragment.charCodeAt(i + start % 3);
  return new Type(bytes.buffer);
}

function checkAttribute(key: string, value: unknown, parent: string, mainTrace = false) {
  if (/(?:^|\.)geojson$/i.test(key) && (!value || typeof value !== 'object' ||
      !['Feature', 'FeatureCollection'].includes(String((value as Attributes).type))))
    throw new Error('Supply an embedded GeoJSON Feature or FeatureCollection.');
  if ((parent === 'args' || parent === 'args2') && /^[xy]bins(?:\.|$)/.test(key))
    throw new Error('Use a figure patch to change histogram bins.');
  if (['layout', 'args', 'args2'].includes(parent) && (key === 'width' || key === 'height') &&
      (typeof value !== 'number' || value < 10 || value > 4096))
    throw new Error('Plot dimensions must be between 10 and 4096 pixels.');
  if ((parent === 'grid' && (key === 'rows' || key === 'columns') || /^grid\.(rows|columns)$/.test(key)) &&
      (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 32))
    throw new Error('Subplot grids support 1 to 32 rows or columns.');
  if (/(?:^|\.)(?:nbins[xy]|ncontours|nticks)$/.test(key) &&
      (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 1000))
    throw new Error('Use at most 1000 bins, contours or ticks.');
  if (key === 'type') {
    const values = Array.isArray(value) && (parent === 'args' || parent === 'args2') ? value : [value];
    if (values.some(type => typeof type !== 'string' || !mainTrace && mapTrace.test(type)))
      throw new Error('Invalid type or unavailable geographic trace.');
  }
}

// Plotly.py includes tile-map defaults even when a figure only uses Cartesian axes.
// Discard just the unsupported defaults, leaving the rest of the template unchanged.
function offlineLayout(layout: Attributes): Attributes {
  const template = layout.template;
  if (!template || typeof template !== 'object' || Array.isArray(template)) return layout;
  const copy = { ...template } as Attributes;
  for (const section of ['data', 'layout']) {
    const settings = copy[section];
    if (settings && typeof settings === 'object' && !Array.isArray(settings))
      copy[section] = Object.fromEntries(Object.entries(settings).filter(([key]) =>
        !(section === 'layout' ? mapAttribute : mapTrace).test(key)));
  }
  return { ...layout, template: copy };
}

// Plotly menus may set flattened nested attributes or invoke restyle with a string key.
// Check the complete tree, including templates, frames and both button argument lists.
const mathBlocks = new WeakSet<object>();
const imagePixels = new WeakMap<object, number>();
const MAX_IMAGE_PIXELS = 4096 * 4096;
function checkedBlock<T extends object>(value: T, depth: number, parent: string): T {
  const flags = { math: false, pixels: 0 };
  const copy = checkedCopy(value, depth, parent, flags) as T;
  if (flags.math) mathBlocks.add(copy);
  if (flags.pixels) imagePixels.set(copy, flags.pixels);
  return copy;
}

function checkedCopy(value: unknown, depth: number, parent: string, flags: { math: boolean; pixels: number }): unknown {
  if (depth > 32) throw new Error('Plot structure exceeds 32 levels.');
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    if (unsafeText.test(value)) throw new Error('External resources and links are unavailable in offline plots.');
    if (!flags.math && /\$[^$]+\$/.test(value)) flags.math = true;
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 2_000_000) throw new Error('Plot arrays support at most 2,000,000 entries.');
    const copy = new Array(value.length);
    for (let i = 0; i < value.length; i++) copy[i] = checkedCopy(value[i], depth + 1, parent, flags);
    return Object.freeze(copy);
  }
  if (!value || typeof value !== 'object' ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null))
    throw new Error('Expected plain Plotly JSON with finite numbers.');
  if (Object.hasOwn(value, 'bdata')) checkTypedArray(value as Record<string, unknown>);
  const copy: Attributes = {};
  for (const [key, child] of Object.entries(value)) {
    if (!safeKey(key)) throw new Error('Invalid plot property.');
    if (key === 'source' && typeof child === 'string' &&
        (parent === 'images' || parent === 'data' && (value as Attributes).type === 'image')) {
      flags.pixels += embeddedImagePixels(child);
      if (flags.pixels > MAX_IMAGE_PIXELS) throw new Error('Combined image pixel limit exceeded.');
      copy[key] = child;
      continue;
    }
    if (mapAttribute.test(key)) {
      if (depth !== 1 || parent !== 'layout') throw new Error('Dynamic map layouts are unavailable.');
      checkMapLayout(key, child);
      const { layers, ...map } = child as Attributes;
      if (layers !== undefined) {
        const raster = tileLayers.parse(layers);
        for (const layer of raster) {
          Object.freeze(layer.source);
          Object.freeze(layer);
        }
        copy[key] = Object.freeze({ ...checkedCopy(map, depth + 1, key, flags) as Attributes,
          layers: Object.freeze(raster) });
        continue;
      }
    }
    if (/(?:^|\.)(?:href|src|accesstoken|topojsonurl)$/i.test(key) ||
        (/(?:^|\.)source$/i.test(key) && !(parent === 'link' && Array.isArray(child) && child.every(Number.isInteger))))
      throw new Error('Embed image data or import a URL via Online. Use raster sources only in layout.map.layers.');
    if ((key === 'args' || key === 'args2') && Array.isArray(child) && typeof child[0] === 'string') {
      const field = child[0];
      if (!safeKey(field) || mapAttribute.test(field) || /(?:^|\.)(?:source|geojson|src|href)$/i.test(field))
        throw new Error('Unsafe plot command. Use an object with explicit attributes.');
      checkAttribute(field, child[1], key);
    }
    checkAttribute(key, child, parent, parent === 'data' && depth === 2);
    copy[key] = checkedCopy(child, depth + 1, key, flags);
  }
  return Object.freeze(copy);
}

function binPosition(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  return Number.isFinite(Number(value)) ? Number(value) : Date.parse(value);
}

// Plotly.js builds a cell array for each bin pair. Limit explicit intervals
// before rendering, including numeric strings and dates with millisecond steps.
function checkTrace(trace: Attributes) {
  if (trace.type !== undefined && !(PLOT_TRACE_TYPES as readonly unknown[]).includes(trace.type))
    throw new Error('Unsupported trace type. Use list_plot_types for available types.');
  if (typeof trace.type === 'string' && mapTrace.test(trace.type)) checkMapTrace(trace);
  for (const axis of ['x', 'y']) {
    const bins = trace[axis + 'bins'] as Attributes | undefined;
    if (!bins || bins.size === undefined) continue;
    const monthly = typeof bins.size === 'string' && /^M[1-9]\d*$/.test(bins.size);
    const size = monthly ? Number(String(bins.size).slice(1)) * 28 * 86400000 : Number(bins.size);
    let start = binPosition(bins.start);
    let end = binPosition(bins.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      let low = Infinity, high = -Infinity;
      const series = trace[axis];
      if (Array.isArray(series)) {
        for (const sample of series) {
          const n = binPosition(sample);
          if (Number.isFinite(n)) {
            low = Math.min(low, n);
            high = Math.max(high, n);
          }
        }
      }
      if (!Number.isFinite(start)) start = low;
      if (!Number.isFinite(end)) end = high;
    }
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(start) || !Number.isFinite(end) ||
        start + size === start || end + size === end || end < start || (end - start) / size > 1000)
      throw new Error('Provide a finite range and positive histogram bin size covering at most 1000 bins.');
  }
}

// Only objects created and deeply frozen here enter these caches. Each block
// has its own validation context, so a validated layout cannot stand in for a trace.
const traceSizes = new WeakMap<object, number>();
const layoutSizes = new WeakMap<object, number>();
const frameSizes = new WeakMap<object, number>();
const figureSizes = new WeakMap<object, number>();
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

export function isValidatedFigure(data: unknown): data is Figure {
  return typeof data === 'object' && data !== null && figureSizes.has(data);
}

// Native plotting mutates input. A dense indexed copy avoids the cost of the
// browser's structured clone algorithm on large frozen numeric arrays.
export function cloneFigureValue<T>(value: T): T {
  if (Array.isArray(value)) {
    const copy = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      copy[i] = typeof item === 'object' ? cloneFigureValue(item) : item;
    }
    return copy as T;
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneFigureValue(v)])) as T;
  return value;
}

export function figureBytes(figure: Figure): number {
  return figureSizes.get(figure) ?? jsonBytes(figure);
}

export function figureHasMath(figure: Figure): boolean {
  const current = validateFigure(figure);
  return current.data.some(trace => mathBlocks.has(trace)) ||
    Boolean(current.layout && mathBlocks.has(current.layout) || current.frames && mathBlocks.has(current.frames));
}

export function validateFigure(input: unknown): Figure {
  if (isValidatedFigure(input)) return input;
  const original = input as Figure;
  const figure = figureSchema.parse(input);
  let bytes = '{"data":[]}'.length + Math.max(0, figure.data.length - 1);
  for (let i = 0; i < figure.data.length; i++) {
    const previous = original.data[i];
    if (traceSizes.has(previous)) figure.data[i] = previous;
    else {
      const trace = checkedBlock(figure.data[i], 2, 'data');
      checkTrace(trace);
      traceSizes.set(trace, jsonBytes(trace));
      figure.data[i] = trace;
    }
    bytes += traceSizes.get(figure.data[i])!;
  }
  Object.freeze(figure.data);
  if (figure.config) {
    Object.freeze(figure.config);
    bytes += ',"config":'.length + jsonBytes(figure.config);
  }
  if (figure.layout) {
    if (original.layout && layoutSizes.has(original.layout)) figure.layout = original.layout;
    else {
      figure.layout = checkedBlock(offlineLayout(figure.layout), 1, 'layout');
      layoutSizes.set(figure.layout, jsonBytes(figure.layout));
    }
    bytes += ',"layout":'.length + layoutSizes.get(figure.layout)!;
  }
  if (figure.frames) {
    if (original.frames && frameSizes.has(original.frames)) figure.frames = original.frames;
    else {
      for (const item of figure.frames) {
        if (item.layout) item.layout = offlineLayout(item.layout);
        item.data?.forEach(checkTrace);
      }
      figure.frames = checkedBlock(figure.frames, 1, 'frames');
      frameSizes.set(figure.frames, jsonBytes(figure.frames));
    }
    for (const item of figure.frames) {
      if (item.traces?.some(index => index >= figure.data.length))
        throw new Error('Frame trace index is outside the figure.');
    }
    bytes += ',"frames":'.length + frameSizes.get(figure.frames)!;
  }
  if (figure.data.some(trace => typeof trace.type === 'string' && mapTrace.test(trace.type))) {
    const controls = (layout?: Attributes) => {
      const defaults = (layout?.template as Attributes | undefined)?.layout as Attributes | undefined;
      return layout?.updatemenus || layout?.sliders || defaults?.updatemenus || defaults?.sliders;
    };
    if (controls(figure.layout) || figure.frames?.some(item => item.data?.length || controls(item.layout)))
      throw new Error('Change offline map figures with figure patches instead of menus, sliders or data frames.');
  }
  if (bytes > MAX_FILE_BYTES) throw new Error('Plot exceeds 64 MiB.');
  let pixels = 0;
  for (const block of [...figure.data, figure.layout, figure.frames]) {
    if (block) pixels += imagePixels.get(block) ?? 0;
  }
  if (pixels > MAX_IMAGE_PIXELS) throw new Error('Combined image pixel limit exceeded.');
  Object.freeze(figure);
  figureSizes.set(figure, bytes);
  return figure;
}

const pathSchema = z.array(z.union([
  z.string().min(1).max(256).refine(safeKey, 'Invalid plot path.'),
  z.number().int().nonnegative().max(2_000_000),
])).max(32).describe('Object keys and zero-based array indices, e.g. ["data",0,"x"].');
type Path = z.infer<typeof pathSchema>;

function containerAt(value: unknown, key: Path[number]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) !== (typeof key === 'number'))
    throw new Error('Use numeric indices for arrays and string keys for objects.');
  return value as Record<string | number, unknown>;
}

function readPath(value: unknown, path: Path) {
  for (const key of path) {
    const object = containerAt(value, key);
    if (!Object.hasOwn(object, key)) throw new Error('Plot path does not exist.');
    value = object[key];
  }
  return value;
}

export const plotPatchSchema = z.object({
  operations: z.array(z.object({
    op: z.enum(['set', 'remove', 'append']),
    path: pathSchema,
    value: z.unknown().optional().describe('Required for set. For append supply an array of entries. Omit for remove.'),
  }).strict()).min(1).max(100),
}).strict();

export function applyPlotPatch(figure: unknown, patch: unknown): Figure {
  const { operations } = plotPatchSchema.parse(patch);
  let next = figure;
  const owned = new WeakSet<object>();
  function mutable(value: unknown) {
    if (!value || typeof value !== 'object') throw new Error('Plot path requires an object or array.');
    if (owned.has(value)) return value;
    const copy = Array.isArray(value) ? value.slice() : { ...value };
    owned.add(copy);
    return copy;
  }
  function editAt(path: Path) {
    let target = next = mutable(next);
    for (const key of path) {
      const object = containerAt(target, key);
      if (!Object.hasOwn(object, key)) throw new Error('Plot path does not exist.');
      target = object[key] = mutable(object[key]);
    }
    return target;
  }
  for (const { op, path, value } of operations) {
    if (op === 'append') {
      const target = editAt(path);
      if (!Array.isArray(target) || !Array.isArray(value)) throw new Error('Append requires two arrays.');
      if (target.length + value.length > 2_000_000) throw new Error('Plot array exceeds 2,000,000 entries.');
      for (const entry of value) target.push(entry);
      continue;
    }
    if (op === 'set' && value === undefined) throw new Error('Set requires a value.');
    if (op === 'set' && !path.length) {
      next = value;
      continue;
    }
    const key = path.at(-1);
    if (key === undefined) throw new Error('Cannot remove the figure.');
    const object = containerAt(editAt(path.slice(0, -1)), key);
    if (op === 'set') {
      if (Array.isArray(object) && !Object.hasOwn(object, key)) throw new Error('Use append to extend an array.');
      object[key] = value;
    } else {
      if (value !== undefined || !Object.hasOwn(object, key)) throw new Error('Remove requires only an existing path.');
      if (Array.isArray(object)) object.splice(Number(key), 1);
      else delete object[key];
    }
  }
  return validateFigure(next);
}

export const plotQuerySchema = z.object({
  path: pathSchema.default([]),
  mode: z.enum(['value', 'keys', 'decoded']).default('value')
    .describe('Use decoded on a Plotly typed array object to read row-major numeric values.'),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(1000).default(25),
}).strict();

// A shallow page can contain millions of nested values. Stop serializing as
// soon as even a lower bound exceeds the page budget.
function checkPage(result: Record<string, unknown>) {
  const maxBytes = 64 * 1024;
  let remaining = maxBytes;
  try {
    const text = JSON.stringify(result, function (key, item) {
      if (!Array.isArray(this)) remaining -= key.length;
      remaining -= typeof item === 'string' ? item.length + 2 : 1;
      if (remaining < 0) throw new RangeError();
      return item;
    });
    if (new TextEncoder().encode(text).byteLength <= maxBytes) return;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw new Error('Plot page exceeds 64 KiB. Request fewer entries, a deeper path or mode "keys".');
}

export function queryFigure(figure: unknown, input: unknown) {
  const { path, mode, offset, limit } = plotQuerySchema.parse(input);
  const target = readPath(figure, path);
  const end = offset + limit;
  let value: unknown, total: number;
  if (mode === 'decoded') {
    if (!target || typeof target !== 'object') throw new Error('Select a Plotly typed array object.');
    const spec = checkTypedArray(target as Attributes);
    total = spec.length;
    value = Array.from(decodePage(spec, offset, limit), n => Number.isFinite(n) ? n : String(n));
    return { path, mode, offset, total, hasMore: end < total, value, dtype: spec.dtype, shape: spec.dimensions };
  } else if (Array.isArray(target)) {
    total = target.length;
    value = mode === 'keys'
      ? Array.from({ length: Math.min(limit, Math.max(0, total - offset)) }, (_, i) => offset + i)
      : target.slice(offset, end);
  } else if (target && typeof target === 'object') {
    const keys = Object.keys(target);
    total = keys.length;
    const page = keys.slice(offset, end);
    value = mode === 'keys' ? page : Object.fromEntries(page.map(k => [k, (target as Record<string, unknown>)[k]]));
  } else if (typeof target === 'string' && mode === 'value') {
    // Count Unicode code points without making a copy of a potentially large string.
    total = 0;
    let page = '';
    for (const character of target) {
      if (total >= offset && total < end) page += character;
      total++;
    }
    value = page;
  } else {
    if (mode === 'keys' || offset) throw new Error('A scalar requires value mode and zero offset.');
    total = 1;
    value = target;
  }
  const result = { path, mode, offset, total, hasMore: end < total, value };
  checkPage(result);
  return result;
}

export function summarizeFigure(input: unknown) {
  const figure = input as Figure;
  return {
    traceCount: figure.data.length,
    frameCount: figure.frames?.length ?? 0,
    preview: figure.data.slice(0, 20).map(({ type, name, x, y, z }) => ({
      type: type ?? 'scatter',
      name: typeof name === 'string' ? name.slice(0, 120) : undefined,
      xCount: Array.isArray(x) ? x.length : undefined,
      yCount: Array.isArray(y) ? y.length : undefined,
      zCount: Array.isArray(z) ? z.length : undefined,
    })),
  };
}
