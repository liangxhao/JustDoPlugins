import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const PREPARE_CONTEXT_META = 'workspace/prepare-context';

/** One host-acknowledged publication channel for the lifetime of an App view. */
export function createAppContextPublisher(app: Pick<App, 'getHostCapabilities' | 'updateModelContext'>) {
  const lifetime = new AbortController();
  let tail = Promise.resolve();
  const supportsText = () => Boolean(app.getHostCapabilities()?.updateModelContext?.text);

  return {
    supportsText,
    publish(text: string | null, isCurrent: () => boolean, requestSignal?: AbortSignal): Promise<void> {
      function checkCurrent() {
        lifetime.signal.throwIfAborted();
        requestSignal?.throwIfAborted();
        if (!isCurrent()) throw new Error('CONFLICT: App context target changed during preparation.');
      }

      const update = tail.then(async () => {
        checkCurrent();
        if (!supportsText()) throw new Error('The host does not support text context updates.');
        await app.updateModelContext(
          { content: text === null ? [] : [{ type: 'text', text }] },
          // Canceling a caller does not roll back a dispatched host update.
          // Keep its wire result in order while this App view is alive.
          { signal: lifetime.signal },
        );
        checkCurrent();
      });
      tail = update.catch(() => undefined);
      return update;
    },
    close() {
      lifetime.abort();
    },
  };
}

/** Existing optional AppBridge tool, discovered by its acknowledgement capability. */
export function registerAppContextPreparation(
  app: Pick<App, 'registerTool'>,
  description: string,
  prepare: (signal?: AbortSignal) => Promise<Record<string, unknown>>,
) {
  app.registerTool('prepare_context', {
    description,
    inputSchema: z.object({}).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { [PREPARE_CONTEXT_META]: true },
  }, async (_args, extra) => {
    try {
      const signal = extra?.mcpReq.signal;
      signal?.throwIfAborted();
      const structuredContent = await prepare(signal);
      signal?.throwIfAborted();
      return { content: [], structuredContent };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : 'App context preparation failed.' }],
      };
    }
  });
}
