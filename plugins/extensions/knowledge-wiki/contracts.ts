import { z } from 'zod';
import { MAX_SEARCH_TERMS, searchTerms } from './search-terms';

export const LIMITS = {
  sourceBytes: 32 * 1024 * 1024,
  libraryBytes: 1024 * 1024 * 1024,
  extractionBytes: 512 * 1024,
  blocks: 200,
  blockCharacters: 12000,
  responseBytes: 256 * 1024,
  graphNodes: 80,
} as const;

export const idSchema = z.string().uuid();
export const operationIdSchema = z.string().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/);
export const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const titleSchema = z.string().trim().min(1).max(160);
export const pageCategorySchema = z.enum(['overview', 'entity', 'concept', 'synthesis', 'other']);
export type PageCategory = z.infer<typeof pageCategorySchema>;
export const sourceFolderSchema = z.array(z.string().min(1).max(80)
  .refine(value => value === value.trim() && value !== '.' && value !== '..' && !/[\\/:<>"|?*\x00-\x1f\x7f-\x9f]/.test(value), 'Supply safe relative folder segments without paths or control characters.')).max(8);
export const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const urlSchema = z.string().max(2048).url().refine(value => {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@') || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
}, 'Supply an HTTP(S) source URL without credentials.');

export const locatorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), startLine: z.number().int().positive(), endLine: z.number().int().positive() }).strict(),
  z.object({
    kind: z.literal('table'),
    sheet: z.string().min(1).max(160),
    sheetId: z.string().min(1).max(80).optional(),
    range: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/),
    valueType: z.string().min(1).max(40).optional(),
    dateSystem: z.enum(['1900', '1904']).optional(),
    formula: z.string().max(12000).optional(),
    cached: z.boolean().optional(),
    row: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
  }).strict(),
  z.object({ kind: z.literal('json'), pointer: z.string().max(1024) }).strict(),
  z.object({ kind: z.literal('web'), heading: z.string().max(240).optional(), paragraph: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal('slide'), slide: z.number().int().positive(), shape: z.string().max(80).optional(), notes: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('pdf'), page: z.number().int().positive(), label: z.string().max(80).optional() }).strict(),
  z.object({ kind: z.literal('docx'), paragraph: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal('unlocated'), description: z.string().min(1).max(240) }).strict(),
]);
export type Locator = z.infer<typeof locatorSchema>;
export const blockSchema = z.object({
  id: z.string().min(1).max(100),
  text: z.string().min(1).max(LIMITS.blockCharacters),
  locator: locatorSchema,
}).strict();
export type ExtractionBlock = z.infer<typeof blockSchema>;
export const extractionInputSchema = z.object({
  method: z.string().min(1).max(120),
  methodVersion: z.string().min(1).max(80),
  status: z.enum(['complete', 'partial', 'needs-ocr', 'unsupported', 'failed']),
  blocks: z.array(blockSchema).max(LIMITS.blocks),
  warnings: z.array(z.string().min(1).max(500)).max(20).default([]),
}).strict();
export type ExtractionInput = z.infer<typeof extractionInputSchema>;

