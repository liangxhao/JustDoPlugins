import { randomUUID } from 'node:crypto';

import { DOCUMENT_CHUNK_BYTES, MAX_DOCUMENT_BYTES } from './contracts';

type Upload = {
  parts: string[];
  decoder: TextDecoder;
  offset: number;
  size: number;
  expiry: NodeJS.Timeout;
};

export class DocumentUploads {
  private readonly uploads = new Map<string, Upload>();
  private reserved = 0;

  private remove(id: string, upload: Upload) {
    clearTimeout(upload.expiry);
    this.uploads.delete(id);
    this.reserved -= upload.size;
  }

  stage(id: string | undefined, size: number, offset: number, blob: string) {
    let upload = id ? this.uploads.get(id) : undefined;
    if (id && (!upload || upload.size !== size || upload.offset !== offset || offset >= size))
      throw new Error('Document transfer expired or chunk arrived out of order.');
    if (!id) {
      if (offset !== 0) throw new Error('Invalid initial document offset.');
      if (this.uploads.size >= 32 || this.reserved + size > 2 * MAX_DOCUMENT_BYTES)
        throw new Error('Document transfers are busy. Try again shortly.');
    }
    const part = Buffer.from(blob, 'base64');
    if (!part.length || part.length !== Math.min(DOCUMENT_CHUNK_BYTES, size - offset) ||
        part.toString('base64') !== blob) {
      if (id && upload) this.remove(id, upload);
      throw new Error('Invalid document chunk.');
    }
    const key = id ?? randomUUID();
    if (!upload) {
      const expiry = setTimeout(() => {
        const pending = this.uploads.get(key);
        if (pending) this.remove(key, pending);
      }, 120_000).unref();
      upload = { parts: [], decoder: new TextDecoder('utf-8', { fatal: true }), offset: 0, size, expiry };
      this.uploads.set(key, upload);
      this.reserved += size;
    }
    // A multibyte character may straddle two chunks. Flush on the last one.
    try {
      upload.parts.push(upload.decoder.decode(part, { stream: offset + part.length < size }));
    } catch (error) {
      this.remove(key, upload);
      throw error;
    }
    upload.offset += part.length;
    upload.expiry.refresh();
    return { uploadId: key, offset: upload.offset };
  }

  consume(data: unknown): unknown {
    if (typeof data !== 'string') return data;
    const upload = this.uploads.get(data);
    if (!upload || upload.offset !== upload.size)
      throw new Error('Document transfer expired or incomplete.');
    this.remove(data, upload);
    const text = upload.parts.join('');
    upload.parts.length = 0;
    return JSON.parse(text);
  }

  close() {
    for (const [id, upload] of this.uploads) this.remove(id, upload);
  }
}
