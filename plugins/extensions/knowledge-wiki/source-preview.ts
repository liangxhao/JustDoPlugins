import { z } from 'zod';
import { hashSchema, idSchema, LIMITS, type SourceVersion } from './contracts';

export const RESOURCE_PREVIEW = 'ui/preview-resource';
export const OPEN_MANAGED_FILE = 'ui/open-managed-file';
export const PREPARE_MANAGED_FILE = 'source_prepare_managed_file';
export const managedFileSchema = z.object({
  sourceVersionId: idSchema,
  path: z.string().max(512).regex(/^files\/[a-f0-9-]{36}\/[^/\\:*?"<>|\u0000-\u001f]+$/i),
}).strict();
export const PREVIEW_PART_BYTES = 8 * 1024 * 1024;
const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

export function previewMimeType(storedMimeType: string) {
  const mime = storedMimeType.split(';', 1)[0].trim();
  return MIME_TYPE.test(mime) ? mime : 'application/octet-stream';
}

export function safeOriginalFilename(name: string) {
  const basename = name.split(/[/\\]/).pop() ?? '';
  const safe = basename.replace(/[<>:"|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '_')
    .trim().replace(/[. ]+$/, '');
  if (
    !safe || safe.length > 200 ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:[ .]|$)/i.test(safe)
  ) return `document${/\.[a-z0-9]{1,16}$/i.exec(safe)?.[0] ?? ''}`;
  return safe;
}

export function originalPreview(source: Pick<SourceVersion, 'id' | 'name' | 'mimeType' | 'sha256' | 'resourceUri' | 'byteLength'>) {
  if (
    source.resourceUri !== `knowledge://sources/${source.id}` ||
    !hashSchema.safeParse(source.sha256).success ||
    source.byteLength < 1 ||
    source.byteLength > LIMITS.sourceBytes
  ) return undefined;
  const resources = Array.from({ length: Math.ceil(source.byteLength / PREVIEW_PART_BYTES) }, (_, part) => ({
    uri: `${source.resourceUri}?part=${part}`,
    byteLength: Math.min(PREVIEW_PART_BYTES, source.byteLength - part * PREVIEW_PART_BYTES),
  }));
  return { name: safeOriginalFilename(source.name), mimeType: previewMimeType(source.mimeType), sha256: source.sha256, resources };
}
