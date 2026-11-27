import { randomUUID } from 'node:crypto';

import { changePayloadSchema, type Anchor, type Candidate, type Locator } from '../contracts';
import { hashBytes } from './objects';
import {
  RESEARCH_LIMITS, ResearchError, type ResearchDraftInput, type ResearchDraftResult, type ResearchEvidence,
  type ResearchGraph, type ResearchReceipt, type ResearchReference, type ResearchScope,
} from '../research-contracts';

type Path = (string | number)[];
type Evidence = ResearchEvidence & { ref: string };
type Node = Omit<ResearchGraph['nodes'][number], 'claims'> & { claims: { text: string; evidence: Evidence[] }[] };
type Relation = Omit<ResearchGraph['relations'][number], 'evidence'> & { key: string; evidence: Evidence[] };
type DraftPatch = Extract<ResearchDraftInput, { action: 'save' }>;
export type ResearchRecord = Omit<ResearchGraph, 'nodes' | 'relations' | 'missingSources'> & {
  nodes: Node[];
  relations: Relation[];
  extractionIds: string[];
  policy: ResearchScope['policy'];
};

export const researchTitleKey = (title: string) => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export const researchPassageKey = (id: string, range: string) => `${range}~${hashBytes(`${id}:${range}`).slice(0, 8)}`;

export function researchLocator(locator: Locator): Locator {
  if (locator.kind !== 'table') return locator;
  const { formula: _formula, ...location } = locator;
  return location;
}

function missingSources(record: ResearchRecord): number[] {
  const cited = new Set(record.nodes.flatMap(node => node.claims.flatMap(claim => claim.evidence.map(evidence => evidence.source))));
  return record.sources.map(source => source.number).filter(source => !cited.has(source));
}

export function researchReceipt(record: ResearchRecord): ResearchReceipt {
  const { id, version, status, nodes, relations, wikiRevision } = record;
  const target = { kind: 'research' as const, id, version };
  if (status === 'published') return { id, version, status, wikiRevision: wikiRevision!, pages: nodes.length, relations: relations.length, target };
  return { id, version, status, nodes: nodes.length, relations: relations.length, missingSources: missingSources(record), target };
}

export function researchGraph(record: ResearchRecord): ResearchGraph {
  const { extractionIds: _extractions, policy: _policy, ...graph } = record;
  return {
    ...graph, missingSources: missingSources(record),
    nodes: record.nodes.map(node => ({ ...node, claims: node.claims.map(claim => ({ ...claim, evidence: claim.evidence.map(({ ref: _ref, ...item }) => item) })) })),
    relations: record.relations.map(({ key: _key, evidence, ...relation }) => ({ ...relation, evidence: evidence.map(({ ref: _ref, ...item }) => item) })),
  };
}

export function readResearchDraft(record: ResearchRecord, request?: Extract<ResearchDraftInput, { action: 'read' }>['detail']): ResearchDraftResult {
  const receipt = researchReceipt(record);
  if (receipt.status === 'published') return receipt;
  const nodes = record.nodes.map(({ key, kind, title }) => ({ key, kind, title }));
  const keys = new Map(record.nodes.map(node => [node.id, node.key]));
  const relations = record.relations.map(({ key, kind, from, to }) => ({ key, kind, from: keys.get(from)!, to: keys.get(to)! }));
  if (!request) return { ...receipt, outline: { nodes, relations } };

  const references = (items: Evidence[]) => items.map(({ ref, quote }) => ref.includes('@') ? ref : { ref, quote });
  if (request.kind === 'node') {
    const node = record.nodes.find(item => item.key === request.key);
    if (!node) throw new ResearchError('NOT_FOUND', 'The node key is absent from this draft.', ['detail', 'key']);
    const { key, kind, title, claims } = node;
    return { ...receipt, detail: { kind: 'node', value: { key, kind, title, claims: claims.map(claim => ({ text: claim.text, evidence: references(claim.evidence) })) } } };
  }
  const relation = record.relations.find(item => item.key === request.key);
  if (!relation) throw new ResearchError('NOT_FOUND', 'The relation key is absent from this draft.', ['detail', 'key']);
  const { key, kind, from, to, text, evidence } = relation;
  return { ...receipt, detail: { kind: 'relation', value: { key, kind, from: keys.get(from)!, to: keys.get(to)!, text, evidence: references(evidence) } } };
}

