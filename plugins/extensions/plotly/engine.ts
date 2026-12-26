import type Plotly from 'plotly.js-strict-dist-min';
import zh from 'plotly.js-locales/zh-cn.js';

import { figureHasMath, type Figure } from './figure';
import type { Resources } from './network';
import { mapStyle } from './tiles';
import { browserScripts, mapNames } from './resources';

type Dict = Record<string, unknown>;
const globals = window as Window & {
  Plotly?: typeof Plotly;
  plotlyResourceFetch?: typeof fetch;
  MathJax?: { startup: { promise?: Promise<void> } };
};
const scripts = new Map<string, Promise<void>>();

// Each App frame owns its scripts. Requests are limited to manifest entries under
// the random, integrity-checked route that served this exact editor.
export function load(name: string, prepare?: () => void) {
  if (!browserScripts.includes(name)) throw new Error('Unknown plot resource.');
  let loading = scripts.get(name);
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      prepare?.();
      const script = document.createElement('script');
      script.src = location.origin + location.pathname + '/' + name;
      script.onload = () => { script.remove(); resolve(); };
      script.onerror = () => {
        script.remove();
        scripts.delete(name);
        reject(new Error('绘图资源加载失败 / Failed to load ' + name));
      };
      document.head.append(script);
    });
    scripts.set(name, loading);
  }
  return loading;
}

let registered = false;
export async function engine(request: Resources) {
  await load('plotly.js', () => { globals.plotlyResourceFetch = request.plotly; });
  delete globals.plotlyResourceFetch;
  const api = globals.Plotly;
  if (!api) throw new Error('Plotly.js failed to initialize.');
  if (!registered) { api.register(zh); registered = true; }
  return api;
}

async function loadMath() {
  await load('mathjax.js', () => {
    Object.assign(window, { MathJax: {
      startup: { typeset: false },
      options: { enableMenu: false, enableAssistiveMml: false },
      tex: { packages: ['base', 'ams', 'newcommand', 'noundefined', 'configmacros'], maxBuffer: 8192, maxMacros: 1000 },
      svg: { fontCache: 'local' },
      loader: { load: [], require: () => Promise.reject(new Error('External TeX packages are disabled.')) },
    } });
  });
  await globals.MathJax?.startup.promise;
}

function geographic(figure: Figure) {
  return figure.data.some(t => t.type === 'scattergeo' || t.type === 'choropleth') ||
    figure.frames?.some(frame => frame.data?.some(t => t.type === 'scattergeo' || t.type === 'choropleth'));
}

function maps(figure: Figure) {
  const names = new Set<string>();
  let required = geographic(figure);
  // Include variants referenced by native sliders and buttons before user interaction.
  const scopes = new Set(['world']);
  const resolutions = new Set([110]);
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      if (typeof value[0] === 'string') visit({ [value[0]]: value[1] });
      else value.forEach(visit);
      return;
    }
    for (const [key, item] of Object.entries(value as Dict)) {
      if (key === 'type' && (Array.isArray(item) ? item : [item])
          .some(type => type === 'scattergeo' || type === 'choropleth')) required = true;
      if (/(^|\.)type$/.test(key) && item === 'albers usa') scopes.add('usa');
      if (/(^|\.)scope$/.test(key) && typeof item === 'string') scopes.add(item.replaceAll(' ', '-'));
      if (/(^|\.)resolution$/.test(key) && Number(item) === 50) resolutions.add(50);
      if (/^(?:geo\d*|projection|template|layout|updatemenus|sliders|buttons|steps|args2?)$/.test(key)) visit(item);
    }
  }
  visit(figure.layout);
  figure.frames?.forEach(frame => visit(frame.layout));
  if (!required) return names;
  for (const name of mapNames) {
    const [scope, resolution] = name.split('_');
    if (scopes.has(scope) && resolutions.has(parseInt(resolution))) names.add(name);
  }
  return names;
}

// Plotly's named white-bg style still references a public glyph source.
// A source-free native MapLibre style keeps these traces entirely offline.
export function prepareMaps(figure: Figure, layout: Dict, allowed: Set<string>) {
  const subplots = new Set(Object.keys(layout).filter(key => /^map\d*$/.test(key)));
  for (const trace of figure.data) {
    if (['scattermap', 'densitymap', 'choroplethmap'].includes(String(trace.type)))
      subplots.add(String(trace.subplot ?? 'map'));
  }
  for (const key of subplots) layout[key] = mapStyle((layout[key] ?? {}) as Dict, allowed);
}

export async function prepareResources(figure: Figure) {
  const pending = Array.from(maps(figure), name => load(name + '.js'));
  if (figure.config?.typesetMath !== false && figureHasMath(figure)) pending.push(loadMath());
  await Promise.all(pending);
}
