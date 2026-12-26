// Only still rasters are allowed. Read the encoded file's own dimensions
// before the browser allocates a bitmap. Never trust a data URL's MIME label alone.
function invalid(): never {
  throw new Error('Use a static, embedded Base64 PNG, JPEG or WebP image up to 8 MiB and 4096 px per side.');
}

function dimensions(width: number, height: number) {
  if (!width || !height || width > 4096 || height > 4096) invalid();
  return width * height;
}

function png(view: DataView) {
  if (view.byteLength < 45 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) invalid();
  const pixels = dimensions(view.getUint32(16), view.getUint32(20));
  let data = false;
  for (let i = 33; i + 12 <= view.byteLength; ) {
    const length = view.getUint32(i);
    const type = view.getUint32(i + 4);
    if (type === 0x6163544c || type === 0x49484452) invalid(); // acTL (APNG), repeated IHDR
    if (type === 0x49444154) data = true; // IDAT
    i += length + 12;
    if (type === 0x49454e44 && i === view.byteLength && !length && data) return pixels;
  }
  return invalid();
}

function jpeg(view: DataView) {
  if (view.byteLength < 12 || view.getUint16(0) !== 0xffd8 || view.getUint16(view.byteLength - 2) !== 0xffd9)
    invalid();
  let pixels = 0;
  for (let i = 2; i + 4 <= view.byteLength; ) {
    if (view.getUint8(i++) !== 0xff) invalid();
    while (i < view.byteLength && view.getUint8(i) === 0xff) i++;
    if (i + 3 > view.byteLength) invalid();
    const marker = view.getUint8(i++);
    const length = view.getUint16(i);
    if (length < 2 || i + length > view.byteLength) invalid();
    if (marker === 0xda && pixels) return pixels; // Start of scan
    if (marker >= 0xc0 && marker <= 0xc3) {
      if (pixels || length < 8) invalid();
      pixels = dimensions(view.getUint16(i + 5), view.getUint16(i + 3));
    }
    i += length;
  }
  return invalid();
}

function webp(view: DataView) {
  if (view.byteLength < 25 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57454250 ||
      view.getUint32(4, true) + 8 !== view.byteLength) invalid();
  let width = 0, height = 0, pixels = 0;
  let i = 12;
  while (i + 8 <= view.byteLength) {
    const type = view.getUint32(i);
    const size = view.getUint32(i + 4, true);
    const start = i + 8;
    i = start + size + size % 2;
    if (i > view.byteLength || type === 0x414e494d || type === 0x414e4d46) invalid(); // ANIM, ANMF
    if (type === 0x56503858) { // VP8X
      if (start !== 20 || size !== 10 || view.getUint8(start) & 2) invalid();
      width = (view.getUint32(start + 3, true) >>> 8) + 1;
      height = (view.getUint32(start + 6, true) >>> 8) + 1;
      dimensions(width, height);
    } else if (type === 0x56503820 || type === 0x5650384c) {
      if (pixels || size < 5) invalid();
      const lossless = type === 0x5650384c;
      if (lossless ? view.getUint8(start) !== 0x2f :
          size < 10 || view.getUint32(start + 2) % 0x1000000 !== 0x9d012a) invalid();
      const packed = view.getUint32(start + 1, true);
      const w = lossless ? (packed & 0x3fff) + 1 : view.getUint16(start + 6, true) & 0x3fff;
      const h = lossless ? ((packed >>> 14) & 0x3fff) + 1 : view.getUint16(start + 8, true) & 0x3fff;
      if (width && (w !== width || h !== height)) invalid();
      pixels = dimensions(w, h);
    }
  }
  if (!pixels || i !== view.byteLength) invalid();
  return pixels;
}

// Inspect tiles in-place before MapLibre decodes them. Servers sometimes send
// a generic MIME type, so derive the format from the raster itself.
export function tileImageType(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = bytes[0] === 0x89 ? 'png' : bytes[0] === 0xff ? 'jpeg' : 'webp';
  const pixels = type === 'png' ? png(view) : type === 'jpeg' ? jpeg(view) : webp(view);
  if (pixels > 1024 * 1024) throw new Error('Tile exceeds 1,048,576 pixels.');
  return 'image/' + type;
}

export function embeddedImagePixels(source: string) {
  const prefix = /^data:image\/(png|jpeg|webp);base64,/.exec(source);
  if (!prefix) invalid();
  const data = source.slice(prefix[0].length);
  const limit = 8 * 1024 * 1024;
  if (data.length > Math.ceil(limit / 3) * 4 || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) invalid();
  const binary = atob(data);
  if (binary.length > limit) invalid();
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  return prefix[1] === 'png' ? png(view) : prefix[1] === 'jpeg' ? jpeg(view) : webp(view);
}
