import { fitGraphCamera, layoutGraphNodes } from './graph-layout';
import type { GraphEdge } from '../contracts';
import type { ResearchGraph } from '../research-contracts';

export interface GraphItem { id: string; label: string; kind: 'page' | 'source'; tone?: string; description?: string }
export interface GraphLink {
  id?: string;
  source: string;
  target: string;
  kind: GraphEdge['kind'] | ResearchGraph['relations'][number]['kind'];
  label: string;
}
interface Point { x: number; y: number }
export interface GraphState {
  x: number; y: number; zoom: number; positions: Map<string, Point>;
  focusId?: string; signature: string; selected?: string;
}
export type GraphHandle = (() => void) & {
  fit(): void;
  zoom(factor: number): void;
  select(id?: string): void;
  locate(id: string): void;
  markInsights(ids: readonly string[]): void;
};
export const createGraphState = (): GraphState => ({ x: 0, y: 0, zoom: 1, positions: new Map(), signature: '' });
const ns = 'http://www.w3.org/2000/svg';
const svgNode = <K extends keyof SVGElementTagNameMap>(name: K) => document.createElementNS(ns, name);

/** Offline bounded SVG. Positions are display state; no invented nodes or facts. */
export function drawGraph(container: HTMLElement, items: GraphItem[], inputLinks: GraphLink[], selected: string | undefined,
  choose: (item: GraphItem) => void, interactive: boolean, state: GraphState, exit?: () => void,
  edgeOptions?: { label: string; choose: (link: GraphLink) => void }): GraphHandle {
  const events = new AbortController(), animations = new Set<Animation>();
  const nodes = items.slice(0, 80), byId = new Map(nodes.map(node => [node.id, node]));
  const links = inputLinks.filter(link => byId.has(link.source) && byId.has(link.target)).slice(0, 2000);
  const adjacency = new Map(nodes.map(node => [node.id, new Set<string>()]));
  links.forEach(link => { adjacency.get(link.source)!.add(link.target); adjacency.get(link.target)!.add(link.source); });
  const screenRadius = (node: GraphItem) => (node.kind === 'page' ? 10 : 7) + Math.min(6, Math.sqrt(adjacency.get(node.id)!.size) * 1.4);
  const signature = nodes.map(node => node.id).sort().join(',') + links.map(link => `${link.source}:${link.kind}:${link.target}`).sort().join(',');
  const changed = state.signature !== signature;
  const svg = svgNode('svg'), layer = svgNode('g');
  svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', edgeOptions?.label ?? 'Knowledge graph'); svg.append(layer);
  svg.style.touchAction = interactive ? 'none' : 'pan-y';
  const marks = new Map<string, SVGGElement>(), edgeMarks: SVGPathElement[] = [];
  const edgeTargets: SVGPathElement[] = [];
  const parallel = new Map<GraphLink, number>();
  const marker = edgeOptions ? svgNode('marker') : undefined;
  if (marker) {
    const defs = svgNode('defs'), arrow = svgNode('path');
    marker.id = `graph-arrow-${crypto.randomUUID()}`;
    marker.setAttribute('viewBox', '0 0 8 8');
    marker.setAttribute('refX', '8'); marker.setAttribute('refY', '4'); marker.setAttribute('orient', 'auto');
    marker.setAttribute('markerUnits', 'userSpaceOnUse');
    arrow.setAttribute('d', 'M0,0 L8,4 L0,8 Z'); arrow.setAttribute('fill', 'context-stroke');
    marker.append(arrow); defs.append(marker); svg.prepend(defs);
    const pairs = new Map<string, GraphLink[]>();
    for (const link of links) {
      const key = JSON.stringify([link.source, link.target].sort());
      const group = pairs.get(key) ?? []; group.push(link); pairs.set(key, group);
    }
    for (const group of pairs.values()) group.forEach((link, index) => {
      parallel.set(link, (index - (group.length - 1) / 2) * 20 * (link.source < link.target ? 1 : -1));
    });
  }
  const positions = layoutGraphNodes(nodes, links, state.positions);
  positions.forEach((position, id) => state.positions.set(id, { ...position }));
  while (state.positions.size > 320) { const id = [...state.positions.keys()].find(value => !byId.has(value)); if (!id) break; state.positions.delete(id); }
  const animate = (element: Element, frames: Keyframe[], duration = 240) => {
    const animation = element.animate(frames, { duration, easing: 'ease-out' }); animations.add(animation);
    animation.finished.then(() => animations.delete(animation)).catch(() => animations.delete(animation));
    return animation;
  };
  links.forEach((link, index) => {
    const a = positions.get(link.source)!, b = positions.get(link.target)!;
    const path = svgNode('path'); path.setAttribute('d', `M${a.x},${a.y} L${b.x},${b.y}`);
    path.setAttribute('class', `graph-edge ${link.kind}`); path.setAttribute('vector-effect', 'non-scaling-stroke');
    path.setAttribute('role', 'img'); path.setAttribute('aria-label', `${byId.get(link.source)!.label} · ${link.label} · ${byId.get(link.target)!.label}`);
    const title = svgNode('title'); title.textContent = link.label; path.append(title); layer.append(path); edgeMarks.push(path);
    if (marker) {
      path.setAttribute('marker-end', `url(#${marker.id})`);
      path.dataset.edgeIndex = String(index);
      const hit = svgNode('path'); hit.classList.add('graph-edge-target'); hit.dataset.edgeIndex = String(index);
      hit.setAttribute('vector-effect', 'non-scaling-stroke'); hit.setAttribute('aria-hidden', 'true');
      if (link.id) hit.dataset.edgeId = link.id;
      layer.append(hit); edgeTargets.push(hit);
    }
  });
  const radius = screenRadius;
  nodes.forEach(node => {
    const point = positions.get(node.id)!, group = svgNode('g'); group.dataset.nodeId = node.id;
    if (node.tone) group.dataset.tone = node.tone;
    group.setAttribute('transform', `translate(${point.x} ${point.y})`); group.setAttribute('class', `graph-node ${node.kind}${node.id === selected ? ' selected' : ''}`);
    group.setAttribute('role', 'button'); group.setAttribute('aria-label', node.label);
    if (node.description) group.setAttribute('aria-description', node.description);
    group.setAttribute('aria-pressed', String(node.id === selected));
    const title = svgNode('title'); title.textContent = node.label; group.append(title);
    const hit = svgNode('circle'); hit.setAttribute('class', 'graph-hit');
    const halo = svgNode('circle'); halo.setAttribute('class', 'graph-halo');
    const shape = node.kind === 'source' ? svgNode('rect') : svgNode('circle'); shape.setAttribute('class', 'graph-mark'); shape.setAttribute('vector-effect', 'non-scaling-stroke');
    group.append(hit, halo, shape); layer.append(group); marks.set(node.id, group);
  });
  let width = 0, height = 0, scaleX = 1, scaleY = 1, tx = 0, ty = 0, disposed = false;
  let cameraAnimation: Animation | undefined, dragFrame: number | undefined;
  let hoveredId: string | undefined;
  let locatedId: string | undefined;
  const measure = document.createElement('canvas').getContext('2d')!;
  const textWidths = new Map<string, number>();
  const widthOf = (text: string) => {
    const known = textWidths.get(text);
    if (known !== undefined) return known;
    const value = measure.measureText(text).width; textWidths.set(text, value); return value;
  };
  const shorten = (text: string, maximum: number) => {
    if (widthOf(text) <= maximum) return text;
    const characters = [...text]; let low = 0, high = characters.length;
    while (low < high) { const middle = Math.ceil((low + high) / 2); if (widthOf(characters.slice(0, middle).join('') + '…') <= maximum) low = middle; else high = middle - 1; }
    return characters.slice(0, low).join('') + '…';
  };
  function labels() {
    marks.forEach(group => group.querySelectorAll('.graph-label').forEach(label => label.remove()));
    measure.font = `500 12px ${getComputedStyle(container).fontFamily}`;
    const occupied = [{ x: 0, y: 0, width: 145, height: 32 }, { x: width - 40, y: 0, width: 40, height: 40 }, { x: Math.max(0, width - 190), y: height - 48, width: 190, height: 48 }];
    const priority = (node: GraphItem) => node.id === selected ? 3 : node.id === hoveredId ? 2 : node.id === state.focusId ? 1 : 0;
    const ranked = [...nodes].sort((a, b) => priority(b) - priority(a) || adjacency.get(b.id)!.size - adjacency.get(a.id)!.size || Number(b.kind === 'page') - Number(a.kind === 'page'));
    const budget = nodes.length <= 12 ? nodes.length : Math.max(5, Math.floor(width * height / 16000));
    let shown = 0;
    for (const node of ranked) {
      const important = priority(node) > 0;
      if (!important && shown >= budget) continue;
      const point = positions.get(node.id)!, x = point.x * scaleX + tx, y = point.y * scaleY + ty;
      if (x < -20 || x > width + 20 || y < -20 || y > height + 20) continue;
      const text = shorten(node.label, Math.min(width < 380 ? 160 : 230, width - 36));
      const textWidth = widthOf(text), labelWidth = textWidth + 12, r = radius(node);
      const centeredX = Math.max(labelWidth / 2 + 7 - x, Math.min(width - labelWidth / 2 - 7 - x, 0));
      const offsets = [{ x: r + 8 + labelWidth / 2, y: 4 }, { x: 0, y: r + 20 }, { x: 0, y: -r - 11 }, { x: -r - 8 - labelWidth / 2, y: 4 }, { x: centeredX, y: r + 20 }, { x: centeredX, y: -r - 11 }];
      if (important) for (const distance of [40, 70, 105]) offsets.push(
        { x: centeredX, y: r + 20 + distance }, { x: centeredX, y: -r - 11 - distance },
        { x: r + 8 + labelWidth / 2 + distance, y: 4 }, { x: -r - 8 - labelWidth / 2 - distance, y: 4 },
      );
      const rectangle = (offset: Point) => ({ x: x + offset.x - labelWidth / 2, y: y + offset.y - 14, width: labelWidth, height: 21 });
      const safe = (offset: Point) => {
        const rect = rectangle(offset);
        return rect.x >= 5 && rect.x + rect.width <= width - 5 && rect.y >= 3 && rect.y + rect.height <= height - 3 &&
          !occupied.some(other => rect.x < other.x + other.width + 3 && rect.x + rect.width + 3 > other.x && rect.y < other.y + other.height + 3 && rect.y + rect.height + 3 > other.y);
      };
      const overlapCount = (offset: Point) => {
        const rect = rectangle(offset);
        return nodes.filter(other => {
          const p = positions.get(other.id)!, clearance = screenRadius(other) + 4;
          return other.id !== node.id && p.x * scaleX + tx > rect.x - clearance && p.x * scaleX + tx < rect.x + rect.width + clearance && p.y * scaleY + ty > rect.y - clearance && p.y * scaleY + ty < rect.y + rect.height + clearance;
        }).length;
      };
      let offset = offsets.find(candidate => safe(candidate) && overlapCount(candidate) === 0);
      if (!offset && important) {
        // Selected/hovered/focused names remain readable in dense clusters.
        // Search bounded callout rows; controls and earlier labels stay reserved.
        const callouts: Point[] = [];
        const centers = [x + centeredX, labelWidth / 2 + 7, width / 2, width - labelWidth / 2 - 7];
        for (let row = 42; row < height - 52; row += Math.max(25, (height - 90) / 24))
          for (const center of centers) { const candidate = { x: center - x, y: row - y }; if (safe(candidate)) callouts.push(candidate); }
        offset = callouts.map(candidate => ({ candidate, overlap: overlapCount(candidate), distance: Math.hypot(candidate.x, candidate.y) }))
          .sort((a, b) => a.overlap - b.overlap || a.distance - b.distance)[0]?.candidate;
      }
      if (!offset) continue;
      const rect = rectangle(offset);
      const label = svgNode('g'); label.setAttribute('class', `graph-label${important ? ' emphasized' : ''}`); label.setAttribute('transform', `scale(${1 / scaleX} ${1 / scaleY})`); label.setAttribute('aria-hidden', 'true');
      if (important) {
        const endpoint = { x: Math.max(offset.x - labelWidth / 2, Math.min(offset.x + labelWidth / 2, 0)), y: Math.max(offset.y - 14, Math.min(offset.y + 7, 0)) };
        const distance = Math.hypot(endpoint.x, endpoint.y);
        if (distance > r + 12) {
          const leader = svgNode('line'); leader.setAttribute('class', 'graph-label-leader'); leader.setAttribute('x1', String(endpoint.x / distance * (r + 5))); leader.setAttribute('y1', String(endpoint.y / distance * (r + 5))); leader.setAttribute('x2', String(endpoint.x)); leader.setAttribute('y2', String(endpoint.y)); label.append(leader);
        }
        const background = svgNode('rect'); background.setAttribute('class', 'graph-label-background');
        background.setAttribute('x', String(offset.x - labelWidth / 2)); background.setAttribute('y', String(offset.y - 14)); background.setAttribute('width', String(labelWidth)); background.setAttribute('height', '21'); background.setAttribute('rx', '4'); label.append(background);
      }
      const textNode = svgNode('text'); textNode.setAttribute('x', String(offset.x - textWidth / 2)); textNode.setAttribute('y', String(offset.y)); textNode.style.fontSize = '12px'; textNode.textContent = text; label.append(textNode);
      marks.get(node.id)!.append(label); occupied.push(rect); shown++;
    }
    // Opaque callouts must paint above any nodes underneath, selected last.
    for (const node of [...ranked].reverse()) if (priority(node)) {
      const group = marks.get(node.id)!;
      // Moving a focused SVG group can discard the browser's keyboard focus.
      if (document.activeElement !== group) layer.append(group);
    }
  }
  function camera(smooth = false) {
    const old = layer.getAttribute('transform') ?? '';
    const previousVisual = smooth ? getComputedStyle(layer).transform : '';
    const frame = fitGraphCamera(positions.values(), width, height, state.zoom, state.x, state.y);
    const located = locatedId ? positions.get(locatedId) : undefined;
    if (located) {
      const dx = width / 2 - (located.x * frame.scale + frame.x);
      const dy = height / 2 - (located.y * frame.scale + frame.y);
      state.x += dx; state.y += dy;
      frame.x += dx; frame.y += dy;
    }
    scaleX = scaleY = frame.scale; tx = frame.x; ty = frame.y;
    if (marker) {
      marker.setAttribute('markerWidth', String(8 / scaleX)); marker.setAttribute('markerHeight', String(8 / scaleX));
      links.forEach((link, index) => {
        const a = positions.get(link.source)!, b = positions.get(link.target)!;
        const length = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        const lane = (parallel.get(link) ?? 0) / scaleX;
        const control = {
          x: (a.x + b.x) / 2 - (b.y - a.y) / length * lane,
          y: (a.y + b.y) / 2 + (b.x - a.x) / length * lane,
        };
        const inset = (point: Point, id: string) => {
          const ratio = Math.min(.8, (radius(byId.get(id)!) + 2) / (scaleX * Math.max(1, Math.hypot(control.x - point.x, control.y - point.y))));
          return { x: point.x + (control.x - point.x) * ratio, y: point.y + (control.y - point.y) * ratio };
        };
        const start = inset(a, link.source), end = inset(b, link.target);
        const path = `M${start.x},${start.y} Q${control.x},${control.y} ${end.x},${end.y}`;
        edgeMarks[index].setAttribute('d', path); edgeTargets[index].setAttribute('d', path);
      });
    }
    const transform = `matrix(${scaleX} 0 0 ${scaleY} ${tx} ${ty})`; layer.setAttribute('transform', transform);
    svg.dataset.panX = String(state.x); svg.dataset.panY = String(state.y); svg.dataset.zoom = String(state.zoom);
    marks.forEach((group, id) => {
      const node = byId.get(id)!, r = radius(node), inverse = `scale(${1 / scaleX} ${1 / scaleY})`;
      const hit = group.querySelector('.graph-hit')!; hit.setAttribute('r', '20'); hit.setAttribute('transform', inverse);
      const halo = group.querySelector('.graph-halo')!; halo.setAttribute('r', String(r + 5)); halo.setAttribute('vector-effect', 'non-scaling-stroke'); halo.setAttribute('transform', inverse);
      const shape = group.querySelector('.graph-mark')!;
      shape.setAttribute('transform', inverse);
      if (node.kind === 'source') { shape.setAttribute('x', String(-r)); shape.setAttribute('y', String(-r)); shape.setAttribute('width', String(2 * r)); shape.setAttribute('height', String(2 * r)); shape.setAttribute('rx', '1.5'); }
      else shape.setAttribute('r', String(r));
    });
    labels();
    cameraAnimation?.cancel();
    const cssMatrix = (value: string) => value.replace(/^matrix\((.*)\)$/, (_, parts: string) => `matrix(${parts.trim().split(/\s+/).join(', ')})`);
    if (smooth && old && old !== transform) cameraAnimation = animate(layer, [{ transform: previousVisual && previousVisual !== 'none' ? previousVisual : cssMatrix(old) }, { transform: cssMatrix(transform) }]);
  }
  const fit = () => { locatedId = undefined; state.x = 0; state.y = 0; state.zoom = 1; camera(true); };
  const zoom = (factor: number) => { state.zoom = Math.max(.45, Math.min(4, state.zoom * factor)); camera(true); };
  function highlight(id?: string) {
    const neighborhood = id && byId.has(id) ? new Set([id, ...adjacency.get(id)!]) : undefined;
    marks.forEach((group, key) => { group.classList.toggle('muted', Boolean(neighborhood && !neighborhood.has(key))); group.classList.toggle('highlighted', key === id); });
    edgeMarks.forEach((path, index) => { const active = links[index].source === id || links[index].target === id; path.classList.toggle('active', active); path.classList.toggle('muted', Boolean(neighborhood && !active)); });
  }
  const focus = (id: string) => { state.focusId = id; marks.forEach((group, key) => group.setAttribute('tabindex', key === id ? '0' : '-1')); marks.get(id)?.focus({ preventScroll: true }); labels(); highlight(id); };
  const initialFocus = byId.has(state.focusId ?? '') ? state.focusId! : selected && byId.has(selected) ? selected : nodes[0]?.id;
  state.focusId = initialFocus;
  marks.forEach((group, id) => group.setAttribute('tabindex', id === initialFocus ? '0' : '-1'));
  const itemAt = (target: EventTarget | null) => target instanceof Element ? byId.get(target.closest<SVGGElement>('[data-node-id]')?.dataset.nodeId ?? '') : undefined;
  let moved = false, origin: { x: number; y: number; tx: number; ty: number } | undefined;
  svg.addEventListener('click', event => {
    if (moved) return;
    const item = itemAt(event.target);
    if (item) { state.focusId = item.id; choose(item); return; }
    if (edgeOptions && event.target instanceof SVGElement && event.target.dataset.edgeIndex !== undefined) {
      const link = links[Number(event.target.dataset.edgeIndex)];
      if (link) edgeOptions.choose(link);
    }
  }, { signal: events.signal });
  svg.addEventListener('pointerover', event => { const id = itemAt(event.target)?.id; if (id === hoveredId) return; hoveredId = id; highlight(id ?? selected); labels(); }, { signal: events.signal });
  svg.addEventListener('pointerleave', () => { hoveredId = undefined; highlight(selected); labels(); }, { signal: events.signal });
  svg.addEventListener('focusin', event => { const item = itemAt(event.target); if (item) { state.focusId = item.id; highlight(item.id); labels(); } }, { signal: events.signal });
  svg.addEventListener('keydown', event => {
    const item = itemAt(event.target);
    if (event.key === 'Escape') { event.preventDefault(); exit?.(); return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.25); return; }
    if (event.key === '-') { event.preventDefault(); zoom(.8); return; }
    if (event.key === 'Home') { event.preventDefault(); fit(); return; }
    if (!item) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(item); return; }
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (direction) {
      event.preventDefault(); const point = positions.get(item.id)!;
      const next = nodes.filter(node => node.id !== item.id).map(node => { const p = positions.get(node.id)!, dx = (p.x - point.x) * scaleX, dy = (p.y - point.y) * scaleY; return { node, forward: dx * direction[0] + dy * direction[1], distance: Math.hypot(dx, dy) }; }).filter(candidate => candidate.forward > 0).sort((a, b) => a.distance * a.distance / a.forward - b.distance * b.distance / b.forward)[0];
      if (next) focus(next.node.id);
    }
  }, { signal: events.signal });
  svg.addEventListener('pointerdown', event => { moved = false; if (!interactive) return; locatedId = undefined; origin = { x: event.clientX, y: event.clientY, tx: state.x, ty: state.y }; svg.setPointerCapture(event.pointerId); }, { signal: events.signal });
  svg.addEventListener('pointermove', event => { if (!origin) return; const dx = event.clientX - origin.x, dy = event.clientY - origin.y; if (Math.hypot(dx, dy) > 4) moved = true; state.x = origin.tx + dx; state.y = origin.ty + dy; if (dragFrame === undefined) dragFrame = requestAnimationFrame(() => { dragFrame = undefined; if (!disposed) camera(); }); }, { signal: events.signal });
  const endPointer = () => { origin = undefined; if (dragFrame !== undefined) { cancelAnimationFrame(dragFrame); dragFrame = undefined; camera(); } };
  svg.addEventListener('pointerup', endPointer, { signal: events.signal });
  svg.addEventListener('pointercancel', endPointer, { signal: events.signal });
  // Wheel deliberately has no handler; conversation scrolling remains native.
  const resize = () => {
    if (disposed || !container.clientWidth || !container.clientHeight) return;
    const nextWidth = Math.max(240, container.clientWidth), nextHeight = Math.max(200, container.clientHeight);
    if (width === nextWidth && height === nextHeight) return;
    width = nextWidth; height = nextHeight;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`); camera();
  };
  container.replaceChildren(svg); resize(); highlight(selected);
  if (changed) animate(layer, [{ opacity: .35 }, { opacity: 1 }], 280);
  if (selected !== state.selected && selected) animate(marks.get(selected) ?? layer, [{ opacity: .4 }, { opacity: 1 }], 160).finished.then(() => { if (!disposed) state.selected = selected; }).catch(() => {});
  state.signature = signature;
  const observer = new ResizeObserver(resize); observer.observe(container);
  const dispose = (() => { disposed = true; if (dragFrame !== undefined) cancelAnimationFrame(dragFrame); observer.disconnect(); events.abort(); animations.forEach(animation => animation.cancel()); svg.remove(); }) as GraphHandle;
  dispose.fit = fit; dispose.zoom = zoom;
  dispose.select = id => {
    if (disposed || id === selected) return;
    selected = id;
    marks.forEach((mark, key) => {
      mark.classList.toggle('selected', id === key);
      mark.setAttribute('aria-pressed', String(id === key));
    });
    highlight(hoveredId ?? selected); labels();
    const mark = id && marks.get(id);
    if (mark) animate(mark, [{ opacity: .4 }, { opacity: 1 }], 160);
    state.selected = selected;
  };
  dispose.locate = id => {
    if (disposed || !positions.has(id)) return;
    locatedId = id;
    if (width && height) camera(true);
  };
  dispose.markInsights = ids => {
    const marked = new Set(ids);
    marks.forEach((mark, id) => mark.classList.toggle('insight-mark', marked.has(id)));
  };
  return dispose;
}
