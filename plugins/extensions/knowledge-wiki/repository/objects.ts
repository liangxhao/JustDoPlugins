import { createHash, randomUUID } from 'node:crypto';
import { constants, mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, readFileSync, readSync, linkSync, unlinkSync, lstatSync, fstatSync, readdirSync, existsSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { KnowledgeError, LIMITS, idSchema } from '../contracts';
import { safeOriginalFilename } from '../source-preview';

export const SOURCE_MAX_BYTES = LIMITS.sourceBytes;
export const LIBRARY_MAX_BYTES = LIMITS.libraryBytes;
export const hashBytes = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const FILES = 'files';
const isRegularOriginal = (stat: BigIntStats | undefined): stat is BigIntStats =>
  Boolean(stat?.isFile() && stat.nlink === 1n);
const sameFile = (before: BigIntStats, after: BigIntStats | undefined) =>
  isRegularOriginal(after) && before.dev === after.dev && before.ino === after.ino &&
    before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;

/** Immutable archive objects and managed original files. Caller paths never reach this API. */
export class ObjectStore {
  private readonly objects: string;
  private readonly staging: string;
  private readonly files: string;
  constructor(directory: string) {
    this.objects = join(directory, 'objects');
    this.staging = join(directory, 'staging');
    this.files = join(directory, FILES);
    for (const path of [this.objects, this.staging, this.files]) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      this.assertDirectory(path);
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
    this.assertDirectory(this.files);
    for (const sourceId of readdirSync(this.files)) {
      if (!idSchema.safeParse(sourceId).success) continue;
      const directory = join(this.files, sourceId);
      const stat = lstatSync(directory, { throwIfNoEntry: false });
      if (!stat?.isDirectory()) continue;
      for (const name of readdirSync(directory)) {
        const entry = lstatSync(join(directory, name), { throwIfNoEntry: false });
        if (entry?.isFile() && entry.nlink === 1) used += entry.size;
      }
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
    this.publishFile(bytes, hash, path, check, true);
    return { hash, size: bytes.length };
  }
  publishEditable(sourceId: string, name: string, bytes: Uint8Array, check?: () => void): () => void {
    if (!bytes.length || bytes.length > SOURCE_MAX_BYTES) throw new KnowledgeError('LIMIT_EXCEEDED', 'LIMIT: Original must contain 1 byte to 32 MiB.');
    check?.();
    if (this.bytesUsed() + bytes.length > LIBRARY_MAX_BYTES) throw new KnowledgeError('LIMIT_EXCEEDED', 'LIMIT: Object storage exceeds 1 GiB.');
    const path = this.editablePath(sourceId, name, true);
    const hash = hashBytes(bytes);
    const published = this.publishFile(bytes, hash, path, () => {
      check?.();
      this.editablePath(sourceId, name);
    }, false);
    return () => {
      const before = lstatSync(this.editablePath(sourceId, name), { bigint: true, throwIfNoEntry: false });
      if (!isRegularOriginal(before) || before.dev !== published.dev || before.ino !== published.ino ||
          hashBytes(this.readEditable(sourceId, name)) !== hash) return;
      const after = lstatSync(this.editablePath(sourceId, name), { bigint: true, throwIfNoEntry: false });
      if (sameFile(before, after))
        unlinkSync(path);
    };
  }
  prepareEditable(sourceId: string, name: string): string {
    const path = this.editablePath(sourceId, name);
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!stat) throw new KnowledgeError('NOT_FOUND', 'The editable original file is missing.');
    if (!isRegularOriginal(stat)) throw new KnowledgeError('INTEGRITY', 'The editable original must be a regular file without links.');
    return [FILES, sourceId, name].join('/');
  }
  readEditable(sourceId: string, name: string): Uint8Array {
    const path = this.editablePath(sourceId, name);
    const expected = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!expected) throw new KnowledgeError('NOT_FOUND', 'The editable original file is missing.');
    if (!isRegularOriginal(expected)) throw new KnowledgeError('INTEGRITY', 'The editable original must be a regular file without links.');
    if (expected.size > BigInt(SOURCE_MAX_BYTES)) throw new KnowledgeError('LIMIT_EXCEEDED', 'The editable original exceeds 32 MiB.');
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (!sameFile(expected, fstatSync(fd, { bigint: true })))
        throw new KnowledgeError('SOURCE_EDITED', 'The editable original changed while opening.');
      const bytes = Buffer.alloc(Number(expected.size));
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!count) break;
        offset += count;
      }
      this.editablePath(sourceId, name);
      if (
        offset !== bytes.length ||
        !sameFile(expected, fstatSync(fd, { bigint: true })) ||
        !sameFile(expected, lstatSync(path, { bigint: true, throwIfNoEntry: false }))
      ) throw new KnowledgeError('SOURCE_EDITED', 'The editable original changed while reading.');
      return bytes;
    } finally { closeSync(fd); }
  }
  private assertDirectory(path: string): void {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new KnowledgeError('INTEGRITY', 'INVALID_STORAGE: Original directories must be real directories.');
  }
  private editablePath(sourceId: string, name: string, createDirectory = false): string {
    if (!idSchema.safeParse(sourceId).success || !name || safeOriginalFilename(name) !== name)
      throw new KnowledgeError('INVALID_INPUT', 'Invalid editable original location.');
    this.assertDirectory(this.files);
    const directory = join(this.files, sourceId);
    if (createDirectory) {
      try { mkdirSync(directory, { mode: 0o700 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) throw new KnowledgeError('NOT_FOUND', 'The editable original directory is missing.');
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new KnowledgeError('INTEGRITY', 'INVALID_STORAGE: Original directories must be real directories.');
    return join(directory, name);
  }
  private publishFile(bytes: Uint8Array, hash: string, path: string, check: (() => void) | undefined, archived: boolean): BigIntStats {
    const staged = join(this.staging, randomUUID());
    const fd = openSync(staged, 'wx', 0o600);
    try {
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      if (hashBytes(readFileSync(staged)) !== hash) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Staged object changed.');
      const published = lstatSync(staged, { bigint: true });
      check?.();
      try { linkSync(staged, path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (!archived) throw new KnowledgeError('CONFLICT', 'The editable original file already exists.');
        const existing = this.read(hash);
        if (existing.length !== bytes.length) throw new KnowledgeError('INTEGRITY', 'INTEGRITY: Stored object length mismatch.');
      }
      return published;
    } finally { unlinkSync(staged); }
  }
  private path(hash: string): string {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new KnowledgeError('INVALID_INPUT', 'INVALID_OBJECT: Invalid object hash.');
    return join(this.objects, hash);
  }
}
