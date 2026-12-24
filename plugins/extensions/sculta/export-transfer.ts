import { randomUUID } from 'node:crypto';

import { DOCUMENT_CHUNK_BYTES } from '../../../shared/contracts';

// Base64 encoding leaves room for the MCP envelope without limiting the artifact size.
const INLINE_EXPORT_BYTES = 2 * DOCUMENT_CHUNK_BYTES;
const EXPORT_IDLE_MS = 120_000;

type PendingExport = {
  bytes: Buffer;
  offset: number;
  expiry: NodeJS.Timeout;
};

export class ModelExportTransfers {
  private readonly pending = new Map<string, PendingExport>();
  private closed = false;

  prepare({ bytes, extension, mimeType }: { bytes: Buffer; extension: string; mimeType: string }) {
    if (this.closed) throw new Error('Sculta is closed.');
    if (bytes.length <= INLINE_EXPORT_BYTES) return { blob: bytes.toString('base64'), extension, mimeType };

    const exportId = randomUUID();
    const expiry = setTimeout(() => this.pending.delete(exportId), EXPORT_IDLE_MS).unref();
    this.pending.set(exportId, { bytes, offset: 0, expiry });
    return { exportId, size: bytes.length, extension, mimeType };
  }

  read(exportId: string, offset: number) {
    const transfer = this.pending.get(exportId);
    if (!transfer || transfer.offset !== offset)
      throw new Error('Model export transfer has expired or the requested chunk is out of order.');

    const end = Math.min(offset + DOCUMENT_CHUNK_BYTES, transfer.bytes.length);
    const blob = transfer.bytes.subarray(offset, end).toString('base64');
    if (end === transfer.bytes.length) {
      clearTimeout(transfer.expiry);
      this.pending.delete(exportId);
    } else {
      transfer.offset = end;
      transfer.expiry.refresh();
    }
    return { offset, blob };
  }

  close() {
    this.closed = true;
    for (const transfer of this.pending.values()) clearTimeout(transfer.expiry);
    this.pending.clear();
  }
}
