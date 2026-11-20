import { z } from 'zod';

import { KnowledgeError, LIMITS, idSchema, locatorSchema, operationIdSchema, researchTargetSchema, revisionSchema, titleSchema } from './contracts';

export const RESEARCH_LIMITS = { sources: 4, nodes: 16, relations: 24, window: 640 } as const;

const sourceNumber = z.number().int().min(1).max(RESEARCH_LIMITS.sources);
const blockNumber = z.number().int().min(1).max(LIMITS.blocks);
const offset = z.number().int().min(0).max(LIMITS.blockCharacters);
const key = z.string().min(1).max(32).regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);
const statement = z.string().trim().min(1).max(320);
const quote = z.string().trim().min(1).max(240);
const nodeKind = z.enum(['paper', 'concept', 'method', 'finding', 'limitation', 'comparison']);
const relationKind = z.enum(['studies', 'uses_method', 'reports', 'qualifies', 'supports', 'contradicts', 'compares', 'analogy']);
const reference = z.object({ ref: z.string().regex(/^[1-4]:[1-9]\d{0,2}$/), quote }).strict();
const claim = z.object({ text: statement, evidence: z.array(reference).min(1).max(2) }).strict();
const draftNode = z.object({ key, kind: nodeKind, title: titleSchema, claims: z.array(claim).min(1).max(3) }).strict();
const draftRelation = z.object({ key, from: key, to: key, kind: relationKind, text: statement, evidence: z.array(reference).min(1).max(2) }).strict();
const detailSelection = z.object({ kind: z.enum(['node', 'relation']), key }).strict();

export const researchStartSchema = z.object({
  sourceIds: z.array(idSchema).min(1).max(RESEARCH_LIMITS.sources),
  operationId: operationIdSchema,
}).strict();
export const researchEvidenceSchema = z.object({
  id: idSchema,
  windows: z.array(z.object({ source: sourceNumber, block: blockNumber, offset: offset.optional() }).strict()).min(1).max(4).optional(),
  query: z.string().trim().min(1).max(120).optional(),
}).strict();
export const researchDraftSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read'), id: idSchema, detail: detailSelection.optional() }).strict(),
  z.object({
    action: z.literal('save'), id: idSchema, version: revisionSchema, operationId: operationIdSchema,
    nodes: z.array(draftNode).min(1).max(4).optional(),
    relations: z.array(draftRelation).min(1).max(6).optional(),
    removeNodes: z.array(key).min(1).max(RESEARCH_LIMITS.nodes).optional(),
    removeRelations: z.array(key).min(1).max(RESEARCH_LIMITS.relations).optional(),
  }).strict(),
]);
export const researchPublishSchema = z.object({ id: idSchema, version: revisionSchema, operationId: operationIdSchema }).strict();

const source = z.object({
  number: sourceNumber, id: idSchema, title: z.string().min(1).max(255),
  status: z.enum(['complete', 'partial']), blocks: blockNumber, warnings: z.array(z.string()).max(20),
  provenance: z.enum(['extracted', 'reported']), warningsTruncated: z.literal(true).optional(),
}).strict();
const evidence = z.object({ source: sourceNumber, anchorId: idSchema, quote, locator: locatorSchema }).strict();
const graphClaim = z.object({ text: statement, evidence: z.array(evidence).min(1).max(2) }).strict();
const graphNode = z.object({ id: idSchema, key, kind: nodeKind, title: titleSchema, claims: z.array(graphClaim).min(1).max(3) }).strict();
const graphRelation = z.object({
  id: idSchema, from: idSchema, to: idSchema, kind: relationKind, text: statement, evidence: z.array(evidence).min(1).max(2),
}).strict();
const policy = z.object({ purpose: z.string().max(800), rulesText: z.string().max(1600) }).strict();
export const researchScopeSchema = z.object({
  id: idSchema, version: z.literal(0), sources: z.array(source).min(1).max(RESEARCH_LIMITS.sources), policy,
}).strict();
export const researchGraphSchema = z.object({
  id: idSchema, version: revisionSchema, status: z.enum(['draft', 'published']), sources: researchScopeSchema.shape.sources,
  nodes: z.array(graphNode).max(RESEARCH_LIMITS.nodes), relations: z.array(graphRelation).max(RESEARCH_LIMITS.relations),
  missingSources: z.array(sourceNumber).max(RESEARCH_LIMITS.sources), wikiRevision: revisionSchema.optional(),
}).strict();
export const researchEvidenceResultSchema = z.object({
  id: idSchema,
  evidence: z.array(z.object({
    ref: reference.shape.ref, source: sourceNumber, block: blockNumber, locator: locatorSchema,
    text: z.string(), offset, nextOffset: offset.optional(), previousBlock: blockNumber.optional(), nextBlock: blockNumber.optional(),
  }).strict()).max(4),
  related: z.array(z.object({ id: idSchema, revision: revisionSchema, title: titleSchema }).strict()).max(5),
}).strict();
export const researchPublishedSchema = z.object({
  id: idSchema, version: revisionSchema, status: z.literal('published'), wikiRevision: revisionSchema,
  pages: z.number().int().min(1).max(RESEARCH_LIMITS.nodes), relations: z.number().int().min(0).max(RESEARCH_LIMITS.relations),
  target: researchTargetSchema,
}).strict();
const draftReceipt = z.object({
  id: idSchema, version: revisionSchema, status: z.literal('draft'), nodes: revisionSchema, relations: revisionSchema,
  missingSources: researchGraphSchema.shape.missingSources, target: researchTargetSchema,
}).strict();
export const researchReceiptSchema = z.discriminatedUnion('status', [draftReceipt, researchPublishedSchema]);
export const researchDraftResultSchema = z.discriminatedUnion('status', [
  draftReceipt.extend({
    outline: z.object({
      nodes: z.array(draftNode.pick({ key: true, kind: true, title: true })).max(RESEARCH_LIMITS.nodes),
      relations: z.array(draftRelation.pick({ key: true, kind: true, from: true, to: true })).max(RESEARCH_LIMITS.relations),
    }).strict().optional(),
    detail: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('node'), value: draftNode }).strict(),
      z.object({ kind: z.literal('relation'), value: draftRelation }).strict(),
    ]).optional(),
  }),
  researchPublishedSchema,
]);

export type ResearchStartInput = z.infer<typeof researchStartSchema>;
export type ResearchEvidenceInput = z.infer<typeof researchEvidenceSchema>;
export type ResearchDraftInput = z.infer<typeof researchDraftSchema>;
export type ResearchPublishInput = z.infer<typeof researchPublishSchema>;
export type ResearchScope = z.infer<typeof researchScopeSchema>;
export type ResearchEvidenceResult = z.infer<typeof researchEvidenceResultSchema>;
export type ResearchGraph = z.infer<typeof researchGraphSchema>;
export type ResearchEvidence = z.infer<typeof evidence>;
export type ResearchPublished = z.infer<typeof researchPublishedSchema>;
export type ResearchReceipt = z.infer<typeof researchReceiptSchema>;
export type ResearchDraftResult = z.infer<typeof researchDraftResultSchema>;

export class ResearchError extends KnowledgeError {
  constructor(code: KnowledgeError['code'], message: string, public readonly path: (string | number)[], currentRevision?: number) {
    super(code, message, currentRevision);
  }
}
