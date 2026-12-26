import { join } from 'node:path';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type Icon,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { createAppUiResource } from './assets';
import { type AppDocument, type DocumentParser, DOCUMENT_CHUNK_BYTES, idSchema, type Kind, MAX_DOCUMENT_BYTES, revisionSchema, titleSchema } from './contracts';
import { DocumentUploads } from './document-uploads';
import { historySnapshotKind } from './history-document-contract';
import { DOCUMENT_SAVE_CONFLICT, DocumentStore } from './store';
import { prepareAppDataDirectory } from './data-directory';

declare const __APP_VERSION__: string;

export const documentDataSchema = z.union([z.record(z.string(), z.unknown()), idSchema]);

interface ToolDefinition {
  name: string;
  description: string;
  schema: z.ZodObject;
  appOnly?: boolean;
  structuredOnly?: boolean;
  destructive?: boolean;
  idempotent?: boolean;
}

interface ToolContext {
  signal: AbortSignal;
  consumeDocumentData(data: unknown): unknown;
}

type ToolDocumentAccess = Pick<DocumentStore, 'create' | 'get' | 'list' | 'readForApp' | 'readChunk'>;

type StandardTool = {
  readOnly?: boolean;
  updateSavedDocument?: never;
  run: (
    input: Record<string, unknown>,
    store: ToolDocumentAccess,
    context: ToolContext,
  ) => unknown;
} & (
  | { view: true; includeViewDocument?: boolean; fileExtensions?: string[] }
  | { view?: never; includeViewDocument?: never; fileExtensions?: never }
);

interface SavedDocumentUpdateTool {
  view?: never;
  includeViewDocument?: never;
  fileExtensions?: never;
  readOnly?: never;
  run?: never;
  updateSavedDocument: (
    input: Record<string, unknown>,
    currentData: Readonly<AppDocument['data']>,
    context: ToolContext,
  ) => object | Promise<object>;
}

export type DomainTool = ToolDefinition & (StandardTool | SavedDocumentUpdateTool);

const savedDocumentTargetSchema = z.object({ id: idSchema, expectedRevision: revisionSchema });

function fitsViewSnapshot(document: AppDocument, reference: Omit<AppDocument, 'data'>) {
  if (Buffer.byteLength(JSON.stringify(document)) > 6 * 1024) return false;
  // Leave room for the host envelope and the formatted copy of the structured result.
  const projected = {
    content: [
      { type: 'text', text: `structuredContent:\n${JSON.stringify(document, null, 2)}` },
      { type: 'text', text: JSON.stringify(reference) },
    ],
    details: { structuredContent: document },
  };
  return Buffer.byteLength(JSON.stringify(projected)) <= 24 * 1024;
}

function documentResult(document: AppDocument, includeViewDocument = false) {
  const { data: _data, ...reference } = document;
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(reference) }],
    structuredContent: includeViewDocument && fitsViewSnapshot(document, reference) ? document : reference,
  };
}