export interface LibraryRef {
  id: string;
  title: string;
  nameRevision: number;
  revision: number;
  changeSequence: number;
}
export interface ExtractionSummary {
  id: string;
  sourceVersionId: string;
  method: string;
  methodVersion: string;
  status: ExtractionInput['status'];
  warnings: string[];
  blockCount: number;
  provenance: 'extracted' | 'reported';
  /** The displayed diagnostics are a bounded preview; original diagnostics remain stored. */
  warningsTruncated?: boolean;
  createdAt: string;
}
export interface SourceVersion {
  id: string;
  removed?: true;
  sourceId: string;
  revision: number;
  title: string;
  name: string;
  /** Current library label; the archived name and title remain unchanged. */
  displayName?: string;
  nameRevision: number;
  /** Current logical archive assignment, independent of the immutable original. */
  folder?: string[];
  folderRevision?: number;
  mimeType: string;
  sha256: string;
  byteLength: number;
  capturedAt: string;
  url?: string;
  /** This version has no immutable byte object. Its managed file may have changed. */
  editable?: true;
  extraction?: ExtractionSummary;
  resourceUri: string;
}
export interface Anchor {
  id: string;
  sourceVersionId: string;
  extractionId: string;
  blockId: string;
  locator: Locator;
  quote: string;
  quoteHash: string;
  provenance: 'extracted' | 'reported';
  /** When true, quoteHash still identifies the complete stored quote, read by anchor ID. */
  quoteTruncated?: boolean;
  /** Optional locator details were omitted; read the full anchor for exact metadata. */
  locatorTruncated?: boolean;
}
export type AnchorPreview = Anchor & { quoteTruncated: boolean; locatorTruncated: boolean };
export interface SourceDetail {
  source: SourceVersion;
  extraction?: ExtractionSummary;
  blocks: ExtractionBlock[];
  anchors: AnchorPreview[];
  offset: number;
  hasMore: boolean;
  /** These block IDs contain marked previews; read their anchor's quote/formula parts for full evidence. */
  partialBlockIds?: string[];
}
export interface AnchorPart {
  anchorId: string;
  sourceVersionId: string;
  extractionId: string;
  blockId: string;
  quoteHash: string;
  part: 'quote' | 'formula';
  partHash: string;
  /** Offsets and lengths count Unicode code points. */
  offset: number;
  text: string;
  totalLength: number;
  hasMore: boolean;
}
export interface WikiPage {
  id: string;
  revision: number;
  title: string;
  markdown: string;
  tags: string[];
  category?: PageCategory;
  citationIds: string[];
  updatedAt: string;
}
export interface PageDetail {
  removed?: true;
  page: WikiPage;
  /** A bounded window of citation previews; page.citationIds always stays complete. */
  anchors: AnchorPreview[];
  /** Exact metadata for the source versions referenced by this citation window. */
  sources: SourceVersion[];
  offset: number;
  hasMore: boolean;
}
export interface PageSummary {
  id: string;
  revision: number;
  title: string;
  updatedAt: string;
  tags: string[];
  category?: PageCategory;
}
export interface GraphNode {
  id: string;
  kind: 'page' | 'source';
  title: string;
  revision: number;
  status?: string;
  /** Explicit saved article category; graph layout never infers a category. */
  category?: PageCategory;
}
export const explicitRelationKindSchema = z.enum(['related', 'supports', 'contradicts', 'listed_in', 'subcategory_of']);
export const graphRelationKindSchema = z.enum(['reference', ...explicitRelationKindSchema.options]);
export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: z.infer<typeof graphRelationKindSchema>;
  anchorIds: string[];
}
export interface KnowledgeGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}
export interface Overview {
  pages: PageSummary[];
  sources: SourceVersion[];
  candidates: CandidateSummary[];
  graph: KnowledgeGraph;
  totals: { pages: number; sources: number; candidates: number };
  organization?: OrganizationQueueSummary;
}

export const sourceImportSchema = z.object({
  operationId: operationIdSchema,
  libraryId: idSchema.optional(),
  sourceId: idSchema.optional(),
  deduplicate: z.boolean().optional(),
  editable: z.boolean().optional(),
  folder: sourceFolderSchema.optional(),
  title: titleSchema,
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(160).default('application/octet-stream'),
  url: urlSchema.optional(),
  text: z.string().max(LIMITS.sourceBytes).optional(),
  base64: z.string().max(Math.ceil(LIMITS.sourceBytes / 3) * 4).optional(),
}).strict().refine(value => (value.text === undefined) !== (value.base64 === undefined), 'Supply exactly one of text or base64.')
  .refine(value => value.sourceId === undefined || value.folder === undefined, 'Updating a logical source cannot change its folder.');
