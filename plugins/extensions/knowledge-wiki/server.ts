import { createHash } from 'node:crypto';

import { McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import {
  KnowledgeError,
  LIMITS,
  applySchema,
  changesSchema,
  evidenceSchema,
  exportSchema,
  graphSchema,
  idSchema,
  initialTargetSchema,
  readSchema,
  resultSchema,
  searchSchema,
  sourceExtractSchema,
  sourceImportSchema,
  stageSchema,
  organizationQueueSchema,
  organizationBatchSchema,
  knowledgeLinksSchema,
  knowledgeHealthSchema,
  knowledgePolicySchema,
  knowledgeRenameSchema,
  knowledgeListSchema,
  knowledgeHistorySchema,
  knowledgeEditSchema,
  knowledgeGroupsSchema,
  knowledgeCatalogUpdateSchema,
  knowledgeDeleteSchema,
  type Candidate,
  type InitialTarget,
  type KnowledgeResult,
  type WriteGuard,
} from './contracts';
import { KnowledgeRepository } from './repository';
import { bibliographyToolSchema } from './bibliography-contracts';
import { prepareKnowledgeDataDirectory } from './data-directory';
import { extractPdf } from './pdf-extractor';
import { sourceFormat } from './source-format';
import { startKnowledgeProtocol, type KnowledgeProtocolTool } from './server/protocol';
import { managedFileSchema, PREPARE_MANAGED_FILE, previewMimeType, PREVIEW_PART_BYTES } from './source-preview';
import { ARCHIVED_IMAGE_MAX_BYTES, archivedImageMimeType, inspectArchivedImage } from './archived-image';
import {
  ResearchError, researchDraftResultSchema, researchDraftSchema, researchEvidenceResultSchema, researchEvidenceSchema, researchGraphSchema,
  researchPublishedSchema, researchPublishSchema, researchScopeSchema, researchStartSchema,
} from './research-contracts';

const listToolSchema = z.union([
  knowledgeListSchema.safeExtend({ mode: z.literal('items').optional() }),
  ...knowledgeGroupsSchema.options.map(schema => schema.extend({ mode: z.literal('groups') })),
  organizationQueueSchema.extend({ mode: z.literal('organization_queue') }),
]);
const readToolSchema = z.union([
  readSchema,
  knowledgeHistorySchema.extend({ kind: z.literal('page_history') }),
]);
const graphToolSchema = z.union([
  graphSchema.extend({ mode: z.literal('graph').optional() }),
  knowledgeLinksSchema.extend({ mode: z.literal('links') }),
  knowledgeLinksSchema.extend({ mode: z.literal('body_links') }),
]);
const errorPath = z.array(z.union([z.string(), z.number()]));
const toolFailureSchema = z.object({
  ok: z.literal(false),
  state: z.enum(['rejected', 'unknown']),
  error: z.object({
    code: z.string(), message: z.string(), currentRevision: z.number().optional(), path: errorPath.optional(),
    issues: z.array(z.object({ code: z.string(), path: errorPath, expected: z.string().optional(), unexpected: z.array(z.string()).optional() }).strict()).optional(),
  }).strict(),
}).strict();

class ResponseLimitError extends KnowledgeError {
  constructor(readOnly: boolean) {
    super('LIMIT_EXCEEDED', 'Response exceeds 256 KiB. Request fewer objects or smaller content ranges.');
    this.outcome = readOnly ? 'rejected' : 'unknown';
  }
  readonly outcome: 'rejected' | 'unknown';
}

function errorResult(error: unknown): CallToolResult {
  const known = error instanceof KnowledgeError;
  const cancelled = error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name);
  const code = known ? error.code : cancelled ? 'CANCELLED' : error instanceof z.ZodError || error instanceof McpError ? 'INVALID_INPUT' : 'INTEGRITY';
  const message = known
    ? error.message
    : cancelled
      ? 'Knowledge operation was cancelled.'
      : code === 'INVALID_INPUT'
        ? 'Tool arguments do not match the required schema.'
        : 'Knowledge operation could not be confirmed. Query its operation ID before another write.';
  const data = {
    ok: false,
    state: error instanceof ResponseLimitError ? error.outcome : known || code === 'INVALID_INPUT' ? 'rejected' : 'unknown',
    error: {
      code,
      message,
      ...(known && error.currentRevision !== undefined ? { currentRevision: error.currentRevision } : {}),
      ...(error instanceof ResearchError ? { path: error.path } : {}),
      ...(error instanceof z.ZodError ? { issues: error.issues.slice(0, 4).map(issue => ({
        code: issue.code,
        path: issue.path.map(part => typeof part === 'number' || (typeof part === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(part)) ? part : '<field>'),
        ...(issue.code === 'invalid_type' ? { expected: issue.expected } : {}),
        ...(issue.code === 'unrecognized_keys' ? { unexpected: issue.keys.slice(0, 4).filter(key => /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(key)) } : {}),
      })) } : {}),
    },
  };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function candidateReceipt(candidate: Candidate) {
  const { payload: _payload, ...receipt } = candidate;
  return receipt;
}

async function main() {
  // This is trusted process configuration, never selected by a tool argument.
  const dataDirectory = await prepareKnowledgeDataDirectory();
  const repository = new KnowledgeRepository(dataDirectory);
  let closed = false;
  const guard = (signal: AbortSignal): WriteGuard => () => {
    if (closed) throw new KnowledgeError('CLOSED', 'Knowledge Wiki service is closed.');
    if (signal.aborted) throw new KnowledgeError('CANCELLED', 'Knowledge operation was cancelled.');
  };
  const result = (
    type: KnowledgeResult['type'],
    data: unknown,
    readOnly: boolean,
    initialTarget?: InitialTarget,
  ): CallToolResult => {
    const payload = resultSchema.parse({
      ok: true,
      library: repository.library(),
      type,
      data,
      ...(initialTarget ? { initialTarget } : {}),
    });
    const response: CallToolResult = {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      structuredContent: payload,
    };
    if (Buffer.byteLength(JSON.stringify(response), 'utf8') > LIMITS.responseBytes)
      throw new ResponseLimitError(readOnly);
    return response;
  };
  const defineTool = <Schema extends z.ZodType>(
    name: string,
    description: string,
    schema: Schema,
    readOnly: boolean,
    run: (input: z.output<Schema>, writeGuard: WriteGuard, signal: AbortSignal) => {
      type: KnowledgeResult['type'];
      data: unknown;
      initialTarget?: InitialTarget;
    } | Promise<{ type: KnowledgeResult['type']; data: unknown; initialTarget?: InitialTarget }>,
    presentation: Pick<KnowledgeProtocolTool, 'appOnly' | 'view' | 'globalEntry' | 'outputSchema'> = {},
  ): KnowledgeProtocolTool => ({
    name,
    description,
    schema,
    readOnly,
    ...presentation,
    run: async (input, signal) => {
      const writeGuard = guard(signal);
      writeGuard();
      const output = await run(input as z.output<Schema>, writeGuard, signal);
      return result(output.type, output.data, readOnly, output.initialTarget);
    },
  });
  const researchOutput = (type: KnowledgeResult['type'], data: z.ZodType) => ({
    outputSchema: z.union([resultSchema.extend({ type: z.literal(type), data }), toolFailureSchema]),
  });

  const listGroups = (input: z.output<typeof knowledgeGroupsSchema>) => ({
    type: 'groups' as const, data: repository.groups(input),
  });
  const listOrganizationQueue = (input: z.output<typeof organizationQueueSchema>) => ({
    type: 'organization_queue' as const, data: repository.organizationQueue(input),
  });
  const readHistory = (input: z.output<typeof knowledgeHistorySchema>) => ({
    type: 'history' as const, data: repository.history(input),
  });
  const readLinks = (input: z.output<typeof knowledgeLinksSchema>) => ({
    type: 'knowledge_links' as const, data: repository.links(input),
  });

  const tools: KnowledgeProtocolTool[] = [
    defineTool(
      'open_knowledge',
      'Open the local Knowledge Wiki. Read-only manual entry; does not create sources, sample data or Wiki pages.',
      z.object({}).strict(),
      true,
      () => ({ type: 'overview', data: repository.overview(), initialTarget: { kind: 'library' } }),
      { appOnly: true, view: true, globalEntry: true },
    ),
    defineTool(
      'knowledge_search',
      'Search source evidence and saved Wiki pages in this fixed library. The default match is a literal phrase. Set match=all for up to 16 distinct whitespace-separated literal terms, all matched within the same indexed article or evidence block. Returns bounded excerpts without opening an application.',
      searchSchema,
      true,
      input => ({ type: 'search', data: repository.search(input) }),
    ),
    defineTool(
      'knowledge_list',
      'Page through the saved catalog without document bodies. Default mode=items lists pages, source versions or review candidates with literal metadata filtering. mode=groups counts page categories, child source folders or source formats. mode=organization_queue reads pending extraction, ready sources and the active batch. Advance offset by the returned item count and follow hasMore.',
      listToolSchema,
      true,
      input => {
        if (input.mode === 'groups') {
          const { mode: _mode, ...query } = input;
          return listGroups(query);
        }
        if (input.mode === 'organization_queue') {
          const { mode: _mode, ...query } = input;
          return listOrganizationQueue(query);
        }
        const { mode: _mode, ...query } = input;
        return { type: 'list', data: repository.list(query) };
      },
    ),
    defineTool(
      'knowledge_groups',
      'Count complete metadata groups without document bodies. Page categories count current heads. Source folder groups return direct child names with descendant source-version counts; omitted parent means root. Format groups count all source versions, or only an explicitly supplied exact folder. Folders are logical archive labels, not filesystem paths or access grants. Follow offset/hasMore; total counts groups.',
      knowledgeGroupsSchema,
      true,
      listGroups,
      { appOnly: true },
    ),
    defineTool(
      'knowledge_catalog_update',
      'Apply an explicit user request to set an article category or move a source to a logical archive folder. First read the current library ID and exact current article or source; pass libraryId and its expected page or folder revision. A folder applies to every version of that logical source. Check knowledge_changes by operation ID after an unknown outcome.',
      knowledgeCatalogUpdateSchema,
      false,
      (input, writeGuard) => ({ type: 'catalog_update', data: repository.catalogUpdate(input, writeGuard) }),
    ),
    defineTool(
      'knowledge_delete',
      'Preview removal of an exact article or archived source version. In conversation, first call action=preview and show the target, affected articles/references and any batch cancellation. After the user explicitly confirms this exact impact, call action=delete with the same libraryId, expectedChangeSequence, impactHash and stable operationId. A changed preview requires renewed confirmation. Fixed history is retained. Query knowledge_changes after an unknown result; do not replay blindly.',
      knowledgeDeleteSchema,
      false,
      (input, writeGuard) => ({ type: input.action === 'preview' ? 'delete_preview' : 'deleted', data: repository.deleteItem(input, writeGuard) }),
    ),
    defineTool(
      'knowledge_history',
      'List immutable saved revisions of one exact knowledge page, newest first, without page bodies. Follow hasMore; read the selected revision with knowledge_read.',
      knowledgeHistorySchema,
      true,
      readHistory,
      { appOnly: true },
    ),
    defineTool(
      'knowledge_edit',
      'Save an explicit user edit of an existing page body using its expected revision, or create an article written by the user with action=create and the exact library ID. Edits preserve title, tags and citation IDs. Query operation ID after an unknown outcome before another write.',
      knowledgeEditSchema,
      false,
      (input, writeGuard) => ({ type: 'page', data: repository.edit(input, writeGuard) }),
      { appOnly: true },
    ),
    defineTool(
      'knowledge_read',
      'Read the library overview or an exact saved source, page, citation anchor, candidate or evidence pack. kind=page_history lists immutable revisions by page ID; kind=page with revision reads the selected revision. Follow offset/limit and hasMore for source blocks, page references and history. Inspect partialBlockIds. For large anchors read part=quote or formula with Unicode-code-point textOffset/textLength and verify partHash.',
      readToolSchema,
      true,
      input => {
        if (input.kind === 'page_history') {
          const { kind: _kind, ...query } = input;
          return readHistory(query);
        }
        return {
          type: input.kind === 'library' ? 'overview' : input.kind === 'pack' ? 'evidence' : input.kind === 'anchor' && input.part ? 'anchor_part' : input.kind,
          data: repository.read(input),
        };
      },
    ),
    defineTool(
      'knowledge_view',
      'Open the Knowledge Wiki at a selected library, search, source, page revision, change candidate or exact research graph target. For a research draft or published graph, pass the target from the saved research receipt.',
      z.object({ target: initialTargetSchema }).strict(),
      true,
      ({ target }) => {
        switch (target.kind) {
          case 'library':
            return { type: 'overview', data: repository.overview(), initialTarget: target };
          case 'query':
            return { type: 'search', data: repository.search(searchSchema.parse({ query: target.query })), initialTarget: target };
          case 'page':
            return { type: 'page', data: repository.read(readSchema.parse({ kind: 'page', id: target.id, revision: target.revision })), initialTarget: target };
          case 'source':
            return { type: 'source', data: repository.read(readSchema.parse({ kind: 'source', id: target.id })), initialTarget: target };
          case 'research':
            return { type: 'research_view', data: repository.researchView(target.id, target.version, true), initialTarget: target };
          case 'changeSet': {
            const candidate = repository.read(readSchema.parse({ kind: 'candidate', id: target.id })) as Candidate;
            if (candidate.contentHash !== target.contentHash)
              throw new KnowledgeError('CONFLICT', 'The candidate content does not match the requested view.');
            return { type: 'candidate', data: candidate, initialTarget: target };
          }
        }
      },
      { view: true },
    ),
    defineTool(
      'knowledge_bibliography',
      'Build or extend a Knowledge Wiki literature graph from a bibliography, survey reference list, or collected paper catalog. Archive the version 1 JSON manifest with knowledge_import_download first. Preview with its exact sourceVersionId. To publish after explicit authorization, pass the same sourceVersionId, libraryId, expectedChangeSequence and manifestHash from the preview plus an operationId. Returns counts and a Wiki page target, not the full catalog. For an unknown outcome look up operationId with knowledge_changes.',
      bibliographyToolSchema,
      false,
      (input, guard) => ({ type: 'bibliography', data: repository.bibliography(input, guard) }),
    ),
    defineTool(
      'research_start',
      'Prepare a scoped paper graph from one to four exact archived source version IDs selected by the user. Requires usable text extraction. Returns numbered sources, limitations, policy and a research ID. Does not change Wiki articles or the global organization queue.',
      researchStartSchema,
      false,
      (input, guard) => ({ type: 'research_scope', data: repository.researchStart(input, guard) }),
      researchOutput('research_scope', researchScopeSchema),
    ),
    defineTool(
      'research_evidence',
      'Read selected source evidence. Use mode=passages with short terms to find citable excerpts across sources. Omitted terms and windows read source openings. Cite the returned passage ref directly. Exact windows accept source, block and optional offset (sources and blocks are 1-based).',
      researchEvidenceSchema,
      true,
      input => ({ type: 'research_evidence', data: repository.researchEvidence(input) }),
      researchOutput('research_evidence', researchEvidenceResultSchema),
    ),
    defineTool(
      'research_draft',
      'List saved research, read a draft version and keys, or patch nodes and relations. Read uses action=read and id, plus optional detail, with no version input. Save requires id, version and operationId with short local keys and passage refs from research_evidence. List can match an exact set of source IDs. Save does not publish.',
      researchDraftSchema,
      false,
      (input, guard) => ({ type: 'research_draft', data: repository.researchDraft(input, guard) }),
      researchOutput('research_draft', researchDraftResultSchema),
    ),
    defineTool(
      'research_publish',
      'Publish exactly the reviewed research draft version in one write and return its graph target. In conversation, require either explicit authorization in the original bounded request or user confirmation of this exact draft. Use a stable operation ID. After an unknown outcome, look up that ID with knowledge_changes before taking another action.',
      researchPublishSchema,
      false,
      (input, guard) => ({ type: 'research_published', data: repository.researchPublish(input, guard) }),
      researchOutput('research_published', researchPublishedSchema),
    ),
    defineTool(
      'research_graph_read',
      'Read the full review projection for the exact research graph shown in the App.',
      z.object({ id: idSchema, version: researchPublishSchema.shape.version }).strict(),
      true,
      ({ id, version }) => ({ type: 'research_graph', data: repository.researchView(id, version) }),
      { appOnly: true, ...researchOutput('research_graph', researchGraphSchema) },
    ),
    defineTool(
      'source_import',
      'Archive one explicitly supplied original or captured text, up to 32 MiB. Pass the expected libraryId and exactly one of text or base64. Prefer the native authorized download tool for binaries. Folder applies to new sources. Set deduplicate=true to reuse identical bytes with the same name, MIME and folder. URL is metadata only. No network fetch or file path is accepted.',
      sourceImportSchema,
      false,
      (input, writeGuard) => ({ type: 'source', data: repository.importSource(input, writeGuard) }),
    ),
    defineTool(
      'source_extract',
      'Use an original in the expected libraryId. Run with reuse=true to reuse its saved extraction, or omit reuse to parse the exact version. Refresh reads a current managed original after explicit user action and returns a new source version when bytes changed. Refresh and attach use the expectedExtractionId seen before processing, or null if unprocessed. Attach accepts externally reported evidence.',
      sourceExtractSchema,
      false,
      async (input, writeGuard, signal) => {
        if (input.action === 'attach')
          return { type: 'extraction', data: repository.extract(input, writeGuard) };
        const preparation = repository.prepareExtraction(input);
        if (!preparation) return { type: 'extraction', data: repository.extract(input, writeGuard) };
        const { source, bytes, sourceHash } = preparation;
        writeGuard();
        const extraction = bytes && sourceFormat({ bytes, name: source.name, mimeType: source.mimeType }) === 'pdf'
          ? await extractPdf({ sourceVersionId: source.id, bytes, assetDirectory: __dirname, signal }) : undefined;
        writeGuard();
        return { type: 'extraction', data: repository.extract(input, writeGuard, {
          expectedExtractionId: source.extraction?.id ?? null, sourceHash: sourceHash ?? source.sha256, extraction,
        }) };
      },
    ),
    defineTool(
      PREPARE_MANAGED_FILE,
      'Prepare the current source original for the host file viewer after a user action in the App.',
      z.object({ libraryId: idSchema, sourceVersionId: idSchema }).strict(),
      false,
      ({ libraryId, sourceVersionId }, guard) => {
        const assertCurrent = () => {
          guard();
          if (repository.library().id !== libraryId)
            throw new KnowledgeError('CONFLICT', 'The requested library is no longer active.');
        };
        assertCurrent();
        const path = repository.prepareEditableOriginal(sourceVersionId, assertCurrent);
        return { type: 'source_managed_file', data: managedFileSchema.parse({ sourceVersionId, path }) };
      },
      { appOnly: true, ...researchOutput('source_managed_file', managedFileSchema) },
    ),
    defineTool(
      'wiki_commit',
      'Stage a bounded Wiki change candidate against the current library revision. Cite exact anchor IDs, use expectedRevision=0 only for new pages, and include explicit relationships when requested. Read the staged candidate before applying. If the user did not authorize applying this one-off task in advance, present the candidate and get explicit confirmation.',
      stageSchema,
      false,
      (input, writeGuard) => ({ type: 'candidate', data: candidateReceipt(repository.stage(input, writeGuard)) }),
    ),
    defineTool(
      'wiki_apply',
      'Read the exact pending candidate by ID, hash and base revision before deciding. The default action applies it. In conversation, require either the original user request explicitly authorizing application within this bounded one-off research task, or explicit user confirmation of this exact candidate. action=discard requires an explicit request to discard this candidate and also cancels its linked active batch if present; report that effect. It can discard stale pending candidates. Query unknown outcomes by operation ID through knowledge_changes.',
      applySchema,
      false,
      (input, writeGuard) => ({ type: 'commit', data: repository.apply(input, writeGuard) }),
    ),
    defineTool(
      'organization_queue',
      'Read the exact unprocessed source extraction queue and any active fixed batch. Archived or unparsed files are not claimed as ready knowledge. Does not start an Agent or open an App.',
      organizationQueueSchema,
      true,
      listOrganizationQueue,
      { appOnly: true },
    ),
    defineTool(
      'organization_batch',
      'Prepare, read or cancel a fixed knowledge organization batch. For scoped research pass exact sourceRefs. Check that any existing active batch matches the requested scope before resuming it. Only applied, explicitly covered sources create processing receipts. Writes require operation IDs.',
      organizationBatchSchema,
      false,
      (input, writeGuard) => ({ type: 'organization_batch', data: repository.organizationBatch(input, writeGuard) }),
    ),
    defineTool(
      'knowledge_links',
      'Read current incoming/outgoing explicit relations between Wiki pages. These are navigation and declared evidence relations, not inferred semantic truth or historical links for an older page revision.',
      knowledgeLinksSchema,
      true,
      readLinks,
      { appOnly: true },
    ),
    defineTool(
      'knowledge_health',
      'Inspect the saved Wiki for missing citations, possible duplicate titles, isolated topics, declared contradictions, newer source versions, sources awaiting extraction, and missing or ambiguous article links with checks=["broken_links"]. Use knowledge_graph(mode=body_links) to inspect the affected article links. Read-only, explainable findings.',
      knowledgeHealthSchema,
      true,
      input => ({ type: 'knowledge_health', data: repository.health(input) }),
    ),
    defineTool(
      'knowledge_rename',
      'Rename one source display name, current Wiki article title or library name when the user explicitly requests the change. Read the exact target. Pass its nameRevision as expectedNameRevision for a source or library, or its current page revision as expectedRevision, with a stable operationId. Source renames preserve the archived original and its evidence. Article title changes create a new page revision. Resolve an unknown write through knowledge_changes before another attempt.',
      knowledgeRenameSchema,
      false,
      (input, writeGuard) => ({ type: 'rename', data: repository.rename(input, writeGuard) }),
    ),
    defineTool(
      'knowledge_policy',
      'Read or update the library purpose and base organization rules. Updates require an operation ID and exact expected revision. New batches freeze the current rules; existing batches retain their snapshot. This is knowledge policy, not scheduler or model configuration.',
      knowledgePolicySchema,
      false,
      (input, writeGuard) => ({ type: 'knowledge_policy', data: repository.policy(input, writeGuard) }),
    ),
    defineTool(
      'knowledge_graph',
      'Read saved knowledge relationships. Default mode=graph returns a bounded graph, optionally centered on a node. mode=links reads current explicit article relations. mode=body_links reads current Markdown article links, backlinks, and missing or ambiguous outgoing targets. Both link modes accept pageId, direction, offset and limit. Body links do not create graph relationships or evidence. No App view is opened.',
      graphToolSchema,
      true,
      input => {
        if (input.mode === 'links') {
          const { mode: _mode, ...query } = input;
          return readLinks(query);
        }
        if (input.mode === 'body_links') {
          const { mode: _mode, ...query } = input;
          return { type: 'body_links', data: repository.bodyLinks(query) };
        }
        const { mode: _mode, ...query } = input;
        return { type: 'graph', data: repository.graph(query) };
      },
    ),
    defineTool(
      'knowledge_changes',
      'Read changes after a sequence. For an uncertain write use operationId with limit=0 to retrieve only its exact receipt before any retry.',
      changesSchema,
      true,
      input => ({ type: 'changes', data: repository.changes(input) }),
    ),
    defineTool(
      'evidence_pack',
      'Create, retain or release a fixed evidence pack of exact page revisions and citation anchors. Writes require an operation ID. Use knowledge_read with kind=pack to read an existing pack; action=read remains compatible with existing callers.',
      evidenceSchema,
      false,
      (input, writeGuard) => ({ type: 'evidence', data: repository.evidence(input, writeGuard) }),
    ),
    defineTool(
      'knowledge_export',
      'Export exact Wiki page revisions or a saved evidence pack as JSON or Markdown. Returns content; it does not prove a file was saved to a user-selected location.',
      exportSchema,
      true,
      input => ({ type: 'export', data: repository.export(input) }),
    ),
  ];

  try {
    await startKnowledgeProtocol({
      directory: __dirname,
      tools,
      toolError: errorResult,
      readResource: (uri, signal) => {
        const match = /^(knowledge:\/\/sources\/([a-f0-9-]+))(?:\?part=([0-3])|(\?inline=image))?$/.exec(uri);
        if (!match || match[0] !== uri || !idSchema.safeParse(match[2]).success) return undefined;
        const writeGuard = guard(signal);
        writeGuard();
        const inlineImage = Boolean(match[4]);
        if (inlineImage) {
          const original = repository.source(match[2], true);
          if (original.byteLength > ARCHIVED_IMAGE_MAX_BYTES || !archivedImageMimeType(original.mimeType)) return undefined;
        }
        const { source, bytes } = repository.readOriginal(match[2], true);
        if (
          source.resourceUri !== match[1] ||
          bytes.length !== source.byteLength ||
          bytes.length > LIMITS.sourceBytes ||
          createHash('sha256').update(bytes).digest('hex') !== source.sha256
        ) throw new KnowledgeError('INTEGRITY', 'The archived original failed its integrity check.');
        if (inlineImage) {
          const image = inspectArchivedImage(source.mimeType, bytes);
          if (!image) return undefined;
          writeGuard();
          return { contents: [{ uri, mimeType: image.mimeType, blob: Buffer.from(bytes).toString('base64') }] };
        }
        const part = match[3];
        if (part !== undefined) {
          const offset = Number(part) * PREVIEW_PART_BYTES;
          if (offset >= bytes.length) return undefined;
          writeGuard();
          const blob = Buffer.from(bytes.subarray(offset, offset + PREVIEW_PART_BYTES)).toString('base64');
          return { contents: [{ uri, mimeType: previewMimeType(source.mimeType), blob }] };
        }
        writeGuard();
        return { contents: [{ uri, mimeType: source.mimeType, blob: Buffer.from(bytes).toString('base64') }] };
      },
      close: () => {
        closed = true;
        repository.close();
      },
    });
  } catch (error) {
    closed = true;
    repository.close();
    throw error;
  }
}

void main().catch(() => {
  process.stderr.write('[knowledge-wiki] Unable to start the local knowledge service.\n');
  process.exitCode = 1;
});
