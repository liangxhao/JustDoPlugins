import type Plotly from 'plotly.js-strict-dist-min';
import type { Plot } from 'plotly.js-strict-dist-min';

import { cloneFigureValue, type Figure } from './figure';
import { tr } from './inspector';

const svg = 'http://www.w3.org/2000/svg';
const equivalents = new Map([
  ['scattergl', 'scatter'], ['scatterpolargl', 'scatterpolar'], ['scatterternarygl', 'scatterternary'],
]);

// Rendering millions of SVG markers would stall the frame. Leave dense series
// on the GL path for the bounded conversion below, without sampling the data.
function source(graph: Plot, figure: Figure) {
  let allowance = 12_000;
  const data = figure.data.map(trace => {
    const type = equivalents.get(String(trace.type));
    if (!type) return trace;
    const defaults = (figure.layout?.template as { data?: Record<string, unknown> } | undefined)?.data;
    if (defaults?.[type] || defaults?.[String(trace.type)]) return trace;
    const coordinates = [trace.x, trace.y, trace.r, trace.theta, trace.a, trace.b, trace.c];
    const count = Math.max(...coordinates.map(value => value == null ? 0 : Array.isArray(value) ? value.length : Infinity));
    if (!count || count > allowance) return trace;
    allowance -= count;
    return { ...trace, type };
  });
  if (data.every((trace, i) => trace === figure.data[i])) return graph;
  // toImage also accepts a data/layout/config object. Never restyle the live graph.
  return {
    data: cloneFigureValue(data),
    layout: cloneFigureValue(graph.layout),
    config: { ...figure.config, locale: tr('zh-CN', 'en'), topojsonURL: location.origin + location.pathname + '/' },
  };
}

type Run = { x: number; y: number; end: number; rgba: number };
type Budget = { pixels: number; rectangles: number; colors: number; check: () => void };

function tooComplex(): never {
  throw new Error(tr('图像过于复杂，请减小输出尺寸或导出原生 SVG。', 'Reduce the output dimensions or use native SVG for this complex figure.'));
}

// Merge adjacent pixels with identical RGBA, then extend identical runs on
// subsequent rows. This preserves the rendered projection, not the 3D geometry.
async function tracePixels(pixels: Uint8ClampedArray, width: number, height: number, budget: Budget) {
  const paths = new Map<number, string[]>();
  let previous = new Map<number, Run>();
  let last = performance.now();
  function finish(run: Run, bottom: number) {
    if (--budget.rectangles < 0) tooComplex();
    let commands = paths.get(run.rgba);
    if (!commands) {
      if (--budget.colors < 0) tooComplex();
      commands = [];
      paths.set(run.rgba, commands);
    }
    const w = run.end - run.x;
    commands.push('M' + run.x + ' ' + run.y + 'h' + w + 'v' + (bottom - run.y) + 'h-' + w + 'Z');
  }
  for (let y = 0; y < height; y++) {
    if (performance.now() - last > 6) {
      await new Promise(resolve => setTimeout(resolve, 0));
      budget.check();
      last = performance.now();
    }
    const next = new Map<number, Run>();
    const row = y * width * 4;
    for (let x = 0; x < width;) {
      const i = row + x * 4;
      if (!pixels[i + 3]) { x++; continue; }
      const rgba = (pixels[i] << 24 | pixels[i + 1] << 16 | pixels[i + 2] << 8 | pixels[i + 3]) >>> 0;
      let end = x + 1;
      while (end < width) {
        const j = row + end * 4;
        if (pixels[j] !== pixels[i] || pixels[j + 1] !== pixels[i + 1] ||
            pixels[j + 2] !== pixels[i + 2] || pixels[j + 3] !== pixels[i + 3]) break;
        end++;
      }
      const above = previous.get(x);
      if (above && above.end === end && above.rgba === rgba) {
        previous.delete(x);
        next.set(x, above);
      } else next.set(x, { x, y, end, rgba });
      x = end;
    }
    for (const run of previous.values()) finish(run, y);
    previous = next;
  }
  for (const run of previous.values()) finish(run, height);
  return paths;
}

async function traceImage(image: SVGImageElement, budget: Budget) {
  const uri = image.getAttribute('href') ?? image.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  if (!uri || !/^data:image\/(?:png|jpeg|webp);base64,/i.test(uri))
    throw new Error(tr('无法描摹此嵌图。', 'This embedded image cannot be traced.'));
  const bitmap = new Image();
  bitmap.src = uri;
  await bitmap.decode();
  budget.check();
  const size = (key: string, natural: number) => {
    const value = Number(image.getAttribute(key));
    return value > 0 ? Math.min(natural, Math.max(1, Math.round(value))) : natural;
  };
  const width = size('width', bitmap.naturalWidth);
  const height = size('height', bitmap.naturalHeight);
  budget.pixels -= width * height;
  if (budget.pixels < 0) tooComplex();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) tooComplex();
  ctx.drawImage(bitmap, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  canvas.width = canvas.height = 0;
  const paths = await tracePixels(pixels, width, height, budget);
  const doc = image.ownerDocument;
  const layer = doc.createElementNS(svg, 'svg');
  for (const name of ['x', 'y', 'width', 'height', 'preserveAspectRatio', 'transform', 'clip-path', 'opacity', 'style', 'class']) {
    const value = image.getAttribute(name);
    if (value !== null) layer.setAttribute(name, value);
  }
  layer.setAttribute('viewBox', '0 0 ' + bitmap.naturalWidth + ' ' + bitmap.naturalHeight);
  layer.setAttribute('data-traced-resolution', width + 'x' + height);
  const group = doc.createElementNS(svg, 'g');
  group.setAttribute('shape-rendering', 'crispEdges');
  group.setAttribute('stroke', 'none');
  group.setAttribute('transform', 'scale(' + bitmap.naturalWidth / width + ' ' + bitmap.naturalHeight / height + ')');
  layer.append(group);
  let last = performance.now();
  for (const [rgba, commands] of paths) {
    const path = doc.createElementNS(svg, 'path');
    path.setAttribute('fill', '#' + (rgba >>> 8).toString(16).padStart(6, '0'));
    if ((rgba & 255) < 255) path.setAttribute('fill-opacity', String((rgba & 255) / 255));
    path.setAttribute('d', commands.join(''));
    group.append(path);
    if (performance.now() - last > 6) {
      await new Promise(resolve => setTimeout(resolve, 0));
      budget.check();
      last = performance.now();
    }
  }
  image.replaceWith(layer);
}

export async function vectorSvg(
  api: typeof Plotly, graph: Plot, figure: Figure, options: Record<string, unknown>, check: () => void,
) {
  const text = await api.toImage(source(graph, figure), options);
  check();
  if (new TextEncoder().encode(text).length > 32 * 1024 * 1024) tooComplex();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.documentElement.namespaceURI !== svg || doc.querySelector('parsererror,foreignObject,script,canvas'))
    throw new Error(tr('无法解析导出的 SVG。', 'Cannot parse the exported SVG.'));
  const images = doc.querySelectorAll<SVGImageElement>('image');
  if (!images.length) return text;
  if (images.length > 128) tooComplex();
  const budget = { pixels: 8_000_000, rectangles: 300_000, colors: 24_000, check };
  for (const image of images) await traceImage(image, budget);
  check();
  const output = new XMLSerializer().serializeToString(doc);
  if (new TextEncoder().encode(output).length > 32 * 1024 * 1024) tooComplex();
  return output;
}
