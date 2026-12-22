import { randomUUID } from 'node:crypto';

import { MAX_FILE_BYTES, WORKSPACE_FILE_WRITE_CHUNK_BYTES } from '../../../shared/file-contracts';

const TRANSFER_TTL_MS = 120_000;

type Selection = { assertCurrent: () => void; unsubscribe: () => void };
type Connection = { id: string; signal?: AbortSignal };

export function isFileRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function readWriteChunk(params: Record<string, unknown>) {
  const { uploadId, ifMatch, size, offset, blob } = params;
  if (!isFileRevision(ifMatch) ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_FILE_BYTES ||
      typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset >= size ||
      (uploadId !== undefined && (typeof uploadId !== 'string' || !/^[a-f0-9-]{36}$/.test(uploadId))) ||
      (uploadId === undefined && offset !== 0) ||
      typeof blob !== 'string' || blob.length > WORKSPACE_FILE_WRITE_CHUNK_BYTES / 3 * 4)
    throw new Error('Invalid spreadsheet transfer chunk.');
  const part = Buffer.from(blob, 'base64');
  if (part.length !== Math.min(WORKSPACE_FILE_WRITE_CHUNK_BYTES, size - offset) ||
      part.toString('base64') !== blob)
    throw new Error('Invalid spreadsheet transfer chunk.');
  return { uploadId, ifMatch, size, offset, part };
}

type Upload = {
  id: string;
  clientId: string;
  ifMatch: string;
  bytes: Buffer;
  offset: number;
  selection: Selection;
  expiry: NodeJS.Timeout;
  expiresAt: number;
  detachConnection: () => void;
  writing: boolean;
};

/** One binary transfer per exact file view, including while its final save is pending. */
export class WorkspaceWriteUploads {
  private readonly uploads = new Map<string, Upload>();
  private reserved = 0;

  private release(viewId: string, upload: Upload) {
    if (this.uploads.get(viewId) !== upload) return;
    this.uploads.delete(viewId);
    this.reserved -= upload.bytes.length;
    clearTimeout(upload.expiry);
    upload.detachConnection();
    upload.selection.unsubscribe();
  }

  retire(viewId: string) {
    const upload = this.uploads.get(viewId);
    if (upload && !upload.writing) this.release(viewId, upload);
  }

  close() {
    for (const viewId of this.uploads.keys()) this.retire(viewId);
  }

  stage(viewId: string, chunk: ReturnType<typeof readWriteChunk>, connection: Connection, selection?: Selection) {
    connection.signal?.throwIfAborted();
    let upload = this.uploads.get(viewId);
    if (chunk.uploadId === undefined) {
      if (!selection || upload?.writing) throw new Error('A spreadsheet save is already pending.');
      selection.assertCurrent();
      if (this.reserved - (upload?.bytes.length ?? 0) + chunk.size > 2 * MAX_FILE_BYTES)
        throw new Error('Spreadsheet transfers are busy. Try again shortly.');
      if (upload) this.release(viewId, upload);
      const expired = () => { if (upload && !upload.writing) this.release(viewId, upload); };
      upload = {
        id: randomUUID(),
        clientId: connection.id,
        ifMatch: chunk.ifMatch,
        bytes: Buffer.alloc(chunk.size),
        offset: 0,
        selection,
        expiry: setTimeout(expired, TRANSFER_TTL_MS).unref(),
        expiresAt: Date.now() + TRANSFER_TTL_MS,
        detachConnection: () => connection.signal?.removeEventListener('abort', expired),
        writing: false,
      };
      this.uploads.set(viewId, upload);
      this.reserved += chunk.size;
      connection.signal?.addEventListener('abort', expired, { once: true });
    } else {
      if (!upload || upload.writing || upload.expiresAt <= Date.now() || upload.id !== chunk.uploadId ||
          upload.clientId !== connection.id || upload.ifMatch !== chunk.ifMatch ||
          upload.bytes.length !== chunk.size || upload.offset !== chunk.offset)
        throw new Error('Spreadsheet transfer expired or chunk arrived out of order.');
      upload.selection.assertCurrent();
    }
    chunk.part.copy(upload.bytes, chunk.offset);
    upload.offset += chunk.part.length;
    upload.expiresAt = Date.now() + TRANSFER_TTL_MS;
    upload.expiry.refresh();
    return { uploadId: upload.id, offset: upload.offset };
  }

  take(viewId: string, uploadId: unknown, clientId: string | undefined, ifMatch: unknown) {
    const upload = this.uploads.get(viewId);
    if (!upload || upload.writing || upload.expiresAt <= Date.now() || upload.id !== uploadId || upload.clientId !== clientId ||
        upload.ifMatch !== ifMatch || upload.offset !== upload.bytes.length) return;
    upload.writing = true;
    clearTimeout(upload.expiry);
    return {
      bytes: upload.bytes,
      ifMatch: upload.ifMatch,
      selection: upload.selection,
      release: () => this.release(viewId, upload),
    };
  }
}
