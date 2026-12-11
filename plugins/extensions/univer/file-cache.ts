import { z } from 'zod';

import {
  AUTHORIZE_FILE_SAVE_TOOL,
  FILE_RESOURCE_PREFIX,
  FILE_TOKEN_PATTERN,
  MAX_FILE_BYTES,
  OPEN_FILE_TOOL,
  STAGE_FILE_TOOL,
} from '../../../shared/file-contracts';
import type { DomainTool } from '../../../shared/server';

const tokenSchema = z.string().regex(FILE_TOKEN_PATTERN);
const MAX_BLOB_LENGTH = Math.ceil(MAX_FILE_BYTES / 3) * 4;
const MAX_CACHE_BYTES = 2 * MAX_FILE_BYTES;
const TTL_MS = 10 * 60 * 1000;

function decodeFileBlob(blob: string): Buffer {
  const tooLarge = `Spreadsheet file exceeds ${MAX_FILE_BYTES / 1024 / 1024} MiB.`;
  if (blob.length > MAX_BLOB_LENGTH) throw new Error(tooLarge);
  const bytes = Buffer.from(blob, 'base64');
  if (bytes.length > MAX_FILE_BYTES) throw new Error(tooLarge);
  if (!bytes.length || bytes.toString('base64') !== blob)
    throw new Error('Invalid spreadsheet file encoding or empty content.');
  return bytes;
}

/** Short-lived immutable file snapshots, never paths or persistent document records. */
export function workspaceFileCache(now = Date.now) {
  const files = new Map<string, { name: string; bytes: Buffer; expires: number }>();
  let total = 0;
  const remove = (token: string) => {
    const file = files.get(token);
    if (file) total -= file.bytes.length;
    files.delete(token);
  };
  const sweep = () => {
    for (const [token, file] of files) if (file.expires <= now()) remove(token);
  };
  const get = (token: string) => {
    sweep();
    const file = files.get(token);
    if (!file)
      throw new Error('Spreadsheet snapshot expired. Close this tab and open the file again.');
    return file;
  };
  const describe = (token: string) => ({
    file: { name: get(token).name, resourceUri: `${FILE_RESOURCE_PREFIX}${token}` },
  });
  const tools: DomainTool[] = [
    {
      name: AUTHORIZE_FILE_SAVE_TOOL,
      description:
        'Request approval to write these edits back to the workspace file opened in this view. The extension checks the file revision and backs up the original before writing.',
      schema: z.object({
        token: tokenSchema,
        ifMatch: tokenSchema,
        name: z.string().min(1).max(255),
        blob: z.string().max(MAX_BLOB_LENGTH),
      }),
      appOnly: true,
      run: input => {
        const original = get(String(input.token));
        if (original.name !== input.name) throw new Error('Invalid spreadsheet save.');
        decodeFileBlob(String(input.blob));
        return { authorized: true };
      },
    },
    {
      name: STAGE_FILE_TOOL,
      description: 'Stage the spreadsheet snapshot authorized by the host for this view.',
      schema: z.object({
        token: tokenSchema,
        name: z
          .string()
          .min(1)
          .max(255)
          .regex(/\.(xlsx|csv|tsv)$/i),
        blob: z.string().max(MAX_BLOB_LENGTH),
      }),
      appOnly: true,
      readOnly: true,
      run: input => {
        sweep();
        const token = String(input.token),
          blob = String(input.blob);
        const bytes = decodeFileBlob(blob);
        if (files.has(token)) throw new Error('Spreadsheet snapshot already exists.');
        while (files.size && (files.size >= 4 || total + bytes.length > MAX_CACHE_BYTES))
          remove(files.keys().next().value!);
        files.set(token, { name: String(input.name), bytes, expires: now() + TTL_MS });
        total += bytes.length;
        return describe(token);
      },
    },
    {
      name: OPEN_FILE_TOOL,
      description: 'Resolve the spreadsheet resource for the file opened in this view.',
      schema: z.object({ token: tokenSchema }),
      appOnly: true,
      readOnly: true,
      run: input => describe(String(input.token)),
    },
  ];
  return {
    tools,
    readResource(uri: string) {
      if (!uri.startsWith(FILE_RESOURCE_PREFIX)) return undefined;
      const token = tokenSchema.parse(uri.slice(FILE_RESOURCE_PREFIX.length));
      return {
        contents: [
          { uri, mimeType: 'application/octet-stream', blob: get(token).bytes.toString('base64') },
        ],
      };
    },
  };
}