export type SourceImportInput = z.infer<typeof sourceImportSchema>;
export const knowledgeListSchema = z.object({
  kind: z.enum(['page', 'source', 'candidate']),
  query: z.string().trim().max(200).default(''),
  sourceType: z.enum(['pdf', 'presentation', 'spreadsheet', 'html', 'other']).optional(),
  category: pageCategorySchema.optional(),
  sourceVersionId: idSchema.optional(),
  exactTitle: titleSchema.optional(),
  folder: sourceFolderSchema.optional(),
  sort: z.enum(['updated', 'name']).default('updated'),
  order: z.enum(['asc', 'desc']).default('desc'),
  offset: revisionSchema.default(0),
  limit: z.number().int().min(1).max(40).default(20),
}).strict().refine(value => value.sourceType === undefined && value.folder === undefined || value.kind === 'source', 'Only source collections accept a source type or folder.')
  .refine(value => value.category === undefined && value.sourceVersionId === undefined && value.exactTitle === undefined || value.kind === 'page', 'Only page collections accept a category, source version or exact title.');
export type KnowledgeListInput = z.infer<typeof knowledgeListSchema>;
export type KnowledgeList = {
  kind: KnowledgeListInput['kind'];
  items: (PageSummary | SourceVersion | CandidateSummary)[];
  total: number;
  offset: number;
  hasMore: boolean;
};
const groupPaging = { query: z.string().trim().max(200).default(''), offset: revisionSchema.default(0), limit: z.number().int().min(1).max(40).default(20) };
export const knowledgeGroupsSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), groupBy: z.literal('category'), sourceVersionId: idSchema.optional(), ...groupPaging }).strict(),
  z.object({ kind: z.literal('source'), groupBy: z.enum(['folder', 'format']), folder: sourceFolderSchema.optional(), sourceType: z.enum(['pdf', 'presentation', 'spreadsheet', 'html', 'other']).optional(), ...groupPaging }).strict(),
]);
export type KnowledgeGroupsInput = z.infer<typeof knowledgeGroupsSchema>;
export interface KnowledgeGroups { kind: KnowledgeGroupsInput['kind']; groupBy: KnowledgeGroupsInput['groupBy']; items: { key: string; count: number }[]; total: number; offset: number; hasMore: boolean }
export const knowledgeCatalogUpdateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), operationId: operationIdSchema, id: idSchema, libraryId: idSchema.optional(), expectedRevision: revisionSchema, category: pageCategorySchema }).strict(),
  z.object({ kind: z.literal('source'), operationId: operationIdSchema, id: idSchema, libraryId: idSchema.optional(), expectedFolderRevision: revisionSchema, folder: sourceFolderSchema }).strict(),
]);
export type KnowledgeCatalogUpdateInput = z.infer<typeof knowledgeCatalogUpdateSchema>;
export type CatalogUpdateResult = { kind: 'page'; id: string; pageRevision: number; category: PageCategory } | { kind: 'source'; id: string; folderRevision: number; folder: string[] };
export const knowledgeHistorySchema = z.object({
  id: idSchema,
  offset: revisionSchema.default(0),
  limit: z.number().int().min(1).max(40).default(20),
}).strict();
export type KnowledgeHistoryInput = z.infer<typeof knowledgeHistorySchema>;
export interface KnowledgeHistory { id: string; items: PageSummary[]; total: number; offset: number; hasMore: boolean }
const displayNameSchema = (maximum: number) => z.string()
  .refine(value => !/[\\/\x00-\x1f\x7f]/.test(value), 'Supply a display name without paths or control characters.')
  .trim().min(1).max(maximum).refine(value => value !== '.' && value !== '..', 'Supply a display name, not a path.');
