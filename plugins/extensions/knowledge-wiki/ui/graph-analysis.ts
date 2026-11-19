import type { GraphNode, KnowledgeGraph, PageCategory } from '../contracts';

export type GraphType = PageCategory | 'source';
export interface GraphInsight { kind: 'isolated' | 'bridge' | 'sparse'; nodeIds: string[]; community?: number }
export interface GraphAnalysis { communities: Map<string, number>; insights: GraphInsight[] }

export function graphNodeType(node: GraphNode): GraphType {
  if (node.kind === 'source') return 'source';
  if (node.kind !== 'page') return 'other';
  switch (node.category) {
    case 'overview': case 'entity': case 'concept': case 'synthesis': case 'other': return node.category;
    default: return 'other';
  }
}

/** Analyze only this bounded saved topology. Results are display hints, not facts. */
export function analyzeGraph(graph: KnowledgeGraph): GraphAnalysis {
  const ids = [...new Set(graph.nodes.slice(0, 80).map(node => node.id))].sort();
  const size = ids.length, communities = new Map<string, number>(), insights: GraphInsight[] = [];
  if (!size) return { communities, insights };
  const indices = new Map(ids.map((id, index) => [id, index]));
  const pairs = new Set<number>();
  for (const edge of graph.edges.slice(0, 2000)) {
    const a = indices.get(edge.from), b = indices.get(edge.to);
    if (a === undefined || b === undefined || a === b) continue;
    pairs.add(Math.min(a, b) * size + Math.max(a, b));
  }
  const edges = [...pairs].sort((a, b) => a - b).map(pair => [Math.floor(pair / size), pair % size] as const);
  const adjacency = ids.map(() => [] as number[]);
  for (const [a, b] of edges) { adjacency[a].push(b); adjacency[b].push(a); }
  adjacency.forEach(neighbors => neighbors.sort((a, b) => a - b));

  // Greedy modularity starts with singleton groups. Merging A and B improves Q
  // exactly when 2*m*crossEdges - degree(A)*degree(B) is positive. Integer gains
  // and lexical node order make ties deterministic; at most 79 merges occur.
  const owners = ids.map((_id, index) => index);
  const groups = new Map(ids.map((_id, index) => [index, { members: [index], degree: adjacency[index].length }]));
  for (let round = 0; round < size - 1 && edges.length; round++) {
    const cross = new Map<number, number>();
    for (const [a, b] of edges) {
      const left = Math.min(owners[a], owners[b]), right = Math.max(owners[a], owners[b]);
      if (left === right) continue;
      const pair = left * size + right; cross.set(pair, (cross.get(pair) ?? 0) + 1);
    }
    let best: { left: number; right: number; gain: number } | undefined;
    for (const pair of [...cross.keys()].sort((a, b) => a - b)) {
      const left = Math.floor(pair / size), right = pair % size;
      const gain = 2 * edges.length * cross.get(pair)! - groups.get(left)!.degree * groups.get(right)!.degree;
      if (gain > 0 && (!best || gain > best.gain)) best = { left, right, gain };
    }
    if (!best) break;
    const left = groups.get(best.left)!, right = groups.get(best.right)!;
    for (const member of right.members) { owners[member] = best.left; left.members.push(member); }
    left.degree += right.degree; groups.delete(best.right);
  }
  const orderedGroups = [...groups.entries()].sort(([a], [b]) => a - b);
  const labels = new Map(orderedGroups.map(([owner], index) => [owner, index]));
  ids.forEach((id, index) => communities.set(id, labels.get(owners[index])!));

  const isolated = ids.filter((_id, index) => !adjacency[index].length);
  if (isolated.length) insights.push({ kind: 'isolated', nodeIds: isolated });

  // Articulation points are exact for this undirected topology, including
  // disconnected components. They do not rely on inferred community labels.
  const discovered = ids.map(() => -1), low = ids.map(() => -1), parent = ids.map(() => -1);
  const articulation = new Set<number>();
  let clock = 0;
  const visit = (node: number) => {
    discovered[node] = low[node] = clock++;
    let children = 0;
    for (const neighbor of adjacency[node]) {
      if (discovered[neighbor] === -1) {
        parent[neighbor] = node; children++; visit(neighbor);
        low[node] = Math.min(low[node], low[neighbor]);
        if (parent[node] !== -1 && low[neighbor] >= discovered[node]) articulation.add(node);
      } else if (neighbor !== parent[node]) low[node] = Math.min(low[node], discovered[neighbor]);
    }
    if (parent[node] === -1 && children > 1) articulation.add(node);
  };
  ids.forEach((_id, index) => { if (discovered[index] === -1) visit(index); });
  for (const index of [...articulation].sort((a, b) => a - b)) insights.push({ kind: 'bridge', nodeIds: [ids[index]] });

  const internalEdges = new Map<number, number>();
  for (const [a, b] of edges) if (owners[a] === owners[b]) internalEdges.set(owners[a], (internalEdges.get(owners[a]) ?? 0) + 1);
  orderedGroups.forEach(([owner, group], community) => {
    // At least three nodes and mean internal degree < 2: a structural prompt
    // to inspect links, never a claim that the underlying knowledge is absent.
    if (group.members.length >= 3 && (internalEdges.get(owner) ?? 0) < group.members.length)
      insights.push({ kind: 'sparse', nodeIds: group.members.sort((a, b) => a - b).map(index => ids[index]), community });
  });
  return { communities, insights };
}
