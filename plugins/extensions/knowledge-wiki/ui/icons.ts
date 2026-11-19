const paths: Record<string, string> = {
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2M3 3v5h5"/>',
  export: '<path d="M12 16V3m-4 4 4-4 4 4M4 15v6h16v-6"/>',
  previousPage: '<path d="m14 5-7 7 7 7"/>',
  nextPage: '<path d="m10 5 7 7-7 7"/>',
  rename: '<path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14zM3 22h18"/>',
  fit: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M8 8h8v8H8z"/>',
  zoomIn: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5M7 10h6m-3-3v6"/>',
  zoomOut: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5M7 10h6"/>',
  health: '<path d="M4 4h16v16H4zM7 12h3l2-5 2 10 2-5h2"/>',
  policy: '<path d="M5 3h14v18H5zM8 7h8m-8 5h8m-8 5h5"/>',
  legend: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  organize: '<path d="M4 5h6l2 2h8v13H4zM8 12h8m-8 4h5M16 2v4m-2-2h4"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  graph: '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="8" r="2"/><circle cx="12" cy="18" r="3"/><path d="m8 8 3 7m4-6-2 6M9 6l7 1"/>',
  pages: '<path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8m-8 4h6"/>',
  sources: '<path d="M3 6h7l2 2h9v12H3zM3 6V4h7l2 2"/>',
  candidates: '<path d="M9 4h10v16H5V8m3 4 3 3 6-6M3 4h6M6 1v6"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  sort: '<path d="M8 4v15m-3-3 3 3 3-3M16 20V5m-3 3 3-3 3 3"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-1 7M20 3v7h-7"/>',
  import: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  context: '<path d="M14 3h7v7m0-7L10 14M9 5H3v16h16v-6"/>',
  instruction: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  back: '<path d="m14 5-7 7 7 7"/>',
  previewOriginal: '<path d="M14 3h7v7m0-7L10 14M9 5H4v15h15v-5"/>',
  reextract: '<path d="M20 10a8 8 0 1 0-1 7M20 3v7h-7"/>',
  agentExtract: '<path d="M12 3v4m-2-2h4M5 8h14v11H5zM9 12h.01M15 12h.01M9 16h6M2 12v3m20-3v3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7"/>',
  newArticle: '<path d="M13 21H5V3h10l4 4v5M14 3v5h5m0 6v7m-3.5-3.5h7"/>',
  sourceArticles: '<path d="M5 4h14v16H5zM8 8h8m-8 4h8m-8 4h4"/>',
  copyArticleLink: '<path d="M10 13l4-4m-7 5-2 2a3 3 0 0 0 4 4l4-4a3 3 0 0 0 0-4m4-2 2-2a3 3 0 0 0-4-4l-4 4a3 3 0 0 0 0 4"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  complete: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  partial: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/>',
  pending: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  failed: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
  read: '<path d="M3 5h7a3 3 0 0 1 2 1 3 3 0 0 1 2-1h7v15h-7a3 3 0 0 0-2 1 3 3 0 0 0-2-1H3zM12 6v15"/>',
  focusGraph: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  interact: '<path d="M12 2v20M2 12h20m-13-7 3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3m14-6 3 3-3 3"/>',
};
export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  // Only static, developer-owned paths are interpreted as markup.
  svg.innerHTML = paths[name] ?? paths.pages;
  return svg;
}
