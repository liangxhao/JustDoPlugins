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
import { MAX_FILE_GRANTS } from './file-grants';

const tokenSchema = z.string().regex(FILE_TOKEN_PATTERN);
const MAX_BLOB_LENGTH = Math.ceil(MAX_FILE_BYTES / 3) * 4;

function decodeFileBlob(blob: string): Buffer {
  const tooLarge = `Spreadsheet file exceeds ${MAX_FILE_BYTES / 1024 / 1024} MiB.`;
  if (blob.length > MAX_BLOB_LENGTH) throw new Error(tooLarge);
  const bytes = Buffer.from(blob, 'base64');
  if (bytes.length > MAX_FILE_BYTES) throw new Error(tooLarge);
  if (!bytes.length || bytes.toString('base64') !== blob)
    throw new Error('Invalid spreadsheet file encoding or empty content.');
  return bytes;
}

/** Bounded writeback descriptors. The host supplies the original file bytes. */
export function workspaceFileCache() {
  const files = new Map<string, string>();
  const get = (token: string) => {
    const name = files.get(token);
    if (!name)
      throw new Error('Spreadsheet snapshot expired. Close this tab and open the file again.');
    return name;
  };
  const describe = (token: string) => ({
    file: { name: get(token), resourceUri: `${FILE_RESOURCE_PREFIX}${token}` },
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
        blob: z.string().max(MAX_BLOB_LENGTH).optional(),
        byteLength: z.number().int().positive().max(MAX_FILE_BYTES).optional(),
        contentDigest: tokenSchema.optional(),
      }),
      appOnly: true,
      run: input => {
        if (get(String(input.token)) !== input.name) throw new Error('Invalid spreadsheet save.');
        if (input.blob !== undefined) {
          if (input.byteLength !== undefined || input.contentDigest !== undefined)
            throw new Error('Invalid spreadsheet save content.');
          decodeFileBlob(String(input.blob));
        } else if (input.byteLength === undefined || input.contentDigest === undefined) {
          throw new Error('Invalid spreadsheet save content.');
        }
        return { authorized: true };
      },
    },
    {
      name: STAGE_FILE_TOOL,
      description: 'Register the spreadsheet writeback descriptor authorized for this view.',
      schema: z.object({
        token: tokenSchema,
        name: z
          .string()
          .min(1)
          .max(255)
          .regex(/\.(xlsx|csv|tsv)$/i),
      }).strict(),
      appOnly: true,
      readOnly: true,
      run: input => {
        const token = String(input.token);
        if (files.has(token)) throw new Error('Spreadsheet descriptor already exists.');
        if (files.size >= MAX_FILE_GRANTS) files.delete(files.keys().next().value!);
        files.set(token, String(input.name));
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
  return { tools };
}
