export interface GraphPoint { x: number; y: number }
interface LayoutNode { id: string; kind: 'page' | 'source' }
interface LayoutLink { source: string; target: string }
const phase = (id: string) => [...id].reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 7) / 0xffffffff * Math.PI * 2;
const finite = (point: GraphPoint | undefined): point is GraphPoint => Boolean(point && Number.isFinite(point.x) && Number.isFinite(point.y));

/** Bounded layout of real components; cached nodes remain fixed when data grows. */
export function layoutGraphNodes(nodes: LayoutNode[], links: LayoutLink[], cached: ReadonlyMap<string, GraphPoint>): Map<string, GraphPoint> {
  const positions = new Map<string, GraphPoint>();
  const adjacency = new Map(nodes.map(node => [node.id, new Set<string>()]));
  for (const link of links) {
    if (link.source === link.target || !adjacency.has(link.source) || !adjacency.has(link.target)) continue;
    adjacency.get(link.source)!.add(link.target); adjacency.get(link.target)!.add(link.source);
  }
  for (const node of nodes) { const point = cached.get(node.id); if (finite(point)) positions.set(node.id, { ...point }); }
  if (positions.size === nodes.length) return positions;
  const fixed = new Set(positions.keys());
  const relax = (ids: string[], iterations: number) => {
    for (let step = 0; step < iterations; step++) {
      const delta = new Map(ids.map(id => [id, { x: 0, y: 0 }]));
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const a = positions.get(ids[i])!, b = positions.get(ids[j])!;
        const dx = a.x - b.x || .1, dy = a.y - b.y || .1, distance = Math.max(1, Math.hypot(dx, dy));
        const force = Math.min(9, 4800 / (distance * distance)) + Math.max(0, 45 - distance) * .1;
        const da = delta.get(ids[i])!, db = delta.get(ids[j])!;
        da.x += dx / distance * force; da.y += dy / distance * force;
        db.x -= dx / distance * force; db.y -= dy / distance * force;
      }
      for (const id of ids) for (const neighbor of [...adjacency.get(id)!].sort()) {
        if (!delta.has(neighbor) || id > neighbor) continue;
        const a = positions.get(id)!, b = positions.get(neighbor)!, dx = b.x - a.x, dy = b.y - a.y;
        const distance = Math.max(1, Math.hypot(dx, dy)), force = (distance - 105) * .035;
        delta.get(id)!.x += dx / distance * force; delta.get(id)!.y += dy / distance * force;
        delta.get(neighbor)!.x -= dx / distance * force; delta.get(neighbor)!.y -= dy / distance * force;
      }
      for (const id of ids) {
        if (fixed.has(id)) continue;
        const point = positions.get(id)!, move = delta.get(id)!;
        point.x += Math.max(-6, Math.min(6, move.x)); point.y += Math.max(-6, Math.min(6, move.y));
      }
    }
  };
  if (fixed.size) {
    const old = [...positions.values()];
    const center = { x: old.reduce((sum, point) => sum + point.x, 0) / old.length, y: old.reduce((sum, point) => sum + point.y, 0) / old.length };
    const radius = Math.max(100, ...old.map(point => Math.hypot(point.x - center.x, point.y - center.y))) + 100;
    let index = 0;
    for (const node of nodes) if (!positions.has(node.id)) {
      const neighbors = [...adjacency.get(node.id)!].map(id => positions.get(id)).filter(finite);
      const base = neighbors.length ? { x: neighbors.reduce((sum, point) => sum + point.x, 0) / neighbors.length, y: neighbors.reduce((sum, point) => sum + point.y, 0) / neighbors.length } : center;
      const angle = phase(node.id) + index++ * 2.399963, distance = neighbors.length ? 110 : radius;
      positions.set(node.id, { x: base.x + Math.cos(angle) * distance, y: base.y + Math.sin(angle) * distance });
    }
    relax(nodes.map(node => node.id), 100);
    return positions;
  }
  const ordered = [...nodes].sort((a, b) => adjacency.get(b.id)!.size - adjacency.get(a.id)!.size || a.id.localeCompare(b.id));
  const visited = new Set<string>(), components: { ids: string[]; width: number; height: number }[] = [];
  for (const first of ordered) {
    if (visited.has(first.id)) continue;
    const ids = [first.id]; visited.add(first.id);
    for (let index = 0; index < ids.length; index++) for (const neighbor of [...adjacency.get(ids[index])!].sort()) if (!visited.has(neighbor)) { visited.add(neighbor); ids.push(neighbor); }
    const ring = Math.max(90, Math.sqrt(ids.length) * 38);
    ids.forEach((id, index) => {
      const angle = index * 2.399963 + phase(first.id), radius = index ? ring * Math.sqrt(index / Math.max(1, ids.length - 1)) : 0;
      positions.set(id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
    });
    relax(ids, 140);
    const points = ids.map(id => positions.get(id)!);
    const minX = Math.min(...points.map(point => point.x)), minY = Math.min(...points.map(point => point.y));
    const spanX = Math.max(...points.map(point => point.x)) - minX, spanY = Math.max(...points.map(point => point.y)) - minY;
    const width = Math.max(100, spanX + 64), height = Math.max(100, spanY + 64);
    ids.forEach(id => { const point = positions.get(id)!; point.x += (width - spanX) / 2 - minX; point.y += (height - spanY) / 2 - minY; });
    components.push({ ids, width, height });
  }
  const area = components.reduce((sum, component) => sum + (component.width + 45) * (component.height + 45), 0);
  const rowWidth = Math.max(300, Math.sqrt(area) * 1.25, ...components.map(component => component.width));
  let x = 0, y = 0, rowHeight = 0;
  for (const component of components) {
    if (x && x + component.width > rowWidth) { x = 0; y += rowHeight + 45; rowHeight = 0; }
    component.ids.forEach(id => { const point = positions.get(id)!; point.x += x; point.y += y; });
    x += component.width + 45; rowHeight = Math.max(rowHeight, component.height);
  }
  return positions;
}

/** One scale preserves the topology; sparse graphs remain compact on large screens. */
export function fitGraphCamera(points: Iterable<GraphPoint>, width: number, height: number, zoom = 1, panX = 0, panY = 0) {
  const values = [...points];
  const minX = values.length ? Math.min(...values.map(point => point.x)) : 0, maxX = values.length ? Math.max(...values.map(point => point.x)) : 0;
  const minY = values.length ? Math.min(...values.map(point => point.y)) : 0, maxY = values.length ? Math.max(...values.map(point => point.y)) : 0;
  const spanX = Math.max(120, maxX - minX), spanY = Math.max(120, maxY - minY);
  const scale = Math.max(.025, Math.min((width - 80) / spanX, (height - 115) / spanY, 1.35)) * zoom;
  return { scale, x: width / 2 - (minX + maxX) / 2 * scale + panX, y: (height - 15) / 2 - (minY + maxY) / 2 * scale + panY };
}
