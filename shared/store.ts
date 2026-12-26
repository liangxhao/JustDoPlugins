import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  type AppDocument,
  type DocumentParser,
  idSchema,
  type Kind,
  revisionSchema,
  titleSchema,
  validateData,
} from './contracts';
import { HISTORY_SNAPSHOT_VERSION, historySnapshotKind } from './history-document-contract';

export const DOCUMENT_SAVE_CONFLICT = 'CONFLICT: Document changed. Read the latest revision before saving.';

export class DocumentStore {
  private readonly db: DatabaseSync;
  private closed = false;
  constructor(
    path: string,
    private readonly kind: Kind,
    private readonly validateDocument?: (
      data: Record<string, unknown>,
      signal?: AbortSignal,
    ) => Promise<void>,
    private readonly parseDocument?: DocumentParser,
  ) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL,
        revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS documents_listing_order
        ON documents (kind, updated_at DESC, id DESC)`);
    if (historySnapshotKind.safeParse(kind).success) this.db.exec(`CREATE TABLE IF NOT EXISTS document_history_snapshots (
      id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
      revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (id, revision)
    ) WITHOUT ROWID`);
  }
  private assertOpen() {
    if (this.closed) throw new Error('Document store is closed.');
  }
  async create(title: string, data: unknown, signal?: AbortSignal, captureHistory = false): Promise<AppDocument> {
    this.assertOpen();
    signal?.throwIfAborted();
    const document: AppDocument = {
      id: randomUUID(),
      kind: this.kind,
      title: titleSchema.parse(title),
      revision: 1,
      updatedAt: new Date().toISOString(),
      data: validateData(this.kind, data, this.parseDocument),
    };
    await this.validateDocument?.(document.data, signal);
    this.assertOpen();
    signal?.throwIfAborted();
    const insert = () => {
      this.db.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?)').run(
        document.id, document.kind, document.title, document.revision, document.updatedAt, JSON.stringify(document.data),
      );
    };
    if (captureHistory) return this.captureHistory(document.id, insert);
    insert();
    return document;
  }

  openHistory(id: string) {
    return this.captureHistory(id);
  }

  private captureHistory(id: string, insert?: () => void) {
    this.assertOpen();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      insert?.();
      const document = this.get(id);
      this.db.prepare(`INSERT INTO document_history_snapshots (id, kind, title, revision, updated_at, data)
        SELECT id, kind, title, revision, updated_at, data FROM documents WHERE id = ? AND kind = ?
        ON CONFLICT (id, revision) DO NOTHING`).run(document.id, document.kind);
      this.db.exec('COMMIT');
      return { ...document, historySnapshot: HISTORY_SNAPSHOT_VERSION };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  get(id: string): AppDocument {
    this.assertOpen();
    const row = this.db
      .prepare('SELECT * FROM documents WHERE id = ? AND kind = ?')
      .get(idSchema.parse(id), this.kind);
    if (!row) throw new Error('Document not found.');
    return this.toDocument(row);
  }
  readForApp(id: string, inlineLimit: number) {
    this.assertOpen();
    // octet_length reads SQLite's record header without loading a large TEXT value.
    const row = this.db.prepare(
      `SELECT id, kind, title, revision, updated_at AS updatedAt, octet_length(data) AS dataBytes,
        CASE WHEN octet_length(data) <= ? THEN data END AS data
        FROM documents WHERE id = ? AND kind = ?`,
    ).get(inlineLimit, idSchema.parse(id), this.kind);
    if (!row) throw new Error('Document not found.');
    const { data, dataBytes, ...reference } = row;
    if (!inlineLimit) return reference;
    return data === null ? { ...reference, dataBytes } : { ...reference, data: JSON.parse(String(data)) };
  }
  readChunk(id: string, revision: number, offset: number, length: number) {
    this.assertOpen();
    // SQLite substr starts at one. BLOB slicing keeps offsets in UTF-8 bytes.
    const row = this.db.prepare(
      'SELECT substr(CAST(data AS BLOB), ?, ?) AS bytes FROM documents WHERE id = ? AND kind = ? AND revision = ?',
    ).get(offset + 1, length, id, this.kind, revision);
    if (!row) throw new Error('CONFLICT: Document changed. Reopen it to read the latest revision.');
    if (!(row.bytes instanceof Uint8Array) || !row.bytes.length)
      throw new Error('Invalid document offset.');
    return { offset, blob: Buffer.from(row.bytes.buffer, row.bytes.byteOffset, row.bytes.byteLength).toString('base64') };
  }
  private toDocument(row: Record<string, unknown>): AppDocument {
    return {
      id: String(row.id),
      kind: this.kind,
      title: String(row.title),
      revision: Number(row.revision),
      updatedAt: String(row.updated_at),
      data: JSON.parse(String(row.data)),
    };
  }
  list(offset = 0, limit = 100) {
    this.assertOpen();
    if (!Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 101)
      throw new Error('Invalid document list window.');
    return this.db
      .prepare(
        `SELECT id, title, revision, updated_at AS updatedAt FROM documents
      WHERE kind = ? ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(this.kind, limit, offset);
  }
  async save(
    id: string,
    expectedRevision: number,
    title: string,
    data: unknown,
    signal?: AbortSignal,
  ): Promise<AppDocument> {
    this.assertOpen();
    signal?.throwIfAborted();
    const parsedId = idSchema.parse(id),
      parsedRevision = revisionSchema.parse(expectedRevision);
    const parsedTitle = titleSchema.parse(title);
    const validated = validateData(this.kind, data, this.parseDocument);
    await this.validateDocument?.(validated, signal);
    this.assertOpen();
    signal?.throwIfAborted();
    const serialized = JSON.stringify(validated);
    const updatedAt = new Date().toISOString();
    const result = this.db
      .prepare(
        `UPDATE documents SET title = ?, data = ?,
      revision = revision + 1, updated_at = ? WHERE id = ? AND kind = ? AND revision = ?`,
      )
      .run(parsedTitle, serialized, updatedAt, parsedId, this.kind, parsedRevision);
    if (!result.changes) throw new Error(DOCUMENT_SAVE_CONFLICT);
    return {
      id: parsedId, kind: this.kind, title: parsedTitle, revision: parsedRevision + 1,
      updatedAt, data: validated,
    };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
