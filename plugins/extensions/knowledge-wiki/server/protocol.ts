import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
  type ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { createAppUiResource } from '../../../../shared/assets';
import { KNOWLEDGE_VERSION } from '../version';

export const KNOWLEDGE_UI_URI = 'ui://knowledge-wiki/app.html';

interface ToolIcon {
  src: string;
  mimeType: string;
  sizes: string[];
  theme: 'light' | 'dark';
}

/** Transport-only definition; business inputs and outputs belong to contracts.ts. */
export interface KnowledgeProtocolTool {
  name: string;
  description: string;
  schema: z.ZodType;
  outputSchema?: z.ZodType;
  readOnly?: boolean;
  appOnly?: boolean;
  view?: boolean;
  globalEntry?: boolean;
  run: (input: unknown, signal: AbortSignal) => CallToolResult | Promise<CallToolResult>;
}

export interface KnowledgeProtocolOptions {
  directory: string;
  tools: KnowledgeProtocolTool[];
  toolError: (error: unknown) => CallToolResult;
  readResource?: (uri: string, signal: AbortSignal) => ReadResourceResult | undefined | Promise<ReadResourceResult | undefined>;
  close: () => void | Promise<void>;
}

function icons(): ToolIcon[] {
  return (['light', 'dark'] as const).map(theme => ({
    src:
      'data:image/svg+xml,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${theme === 'dark' ? '#181f31' : '#f0edff'}"/><path d="M8 11 16 6l8 5v10l-8 5-8-5Z M8 11l8 5 8-5 M16 16v10" fill="none" stroke="${theme === 'dark' ? '#c1afff' : '#6c54bf'}" stroke-width="2"/></svg>`,
      ),
    mimeType: 'image/svg+xml',
    sizes: ['32x32'],
    theme,
  }));
}

/** Start the fixed-library stdio transport with the bundled inline UI resource. */
export async function startKnowledgeProtocol(options: KnowledgeProtocolOptions) {
  const assets = await createAppUiResource(options.directory, KNOWLEDGE_UI_URI, 'inline');
  const appIcons = icons();
  const lifetime = new AbortController();
  const activeCalls = new Set<Promise<unknown>>();
  let closed = false;
  let closePromise: Promise<void> | undefined;
  const server = new Server(
    { name: 'knowledge-wiki', version: KNOWLEDGE_VERSION, icons: appIcons },
    {
      capabilities: { tools: {}, resources: {} },
      instructions:
        'This local Knowledge Wiki service is fixed to one library. Search and read evidence before proposing changes. ' +
        'Import only explicitly supplied or already authorized data. URLs are metadata and are not fetched by this service. ' +
        'Stage Wiki candidates against current revisions and read the exact saved candidate before wiki_apply. ' +
        'Apply only when the original user request explicitly authorizes application within this bounded one-off task, or the user explicitly confirms that exact candidate. ' +
        'To discard, require an explicit user request for that exact candidate; show any linked batch cancellation. For deletion, preview the exact item and impact, obtain the user’s confirmation, then submit the same change sequence and impact hash. ' +
        'Use knowledge_changes to resolve an uncertain operation before another action. Open knowledge_view only when a visual view is useful. ' +
        'Original files, extraction results, knowledge claims and graph layout are distinct; report incomplete extraction honestly.',
    },
  );
  const assertOpen = () => {
    if (closed) throw new Error('Knowledge Wiki service is closed.');
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    assertOpen();
    return {
      tools: options.tools.map(tool => ({
        name: tool.name,
        title: tool.name === 'open_knowledge' ? 'Knowledge Wiki' : tool.name,
        description: tool.description,
        icons: appIcons,
        // Advertise accepted inputs, with runtime defaults optional and an object root for MCP unions.
        inputSchema: { ...z.toJSONSchema(tool.schema, { target: 'draft-7', io: 'input' }), type: 'object' as const },
        ...(tool.outputSchema ? { outputSchema: { ...z.toJSONSchema(tool.outputSchema, { target: 'draft-7' }), type: 'object' as const } } : {}),
        annotations: {
          readOnlyHint: Boolean(tool.readOnly),
          destructiveHint: !tool.readOnly,
          openWorldHint: false,
        },
        ...(tool.view || tool.appOnly
          ? {
              _meta: {
                ui: {
                  ...(tool.view ? { resourceUri: KNOWLEDGE_UI_URI } : {}),
                  ...(tool.appOnly ? { visibility: ['app'] } : {}),
                },
                ...(tool.globalEntry
                  ? { 'openai/ui': { entrypoints: [{ type: 'global' }] } }
                  : {}),
              },
            }
          : {}),
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const task = (async () => {
      try {
        assertOpen();
        const signal = AbortSignal.any([extra.signal, lifetime.signal]);
        signal.throwIfAborted();
        const tool = options.tools.find(item => item.name === params.name);
        if (!tool) throw new McpError(ErrorCode.InvalidParams, 'Unknown knowledge tool.');
        const input = tool.schema.parse(params.arguments ?? {});
        return await tool.run(input, signal);
      } catch (error) {
        return options.toolError(error);
      }
    })();
    activeCalls.add(task);
    try {
      return await task;
    } finally {
      activeCalls.delete(task);
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    assertOpen();
    return {
      resources: [{ ...assets.descriptor, name: 'Knowledge Wiki' }],
    };
  });
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }, extra) => {
    assertOpen();
    const signal = AbortSignal.any([extra.signal, lifetime.signal]);
    signal.throwIfAborted();
    if (params.uri !== KNOWLEDGE_UI_URI) {
      const result = await options.readResource?.(params.uri, signal);
      if (result) return result;
      throw new McpError(ErrorCode.InvalidParams, 'Unknown knowledge resource.');
    }
    return assets.read();
  });

  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    lifetime.abort();
    // Assign before closing the transport: onclose may re-enter this function.
    closePromise = Promise.resolve().then(async () => {
      try {
        await assets.close();
        await server.close();
        await Promise.allSettled([...activeCalls]);
      } finally {
        await options.close();
      }
    });
    return closePromise;
  };
  const shutdown = () => {
    void close().catch(() => {
      process.stderr.write('[knowledge-wiki] Service shutdown failed.\n');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.stdin.once('end', shutdown);
  server.onclose = shutdown;
  server.onerror = () => {
    process.stderr.write('[knowledge-wiki] MCP transport error.\n');
  };
  try {
    await server.connect(new StdioServerTransport());
  } catch (error) {
    await close();
    throw error;
  }
  return { close };
}
