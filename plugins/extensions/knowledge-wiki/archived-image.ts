export const ARCHIVED_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const ARCHIVED_IMAGE_MAX_PIXELS = 16_000_000;
const MAX_EDGE = 16_384;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type Dimensions = { width: number; height: number };
export type ArchivedImage = Dimensions & { mimeType: 'image/png' | 'image/jpeg' };

export function archivedImageMimeType(value: string): ArchivedImage['mimeType'] | undefined {
  const type = value.split(';', 1)[0].trim().toLowerCase();
  if (type === 'image/png' || type === 'image/jpeg') return type;
}

export function archivedImageUri(sourceVersionId: string): string | undefined {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(sourceVersionId)) return;
  return `knowledge://sources/${sourceVersionId}?inline=image`;
}

function pngDimensions(bytes: Uint8Array, view: DataView): Dimensions | undefined {
  if (bytes.length < 45 || !PNG_SIGNATURE.every((byte, index) => byte === bytes[index])) return;
  let dimensions: Dimensions | undefined;
  let hasData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    const next = offset + 12 + length;
    if (next > bytes.length) return;
    if (offset === 8) {
      if (type !== 0x49484452 || length !== 13) return; // IHDR
      dimensions = { width: view.getUint32(offset + 8), height: view.getUint32(offset + 12) };
    } else {
      // Reject another header and all animation chunks before handing bytes to the decoder.
      if ([0x49484452, 0x6163544c, 0x6663544c, 0x66644154].includes(type)) return; // IHDR, acTL, fcTL, fdAT
      if (type === 0x49444154 && length > 0) hasData = true; // IDAT
      if (type === 0x49454e44) return hasData && length === 0 && next === bytes.length ? dimensions : undefined; // IEND
    }
    offset = next;
  }
}

function jpegDimensions(bytes: Uint8Array, view: DataView): Dimensions | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let dimensions: Dimensions | undefined;
  let scan = false;
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset++] !== 0xff) return;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) return scan && offset === bytes.length ? dimensions : undefined; // EOI
    if (!marker || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || offset + 2 > bytes.length) return;
    const length = view.getUint16(offset);
    const next = offset + length;
    if (length < 2 || next > bytes.length) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      // Baseline, extended sequential and progressive still JPEG encodings.
      if (dimensions || ![0xc0, 0xc1, 0xc2].includes(marker) || length < 11 || bytes[offset + 2] !== 8) return;
      const components = bytes[offset + 7];
      if (![1, 3, 4].includes(components) || length !== 8 + 3 * components) return;
      dimensions = { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }
    offset = next;
    if (marker !== 0xda) continue;
    if (!dimensions || length < 8) return;
    scan = true;
    // Entropy data escapes literal FF as FF00. Restart markers stay within the scan.
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const prefix = offset;
      while (bytes[offset] === 0xff) offset++;
      const following = bytes[offset];
      if (following === 0 || (following >= 0xd0 && following <= 0xd7)) { offset++; continue; }
      offset = prefix;
      break;
    }
  }
}

/** Checks static image framing and decoder bounds. Pixel decoding stays in the browser. */
export function inspectArchivedImage(mimeType: string, bytes: Uint8Array): ArchivedImage | undefined {
  if (!bytes.length || bytes.length > ARCHIVED_IMAGE_MAX_BYTES) return;
  const type = archivedImageMimeType(mimeType);
  if (!type) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dimensions = type === 'image/png' ? pngDimensions(bytes, view) : jpegDimensions(bytes, view);
  if (!dimensions) return;
  const { width, height } = dimensions;
  if (!width || !height || width > MAX_EDGE || height > MAX_EDGE || width * height > ARCHIVED_IMAGE_MAX_PIXELS) return;
  return { mimeType: type, width, height };
}