const displayFilenameSchema = displayNameSchema(255);
const displayTitleSchema = displayNameSchema(160);
export const knowledgeRenameSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('source'), operationId: operationIdSchema, id: idSchema, expectedNameRevision: revisionSchema, name: displayFilenameSchema }).strict(),
  z.object({ kind: z.literal('page'), operationId: operationIdSchema, id: idSchema, expectedRevision: revisionSchema, name: displayTitleSchema }).strict(),
  z.object({ kind: z.literal('library'), operationId: operationIdSchema, id: idSchema, expectedNameRevision: revisionSchema, name: displayTitleSchema }).strict(),
]);
export type KnowledgeRenameInput = z.infer<typeof knowledgeRenameSchema>;
export interface RenameResult {
  kind: KnowledgeRenameInput['kind'];
  id: string;
  name: string;
  nameRevision?: number;
  pageRevision?: number;
}
export const sourceExtractSchema = z.object({
  operationId: operationIdSchema,
  libraryId: idSchema.optional(),
  sourceVersionId: idSchema,
  expectedExtractionId: idSchema.nullable().optional(),
  action: z.enum(['run', 'attach', 'refresh']).default('run'),
  reuse: z.literal(true).optional(),
  extraction: extractionInputSchema.optional(),
}).strict().refine(value => value.action === 'attach' ? Boolean(value.extraction) : !value.extraction, 'Only attach accepts an extraction.')
  .refine(value => value.reuse === undefined || value.action === 'run', 'Only run can reuse a saved extraction.')
  .refine(value => value.action !== 'refresh' || value.expectedExtractionId !== undefined, 'Refresh requires the current extraction ID or null.');
export type SourceExtractInput = z.infer<typeof sourceExtractSchema>;
export const pageMutationSchema = z.object({
  id: idSchema,
  expectedRevision: revisionSchema,
  title: titleSchema,
  markdown: z.string().min(1).max(64000).refine(value => new TextEncoder().encode(value).byteLength <= 48 * 1024, 'Page text exceeds 48 KiB.'),
  tags: z.array(z.string().min(1).max(48)).max(12).default([]),
  category: pageCategorySchema.optional(),
  citationIds: z.array(idSchema).max(32).default([]),
}).strict();
export const knowledgeEditSchema = z.union([
  pageMutationSchema.pick({ id: true, expectedRevision: true, markdown: true }).extend({ operationId: operationIdSchema }).strict(),
  pageMutationSchema.pick({ id: true, markdown: true, category: true }).extend({
    action: z.literal('create'), libraryId: idSchema, title: displayTitleSchema, operationId: operationIdSchema,
  }).strict(),
]);
export type KnowledgeEditInput = z.infer<typeof knowledgeEditSchema>;
const deleteTarget = { kind: z.enum(['page', 'source']), id: idSchema, libraryId: idSchema };
export const knowledgeDeleteSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), ...deleteTarget }).strict(),
  z.object({ action: z.literal('delete'), ...deleteTarget, expectedChangeSequence: revisionSchema, impactHash: hashSchema, operationId: operationIdSchema }).strict(),
]);
export type KnowledgeDeleteInput = z.infer<typeof knowledgeDeleteSchema>;
export const deletionSummarySchema = z.object({
  kind: deleteTarget.kind, id: idSchema, title: z.string().min(1).max(255),
  revision: revisionSchema, changeSequence: revisionSchema, removedPages: revisionSchema, updatedPages: revisionSchema, affectedRelations: revisionSchema,
  pageTitles: z.array(titleSchema).max(5), cancelsBatch: z.boolean(), impactHash: hashSchema,
}).strict();
export type DeletionSummary = z.infer<typeof deletionSummarySchema>;
export const changePayloadSchema = z.object({
  pages: z.array(pageMutationSchema).max(20),
  relations: z.array(z.object({
    from: idSchema,
    to: idSchema,
    kind: z.enum(['related', 'supports', 'contradicts']),
    anchorIds: z.array(idSchema).max(16).default([]),
  }).strict()).max(100).default([]),
  resolution: z.object({
    kind: z.literal('no_change'),
    reason: z.string().trim().min(1).max(2000),
    anchorIds: z.array(idSchema).min(1).max(64),
  }).strict().optional(),
}).strict()
  .refine(value => value.pages.length > 0 ? !value.resolution : Boolean(value.resolution) && value.relations.length === 0, 'Supply page changes, or an explicit no-change resolution without relations.')
  .refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 64 * 1024, 'Candidate payload exceeds 64 KiB.');
