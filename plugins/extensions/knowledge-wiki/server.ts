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
import { prepareKnowledgeDataDirectory } from './data-directory';
import { extractPdf } from './pdf-extractor';
import { sourceFormat } from './source-format';
import { startKnowledgeProtocol, type KnowledgeProtocolTool } from './server/protocol';
import { previewMimeType, PREVIEW_PART_BYTES } from './source-preview';
import { ARCHIVED_IMAGE_MAX_BYTES, archivedImageMimeType, inspectArchivedImage } from './archived-image';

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
    presentation: Pick<KnowledgeProtocolTool, 'appOnly' | 'view' | 'globalEntry'> = {},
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
      'Show the Knowledge Wiki for an explicitly selected library, search, source, page revision or change candidate. This read-only tool opens the interactive view.',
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
      'source_import',
      'Archive one explicitly supplied original file or captured text, up to 32 MiB. Pass exactly one of text or base64. Optional folder supplies logical relative archive segments and cannot accompany sourceId. Optional deduplicate=true reuses identical bytes with the same original name, MIME type and current folder only when sourceId is absent. Prefer the native authorized download import for binary files so bytes stay outside model context. URL is metadata only; no network fetch or filesystem path is accepted.',
      sourceImportSchema,
      false,
      (input, writeGuard) => ({ type: 'source', data: repository.importSource(input, writeGuard) }),
    ),
    defineTool(
      'source_extract',
      'Run an installed offline parser on an archived original or attach actual external extraction. Scans, images, formulas and OCR may need host tools. For delayed results set expectedExtractionId to the extraction ID observed before processing, or null for an unprocessed original. Records real limitations and distinguishes extracted from reported provenance.',
      sourceExtractSchema,
      false,
      async (input, writeGuard, signal) => {
        // Confirmed retries preserve the original run hash without re-parsing a PDF.
        if (input.action !== 'run' || repository.changes(changesSchema.parse({ operationId: input.operationId })).operation?.found)
          return { type: 'extraction', data: repository.extract(input, writeGuard) };
        const { source, bytes } = repository.readOriginal(input.sourceVersionId);
        if (sourceFormat({ bytes, name: source.name, mimeType: source.mimeType }) !== 'pdf') return { type: 'extraction', data: repository.extract(input, writeGuard) };
        writeGuard();
        const extraction = await extractPdf({ sourceVersionId: source.id, bytes, assetDirectory: __dirname, signal });
        writeGuard();
        return { type: 'extraction', data: repository.extract(input, writeGuard, { extraction, sourceHash: source.sha256 }) };
      },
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
      'Read changes after a sequence and optionally look up the recorded result of an exact operation ID. Use this to resolve an uncertain write without blindly replaying it. Exact operation recovery takes priority over history; when the response is full, fetch remaining changes separately without operationId.',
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
