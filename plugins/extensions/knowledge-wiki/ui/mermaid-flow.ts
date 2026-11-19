const namespace = 'http://www.w3.org/2000/svg';
const MAX_INPUT = 4096;
const MAX_NODES = 32;
const MAX_EDGES = 48;
const nodeWidth = 152, nodeHeight = 66, margin = 20;

type Shape = 'box' | 'rounded' | 'decision';
type NodeRef = { id: string; label?: string; shape: Shape };
type Edge = { from: string; to: string; label?: string };
type Diagram = { horizontal: boolean; nodes: Map<string, NodeRef>; edges: Edge[] };
type Point = { x: number; y: number };

const delimiters = new Map<string, { close: string; shape: Shape }>([
  ['[', { close: ']', shape: 'box' }], ['(', { close: ')', shape: 'rounded' }], ['{', { close: '}', shape: 'decision' }],
]);

function safeLabel(value: string): boolean {
  return value.length > 0 && value.length <= 100 && !/[<>\u0000-\u001f\u007f]/.test(value);
}

function readNode(value: string): { ref: NodeRef; rest: string } | undefined {
  const id = /^[a-z\d_]+(?:-[a-z\d_]+)*/i.exec(value)?.[0];
  if (!id || id.length > 32) return;
  const rest = value.slice(id.length).trimStart();
  const form = delimiters.get(rest[0]);
  if (!form) return { ref: { id, shape: 'box' }, rest };
  const quoted = rest[1] === '"';
  const end = rest.indexOf(quoted ? '"' : form.close, quoted ? 2 : 1);
  if (end < 0) return;
  const label = rest.slice(quoted ? 2 : 1, end).trim();
  if (!safeLabel(label) || (!quoted && /[\[\](){}"]/.test(label))) return;
  const tail = rest.slice(end + 1).trimStart();
  if (quoted && !tail.startsWith(form.close)) return;
  return { ref: { id, label, shape: form.shape }, rest: (quoted ? tail.slice(1) : tail).trimStart() };
}

function readArrow(value: string): { label?: string; rest: string } | undefined {
  if (value.startsWith('-->')) {
    const rest = value.slice(3).trimStart();
    if (!rest.startsWith('|')) return { rest };
    const end = rest.indexOf('|', 1);
    if (end < 0) return;
    const label = rest.slice(1, end).trim();
    return safeLabel(label) ? { label, rest: rest.slice(end + 1).trimStart() } : undefined;
  }
  const labeled = /^--\s+(.{1,100}?)\s+-->/.exec(value);
  if (labeled && safeLabel(labeled[1])) return { label: labeled[1], rest: value.slice(labeled[0].length).trimStart() };
}

function parseFlow(value: string): Diagram | undefined {
  if (value.length > MAX_INPUT || /<|%%\s*\{/.test(value)) return;
  const [header, ...lines] = value.trim().split('\n');
  const direction = /^(?:flowchart|graph)\s+(TB|TD|LR)\s*;?\s*$/i.exec(header)?.[1].toUpperCase();
  if (!direction || lines.length > 96) return;
  const nodes = new Map<string, NodeRef>();
  const edges: Edge[] = [];
  const register = (node: NodeRef) => {
    const previous = nodes.get(node.id);
    if (previous?.label !== undefined && node.label !== undefined && (previous.label !== node.label || previous.shape !== node.shape)) return false;
    if (!previous || node.label !== undefined) nodes.set(node.id, node);
    return nodes.size <= MAX_NODES;
  };
  for (const raw of lines) {
    const line = raw.trim().replace(/;\s*$/, '');
    if (!line || (line.startsWith('%%') && !line.startsWith('%%{'))) continue;
    if (/^(?:click|href|style|class|classDef|linkStyle|subgraph|direction|end|accTitle|accDescr)(?:\s|:|$)/i.test(line)) return;
    let from = readNode(line);
    if (!from || !register(from.ref)) return;
    while (from.rest) {
      if (edges.length >= MAX_EDGES) return;
      const arrow = readArrow(from.rest);
      if (!arrow) return;
      const to = readNode(arrow.rest);
      if (!to || !register(to.ref)) return;
      edges.push({ from: from.ref.id, to: to.ref.id, label: arrow.label });
      from = to;
    }
  }
  if (nodes.size) return { horizontal: direction === 'LR', nodes, edges };
}

function layoutFlow({ nodes, edges, horizontal }: Diagram) {
  const ranks = new Map<string, number>(), remaining = new Set(nodes.keys());
  while (remaining.size) {
    const ready = [...remaining].filter(id => edges.every(edge => edge.to !== id || ranks.has(edge.from)));
    if (!ready.length) return;
    for (const id of ready) {
      const parents = edges.filter(edge => edge.to === id);
      ranks.set(id, Math.max(0, ...parents.map(edge => ranks.get(edge.from)! + 1)));
      remaining.delete(id);
    }
  }
  const layers: string[][] = [];
  for (const [id, rank] of ranks) (layers[rank] ??= []).push(id);
  const positions = new Map<string, Point>();
  const columns = horizontal ? layers.length : Math.max(...layers.map(layer => layer.length));
  const rows = horizontal ? Math.max(...layers.map(layer => layer.length)) : layers.length;
  const columnGap = horizontal ? 88 : 30, rowGap = horizontal ? 30 : 72;
  const width = columns * (nodeWidth + columnGap) - columnGap + margin * 2;
  const height = rows * (nodeHeight + rowGap) - rowGap + margin * 2;
  layers.forEach((layer, rank) => layer.forEach((id, index) => {
    const center = (horizontal ? rows : columns) - layer.length;
    const column = horizontal ? rank : index + center / 2;
    const row = horizontal ? index + center / 2 : rank;
    positions.set(id, { x: margin + nodeWidth / 2 + column * (nodeWidth + columnGap), y: margin + nodeHeight / 2 + row * (nodeHeight + rowGap) });
  }));
  return { width, height, positions };
}

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const element = document.createElementNS(namespace, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  return element;
}

function drawEdge(svg: SVGSVGElement, edge: Edge, from: Point, to: Point, horizontal: boolean) {
  const end = { x: to.x - (horizontal ? nodeWidth / 2 : 0), y: to.y - (horizontal ? 0 : nodeHeight / 2) };
  const start = { x: from.x + (horizontal ? nodeWidth / 2 : 0), y: from.y + (horizontal ? 0 : nodeHeight / 2) };
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const controls = horizontal ? `${mid.x} ${start.y} ${mid.x} ${end.y}` : `${start.x} ${mid.y} ${end.x} ${mid.y}`;
  const tip = horizontal ? `${end.x - 7},${end.y - 4} ${end.x - 7},${end.y + 4}` : `${end.x - 4},${end.y - 7} ${end.x + 4},${end.y - 7}`;
  svg.append(svgElement('path', { class: 'mermaid-edge', d: `M${start.x} ${start.y} C${controls} ${end.x} ${end.y}` }),
    svgElement('polygon', { class: 'mermaid-arrow', points: `${end.x},${end.y} ${tip}` }));
  if (edge.label) {
    const text = svgElement('text', { class: 'mermaid-edge-label', x: mid.x, y: mid.y - 6, 'text-anchor': 'middle' });
    const label = [...edge.label];
    text.textContent = label.length > 18 ? `${label.slice(0, 17).join('')}…` : edge.label;
    const title = svgElement('title'); title.textContent = edge.label; text.append(title); svg.append(text);
  }
}

function drawNode(svg: SVGSVGElement, node: NodeRef, { x, y }: Point) {
  const group = svgElement('g', { class: 'mermaid-node' });
  group.append(node.shape === 'decision'
    ? svgElement('polygon', { points: `${x},${y - nodeHeight / 2} ${x + nodeWidth / 2},${y} ${x},${y + nodeHeight / 2} ${x - nodeWidth / 2},${y}` })
    : svgElement('rect', { x: x - nodeWidth / 2, y: y - nodeHeight / 2, width: nodeWidth, height: nodeHeight, rx: node.shape === 'rounded' ? 12 : 3 }));
  const label = node.label ?? node.id;
  const title = svgElement('title'); title.textContent = label; group.append(title);
  const chars = [...label], lineWidth = node.shape === 'decision' ? 8 : 12;
  const text = svgElement('text', { 'text-anchor': 'middle' });
  const count = Math.min(3, Math.ceil(chars.length / lineWidth));
  for (let index = 0; index < count; index++) {
    const part = svgElement('tspan', { x, y: y + 4 + (index - (count - 1) / 2) * 14 });
    const limit = (index + 1) * lineWidth, truncated = index === 2 && chars.length > limit;
    part.textContent = chars.slice(index * lineWidth, truncated ? limit - 1 : limit).join('') + (truncated ? '…' : '');
    text.append(part);
  }
  group.append(text); svg.append(group);
}

/** Restricted Mermaid flowchart syntax rendered with local SVG nodes. */
export function mermaidFlow(value: string): HTMLElement | undefined {
  const diagram = parseFlow(value);
  if (!diagram) return;
  const layout = layoutFlow(diagram);
  if (!layout) return;
  const { width, height, positions } = layout;
  const svg = svgElement('svg', { role: 'img', viewBox: `0 0 ${width} ${height}`, width, height });
  const title = svgElement('title'); title.textContent = 'Mermaid';
  const description = svgElement('desc'); description.textContent = value;
  svg.append(title, description);
  for (const edge of diagram.edges) drawEdge(svg, edge, positions.get(edge.from)!, positions.get(edge.to)!, diagram.horizontal);
  for (const node of diagram.nodes.values()) drawNode(svg, node, positions.get(node.id)!);
  const wrapper = document.createElement('div'); wrapper.className = 'markdown-mermaid'; wrapper.tabIndex = 0;
  wrapper.append(svg);
  return wrapper;
}
