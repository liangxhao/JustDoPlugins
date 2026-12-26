import { z } from 'zod';

export function publicUrl(text: string) {
  if (text.length > 2048 || !/^https:\/\//i.test(text) || /[\s<>"'\\]/.test(text)) return false;
  try {
    const url = new URL(text);
    const host = url.hostname.replace(/\.$/, '');
    return !url.username && !url.password && !url.hash && !url.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) && !/(^|\.)(localhost|internal|local|lan|home|arpa)$/i.test(host);
  } catch { return false; }
}

const tile = z.string().refine(text => publicUrl(text) && !text.includes('?') &&
  !/[{}]/.test(text.replace(/\{[xyz]\}/g, '')) &&
  ['{x}', '{y}', '{z}'].every(part => text.slice(text.indexOf('/', 8)).includes(part)));

export const tileLayers = z.array(z.object({
  sourcetype: z.literal('raster'), type: z.literal('raster'), source: z.array(tile).min(1).max(4),
  below: z.literal('traces').optional(), opacity: z.number().min(0).max(1).optional(),
  sourceattribution: z.string().max(256).regex(/^[^<>&]+$/).optional(),
  visible: z.boolean().optional(), minzoom: z.number().min(0).max(24).optional(),
  maxzoom: z.number().min(0).max(24).optional(),
}).strict()).max(4);

export const presets = {
  'open-street-map': 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  'carto-positron': 'https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png',
  'carto-darkmatter': 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
  'carto-voyager': 'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
};

type Dict = Record<string, unknown>;

export function tileSources(map: Dict) {
  const urls = (map.layers as z.infer<typeof tileLayers> | undefined)?.flatMap(layer => layer.source) ?? [];
  const name = String(map.style ?? '');
  if (Object.hasOwn(presets, name)) urls.push(presets[name as keyof typeof presets]);
  return urls;
}

export function mapStyle(map: Dict, allowed: Set<string>): Dict {
  const name = String(map.style ?? '');
  const url = Object.hasOwn(presets, name) && presets[name as keyof typeof presets];
  const base = url && allowed.has(url);
  const style = {
    version: 8,
    sources: base ? { basemap: {
      type: 'raster', tiles: [url], tileSize: 256,
      attribution: '© OpenStreetMap contributors' + (name.startsWith('carto-') ? ' © CARTO' : ''),
    } } : {},
    layers: base ? [{ id: 'basemap', source: 'basemap', type: 'raster' }] : [],
  };
  const layers = (map.layers as z.infer<typeof tileLayers> | undefined)?.filter(layer =>
    layer.source.every(template => allowed.has(template)));
  return { zoom: 1, ...map, style, layers };
}