export type ChangePayload = z.infer<typeof changePayloadSchema>;
export const organizationSourceRefSchema = z.object({ sourceVersionId: idSchema, extractionId: idSchema }).strict();
export type OrganizationSourceRef = z.infer<typeof organizationSourceRefSchema>;
export const organizationBindingSchema = z.object({
  batchId: idSchema,
  manifestHash: hashSchema,
  coveredRefs: z.array(organizationSourceRefSchema).min(1).max(10),
}).strict();
export type OrganizationBinding = z.infer<typeof organizationBindingSchema>;
export const stageSchema = z.object({
  operationId: operationIdSchema,
  baseRevision: revisionSchema,
  payload: changePayloadSchema,
  organization: organizationBindingSchema.optional(),
}).strict().refine(value => !value.payload.resolution || Boolean(value.organization), 'A no-change resolution must belong to a prepared organization batch.');
export type StageInput = z.infer<typeof stageSchema>;
export const applySchema = z.object({ action: z.enum(['apply', 'discard']).optional(), operationId: operationIdSchema, candidateId: idSchema, contentHash: hashSchema, baseRevision: revisionSchema }).strict();
export type ApplyInput = z.infer<typeof applySchema>;
export interface Candidate {
  id: string;
  contentHash: string;
  baseRevision: number;
  status: 'pending' | 'committed' | 'cancelled';
  payload: ChangePayload;
  organization?: OrganizationBinding;
  createdAt: string;
}
export type CandidateSummary = Pick<Candidate, 'id' | 'contentHash' | 'baseRevision' | 'status' | 'createdAt' | 'organization'> & { titles: string[]; resolutionKind?: 'no_change' };
export interface CommitResult {
  candidateId: string;
  status: 'committed' | 'cancelled';
  pages: PageSummary[];
  revision: number;
}

export const searchSchema = z.object({
  query: z.string().trim().min(1).max(200),
  match: z.enum(['literal', 'all']).optional(),
  kinds: z.array(z.enum(['page', 'source'])).min(1).max(2).default(['page', 'source']),
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(50).default(20),
}).strict().refine(input => searchTerms(input.query, input.match).length <= MAX_SEARCH_TERMS, `Search allows at most ${MAX_SEARCH_TERMS} distinct terms.`);
export type SearchInput = z.infer<typeof searchSchema>;
export interface SearchHit {
  kind: 'page' | 'source';
  id: string;
  revision: number;
  title: string;
  snippet: string;
  anchorId?: string;
}
export interface SearchResult {
  query: string;
  hits: SearchHit[];
  offset: number;
  hasMore: boolean;
  strategy: 'trigram' | 'literal';
}
export const graphSchema = z.object({
  centerId: idSchema.optional(),
  depth: z.number().int().min(1).max(2).default(1),
  limit: z.number().int().min(1).max(LIMITS.graphNodes).default(40),
}).strict();
export type GraphInput = z.infer<typeof graphSchema>;
export const readSchema = z.object({
  kind: z.enum(['library', 'page', 'source', 'anchor', 'candidate', 'pack']),
  id: idSchema.optional(),
  revision: z.number().int().positive().optional(),
  extractionId: idSchema.optional(),
  part: z.enum(['quote', 'formula']).optional(),
  textOffset: z.number().int().min(0).max(12000).optional(),
  textLength: z.number().int().min(1).max(4000).optional(),
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(50).default(20),
}).strict().refine(value => value.kind === 'library' || Boolean(value.id), 'An exact ID is required.')
  .refine(value => value.extractionId === undefined || value.kind === 'source', 'Only source reads accept an extraction ID.')
  .refine(value => value.part === undefined || value.kind === 'anchor', 'Only anchor reads accept a text part.')
  .refine(value => value.textOffset === undefined && value.textLength === undefined || value.part !== undefined, 'Text offsets require an anchor part.');
export type ReadInput = z.infer<typeof readSchema>;
export const changesSchema = z.object({
  afterSequence: z.number().int().min(0).default(0),
  limit: z.number().int().min(0).max(100).default(50),
  operationId: operationIdSchema.optional(),
}).strict().refine(value => value.limit !== 0 || Boolean(value.operationId), { message: 'A receipt-only lookup needs an operation ID.', path: ['operationId'] });
export type ChangesInput = z.infer<typeof changesSchema>;
export interface ChangeRecord { sequence: number; kind: string; entityId: string; revision: number; createdAt: string }
export interface ChangesResult { changes: ChangeRecord[]; hasMore: boolean; operation?: { id: string; found: boolean; result?: unknown } }