function checkPatchKeys<T extends { key: string }>(changes: T[], removals: string[], path: string) {
  const keys = new Set(removals);
  if (keys.size !== removals.length) throw new ResearchError('INVALID_INPUT', 'Remove each key at most once.', [path]);
  for (const [index, item] of changes.entries()) {
    if (keys.has(item.key)) throw new ResearchError('INVALID_INPUT', 'Change each key at most once in a patch.', [path, index, 'key']);
    keys.add(item.key);
  }
}

export function patchResearch(record: ResearchRecord, patch: DraftPatch, lookup: (ref: string, path: Path) => Anchor): ResearchRecord {
  const { nodes = [], relations = [], removeNodes = [], removeRelations = [] } = patch;
  if (!(nodes.length || relations.length || removeNodes.length || removeRelations.length))
    throw new ResearchError('INVALID_INPUT', 'Supply at least one node or relation change.', []);
  checkPatchKeys(nodes, removeNodes, 'nodes');
  checkPatchKeys(relations, removeRelations, 'relations');

  const evidence = (items: ResearchReference[], field: Path): Evidence[] => items.map((item, index) => {
    const path = [...field, index];
    const ref = typeof item === 'string' ? item : item.ref;
    const [range] = ref.split('~');
    const [block, span] = range.split('@');
    if (typeof item === 'string' && researchPassageKey(record.id, range) !== ref)
      throw new ResearchError('INVALID_INPUT', 'Use a passage reference returned for this research.', path);
    const anchor = lookup(block, typeof item === 'string' ? path : [...path, 'ref']);
    let quote: string;
    if (typeof item === 'string') {
      const [start, length] = span.split('+').map(Number);
      const characters = [...anchor.quote];
      quote = characters.slice(start, start + length).join('');
      if (start + length > characters.length || !quote || quote !== quote.trim() || quote.length > 240)
        throw new ResearchError('INVALID_INPUT', 'Use an exact passage reference from research_evidence.', path);
    } else {
      quote = item.quote;
      if (!anchor.quote.includes(quote)) throw new ResearchError('INVALID_INPUT', 'Use a verbatim short quote from the referenced evidence block.', [...path, 'quote']);
    }
    return { source: Number(block.split(':')[0]), ref, anchorId: anchor.id, quote, locator: researchLocator(anchor.locator) };
  });

  const updatedNodes = new Map(record.nodes.map(node => [node.key, node]));
  const updatedRelations = new Map(record.relations.map(relation => [relation.key, relation]));
  for (const key of removeNodes) if (!updatedNodes.delete(key)) throw new ResearchError('NOT_FOUND', 'The node key is absent from this draft.', ['removeNodes']);
  for (const key of removeRelations) if (!updatedRelations.delete(key)) throw new ResearchError('NOT_FOUND', 'The relation key is absent from this draft.', ['removeRelations']);

  for (const [index, node] of nodes.entries()) {
    const claims = node.claims.map((claim, claimIndex) => ({
      text: claim.text, evidence: evidence(claim.evidence, ['nodes', index, 'claims', claimIndex, 'evidence']),
    }));
    if (node.kind === 'comparison' && new Set(claims.flatMap(claim => claim.evidence.map(ref => ref.source))).size < 2)
      throw new ResearchError('INVALID_INPUT', 'A comparison node requires evidence from at least two selected sources.', ['nodes', index, 'claims']);
    updatedNodes.set(node.key, { ...node, claims, id: updatedNodes.get(node.key)?.id ?? randomUUID() });
  }

  for (const [index, relation] of relations.entries()) {
    const from = updatedNodes.get(relation.from), to = updatedNodes.get(relation.to);
    if (!from || !to) throw new ResearchError('INVALID_INPUT', 'Use a node key present in this draft.', ['relations', index, from ? 'to' : 'from']);
    if (from.id === to.id) throw new ResearchError('INVALID_INPUT', 'Choose two different relation endpoints.', ['relations', index, 'to']);
    updatedRelations.set(relation.key, {
      ...relation, id: updatedRelations.get(relation.key)?.id ?? randomUUID(), from: from.id, to: to.id,
      evidence: evidence(relation.evidence, ['relations', index, 'evidence']),
    });
  }

  if (updatedNodes.size > RESEARCH_LIMITS.nodes || updatedRelations.size > RESEARCH_LIMITS.relations)
    throw new ResearchError('LIMIT_EXCEEDED', 'This draft exceeds the research graph node or relation limit.', []);

  const nextNodes = [...updatedNodes.values()], nextRelations = [...updatedRelations.values()];
  const byId = new Map(nextNodes.map(node => [node.id, node]));
  const titles = new Set<string>();
  for (const node of nextNodes) {
    const title = researchTitleKey(node.title);
    if (titles.has(title)) throw new ResearchError('CONFLICT', 'Draft node titles must be distinct. Edit the existing node key or choose a distinct title.', ['nodes']);
    titles.add(title);
  }
  const edges = new Set<string>();
  for (const relation of nextRelations) {
    const from = byId.get(relation.from), to = byId.get(relation.to);
    if (!from || !to) throw new ResearchError('CONFLICT', 'Remove or redirect affected relations in the same patch when removing a node.', ['removeNodes']);
    const symmetric = ['compares', 'contradicts', 'analogy'].includes(relation.kind);
    const endpoints = [from.id, to.id];
    const identity = JSON.stringify([relation.kind, ...(symmetric ? endpoints.sort() : endpoints)]);
    if (edges.has(identity)) throw new ResearchError('CONFLICT', 'Edit the existing relation key for the same endpoints and type.', ['relations']);
    edges.add(identity);
    const evidenceSources = new Set(relation.evidence.map(ref => ref.source));
    const fromSources = nodeSources(from), toSources = nodeSources(to);
    const fromEvidence = fromSources.filter(source => evidenceSources.has(source));
    const toEvidence = toSources.filter(source => evidenceSources.has(source));
    const endpointSources = new Set([...fromEvidence, ...toEvidence]);
    if (!fromEvidence.length || !toEvidence.length || endpointSources.size !== evidenceSources.size)
      throw new ResearchError('INVALID_INPUT', 'Cite evidence tied to the selected sources of both relation endpoints.', ['relations']);
    if (['compares', 'analogy'].includes(relation.kind) && !fromEvidence.some(source => toEvidence.some(other => source !== other)))
      throw new ResearchError('INVALID_INPUT', 'A comparison or analogy requires a different evidence source for each endpoint.', ['relations']);
  }
  return { ...record, version: record.version + 1, nodes: nextNodes, relations: nextRelations };
}

