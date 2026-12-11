import { join } from 'node:path';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { createAppUiResource } from './assets';
import { type AppDocument, idSchema, type Kind, revisionSchema, titleSchema } from './contracts';
import { DocumentStore } from './store';
import { appIcons } from './icons';
import { prepareAppDataDirectory } from './data-directory';

export interface DomainTool {
  name: string;
  description: string;
  schema: z.ZodObject;
  readOnly?: boolean;
  view?: boolean;
  includeViewDocument?: boolean;
  fileExtensions?: string[];
  appOnly?: boolean;
  run: (
    input: Record<string, unknown>,
    store: DocumentStore,
    context: { signal: AbortSignal },
  ) => unknown;
}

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

export async function startServer(
  kind: Kind,
  label: string,
  initialData: (() => Record<string, unknown>) | undefined,
  domainTools: DomainTool[],
  options?: {
    instructions?: string;
    readResource?: (uri: string) => unknown;
    validateDocument?: (data: Record<string, unknown>, signal?: AbortSignal) => Promise<void>;
    close?: () => void;
  },
) {
  const uri = `ui://${kind}/app.html`;
  const dataDir = await prepareAppDataDirectory(kind);
  const assets = await createAppUiResource(__dirname, uri);
  const store = new DocumentStore(
    join(dataDir, 'documents.sqlite'),
    kind,
    options?.validateDocument,
  );
  const icons = appIcons(kind);
  const metadata = (manual = false) => ({
    ui: { resourceUri: uri, ...(manual ? { visibility: ['app'] } : {}) },
    ...(manual ? { 'openai/ui': { entrypoints: [{ type: 'global' }] } } : {}),
  });
  const tools: DomainTool[] = [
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
      run: (input, _store, { signal }) => store.create(String(input.title), initialData(), signal),
    } satisfies DomainTool] : []),
    {
      name: 'import_document',
      description: 'Import data from the selected file into the document library. Returns the saved document and revision.',
      schema: z.object({ title: titleSchema, data: z.record(z.string(), z.unknown()) }),
      run: (input, _store, { signal }) => store.create(String(input.title), input.data, signal),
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
      readOnly: true,
      run: input => store.get(String(input.id)),
    },
    {
      name: 'read_document',
      description: 'Read the latest saved data, title and revision by document ID. Use the current editor snapshot to see unsaved work.',
      schema: z.object({ id: idSchema }),
      readOnly: true,
      run: input => store.get(String(input.id)),
    },
    {
      name: 'save_document',
      description: 'Save the complete document and title at the expected revision. Returns the saved document with its new revision.',
      schema: z.object({
        id: idSchema,
        expectedRevision: revisionSchema,
        title: titleSchema,
        data: z.record(z.string(), z.unknown()),
      }),
      run: (input, _store, { signal }) =>
        store.save(
          String(input.id),
          Number(input.expectedRevision),
          String(input.title),
          input.data,
          signal,
        ),
    },
    ...domainTools,
  ];
  const server = new Server(
    { name: `${kind}-app`, version: '0.1.0', icons },
    {
      capabilities: { tools: {}, resources: {} },
      instructions: options?.instructions ?? [
        `Use ${label} to create a document from the user's data or open an existing one by library ID.`,
        'For a saved document, read its latest revision before writing. For an editor opened by the host, use the AppBridge tools to read and modify unsaved work.',
        'Get a fresh content stamp and supply a unique operation ID for each live change or save. Use the approved file-save action to write back to a source file.',
        'If the result of a change or save is uncertain, read the current state before making another change.',
      ].join(' '),
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(tool => ({
      name: tool.name,
      icons,
      title: tool.name === 'open_editor' ? label : tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(tool.schema, { target: 'draft-7' }),
      annotations: {
        readOnlyHint: Boolean(tool.readOnly),
        destructiveHint: !tool.readOnly,
        openWorldHint: false,
      },
      ...(tool.fileExtensions
        ? {
            _meta: {
              ui: { resourceUri: uri, visibility: ['app'] },
              'openai/ui': { entrypoints: [{ type: 'file', extensions: tool.fileExtensions }] },
            },
          }
        : tool.view
          ? { _meta: metadata(tool.name === 'open_editor') }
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
      const result = await tool.run(tool.schema.strict().parse(params.arguments ?? {}), store, {
        signal,
      });
      if (tool.view && result && typeof result === 'object' && 'data' in result && 'id' in result) {
        const document = result as AppDocument;
        const { data: _data, ...reference } = document;
        return {
          content: [{ type: 'text', text: JSON.stringify(reference) }],
          structuredContent: tool.includeViewDocument && fitsViewSnapshot(document, reference)
            ? document
            : reference,
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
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
    const resource = options?.readResource?.(params.uri);
    if (resource)
      return resource as { contents: { uri: string; mimeType: string; blob: string }[] };
    if (params.uri !== uri) throw new Error('Unknown resource.');
    return assets.read();
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void assets.close();
    options?.close?.();
    store.close();
    void server.close();
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  process.stdin.once('end', close);
  void server.connect(new StdioServerTransport());
}
