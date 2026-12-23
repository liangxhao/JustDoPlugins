import type { Icon } from '@modelcontextprotocol/sdk/types.js';

export function frameSvgIcon(source: string, background: string, padding = 4) {
  // The source is a bundled SVG. Preserve its viewBox and paths, only size it within the tile.
  const size = 32 - 2 * padding;
  const inset = source.trim().replace(/^<svg\b[^>]*>/, root =>
    root.replace(/\s(?:width|height)="[^"]*"/g, '')
      .replace('<svg', `<svg x="${padding}" y="${padding}" width="${size}" height="${size}"`));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${background}"/>${inset}</svg>`;
}

export function appIcons(light: string, dark: string): Icon[] {
  return (['light', 'dark'] as const).map(theme => ({
    src: 'data:image/svg+xml;base64,' + Buffer.from(theme === 'light' ? light : dark).toString('base64'),
    mimeType: 'image/svg+xml',
    sizes: ['32x32'],
    theme,
  }));
}
