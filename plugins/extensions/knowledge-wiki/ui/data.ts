import { z } from 'zod';
import { blockSchema, locatorSchema, changePayloadSchema, explicitRelationKindSchema, graphRelationKindSchema, knowledgeHealthCheckSchema, organizationBindingSchema, organizationSourceRefSchema, pageCategorySchema, sourceFolderSchema } from '../contracts';

const id = z.string().uuid();
const revision = z.number().int().nonnegative();
export const renamed = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('source'), id, name: z.string(), nameRevision: revision }),
  z.object({ kind: z.literal('library'), id, name: z.string(), nameRevision: revision }),
  z.object({ kind: z.literal('page'), id, name: z.string(), pageRevision: revision }),
]);
export const extraction = z.object({ id, sourceVersionId: id, method: z.string(), methodVersion: z.string(), status: z.enum(['complete', 'partial', 'needs-ocr', 'unsupported', 'failed']), warnings: z.array(z.string()).max(20), warningsTruncated: z.boolean().optional(), blockCount: revision, provenance: z.enum(['extracted', 'reported']), createdAt: z.string() });
export const source = z.object({ id, sourceId: id, revision, title: z.string(), name: z.string(), displayName: z.string().optional(), nameRevision: revision, mimeType: z.string(), sha256: z.string(), byteLength: revision, capturedAt: z.string(), url: z.string().optional(), extraction: extraction.optional(), resourceUri: z.string(), folder: sourceFolderSchema.default([]), folderRevision: revision.default(0), removed: z.literal(true).optional(), editable: z.literal(true).optional() });
export const anchor = z.object({ id, sourceVersionId: id, extractionId: id, blockId: z.string(), locator: locatorSchema, quote: z.string(), quoteHash: z.string(), provenance: z.enum(['extracted', 'reported']), quoteTruncated: z.boolean().optional(), locatorTruncated: z.boolean().optional() });
const anchorPreview = anchor.extend({ quoteTruncated: z.boolean(), locatorTruncated: z.boolean() });
export const pageSummary = z.object({ id, revision, title: z.string(), updatedAt: z.string(), tags: z.array(z.string()), category: pageCategorySchema.default('other') });
export const page = pageSummary.extend({ markdown: z.string().max(64000), citationIds: z.array(id).max(32) });
export const pageDetail = z.object({ page, anchors: z.array(anchorPreview).max(64), sources: z.array(source).max(64), offset: revision.default(0), hasMore: z.boolean().default(false), removed: z.literal(true).optional() });
export const sourceDetail = z.object({ source, extraction: extraction.optional(), blocks: z.array(blockSchema).max(200), partialBlockIds: z.array(z.string()).max(200).optional(), anchors: z.array(anchorPreview).max(200), offset: revision, hasMore: z.boolean() });
export const candidate = z.object({ id, contentHash: z.string(), baseRevision: revision, status: z.enum(['pending', 'committed', 'cancelled']), payload: changePayloadSchema, organization: organizationBindingSchema.optional(), createdAt: z.string() });
export const graph = z.object({ nodes: z.array(z.object({ id, kind: z.enum(['page', 'source']), title: z.string(), revision, status: z.string().optional(), category: pageCategorySchema.optional() })).max(80), edges: z.array(z.object({ id: z.string(), from: id, to: id, kind: graphRelationKindSchema, anchorIds: z.array(id) })).max(2000), truncated: z.boolean() });
export const organizationBatch = z.object({ id, revision, baseRevision: revision, sourceRefs: z.array(organizationSourceRefSchema).max(10), rulesText: z.string().max(4000), rulesHash: z.string(), policyRevision: revision.optional(), additionalRulesText: z.string().max(800).optional(), manifestHash: z.string(), status: z.enum(['open', 'staged', 'applied', 'cancelled']), candidateId: id.optional(), createdAt: z.string(), updatedAt: z.string() });
export const organizationSummary = z.object({ ready: revision, awaitingExtraction: revision, activeBatch: organizationBatch.pick({ id: true, revision: true, manifestHash: true, status: true, candidateId: true }).extend({ sourceCount: revision }).optional() });
export const organizationQueue = organizationSummary.extend({ items: z.array(z.object({ source, extraction: extraction.optional(), state: z.enum(['ready', 'awaiting_extraction', 'in_batch']) })).max(50), offset: revision, hasMore: z.boolean() });
export const candidateSummary = candidate.omit({ payload: true }).extend({ titles: z.array(z.string()).max(20), resolutionKind: z.literal('no_change').optional() });
export const overview = z.object({ pages: z.array(pageSummary).max(100), sources: z.array(source).max(50), candidates: z.array(candidateSummary).max(50), graph, totals: z.object({ pages: revision, sources: revision, candidates: revision }), organization: organizationSummary.optional() });
export const search = z.object({ query: z.string(), hits: z.array(z.object({ kind: z.enum(['page', 'source']), id, revision, title: z.string(), snippet: z.string(), anchorId: id.optional() })).max(50), offset: revision, hasMore: z.boolean(), strategy: z.enum(['trigram', 'literal']) });
export const commit = z.object({ candidateId: id, status: z.literal('committed'), pages: z.array(pageSummary), revision });
export const links = z.object({ page: pageSummary, items: z.array(z.object({ id: z.string(), from: pageSummary, to: pageSummary, kind: explicitRelationKindSchema, anchorIds: z.array(id).max(16), direction: z.enum(['in', 'out']) })).max(50), offset: revision, hasMore: z.boolean() });
const bodyLink = z.object({
  from: pageSummary, to: pageSummary.optional(), label: z.string(),
  target: z.discriminatedUnion('kind', [z.object({ kind: z.literal('id'), value: id }), z.object({ kind: z.literal('title'), value: z.string().min(1).max(160) })]),
  status: z.enum(['resolved', 'missing', 'ambiguous']), direction: z.enum(['in', 'out']), occurrences: z.number().int().min(1).max(1000),
}).refine(item => item.status === 'resolved' ? Boolean(item.to) : item.direction === 'out' && !item.to);
export const bodyLinks = z.object({ page: pageSummary, items: z.array(bodyLink).max(50), offset: revision, hasMore: z.boolean(), libraryRevision: revision });
export const health = z.object({ totals: z.record(knowledgeHealthCheckSchema, revision), findings: z.array(z.object({
  id: z.string(), kind: knowledgeHealthCheckSchema, pageRefs: z.array(pageSummary),
  sourceRefs: z.array(source.pick({ id: true, sourceId: true, revision: true, title: true })), truncated: z.boolean(),
  brokenLinks: z.object({ missing: revision, ambiguous: revision }).optional(),
})).max(50), offset: revision, hasMore: z.boolean() });
export const policy = z.object({ revision, purpose: z.string().max(800), rulesText: z.string().max(1600), updatedAt: z.string() });
const collectionWindow = { total: revision, offset: revision, hasMore: z.boolean() };
const groupCount = z.number().int().positive();
const grouped = <K extends z.ZodType<string>>(key: K) => z.array(z.object({ key, count: groupCount })).max(40);
export const catalogGroups = z.discriminatedUnion('groupBy', [
  z.object({ kind: z.literal('page'), groupBy: z.literal('category'), items: grouped(pageCategorySchema), ...collectionWindow }),
  z.object({ kind: z.literal('source'), groupBy: z.literal('folder'), items: grouped(sourceFolderSchema.element), ...collectionWindow }),
  z.object({ kind: z.literal('source'), groupBy: z.literal('format'), items: grouped(z.enum(['pdf', 'presentation', 'spreadsheet', 'html', 'other'])), ...collectionWindow }),
]);
export const catalogUpdated = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), id, pageRevision: revision, category: pageCategorySchema }),
  z.object({ kind: z.literal('source'), id, folderRevision: revision, folder: sourceFolderSchema }),
]);
export const collection = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), items: z.array(pageSummary).max(40), ...collectionWindow }),
  z.object({ kind: z.literal('source'), items: z.array(source).max(40), ...collectionWindow }),
  z.object({ kind: z.literal('candidate'), items: z.array(candidateSummary).max(40), ...collectionWindow }),
]);
export const history = z.object({ id, items: z.array(pageSummary).max(40), ...collectionWindow });
export const exported = z.object({ name: z.string().max(255), mimeType: z.enum(['application/json', 'text/markdown']), text: z.string().max(98304) });
