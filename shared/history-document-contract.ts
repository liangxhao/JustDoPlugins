import { z } from 'zod';

import { appKinds, DOCUMENT_CHUNK_BYTES, idSchema, MAX_DOCUMENT_BYTES, revisionSchema, titleSchema } from './contracts';

export const HISTORY_DOCUMENT_METHOD = 'ui/read-history-document';
export const HISTORY_DOCUMENT_GATEWAY_PREFIX = 'mcp-app-history.read.';
export const HISTORY_SNAPSHOT_VERSION = 1;

export const historyDocumentModeSchema = z.enum(['original', 'latest']);
export const historyDocumentRequestSchema = z.union([
  z.strictObject({ mode: historyDocumentModeSchema }),
  z.strictObject({
    mode: historyDocumentModeSchema,
    revision: revisionSchema,
    offset: z.number().int().nonnegative().lt(MAX_DOCUMENT_BYTES)
      .multipleOf(DOCUMENT_CHUNK_BYTES),
  }),
]);

export const historyDocumentIdentitySchema = z.object({
  id: idSchema,
  kind: z.enum(appKinds),
});
export const historyDocumentReferenceSchema = historyDocumentIdentitySchema.extend({
  title: titleSchema,
  revision: revisionSchema,
  updatedAt: z.iso.datetime(),
});
export type HistoryDocumentReference = z.infer<typeof historyDocumentReferenceSchema>;
export const historySnapshotKind = z.enum(['sculta', 'plotly']);
export const historySnapshotReferenceSchema = historyDocumentReferenceSchema.extend({
  kind: historySnapshotKind,
  historySnapshot: z.literal(HISTORY_SNAPSHOT_VERSION),
});
export type HistorySnapshotReference = z.infer<typeof historySnapshotReferenceSchema>;

export const historyDocumentSizeSchema = z.number().int().positive().max(MAX_DOCUMENT_BYTES);
export const historyDocumentMetadataSchema = historyDocumentReferenceSchema.extend({
  dataBytes: historyDocumentSizeSchema,
});
export const historyDocumentDescriptionSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('available'),
    document: historyDocumentMetadataSchema,
  }),
  z.object({ status: z.literal('changed') }),
  z.object({ status: z.literal('unavailable') }),
]);
export const historyDocumentChunkSchema = z.object({
  offset: z.number().int().nonnegative().lt(MAX_DOCUMENT_BYTES),
  blob: z.string().min(1).max(DOCUMENT_CHUNK_BYTES / 3 * 4),
});