export const pageRefSchema = z.object({ id: idSchema, revision: z.number().int().positive() }).strict();
export const evidenceSchema = z.object({
  action: z.enum(['create', 'read', 'retain', 'release']),
  operationId: operationIdSchema.optional(),
  id: idSchema.optional(),
  pageRefs: z.array(pageRefSchema).max(20).default([]),
  anchorIds: z.array(idSchema).max(64).default([]),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
}).strict().refine(value => value.action === 'create' || Boolean(value.id), 'An exact pack ID is required.')
  .refine(value => value.action === 'read' || Boolean(value.operationId), 'An operation ID is required for writes.');
export type EvidenceInput = z.infer<typeof evidenceSchema>;
export interface EvidencePack {
  id: string;
  revision: number;
  manifestHash: string;
  pageRefs: { id: string; revision: number }[];
  anchorIds: string[];
  createdAt: string;
  expiresAt: string;
  retained: boolean;
}
export const exportSchema = z.object({
  format: z.enum(['json', 'markdown']).default('json'),
  pageRefs: z.array(pageRefSchema).max(20).default([]),
  packId: idSchema.optional(),
}).strict();
export type ExportInput = z.infer<typeof exportSchema>;
export interface ExportResult { name: string; mimeType: string; text: string }

export interface OrganizationBatch {
  id: string;
  revision: number;
  baseRevision: number;
  sourceRefs: OrganizationSourceRef[];
  rulesText: string;
  rulesHash: string;
  policyRevision?: number;
  additionalRulesText?: string;
  manifestHash: string;
  status: 'open' | 'staged' | 'applied' | 'cancelled';
  candidateId?: string;
  createdAt: string;
  updatedAt: string;
}
export interface OrganizationQueueSummary {
  ready: number;
  awaitingExtraction: number;
  activeBatch?: Pick<OrganizationBatch, 'id' | 'revision' | 'manifestHash' | 'status' | 'candidateId'> & { sourceCount: number };
}
export interface OrganizationQueueItem {
  source: SourceVersion;
  extraction?: ExtractionSummary;
  state: 'ready' | 'awaiting_extraction' | 'in_batch';
}
export interface OrganizationQueue extends OrganizationQueueSummary {
  items: OrganizationQueueItem[];
  offset: number;
  hasMore: boolean;
}
export const organizationQueueSchema = z.object({
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(50).default(20),
  state: z.enum(['all', 'ready', 'awaiting_extraction']).default('all'),
}).strict();
export type OrganizationQueueInput = z.infer<typeof organizationQueueSchema>;
export const organizationBatchSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('prepare'),
    operationId: operationIdSchema,
    sourceRefs: z.array(organizationSourceRefSchema).min(1).max(10).optional(),
    rulesText: z.string().trim().min(1).max(800).optional(),
  }).strict(),
  z.object({ action: z.literal('read'), id: idSchema }).strict(),
  z.object({ action: z.literal('cancel'), operationId: operationIdSchema, id: idSchema, expectedRevision: z.number().int().positive() }).strict(),
]);
export type OrganizationBatchInput = z.infer<typeof organizationBatchSchema>;

export interface KnowledgePolicy {
  revision: number;
  purpose: string;
  rulesText: string;
  updatedAt: string;
}
export const knowledgePolicySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z.object({
    action: z.literal('update'), operationId: operationIdSchema,
    expectedRevision: revisionSchema,
    purpose: z.string().trim().max(800),
    rulesText: z.string().trim().max(1600),
  }).strict(),
]);
export type KnowledgePolicyInput = z.infer<typeof knowledgePolicySchema>;