export async function startServer(
  kind: Kind,
  label: string,
  initialData: (() => Record<string, unknown>) | undefined,
  domainTools: DomainTool[],
  options: {
    icons: Icon[];
    browserScripts?: readonly string[];
    parseDocument?: DocumentParser;
    instructions?: string;
    validateDocument?: (data: Record<string, unknown>, signal?: AbortSignal) => Promise<void>;
    close?: () => void;
  },
) {
  for (const tool of domainTools) {
    if (!tool.updateSavedDocument) continue;
    const reserved = Object.keys(savedDocumentTargetSchema.shape).find(key => Object.hasOwn(tool.schema.shape, key));
    if (reserved) throw new Error(`Saved document update tool ${tool.name} must not declare ${reserved} in its schema.`);
  }
  const uri = `ui://${kind}/app.html`;
  const dataDir = await prepareAppDataDirectory(kind);
  const assets = await createAppUiResource(__dirname, uri, options.browserScripts, kind === 'plotly');
  const store = new DocumentStore(
    join(dataDir, 'documents.sqlite'),
    kind,
    options.validateDocument,
    options.parseDocument,
  );
  const { icons } = options;
  const metadata = (manual = false) => ({
    ui: { resourceUri: uri, ...(manual ? { visibility: ['app'] } : {}) },
    ...(manual ? { 'openai/ui': { entrypoints: [{ type: 'global' }] } } : {}),
  });
  const uploads = new DocumentUploads();
  const captureHistory = historySnapshotKind.safeParse(kind).success;
  const consumeDocumentData = (data: unknown) => uploads.consume(data);
  const byteOffset = z.number().int().nonnegative().lt(MAX_DOCUMENT_BYTES);
  const tools: DomainTool[] = [
    {
      name: 'stage_document_chunk',
      description: 'Upload the next Base64 document chunk in order. Pass the returned upload ID as data after the last chunk.',
      appOnly: true,
      readOnly: true,
      schema: z.object({
        uploadId: idSchema.optional(), offset: byteOffset,
        size: z.number().int().positive().max(MAX_DOCUMENT_BYTES),
        blob: z.string().max(DOCUMENT_CHUNK_BYTES / 3 * 4),
      }),
      run: input => uploads.stage(input.uploadId as string | undefined, Number(input.size), Number(input.offset), String(input.blob)),
    },
    {
      name: 'read_document_chunk',
      description: 'Read the next Base64 chunk of the saved document data at the specified revision and UTF-8 byte offset.',
      appOnly: true,
      readOnly: true,
      schema: z.object({ id: idSchema, revision: revisionSchema, offset: byteOffset }),
      run: input => store.readChunk(String(input.id), Number(input.revision), Number(input.offset), DOCUMENT_CHUNK_BYTES),
    },
    {
      name: 'open_editor',
      description: `Open the ${label} library to browse saved documents or choose a file to import.`,
      schema: z.object({}),
      view: true,
      readOnly: true,
      run: () => ({ library: true }),
    },
    ...(initialData ? [{
      name: 'new_document',
      description: `Create and open a blank ${label} document in the library.`,
      schema: z.object({ title: titleSchema.default(label) }),
      view: true,
      includeViewDocument: captureHistory,
      run: (input, _store, { signal }) => store.create(String(input.title), initialData(), signal, captureHistory),
    } satisfies DomainTool] : []),
    {
      name: 'import_document',
      description: 'Import data from the selected file into the document library. Returns the saved document and revision.',
      schema: z.object({ title: titleSchema, data: documentDataSchema }),
      run: (input, _store, { signal }) => store.create(String(input.title), consumeDocumentData(input.data), signal),
    },
    {
      name: 'list_documents',
      description: `List saved ${label} documents with IDs and titles, newest first. When hasMore is true, add the number of documents returned to offset to get the next page.`,
      schema: z.object({
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(100).default(100),
      }),
      readOnly: true,
      run: input => {
        const offset = Number(input.offset), limit = Number(input.limit);
        const documents = store.list(offset, limit + 1);
        return { documents: documents.slice(0, limit), offset, hasMore: documents.length > limit };
      },
    },
    {
      name: 'open_document',
      description: `Open a saved ${label} document using its library ID. Get the ID from list_documents or a creation result.`,
      schema: z.object({ id: idSchema }),
      view: true,
      readOnly: !captureHistory,
      destructive: false,
      ...(captureHistory ? { idempotent: true } : {}),
      run: input => captureHistory ? store.openHistory(String(input.id)) : store.readForApp(String(input.id), 0),
    },
    {
      name: 'read_document',
      description: kind === 'plotly'
        ? 'Read the saved title and revision. Figures above 16 KiB return dataBytes instead of data. Use read_plot for bounded queries, plot_snapshot for an open draft.'
        : 'Read the latest saved title and revision by document ID. Large documents return dataBytes in place of data. Use the range or analysis tools to query them. Use the editor snapshot for unsaved work.',
      schema: z.object({ id: idSchema }),
      readOnly: true,
      run: input => store.readForApp(String(input.id), kind === 'plotly' ? 16 * 1024 : DOCUMENT_CHUNK_BYTES),
    },
    {
      name: 'save_document',
      description: 'Save the complete document and title at the expected revision. Returns the saved document with its new revision.',
      schema: z.object({
        id: idSchema,
        expectedRevision: revisionSchema,
        title: titleSchema,
        data: documentDataSchema,
      }),
      run: (input, _store, { signal }) =>
        store.save(
          String(input.id),
          Number(input.expectedRevision),
          String(input.title),
          consumeDocumentData(input.data),
          signal,
        ),
    },
    ...domainTools,
  ];
  const server = new Server(
    { name: kind, title: label, version: __APP_VERSION__, icons },
    {
      capabilities: { tools: {}, resources: {} },
      instructions: [
        options.instructions ?? [
          `Use ${label} to create a document from the user's data or open an existing one by library ID.`,
          'Read the latest revision before writing to a saved document. Use the approved file-save action to write back to a source file.',
          'If a change or save has an uncertain result, read the current state before making another change.',
        ].join(' '),
        'Successful creation or update of a library document already saves it. Use the returned document reference and revision to confirm the save.',
        'Use live-editor tools only when the host makes them available to this conversation for the authorized editor and the task involves that editor. Use a fresh content stamp and unique operation ID for each live change or save.',
      ].join(' '),
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(tool => ({
      name: tool.name,
      icons,
      title: tool.name === 'open_editor' ? label : tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(
        tool.updateSavedDocument ? tool.schema.safeExtend(savedDocumentTargetSchema.shape).strict() : tool.schema,
        { target: 'draft-7' },
      ),
      annotations: {
        readOnlyHint: Boolean(tool.readOnly),
        destructiveHint: tool.destructive ?? !tool.readOnly,
        ...(tool.idempotent !== undefined ? { idempotentHint: tool.idempotent } : {}),
        openWorldHint: false,
      },
      ...(tool.view
        ? tool.fileExtensions
          ? {
              _meta: {
                ui: { resourceUri: uri, visibility: ['app'] },
                'openai/ui': { entrypoints: [{ type: 'file', extensions: tool.fileExtensions }] },
              },
            }
          : { _meta: metadata(tool.name === 'open_editor') }
        : tool.appOnly || tool.name === 'save_document' || tool.name === 'import_document'
          ? { _meta: { ui: { visibility: ['app'] } } }
          : {}),
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const tool = tools.find(item => item.name === params.name);
    if (!tool) throw new Error('Unknown tool.');
    try {
      signal.throwIfAborted();
      const context = { signal, consumeDocumentData };
      if (tool.updateSavedDocument) {
        const { id, expectedRevision, ...changes } = params.arguments ?? {};
        const target = savedDocumentTargetSchema.parse({ id, expectedRevision });
        const input = tool.schema.strict().parse(changes);
        const current = store.get(target.id);
        if (current.revision !== target.expectedRevision) throw new Error(DOCUMENT_SAVE_CONFLICT);
        const data = await tool.updateSavedDocument(input, current.data, context);
        const saved = await store.save(current.id, target.expectedRevision, current.title, data, signal);
        return documentResult(saved);
      }
      const result = await tool.run(tool.schema.strict().parse(params.arguments ?? {}), store, context);
      if (tool.view && result && typeof result === 'object' && 'data' in result && 'id' in result) {
        return documentResult(result as AppDocument, tool.includeViewDocument);
      }
      if (tool.name === 'read_document_chunk' || (tool.appOnly && tool.structuredOnly))
        return { content: [], structuredContent: result as Record<string, unknown> };
      const text = JSON.stringify(result);
      if ((tool.name === 'save_document' || tool.name === 'import_document') &&
          Buffer.byteLength(text) > DOCUMENT_CHUNK_BYTES) {
        const { data: _data, ...reference } = result as AppDocument;
        const dataBytes = Buffer.byteLength(text) - Buffer.byteLength(JSON.stringify(reference)) - ',"data":'.length;
        const summary = { ...reference, dataBytes };
        return { content: [{ type: 'text', text: JSON.stringify(summary) }], structuredContent: summary };
      }
      return {
        content: [{ type: 'text', text }],
        structuredContent: result as Record<string, unknown>,
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          { type: 'text', text: error instanceof Error ? error.message : 'Operation failed.' },
        ],
      };
    }
  });
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{ ...assets.descriptor, name: label }],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    if (params.uri !== uri) throw new Error('Unknown resource.');
    return assets.read();
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void assets.close();
    uploads.close();
    options.close?.();
    store.close();
    void server.close();
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  process.stdin.once('end', close);
  void server.connect(new StdioServerTransport());
}
