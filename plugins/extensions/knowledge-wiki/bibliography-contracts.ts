import { z } from 'zod';
import { hashSchema, idSchema, operationIdSchema, revisionSchema, titleSchema } from './contracts';

export const BIBLIOGRAPHY_LIMITS = { bytes: 1024 * 1024, entries: 500, groups: 60, membershipsPerEntry: 8, groupDepth: 3 } as const;

const singleLine = (value: string) => !/[\p{Cs}\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
const identifier = z.string().trim().min(1).max(2048).refine(singleLine);
export function parseBibliographyUrl(value: string): URL | undefined {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@') || value.includes('\\') || !URL.canParse(value)) return undefined;
  const parsed = new URL(value);
  return parsed.hostname && !parsed.username && !parsed.password ? parsed : undefined;
}
const url = identifier.refine(value => Boolean(parseBibliographyUrl(value)));
const groupPath = z.array(z.string().trim().min(1).max(80).refine(singleLine)).min(1).max(BIBLIOGRAPHY_LIMITS.groupDepth);
const entry = z.object({
  title: titleSchema.refine(singleLine),
  url: url.optional(),
  doi: identifier.optional(),
  arxiv: identifier.optional(),
  year: z.number().int().min(1).max(9999).optional(),
  groups: z.array(groupPath).max(BIBLIOGRAPHY_LIMITS.membershipsPerEntry).optional(),
  metadataSourceUrl: url.optional(),
}).strict().refine(value => Boolean(value.url || value.doi || value.arxiv));

export const bibliographyManifestSchema = z.object({
  schemaVersion: z.literal(1),
  collection: z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: titleSchema.refine(singleLine),
  entries: z.array(entry).min(1).max(BIBLIOGRAPHY_LIMITS.entries),
}).strict();

export const bibliographyToolSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), sourceVersionId: idSchema, libraryId: idSchema.optional() }).strict(),
  z.object({
    action: z.literal('publish'), sourceVersionId: idSchema, libraryId: idSchema,
    expectedChangeSequence: revisionSchema, manifestHash: hashSchema, operationId: operationIdSchema,
  }).strict(),
]);
export type BibliographyInput = z.infer<typeof bibliographyToolSchema>;

export interface BibliographyReceipt {
  status: 'preview' | 'published';
  sourceVersionId: string;
  libraryId: string;
  manifestHash: string;
  expectedChangeSequence: number;
  collection: string;
  title: string;
  entries: number;
  papers: number;
  duplicateEntries: number;
  newPapers: number;
  existingPapers: number;
  groups: number;
  newGroups: number;
  metadataReported: number;
  memberships: number;
  newMemberships: number;
  newAliases: number;
  target?: { kind: 'page'; id: string; revision: number };
}