export const knowledgeLinksSchema = z.object({
  pageId: idSchema,
  direction: z.enum(['in', 'out', 'both']).default('both'),
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(50).default(20),
}).strict();
export type KnowledgeLinksInput = z.infer<typeof knowledgeLinksSchema>;
export interface KnowledgeLinks {
  page: PageSummary;
  items: {
    id: string;
    from: PageSummary;
    to: PageSummary;
    kind: z.infer<typeof explicitRelationKindSchema>;
    anchorIds: string[];
    direction: 'in' | 'out';
  }[];
  offset: number;
  hasMore: boolean;
}

export interface KnowledgeBodyLink {
  from: PageSummary;
  to?: PageSummary;
  target: { kind: 'id' | 'title'; value: string };
  label: string;
  status: 'resolved' | 'missing' | 'ambiguous';
  direction: 'in' | 'out';
  occurrences: number;
}
export interface KnowledgeBodyLinks {
  page: PageSummary;
  libraryRevision: number;
  items: KnowledgeBodyLink[];
  offset: number;
  hasMore: boolean;
}

export const knowledgeHealthCheckSchema = z.enum(['uncited', 'duplicate_titles', 'isolated', 'contradictions', 'outdated_sources', 'awaiting_extraction', 'broken_links']);
export type KnowledgeHealthCheck = z.infer<typeof knowledgeHealthCheckSchema>;
export const knowledgeHealthSchema = z.object({
  checks: z.array(knowledgeHealthCheckSchema).min(1).max(knowledgeHealthCheckSchema.options.length).optional(),
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(50).default(20),
}).strict();
export type KnowledgeHealthInput = z.infer<typeof knowledgeHealthSchema>;
export interface KnowledgeHealth {
  totals: Record<KnowledgeHealthCheck, number>;
  findings: {
    id: string;
    kind: KnowledgeHealthCheck;
    pageRefs: PageSummary[];
    sourceRefs: Pick<SourceVersion, 'id' | 'sourceId' | 'revision' | 'title'>[];
    truncated: boolean;
    brokenLinks?: { missing: number; ambiguous: number };
  }[];
  offset: number;
  hasMore: boolean;
}

export type InitialTarget =
  | { kind: 'library' }
  | { kind: 'query'; query: string }
  | { kind: 'page'; id: string; revision: number }
  | { kind: 'source'; id: string }
  | { kind: 'research'; id: string; version: number }
  | { kind: 'changeSet'; id: string; contentHash: string };
export const researchTargetSchema = z.object({ kind: z.literal('research'), id: idSchema, version: revisionSchema }).strict();
export const initialTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('library') }).strict(),
  z.object({ kind: z.literal('query'), query: z.string().max(200) }).strict(),
  z.object({ kind: z.literal('page'), id: idSchema, revision: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal('source'), id: idSchema }).strict(),
  researchTargetSchema,
  z.object({ kind: z.literal('changeSet'), id: idSchema, contentHash: hashSchema }).strict(),
]);
export const resultSchema = z.object({
  ok: z.literal(true),
  library: z.object({ id: idSchema, title: titleSchema, nameRevision: revisionSchema, revision: revisionSchema, changeSequence: revisionSchema }).strict(),
  type: z.enum(['overview', 'source', 'source_managed_file', 'extraction', 'page', 'anchor', 'anchor_part', 'candidate', 'commit', 'search', 'graph', 'changes', 'evidence', 'export', 'organization_queue', 'organization_batch', 'knowledge_links', 'body_links', 'knowledge_health', 'knowledge_policy', 'rename', 'list', 'history', 'groups', 'catalog_update', 'delete_preview', 'deleted', 'research_scope', 'research_evidence', 'research_draft', 'research_published', 'research_view', 'research_graph', 'bibliography']),
  data: z.unknown(),
  initialTarget: initialTargetSchema.optional(),
}).strict();
export type KnowledgeResult = z.infer<typeof resultSchema>;
export type WriteGuard = () => void;

export class KnowledgeError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'NOT_FOUND' | 'CONFLICT' | 'LIMIT_EXCEEDED' | 'INTEGRITY' | 'CLOSED' | 'EXPIRED' | 'CANCELLED' | 'HISTORICAL_SOURCE' | 'SOURCE_EDITED', message: string, public readonly currentRevision?: number) {
    super(message);
    this.name = 'KnowledgeError';
  }
}
