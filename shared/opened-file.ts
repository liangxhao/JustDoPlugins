import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import { MAX_FILE_BYTES } from './file-contracts';

const method = 'ui/read-opened-file';
const capability = z.object({
  version: z.literal(1),
  name: z.string().min(1),
  byteLength: z.number().int().nonnegative(),
  maxChunkBytes: z.number().int().positive(),
});
const result = z.union([
  z.object({ bytes: z.instanceof(Uint8Array) }),
  z.object({ error: z.literal('reopen_required') }),
]);

export function openedFile(app: App) {
  return capability.safeParse(app.getHostCapabilities()?.experimental?.[method]).data;
}

export async function readOpenedFile(
  app: App,
  file: z.infer<typeof capability>,
  signal: AbortSignal,
  messages: { reopen: string; invalid: string; tooLarge: () => Error },
) {
  if (file.byteLength > MAX_FILE_BYTES) throw messages.tooLarge();
  const bytes = new Uint8Array(file.byteLength);
  for (let offset = 0; offset < bytes.length;) {
    signal.throwIfAborted();
    const length = Math.min(file.maxChunkBytes, bytes.length - offset);
    const part = await app.request({ method, params: { offset, length } }, result, { signal });
    signal.throwIfAborted();
    if ('error' in part) throw new Error(messages.reopen);
    if (part.bytes.byteLength !== length) throw new Error(messages.invalid);
    bytes.set(part.bytes, offset);
    offset += length;
  }
  return bytes;
}