function nodeSources(node: Node): number[] {
  return node.claims.flatMap(claim => claim.evidence.map(ref => ref.source));
}

// Research statements are data. Render them as text inside a generated Markdown list.
const markdownText = (value: string) => value.replace(/\s+/g, ' ').replace(/[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/g, '\\$&');

export function researchPayload(record: ResearchRecord): Candidate['payload'] {
  const missing = missingSources(record);
  if (!record.nodes.length || missing.length)
    throw new ResearchError('INVALID_INPUT', `Add a cited node claim for each selected source before publication. Missing source numbers: ${missing.join(', ')}.`, ['nodes']);

  const pages = record.nodes.map(node => ({
    id: node.id, expectedRevision: 0, title: node.title, tags: [],
    category: node.kind === 'paper' ? 'overview' : node.kind === 'comparison' ? 'synthesis' : 'concept',
    markdown: node.claims.map(claim => `- ${markdownText(claim.text)}`).join('\n\n'),
    citationIds: [...new Set(node.claims.flatMap(claim => claim.evidence.map(ref => ref.anchorId)))],
  }));
  // The full research types and exact claims live in the scoped snapshot. The legacy
  // graph projects study structure to related and keeps editorial comparisons scoped.
  const legacy = new Map<string, Candidate['payload']['relations'][number]>();
  for (const relation of record.relations) {
    if (relation.kind === 'compares' || relation.kind === 'analogy') continue;
    const kind = relation.kind === 'supports' || relation.kind === 'contradicts' ? relation.kind : 'related';
    const key = JSON.stringify([relation.from, relation.to, kind]);
    const anchorIds = [...new Set([...(legacy.get(key)?.anchorIds ?? []), ...relation.evidence.map(ref => ref.anchorId)])];
    legacy.set(key, { from: relation.from, to: relation.to, kind, anchorIds });
  }
  return changePayloadSchema.parse({ pages, relations: [...legacy.values()] });
}
