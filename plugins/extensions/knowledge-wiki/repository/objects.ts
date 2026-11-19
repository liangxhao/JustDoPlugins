import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, readFileSync, linkSync, unlinkSync, lstatSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { KnowledgeError, LIMITS } from '../contracts';

export const SOURCE_MAX_BYTES = LIMITS.sourceBytes;
export const LIBRARY_MAX_BYTES = LIMITS.libraryBytes;
export const hashBytes = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

/** Objects are private immutable blobs. Caller paths never reach this API. */
export class ObjectStore {
  private readonly objects: string;
  private readonly staging: string;
  constructor(directory: string) {
    this.objects = join(directory, 'objects');
    this.staging = join(directory, 'staging');
    mkdirSync(this.objects, { recursive: true });
    mkdirSync(this.staging, { recursive: true });
    for (const path of [this.objects, this.staging]) {
      const stat = lstatSync(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new KnowledgeError('INTEGRITY', 'INVALID_STORAGE: Object directories must be real directories.');
    }
  }
  read(hash: string): Uint8Array {
    const path = this.path(hash);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > SOURCE_MAX_BYTES) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Invalid stored object.');
    const bytes = readFileSync(path);
    if (hashBytes(bytes) !== hash) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Stored object hash mismatch.');
    return bytes;
  }
  bytesUsed(): number {
    let used = 0;
    for (const directory of [this.objects, this.staging]) for (const name of readdirSync(directory)) {
      const stat = lstatSync(join(directory, name));
      if (!stat.isFile() || stat.isSymbolicLink()) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Unexpected entry in object storage.');
      used += stat.size;
    }
    return used;
  }
  publish(bytes: Uint8Array, check?: () => void): { hash: string; size: number } {
    if (!bytes.length || bytes.length > SOURCE_MAX_BYTES) throw new KnowledgeError('LIMIT_EXCEEDED', 'LIMIT: Original must contain 1 byte to 32 MiB.');
    check?.();
    const hash = hashBytes(bytes), path = this.path(hash);
    if (existsSync(path)) {
      if (this.read(hash).length !== bytes.length) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Stored object length mismatch.');
      return { hash, size: bytes.length };
    }
    const used = this.bytesUsed();
    if (used + bytes.length > LIBRARY_MAX_BYTES) throw new KnowledgeError('LIMIT_EXCEEDED', 'LIMIT: Object storage exceeds 1 GiB.');
    const staged = join(this.staging, randomUUID());
    const fd = openSync(staged, 'wx', 0o600);
    try {
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      if (hashBytes(readFileSync(staged)) !== hash) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Staged object changed.');
      check?.();
      try { linkSync(staged, path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const existing = this.read(hash);
        if (existing.length !== bytes.length) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Stored object length mismatch.');
      }
      return { hash, size: bytes.length };
    } finally { unlinkSync(staged); }
  }
  private path(hash: string): string {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new KnowledgeError('INVALID_INPUT', 'INVALID_OBJECT: Invalid object hash.');
    return join(this.objects, hash);
  }
}
