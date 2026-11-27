import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  LIMITS, KnowledgeError, idSchema, sourceImportSchema, sourceExtractSchema, extractionInputSchema,
  readSchema, searchSchema, stageSchema, applySchema, graphSchema, changesSchema,
  evidenceSchema, exportSchema, organizationQueueSchema, organizationBatchSchema,
  knowledgeLinksSchema, knowledgeHealthSchema, knowledgePolicySchema, knowledgeRenameSchema,
  knowledgeListSchema, knowledgeHistorySchema, knowledgeEditSchema, pageMutationSchema,
  knowledgeGroupsSchema, knowledgeCatalogUpdateSchema, knowledgeDeleteSchema,
  type KnowledgeDeleteInput, type DeletionSummary,
  type KnowledgeGroupsInput, type KnowledgeGroups, type KnowledgeCatalogUpdateInput, type CatalogUpdateResult,
  type KnowledgeListInput, type KnowledgeList, type KnowledgeHistoryInput, type KnowledgeHistory, type KnowledgeEditInput,
  type KnowledgeRenameInput, type RenameResult,
  type KnowledgeBodyLink, type KnowledgeBodyLinks,
  type KnowledgeLinksInput, type KnowledgeLinks, type KnowledgeHealthInput, type KnowledgeHealth, type KnowledgeHealthCheck, type KnowledgePolicyInput, type KnowledgePolicy,
  type OrganizationQueueInput, type OrganizationQueue, type OrganizationBatchInput, type OrganizationBatch, type OrganizationBinding, type OrganizationSourceRef,
  type LibraryRef, type Overview, type SourceVersion, type ExtractionSummary, type Anchor, type AnchorPart,
  type AnchorPreview, type SourceDetail, type WikiPage, type PageDetail, type PageSummary, type Candidate, type CandidateSummary,
  type EvidencePack, type CommitResult, type KnowledgeGraph, type GraphNode, type GraphEdge,
  type SourceImportInput, type SourceExtractInput, type ReadInput, type SearchInput,
  type SearchResult, type SearchHit, type StageInput, type ApplyInput, type GraphInput,
  type ChangesInput, type ChangesResult, type EvidenceInput, type ExportInput,
  type ExportResult, type WriteGuard, type ExtractionBlock, type ExtractionInput,
} from './contracts';
import { extractSource } from './extractors';
import { articleLinkTokens } from './markdown-syntax';
import { ObjectStore, hashBytes } from './repository/objects';
import { safeOriginalFilename } from './source-preview';
import { patchResearch, readResearchDraft, researchGraph, researchLocator, researchPassageKey, researchPayload, researchReceipt, researchTitleKey, type ResearchRecord } from './repository/research';
import { findPassages, passageAt } from './repository/passages';
import { bibliographyToolSchema, BIBLIOGRAPHY_LIMITS, type BibliographyInput, type BibliographyReceipt } from './bibliography-contracts';
import { planBibliography } from './repository/bibliography';
import {
  RESEARCH_LIMITS, ResearchError, researchDraftSchema, researchEvidenceSchema, researchPublishSchema, researchStartSchema,
  type ResearchDraftInput, type ResearchDraftResult, type ResearchEvidenceInput, type ResearchEvidenceResult, type ResearchGraph,
  type ResearchList, type ResearchPassage, type ResearchPublishInput, type ResearchReceipt, type ResearchScope, type ResearchStartInput,
} from './research-contracts';
import { searchSnippet, searchTerms } from './search-terms';

type Row = Record<string, any>;
type DeletionPage = Pick<WikiPage, 'id' | 'title' | 'revision' | 'citationIds'>;
type WritePayload = Omit<Candidate['payload'], 'relations'> & { relations: (Omit<GraphEdge, 'id' | 'kind'> & { kind: Exclude<GraphEdge['kind'], 'reference'> })[] };
const json = (value: unknown) => JSON.stringify(value);
const now = () => new Date().toISOString();
const relationId = (from: string, to: string, kind: GraphEdge['kind']) => hashBytes(json([from, to, kind]));
const manifestText = (value: string) => value.replace(/[\\`*_~\[\]()!|<>$]/g, '\\$&');
const manifestLink = (label: string, url: string) => `[${label}](${url.replace(/[()]/g, char => encodeURIComponent(char))})`;
const manifestPageLink = (id: string, label: string) => manifestLink(label.replace(/[\[\]\\]/g, ' '), `knowledge://pages/${id}`);
const PAGE_FROM = 'page_heads h CROSS JOIN pages p ON p.id=h.id AND p.revision=h.revision';
const PAGE_CATEGORY = "coalesce(json_extract(p.data,'$.category'),'other')";
const PAGE_METADATA = `json_set(json_remove(p.data,'$.markdown','$.citationIds'),'$.category',${PAGE_CATEGORY})`;
const PAGE_MARKDOWN = "json_extract(p.data,'$.markdown')";
const PAGE_CITES_SOURCE = `EXISTS (SELECT 1 FROM json_each(p.data,'$.citationIds') c JOIN anchors a ON a.id=c.value
  JOIN active_source_versions v ON v.id=a.source_id WHERE v.id=?)`;
const SOURCE_FROM = "active_source_versions s LEFT JOIN display_names d ON d.kind='source' AND d.entity_id=s.source_id LEFT JOIN source_folders f ON f.source_id=s.source_id";
const SOURCE_NAME = "coalesce(d.name,json_extract(s.data,'$.name'))";
const SOURCE_SEARCH = `${SOURCE_NAME} || char(10) || json_extract(s.data,'$.name') || char(10) || json_extract(s.data,'$.title')`;
const CURRENT_EXTRACTION = 'SELECT e.id FROM extractions e LEFT JOIN bibliography_extractions b ON b.id=e.id WHERE e.source_id=? ORDER BY b.id IS NULL DESC,e.rowid DESC LIMIT 1';
const SOURCE_FOLDER = "coalesce(f.folder,'[]')";
const SOURCE_FORMAT = `CASE
  WHEN lower(json_extract(s.data,'$.mimeType')) LIKE '%pdf%' OR lower(json_extract(s.data,'$.name')) LIKE '%.pdf' THEN 'pdf'
  WHEN lower(json_extract(s.data,'$.mimeType')) LIKE '%presentation%' OR lower(json_extract(s.data,'$.name')) LIKE '%.pptx' THEN 'presentation'
  WHEN lower(json_extract(s.data,'$.mimeType')) LIKE '%spreadsheet%' OR lower(json_extract(s.data,'$.mimeType')) LIKE '%csv%' OR lower(json_extract(s.data,'$.name')) LIKE '%.xlsx' OR lower(json_extract(s.data,'$.name')) LIKE '%.csv' OR lower(json_extract(s.data,'$.name')) LIKE '%.tsv' THEN 'spreadsheet'
  WHEN lower(json_extract(s.data,'$.mimeType')) LIKE '%html%' OR lower(json_extract(s.data,'$.name')) LIKE '%.html' OR lower(json_extract(s.data,'$.name')) LIKE '%.htm' THEN 'html'
  ELSE 'other' END`;
const sourceSearchTitle = (source: Pick<SourceVersion, 'displayName' | 'name' | 'title'>) => [...new Set([source.displayName, source.name, source.title].filter(Boolean))].join('\n');
const safePrefix = (text: string, length: number) => { const value = text.slice(0, length); return /[\uD800-\uDBFF]$/.test(value) ? value.slice(0, -1) : value; };
const extractionPreview = (extraction: ExtractionSummary): ExtractionSummary => {
  const warnings = extraction.warnings.slice(0, 3).map(warning => safePrefix(warning, 120));
  const truncated = warnings.length !== extraction.warnings.length || warnings.some((warning, i) => warning !== extraction.warnings[i]);
  return { ...extraction, warnings, ...(truncated ? { warningsTruncated: true } : {}) };
};
const operationPreview = (result: unknown): unknown => {
  if (!result || typeof result !== 'object') return result;
  const value = result as { source?: SourceVersion; extraction?: ExtractionSummary };
  if (!value.source || !value.extraction) return result;
  const extraction = extractionPreview(value.extraction);
  return { ...value, source: { ...value.source, extraction }, extraction };
};
const preview = (anchor: Anchor): AnchorPreview => {
  const quote = safePrefix(anchor.quote, 240);
  const locator = { ...anchor.locator };
  const locatorTruncated = locator.kind === 'table' && locator.formula !== undefined;
  if (locator.kind === 'table') delete locator.formula;
  return { ...anchor, quote, locator, quoteTruncated: quote !== anchor.quote, locatorTruncated };
};
const summary = ({ markdown: _m, citationIds: _c, ...page }: WikiPage): PageSummary => ({ ...page, category: page.category ?? 'other' });
const fail = (code: ConstructorParameters<typeof KnowledgeError>[0], message: string, revision?: number): never => { throw new KnowledgeError(code, message, revision); };

// Match the ASCII-only case folding of `knowledge_list(exactTitle)`.
const titleLinkKey = (title: string) => title.replace(/[A-Z]/g, char => char.toLowerCase());
function bodyLinkResolver<Page extends Pick<PageSummary, 'id' | 'title'>>(pages: Iterable<Page>) {
  const ids = new Map<string, Page>(), titles = new Map<string, Page | null>();
  for (const page of pages) {
    const title = titleLinkKey(page.title);
    ids.set(page.id, page);
    titles.set(title, titles.has(title) ? null : page);
  }
  return (target: KnowledgeBodyLink['target']) => target.kind === 'id' ? ids.get(target.value) : titles.get(titleLinkKey(target.value));
}

function bodyLinkGroups(markdown: string) {
  const groups = new Map<string, Pick<KnowledgeBodyLink, 'target' | 'label' | 'occurrences'>>();
  for (const link of articleLinkTokens(markdown)) {
    const key = link.target.kind === 'title' ? `title:${titleLinkKey(link.target.value)}` : `id:${link.target.value}`;
    const existing = groups.get(key);
    if (existing) existing.occurrences++;
    else groups.set(key, { target: link.target, label: link.label, occurrences: 1 });
  }
  return groups.values();
}

/** One process-independent SQLite authority, permanently bound to one private library. */
export class KnowledgeRepository {
  private readonly db: DatabaseSync;
  private readonly objects: ObjectStore;
  private brokenLinkChecks?: { revision: number; issues: Map<string, { missing: number; ambiguous: number }> };
  private closed = false;
  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    const stat = lstatSync(dataDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('INTEGRITY', 'Knowledge data directory must be a real directory.');
    this.objects = new ObjectStore(dataDir);
    this.db = new DatabaseSync(join(dataDir, 'knowledge.sqlite'));
    this.db.exec('PRAGMA busy_timeout=3000');
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY,title TEXT NOT NULL,revision INTEGER NOT NULL,sequence INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS source_folders(source_id TEXT PRIMARY KEY REFERENCES sources(id),folder TEXT NOT NULL,revision INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS source_folders_folder ON source_folders(folder);
      CREATE TABLE IF NOT EXISTS display_names(kind TEXT NOT NULL CHECK(kind IN ('source','library')),entity_id TEXT NOT NULL,name TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(kind,entity_id));
      CREATE TABLE IF NOT EXISTS source_versions(id TEXT PRIMARY KEY,source_id TEXT NOT NULL REFERENCES sources(id),revision INTEGER NOT NULL,hash TEXT NOT NULL,data TEXT NOT NULL,UNIQUE(source_id,revision));
      CREATE TABLE IF NOT EXISTS editable_originals(source_id TEXT PRIMARY KEY REFERENCES sources(id),source_version_id TEXT NOT NULL REFERENCES source_versions(id),name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deleted_source_versions(id TEXT PRIMARY KEY REFERENCES source_versions(id));
      CREATE VIEW IF NOT EXISTS active_source_versions AS SELECT s.rowid AS rowid,s.* FROM source_versions s WHERE NOT EXISTS(SELECT 1 FROM deleted_source_versions d WHERE d.id=s.id);
      CREATE TABLE IF NOT EXISTS extractions(id TEXT PRIMARY KEY,source_id TEXT NOT NULL REFERENCES source_versions(id),data TEXT NOT NULL,blocks TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bibliography_extractions(id TEXT PRIMARY KEY REFERENCES extractions(id));
      CREATE TABLE IF NOT EXISTS anchors(id TEXT PRIMARY KEY,extraction_id TEXT NOT NULL REFERENCES extractions(id),source_id TEXT NOT NULL REFERENCES source_versions(id),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pages(id TEXT NOT NULL,revision INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(id,revision));
      CREATE TABLE IF NOT EXISTS page_heads(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,FOREIGN KEY(id,revision) REFERENCES pages(id,revision));
      CREATE TABLE IF NOT EXISTS candidates(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS research(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bibliography_aliases(collection TEXT NOT NULL,alias TEXT NOT NULL,page_id TEXT NOT NULL,PRIMARY KEY(collection,alias));
      CREATE INDEX IF NOT EXISTS bibliography_aliases_page ON bibliography_aliases(collection,page_id);
      CREATE TABLE IF NOT EXISTS relations(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS packs(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS knowledge_policy(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS organization_batches(id TEXT PRIMARY KEY,status TEXT NOT NULL,data TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS organization_active ON organization_batches((1)) WHERE status IN ('open','staged');
      CREATE TABLE IF NOT EXISTS organization_receipts(source_id TEXT NOT NULL,extraction_id TEXT NOT NULL,batch_id TEXT NOT NULL,candidate_id TEXT NOT NULL,commit_revision INTEGER NOT NULL,processed_at TEXT NOT NULL,PRIMARY KEY(source_id,extraction_id));
      CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS changes(sequence INTEGER PRIMARY KEY,kind TEXT NOT NULL,entity_id TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS search_docs USING fts5(kind UNINDEXED,id UNINDEXED,revision UNINDEXED,anchor_id UNINDEXED,title,body,tokenize='trigram');
      CREATE INDEX IF NOT EXISTS source_versions_source ON source_versions(source_id,revision);
      CREATE INDEX IF NOT EXISTS source_versions_hash ON source_versions(hash);
      CREATE INDEX IF NOT EXISTS anchors_extraction ON anchors(extraction_id);
      CREATE INDEX IF NOT EXISTS anchors_source ON anchors(source_id);
    `);
    this.db.prepare('INSERT OR IGNORE INTO knowledge_policy VALUES(1,?)').run(json({ revision: 0, purpose: '', rulesText: '', updatedAt: now() }));
    this.db.prepare('INSERT INTO library SELECT ?, ?, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM library)').run(randomUUID(), 'Personal knowledge');
  }
  private assertOpen() { if (this.closed) fail('CLOSED', 'Knowledge library is closed.'); }
  private one(sql: string, ...params: any[]): Row | undefined { this.assertOpen(); return this.db.prepare(sql).get(...params) as Row | undefined; }
  private all(sql: string, ...params: any[]): Row[] { this.assertOpen(); return this.db.prepare(sql).all(...params) as Row[]; }
  private readSnapshot<T>(action: () => T): T {
    this.assertOpen();
    if (this.db.isTransaction) return action();
    this.db.exec('BEGIN');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private stored<T>(table: string, id: string): T {
    const allowed = ['source_versions', 'active_source_versions', 'extractions', 'anchors', 'candidates', 'packs', 'relations', 'organization_batches', 'research'];
    if (!allowed.includes(table)) throw new Error('Invalid internal table.');
    const row = this.one(`SELECT data FROM ${table} WHERE id=?`, id);
    if (!row) fail('NOT_FOUND', 'Knowledge object was not found in this library.');
    return JSON.parse(row!.data) as T;
  }
  private bump(kind: string, entityId: string, revision = 0) {
    const row = this.one('UPDATE library SET sequence=sequence+1 RETURNING sequence')!;
    this.db.prepare('INSERT INTO changes VALUES(?,?,?,?,?)').run(row.sequence, kind, entityId, revision, now());
  }
  private write<T>(operationId: string, input: unknown, guard: WriteGuard | undefined, action: () => T, precomputedHash?: string): T {
    this.assertOpen(); guard?.();
    const inputHash = precomputedHash ?? hashBytes(json(input));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.one('SELECT input_hash,result FROM operations WHERE id=?', operationId);
      if (previous) {
        if (previous.input_hash !== inputHash) fail('CONFLICT', 'Operation ID already used with different input.');
        this.db.exec('COMMIT');
        return ((input as Row).kind === 'stage' ? this.stored<Candidate>('candidates', JSON.parse(previous.result).candidateId) : operationPreview(JSON.parse(previous.result))) as T;
      }
      guard?.();
      const result = action();
      guard?.();
      const receipt = (input as Row).kind === 'stage' ? { candidateId: (result as Candidate).id, contentHash: (result as Candidate).contentHash, baseRevision: (result as Candidate).baseRevision } : result;
      this.db.prepare('INSERT INTO operations VALUES(?,?,?)').run(operationId, inputHash, json(receipt));
      this.assertStorageQuota();
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private assertStorageQuota(extraBytes = 0): void {
    const logicalBytes = Number(this.one('PRAGMA page_count')!.page_count) * Number(this.one('PRAGMA page_size')!.page_size);
    if (logicalBytes + this.objects.bytesUsed() + extraBytes > LIMITS.libraryBytes)
      fail('LIMIT_EXCEEDED', 'Knowledge library exceeds its 1 GiB storage limit.');
  }
  library(): LibraryRef {
    const row = this.one('SELECT * FROM library')!;
    const label = this.one("SELECT name,revision FROM display_names WHERE kind='library' AND entity_id=?", row.id);
    return { id: row.id, title: label?.name ?? row.title, nameRevision: Number(label?.revision ?? 0), revision: Number(row.revision), changeSequence: Number(row.sequence) };
  }
  private withinResponseBudget(type: string, data: unknown, reserveBytes = 4096): boolean {
    // MCP carries the payload twice, including one JSON-escaped text copy.
    // Reserve space for the optional visual target and transport metadata.
    const payload = { ok: true, library: this.library(), type, data };
    return Buffer.byteLength(json({ content: [{ type: 'text', text: json(payload) }], structuredContent: payload })) <= LIMITS.responseBytes - reserveBytes;
  }
  overview(): Overview {
    return this.readSnapshot(() => this.readOverview());
  }
  private readOverview(): Overview {
    const pages = this.currentPages().map(summary);
    const sources = this.all('SELECT id FROM active_source_versions ORDER BY rowid DESC LIMIT 20').map(row => this.source(row.id));
    const candidates = this.all("SELECT data FROM candidates WHERE json_extract(data,'$.status')='pending' ORDER BY rowid DESC LIMIT 20").map(row => { const c = JSON.parse(row.data) as Candidate; return { id: c.id, contentHash: c.contentHash, baseRevision: c.baseRevision, status: c.status, createdAt: c.createdAt, titles: c.payload.pages.map(p => p.title), ...(c.organization ? { organization: c.organization } : {}), ...(c.payload.resolution ? { resolutionKind: c.payload.resolution.kind } : {}) }; });
    // Sources may contain substantial parser warnings; keep overview a summary,
    // while exact reads retain all diagnostics.
    sources.forEach(s => { if (s.extraction) s.extraction = { ...s.extraction, warnings: s.extraction.warnings.map(w => w.slice(0, 120)).slice(0, 3) }; });
    const queue = this.organizationQueue(organizationQueueSchema.parse({ limit: 1 }));
    const { items: _items, offset: _offset, hasMore: _more, ...organization } = queue;
    const result: Overview = { organization, pages: pages.slice(0, 100), sources, candidates, graph: this.graph({ depth: 1, limit: 40 }), totals: {
      pages: Number(this.one('SELECT count(*) AS n FROM page_heads')!.n), sources: Number(this.one('SELECT count(*) AS n FROM active_source_versions')!.n), candidates: Number(this.one("SELECT count(*) AS n FROM candidates WHERE json_extract(data,'$.status')='pending'")!.n),
    } };
    while (Buffer.byteLength(json(result)) > 96 * 1024 || !this.withinResponseBudget('overview', result)) {
      if (result.pages.length) result.pages.pop();
      else if (result.candidates.length) result.candidates.pop();
      else if (result.sources.length) result.sources.pop();
      else break;
    }
    return result;
  }
  list(value: KnowledgeListInput): KnowledgeList {
    const input = knowledgeListSchema.parse(value);
    return this.readSnapshot(() => {
      const from = input.kind === 'page' ? PAGE_FROM : input.kind === 'source' ? SOURCE_FROM : 'candidates c';
      const name = input.kind === 'page' ? "json_extract(p.data,'$.title')"
        : input.kind === 'source' ? SOURCE_NAME : "coalesce((SELECT group_concat(json_extract(value,'$.title'),' · ') FROM json_each(c.data,'$.payload.pages')),'')";
      const searchable = input.kind === 'source' ? SOURCE_SEARCH
        : input.kind === 'page' ? `${name} || char(10) || json_extract(p.data,'$.tags')` : name;
      const updated = input.kind === 'page' ? "json_extract(p.data,'$.updatedAt')" : input.kind === 'source' ? "json_extract(s.data,'$.capturedAt')" : "json_extract(c.data,'$.createdAt')";
      const alias = input.kind === 'page' ? 'p' : input.kind === 'source' ? 's' : 'c';
      const filters = ['instr(lower(' + searchable + '),lower(?))>0'];
      const params: (string | number)[] = [input.query];
      if (input.sourceType) { filters.push(SOURCE_FORMAT + '=?'); params.push(input.sourceType); }
      if (input.folder !== undefined) { filters.push(SOURCE_FOLDER + '=?'); params.push(json(input.folder)); }
      if (input.category) { filters.push(PAGE_CATEGORY + '=?'); params.push(input.category); }
      if (input.sourceVersionId) { filters.push(PAGE_CITES_SOURCE); params.push(input.sourceVersionId); }
      if (input.exactTitle) { filters.push(`${name}=? COLLATE NOCASE`); params.push(input.exactTitle); }
      const where = filters.join(' AND ');
      const total = Number(this.one(`SELECT count(*) AS n FROM ${from} WHERE ${where}`, ...params)!.n);
      const ordering = input.sort === 'name' ? `lower(${name})` : updated;
      // Order expressions and directions are chosen only from validated fixed fragments.
      const metadata = input.kind === 'page' ? PAGE_METADATA : input.kind === 'candidate' ? "json_remove(c.data,'$.payload')" : 's.data';
      const candidateFields = input.kind === 'candidate' ? ", (SELECT json_group_array(json_extract(value,'$.title')) FROM json_each(c.data,'$.payload.pages')) AS titles,json_extract(c.data,'$.payload.resolution.kind') AS resolutionKind" : '';
      const rows = this.all(`SELECT ${alias}.id,${metadata} AS data${candidateFields} FROM ${from} WHERE ${where} ORDER BY ${ordering} ${input.order},${alias}.id ${input.order} LIMIT ? OFFSET ?`, ...params, input.limit, input.offset);
      const items: KnowledgeList['items'] = [];
      const result = (): KnowledgeList => ({ kind: input.kind, items, total, offset: input.offset, hasMore: input.offset + items.length < total });
      for (const row of rows) {
        if (input.kind === 'page') items.push(JSON.parse(row.data) as PageSummary);
        else if (input.kind === 'source') {
          const source = this.source(row.id);
          if (source.extraction) source.extraction = extractionPreview(source.extraction);
          items.push(source);
        } else {
          const candidate = JSON.parse(row.data) as Candidate;
          const item: CandidateSummary = { id: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision, status: candidate.status, createdAt: candidate.createdAt, titles: JSON.parse(row.titles), ...(candidate.organization ? { organization: candidate.organization } : {}), ...(row.resolutionKind ? { resolutionKind: row.resolutionKind } : {}) };
          items.push(item);
        }
        if (Buffer.byteLength(json(result())) > 96 * 1024 || !this.withinResponseBudget('list', result())) {
          items.pop();
          if (!items.length) fail('LIMIT_EXCEEDED', 'Collection metadata exceeds the bounded response size.');
          break;
        }
      }
      return result();
    });
  }
  groups(value: KnowledgeGroupsInput): KnowledgeGroups {
    const input = knowledgeGroupsSchema.parse(value);
    return this.readSnapshot(() => {
      const from = input.kind === 'page' ? PAGE_FROM : SOURCE_FROM;
      const searchable = input.kind === 'page' ? "json_extract(p.data,'$.title') || char(10) || json_extract(p.data,'$.tags')" : SOURCE_SEARCH;
      const filters = [`instr(lower(${searchable}),lower(?))>0`];
      const params: (string | number)[] = [input.query];
      let key = PAGE_CATEGORY;
      if (input.kind === 'page' && input.sourceVersionId) { filters.push(PAGE_CITES_SOURCE); params.push(input.sourceVersionId); }
      if (input.kind === 'source') {
        if (input.sourceType) { filters.push(SOURCE_FORMAT + '=?'); params.push(input.sourceType); }
        if (input.groupBy === 'folder') {
          const parent = input.folder ?? [];
          key = `json_extract(${SOURCE_FOLDER},'$[${parent.length}]')`;
          filters.push(`json_array_length(${SOURCE_FOLDER})>?`); params.push(parent.length);
          parent.forEach((segment, index) => { filters.push(`json_extract(${SOURCE_FOLDER},'$[${index}]')=?`); params.push(segment); });
        } else {
          key = SOURCE_FORMAT;
          if (input.folder !== undefined) { filters.push(SOURCE_FOLDER + '=?'); params.push(json(input.folder)); }
        }
      }
      const grouped = `SELECT ${key} AS key,count(*) AS n FROM ${from} WHERE ${filters.join(' AND ')} GROUP BY ${key}`;
      const total = Number(this.one(`SELECT count(*) AS n FROM (${grouped})`, ...params)!.n);
      const items: KnowledgeGroups['items'] = [];
      const result = (): KnowledgeGroups => ({ kind: input.kind, groupBy: input.groupBy, items, total, offset: input.offset, hasMore: input.offset + items.length < total });
      for (const row of this.all(`SELECT key,n FROM (${grouped}) ORDER BY lower(key),key LIMIT ? OFFSET ?`, ...params, input.limit, input.offset)) {
        items.push({ key: row.key, count: Number(row.n) });
        if (Buffer.byteLength(json(result())) > 96 * 1024 || !this.withinResponseBudget('groups', result())) {
          items.pop();
          if (!items.length) fail('LIMIT_EXCEEDED', 'Catalog groups exceed the bounded response size.');
          break;
        }
      }
      return result();
    });
  }
  history(value: KnowledgeHistoryInput): KnowledgeHistory {
    const input = knowledgeHistorySchema.parse(value);
    return this.readSnapshot(() => {
      const total = Number(this.one('SELECT count(*) AS n FROM pages WHERE id=?', input.id)!.n);
      if (!total) fail('NOT_FOUND', 'Knowledge page was not found.');
      const items: PageSummary[] = [];
      const result = (): KnowledgeHistory => ({ id: input.id, items, total, offset: input.offset, hasMore: input.offset + items.length < total });
      for (const row of this.all(`SELECT ${PAGE_METADATA} AS data FROM pages p WHERE p.id=? ORDER BY p.revision DESC LIMIT ? OFFSET ?`, input.id, input.limit, input.offset)) {
        items.push(JSON.parse(row.data) as PageSummary);
        if (Buffer.byteLength(json(result())) > 96 * 1024 || !this.withinResponseBudget('history', result())) {
          items.pop();
          if (!items.length) fail('LIMIT_EXCEEDED', 'Page history metadata exceeds the bounded response size.');
          break;
        }
      }
      return result();
    });
  }
  importSource(value: SourceImportInput, guard?: WriteGuard): SourceVersion {
    const input = sourceImportSchema.parse(value);
    const bytes = input.text !== undefined ? Buffer.from(input.text, 'utf8') : Buffer.from(input.base64!, 'base64');
    if (input.base64 !== undefined && bytes.toString('base64') !== input.base64) fail('INVALID_INPUT', 'Invalid or non-canonical Base64 source.');
    return this.importOriginal(input, bytes, { kind: 'import', ...input }, guard);
  }
  importBytes(value: Omit<SourceImportInput, 'text' | 'base64'>, data: Uint8Array, guard?: WriteGuard): SourceVersion {
    if ('text' in value || 'base64' in value) fail('INVALID_INPUT', 'Binary import metadata must not contain encoded content.');
    const { text: _text, base64: _base64, ...input } = sourceImportSchema.parse({ ...value, text: 'metadata-validation' });
    const bytes = Buffer.from(data);
    const operation = { kind: 'import', ...input };
    const hasher = createHash('sha256').update(json(operation).slice(0, -1) + ',"base64":"');
    for (let offset = 0; offset < bytes.length; offset += 24576) hasher.update(bytes.subarray(offset, offset + 24576).toString('base64'));
    hasher.update('"}');
    return this.importOriginal(input, bytes, operation, guard, hasher.digest('hex'));
  }
  private importOriginal(input: Omit<SourceImportInput, 'text' | 'base64'>, bytes: Uint8Array, operation: unknown, guard?: WriteGuard, precomputedHash?: string): SourceVersion {
    const sourceId = input.sourceId ?? randomUUID();
    let discardUncommittedFile: (() => void) | undefined;
    const commit = () => {
      this.assertSourceLibrary(input.libraryId);
      if (!bytes.length || bytes.length > LIMITS.sourceBytes) fail('LIMIT_EXCEEDED', 'Source must contain 1 byte to 32 MiB.');
      if (input.sourceId) {
        const current = this.one('SELECT id FROM active_source_versions WHERE source_id=? ORDER BY revision DESC LIMIT 1', sourceId);
        if (!current) fail('NOT_FOUND', 'Logical source does not exist in the current catalog.');
        if (input.editable || this.source(current!.id).editable)
          fail('CONFLICT', 'Update the existing editable original through its file rather than importing replacement bytes.');
      }
      const hash = hashBytes(bytes);
      const same = !input.sourceId && input.deduplicate
        ? this.one(`SELECT s.id FROM active_source_versions s
          LEFT JOIN source_folders f ON f.source_id=s.source_id
          LEFT JOIN editable_originals e ON e.source_id=s.source_id
          WHERE s.hash=? AND json_extract(s.data,'$.name')=? AND json_extract(s.data,'$.mimeType')=?
          AND ${SOURCE_FOLDER}=? AND coalesce(json_extract(s.data,'$.editable'),0)=?
          AND (e.source_id IS NULL OR e.source_version_id=s.id) ORDER BY s.rowid LIMIT 1`,
          hash, input.name, input.mimeType, json(input.folder ?? []), Number(input.editable === true))
        : this.one('SELECT id FROM active_source_versions WHERE source_id=? AND hash=? ORDER BY revision DESC LIMIT 1', sourceId, hash);
      if (same) {
        const source = this.source(same.id);
        try {
          if (this.sourceBytes(source).length !== bytes.length) fail('INTEGRITY', 'Original length mismatch.');
          return source;
        } catch (error) {
          if (!source.editable) fail('INTEGRITY', 'Existing archived original is missing or corrupted.');
          if (!(error instanceof KnowledgeError && ['SOURCE_EDITED', 'NOT_FOUND'].includes(error.code))) throw error;
        }
      }
      const name = input.editable ? safeOriginalFilename(input.name) : undefined;
      if (name) {
        this.assertStorageQuota(bytes.length);
        discardUncommittedFile = this.objects.publishEditable(sourceId, name, bytes, guard);
        this.verifyEditableBytes(sourceId, name, hash, bytes.length);
      } else this.objects.publish(bytes, guard);
      if (!input.sourceId) {
        this.db.prepare('INSERT INTO sources VALUES(?)').run(sourceId);
        this.db.prepare('INSERT INTO source_folders VALUES(?,?,0)').run(sourceId, json(input.folder ?? []));
      }
      const revision = Number(this.one('SELECT coalesce(max(revision),0)+1 AS n FROM source_versions WHERE source_id=?', sourceId)!.n);
      const id = randomUUID();
      const source: Omit<SourceVersion, 'displayName' | 'nameRevision'> = { id, sourceId, revision, title: input.title, name: input.name, mimeType: input.mimeType, sha256: hash, byteLength: bytes.length, capturedAt: now(), ...(input.url ? { url: input.url } : {}), ...(name ? { editable: true } : {}), resourceUri: `knowledge://sources/${id}` };
      const imported = this.insertSourceVersion(source);
      if (name) this.db.prepare('INSERT INTO editable_originals VALUES(?,?,?)').run(sourceId, id, name);
      return imported;
    };
    try { return this.write(input.operationId, operation, guard, commit, precomputedHash); }
    catch (error) {
      try {
        if (discardUncommittedFile && !this.editableOriginal(sourceId)) discardUncommittedFile();
      } catch { /* Preserve a changed file and the original import failure. */ }
      throw error;
    }
  }
  private insertSourceVersion(source: Omit<SourceVersion, 'displayName' | 'nameRevision'>): SourceVersion {
    const { id, sourceId, revision, sha256 } = source;
    this.db.prepare('INSERT INTO source_versions VALUES(?,?,?,?,?)').run(id, sourceId, revision, sha256, json(source));
    const current = this.source(id);
    this.db.prepare('INSERT INTO search_docs(kind,id,revision,title,body) VALUES(?,?,?,?,?)').run('source', id, revision, sourceSearchTitle(current), '');
    this.bump('source.imported', id, revision);
    return current;
  }
  private editableOriginal(sourceId: string): { name: string; sourceVersionId: string } | undefined {
    const row = this.one('SELECT name,source_version_id FROM editable_originals WHERE source_id=?', sourceId);
    return row ? { name: row.name, sourceVersionId: row.source_version_id } : undefined;
  }
  private isLatestSourceVersion(source: SourceVersion): boolean {
    return this.one('SELECT id FROM source_versions WHERE source_id=? ORDER BY revision DESC LIMIT 1', source.sourceId)?.id === source.id;
  }
  private verifyEditableBytes(sourceId: string, name: string, hash: string, byteLength: number): Uint8Array {
    const bytes = this.objects.readEditable(sourceId, name);
    if (bytes.length !== byteLength || hashBytes(bytes) !== hash)
      fail('SOURCE_EDITED', 'The editable original changed since this version was recorded.');
    return bytes;
  }
  private sourceBytes(source: SourceVersion): Uint8Array {
    if (!source.editable) return this.objects.read(source.sha256);
    const original = this.editableOriginal(source.sourceId);
    if (!original) return fail('INTEGRITY', 'The editable original location is missing.');
    return this.verifyEditableBytes(source.sourceId, original.name, source.sha256, source.byteLength);
  }
  prepareEditableOriginal(sourceVersionId: string, guard?: WriteGuard): string {
    idSchema.parse(sourceVersionId);
    this.assertOpen();
    guard?.();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const source = this.source(sourceVersionId, true);
      if (source.removed || !this.isLatestSourceVersion(source))
        fail('HISTORICAL_SOURCE', 'Only the current version has an editable original.');
      const original = this.editableOriginal(source.sourceId);
      const name = safeOriginalFilename(source.name);
      if (original) {
        if (original.name !== name) fail('HISTORICAL_SOURCE', 'This archived filename differs from the editable original.');
        if (original.sourceVersionId !== source.id) {
          try { this.verifyEditableBytes(source.sourceId, name, source.sha256, source.byteLength); }
          catch (error) {
            if (error instanceof KnowledgeError && ['SOURCE_EDITED', 'NOT_FOUND'].includes(error.code))
              fail('HISTORICAL_SOURCE', 'This archived version differs from the editable original.');
            throw error;
          }
          this.db.prepare('UPDATE editable_originals SET source_version_id=? WHERE source_id=?').run(source.id, source.sourceId);
        }
      } else {
        if (source.editable) fail('INTEGRITY', 'The editable original location is missing.');
        const archived = this.sourceBytes(source);
        try { this.objects.prepareEditable(source.sourceId, name); }
        catch (error) {
          if (!(error instanceof KnowledgeError && error.code === 'NOT_FOUND')) throw error;
          this.assertStorageQuota(archived.length);
          try { this.objects.publishEditable(source.sourceId, name, archived, guard); }
          catch (publishError) {
            if (!(publishError instanceof KnowledgeError && publishError.code === 'CONFLICT')) throw publishError;
          }
        }
        // A previously interrupted materialization is reusable only if it is still byte exact.
        this.verifyEditableBytes(source.sourceId, name, source.sha256, source.byteLength);
        this.db.prepare('INSERT INTO editable_originals VALUES(?,?,?)').run(source.sourceId, source.id, name);
      }
      const path = this.objects.prepareEditable(source.sourceId, name);
      guard?.();
      this.db.exec('COMMIT');
      return path;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private namedSource(source: Omit<SourceVersion, 'displayName' | 'nameRevision'>): SourceVersion {
    const label = this.one("SELECT name,revision FROM display_names WHERE kind='source' AND entity_id=?", source.sourceId);
    const folder = this.one('SELECT folder,revision FROM source_folders WHERE source_id=?', source.sourceId);
    return { ...source, ...(label ? { displayName: label.name } : {}), nameRevision: Number(label?.revision ?? 0), folder: folder ? JSON.parse(folder.folder) : [], folderRevision: Number(folder?.revision ?? 0) };
  }
  source(id: string, historical = false): SourceVersion {
    const source = this.namedSource(this.stored<Omit<SourceVersion, 'displayName' | 'nameRevision'>>(historical ? 'source_versions' : 'active_source_versions', id));
    const extraction = this.one(`SELECT data FROM extractions WHERE id=(${CURRENT_EXTRACTION})`, id);
    const removed = historical && this.one('SELECT 1 FROM deleted_source_versions WHERE id=?', id);
    return { ...source, ...(extraction ? { extraction: JSON.parse(extraction.data) as ExtractionSummary } : {}), ...(removed ? { removed: true } : {}) };
  }
  readOriginal(sourceVersionId: string, historical = false): { source: SourceVersion; bytes: Uint8Array } {
    idSchema.parse(sourceVersionId);
    const source = this.source(sourceVersionId, historical);
    return { source, bytes: this.sourceBytes(source) };
  }

  private assertSourceLibrary(libraryId: string | undefined) {
    if (libraryId !== undefined && this.library().id !== libraryId)
      fail('CONFLICT', 'The requested library is no longer active. Reopen it before writing.');
  }

  private sourceForExtraction(input: SourceExtractInput, preparedExtractionId?: string | null): SourceVersion {
    this.assertSourceLibrary(input.libraryId);
    const source = this.source(input.sourceVersionId);
    const current = source.extraction?.id ?? null;
    if ((input.expectedExtractionId !== undefined && input.expectedExtractionId !== current) ||
        (preparedExtractionId !== undefined && preparedExtractionId !== current))
      fail('CONFLICT', 'The current extraction no longer matches the expected version. Read its metadata before another attempt.');
    return source;
  }

  private refreshableOriginal(source: SourceVersion): { name: string; sourceVersionId: string } {
    const original = this.editableOriginal(source.sourceId);
    if (!original) return fail('NOT_FOUND', 'This source does not have an editable original.');
    if (original.sourceVersionId !== source.id || !this.isLatestSourceVersion(source))
      fail('HISTORICAL_SOURCE', 'Refresh requires the current editable original version.');
    return original;
  }
  prepareExtraction(value: SourceExtractInput): { source: SourceVersion; bytes?: Uint8Array; sourceHash?: string } | undefined {
    const input = sourceExtractSchema.parse(value);
    return this.readSnapshot(() => {
      // A recorded operation, including one with mismatched input, goes directly
      // through the write path's existing exact fingerprint and receipt check.
      if (this.one('SELECT 1 FROM operations WHERE id=?', input.operationId)) return;
      const source = this.sourceForExtraction(input);
      if (input.reuse && source.extraction) return { source };
      if (input.action === 'refresh') {
        const bytes = this.objects.readEditable(source.sourceId, this.refreshableOriginal(source).name);
        if (!bytes.length) fail('INVALID_INPUT', 'The editable original is empty.');
        return { source, bytes, sourceHash: hashBytes(bytes) };
      }
      return { source, bytes: this.sourceBytes(source) };
    });
  }

  private extractionResult(source: SourceVersion, extraction: ExtractionSummary, reused = false) {
    const projected = extractionPreview(extraction);
    return { source: { ...source, extraction: projected }, extraction: projected, ...(reused ? { reused: true as const } : {}) };
  }

  extract(value: SourceExtractInput, guard?: WriteGuard, prepared?: { expectedExtractionId?: string | null; sourceHash: string; extraction?: ExtractionInput }): { source: SourceVersion; extraction: ExtractionSummary; reused?: true } {
    const input = sourceExtractSchema.parse(value);
    if (prepared && input.action === 'attach') fail('INVALID_INPUT', 'Prepared extraction is only accepted for built-in extraction.');
    let verifyOriginal: (() => void) | undefined;
    return this.write(input.operationId, { kind: 'extraction', ...input }, () => {
      verifyOriginal?.();
      guard?.();
    }, () => {
      let source = this.sourceForExtraction(input, prepared?.expectedExtractionId);
      if (input.reuse && source.extraction) return this.extractionResult(source, source.extraction, true);
      const managed = input.action === 'refresh'
        ? this.refreshableOriginal(source)
        : source.editable ? this.editableOriginal(source.sourceId) : undefined;
      const bytes = input.action === 'refresh' && managed
        ? this.objects.readEditable(source.sourceId, managed.name)
        : this.sourceBytes(source);
      if (input.action === 'refresh' && !bytes.length) fail('INVALID_INPUT', 'The editable original is empty.');
      const sourceId = source.sourceId;
      const hash = input.action === 'refresh' ? hashBytes(bytes) : source.sha256;
      if (prepared && prepared.sourceHash !== hash) fail('CONFLICT', 'The original changed during extraction.');
      if (managed && (source.editable || input.action === 'refresh')) {
        verifyOriginal = () => { this.verifyEditableBytes(sourceId, managed.name, hash, bytes.length); };
      }
      const content = extractionInputSchema.parse(input.action === 'attach' ? input.extraction : prepared?.extraction ?? extractSource({ bytes, name: source.name, mimeType: source.mimeType }));
      if (input.action === 'attach' && content.status === 'complete' && !content.blocks.length) fail('INVALID_INPUT', 'Complete external extraction must contain evidence blocks.');
      if (Buffer.byteLength(json(content.blocks)) > LIMITS.extractionBytes) fail('LIMIT_EXCEEDED', 'Extraction exceeds 512 KiB.');
      const blockIds = new Set<string>();
      for (const block of content.blocks) {
        if (blockIds.has(block.id)) fail('INVALID_INPUT', 'Extraction block IDs must be unique.');
        blockIds.add(block.id);
        if (block.locator.kind === 'text' && block.locator.endLine < block.locator.startLine) fail('INVALID_INPUT', 'Text locator has an invalid line range.');
      }
      if (input.action === 'refresh' && hash !== source.sha256) {
        const { displayName: _displayName, nameRevision: _nameRevision, folder: _folder, folderRevision: _folderRevision, extraction: _extraction, ...record } = source;
        const id = randomUUID();
        source = this.insertSourceVersion({
          ...record, id, revision: source.revision + 1, sha256: hash, byteLength: bytes.length,
          capturedAt: now(), editable: true, resourceUri: `knowledge://sources/${id}`,
        });
        this.db.prepare('UPDATE editable_originals SET source_version_id=? WHERE source_id=?').run(id, sourceId);
      }
      const extraction = this.saveExtraction(source, content, input.action === 'attach' ? 'reported' : 'extracted');
      return this.extractionResult(source, extraction);
    });
  }
  private saveExtraction(source: SourceVersion, content: ExtractionInput, provenance: ExtractionSummary['provenance'], index = true): ExtractionSummary {
    const id = randomUUID();
    const extraction: ExtractionSummary = { id, sourceVersionId: source.id, method: content.method, methodVersion: content.methodVersion, status: content.status, warnings: content.warnings, blockCount: content.blocks.length, provenance, createdAt: now() };
    this.db.prepare('INSERT INTO extractions VALUES(?,?,?,?)').run(id, source.id, json(extraction), json(content.blocks));
    if (index) this.db.prepare("DELETE FROM search_docs WHERE kind='source' AND id=?").run(source.id);
    if (index && !content.blocks.length) this.db.prepare('INSERT INTO search_docs(kind,id,revision,title,body) VALUES(?,?,?,?,?)').run('source', source.id, source.revision, sourceSearchTitle(source), '');
    for (const block of content.blocks) {
      const anchorId = this.saveAnchor(extraction, block.id, block.locator, block.text);
      if (index) this.db.prepare('INSERT INTO search_docs VALUES(?,?,?,?,?,?)').run('source', source.id, source.revision, anchorId, sourceSearchTitle(source), block.text);
    }
    this.bump('source.extracted', source.id, source.revision);
    return extraction;
  }
  private saveAnchor(extraction: ExtractionSummary, blockId: string, locator: Anchor['locator'], quote: string): string {
    const { sourceVersionId, id: extractionId, provenance } = extraction;
    const anchor: Anchor = { id: randomUUID(), sourceVersionId, extractionId, blockId, locator, quote, quoteHash: hashBytes(quote), provenance };
    this.db.prepare('INSERT INTO anchors VALUES(?,?,?,?)').run(anchor.id, extractionId, sourceVersionId, json(anchor));
    return anchor.id;
  }
  bibliography(value: BibliographyInput, guard?: WriteGuard): BibliographyReceipt {
    const input = bibliographyToolSchema.parse(value);
    if (input.action === 'preview') return this.readSnapshot(() => this.prepareBibliography(input).receipt);
    return this.write(input.operationId, { kind: 'bibliography.publish', ...input }, guard, () => {
      const { plan, source, receipt, revisions, pendingRelations } = this.prepareBibliography(input);
      const aliasInsert = this.db.prepare('INSERT INTO bibliography_aliases VALUES(?,?,?) ON CONFLICT(collection,alias) DO NOTHING');
      let aliasesAdded = false;
      for (const paper of plan.papers) for (const alias of paper.aliases) {
        if (aliasInsert.run(plan.collection, alias, paper.id).changes) aliasesAdded = true;
      }

      const payload: WritePayload = { pages: [], relations: [] };
      const anchor = this.bibliographyAnchors(source, plan.titles);
      const page = (id: string, title: string, category: WikiPage['category'], body: () => string, cite: () => string) => {
        if (revisions.has(id)) return;
        payload.pages.push(pageMutationSchema.parse({ id, expectedRevision: 0, title, category, markdown: body(), citationIds: [cite()] }));
      };
      const edge = (from: string, to: string, kind: 'listed_in' | 'subcategory_of', cite: () => string) => {
        if (pendingRelations.has(relationId(from, to, kind)))
          payload.relations.push({ from, to, kind, anchorIds: [cite()] });
      };
      const titleAnchor = (entry: number) => anchor(`/entries/${entry}/title`, plan.titles[entry], entry);
      const groupEvidence = new Map<string, () => string>();
      page(plan.rootId, plan.title, 'overview', () => `# ${manifestText(plan.title)}\n\n${plan.groups.filter(group => group.parentId === plan.rootId).map(group => `- ${manifestPageLink(group.id, group.title)}`).join('\n')}`, () => anchor('/title', plan.title, 0));
      for (const paper of plan.papers) {
        const entry = paper.titleEntry;
        page(paper.id, paper.title, 'entity', () => [
          `# ${manifestText(paper.title)}`,
          ...(paper.year ? [`- ${paper.year}`] : []),
          ...(paper.doi ? [`- ${manifestLink(manifestText(`DOI ${paper.doi}`), `https://doi.org/${encodeURI(paper.doi).replace(/[?#]/g, char => encodeURIComponent(char))}`)}`] : []),
          ...(paper.arxiv ? [`- ${manifestLink(`arXiv ${paper.arxiv}`, `https://arxiv.org/abs/${paper.arxiv}`)}`] : []),
          ...(paper.url ? [`- ${manifestLink('URL', paper.url)}`] : []),
          ...(paper.metadataSourceUrl && paper.metadataSourceUrl !== paper.url ? [`- ${manifestLink(new URL(paper.metadataSourceUrl).hostname, paper.metadataSourceUrl)}`] : []),
        ].join('\n\n'), () => titleAnchor(entry));
        for (const member of paper.memberships) {
          const cite = () => anchor(`/entries/${member.entry}/groups/${member.groupIndex}`, json(member.path), member.entry);
          if (!groupEvidence.has(member.groupId)) groupEvidence.set(member.groupId, cite);
          if (member.direct) edge(paper.id, member.groupId, 'listed_in', cite);
        }
        if (!paper.memberships.length) edge(paper.id, plan.rootId, 'listed_in', () => titleAnchor(entry));
      }
      for (const group of plan.groups) {
        const cite = groupEvidence.get(group.id)!;
        page(group.id, group.title, 'concept', () => `# ${manifestText(group.title)}\n\n${group.path.map(manifestText).join(' › ')}`, cite);
        edge(group.id, group.parentId, 'subcategory_of', cite);
      }
      if (payload.pages.length || payload.relations.length || aliasesAdded) {
        this.validatePayload(payload);
        this.commitPayload(payload);
        this.db.prepare('UPDATE library SET revision=revision+1').run();
        this.bump('bibliography.published', plan.rootId, this.page(plan.rootId).revision);
      }
      return { ...receipt, status: 'published', target: { kind: 'page', id: plan.rootId, revision: this.page(plan.rootId).revision } };
    });
  }

  private prepareBibliography(input: BibliographyInput) {
    const library = this.library();
    this.assertSourceLibrary(input.libraryId);
    const source = this.source(input.sourceVersionId);
    if (input.action === 'publish' && (library.changeSequence !== input.expectedChangeSequence || source.sha256 !== input.manifestHash))
      fail('CONFLICT', 'The manifest or library changed. Review a new bibliography preview.');
    if (source.byteLength > BIBLIOGRAPHY_LIMITS.bytes) fail('LIMIT_EXCEEDED', 'The bibliography manifest exceeds 1 MiB.');
    const aliases = this.db.prepare('SELECT page_id FROM bibliography_aliases WHERE collection=? AND alias=?');
    const plan = planBibliography(this.sourceBytes(source), (collection, alias) => aliases.get(collection, alias)?.page_id as string | undefined);
    const savedAliases = this.db.prepare('SELECT alias FROM bibliography_aliases WHERE collection=? AND page_id=?');
    let newAliases = 0;
    for (const paper of plan.papers) {
      const saved = new Set(savedAliases.all(plan.collection, paper.id).map(row => String(row.alias)));
      newAliases += paper.aliases.filter(alias => !saved.has(alias)).length;
      const identifiers = new Set([...paper.aliases, ...saved]);
      if (['doi:', 'arxiv:'].some(prefix => [...identifiers].filter(id => id.startsWith(prefix)).length > 1))
        fail('CONFLICT', `Bibliography entry ${paper.entries[0] + 1} conflicts with a saved paper identifier.`);
    }
    const ids = [plan.rootId, ...plan.papers.map(paper => paper.id), ...plan.groups.map(group => group.id)];
    const revisions = new Map(this.all('SELECT id,revision FROM page_heads WHERE id IN (SELECT value FROM json_each(?))', json(ids)).map(row => [String(row.id), Number(row.revision)]));
    const absent = ids.filter(id => !revisions.has(id));
    const deleted = absent.length ? this.one('SELECT id FROM pages WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id=? DESC LIMIT 1', json(absent), plan.rootId) : undefined;
    if (deleted?.id === plan.rootId)
      fail('CONFLICT', 'This collection was deleted. Use a new collection identifier to import it again.');
    if (deleted) {
      const paper = plan.papers.find(item => item.id === deleted.id);
      const scope = paper ? `entry ${paper.entries[0] + 1}` : 'a group';
      fail('CONFLICT', `The manifest refers to a deleted Wiki page for ${scope}. Remove that reference or use a new collection.`);
    }
    const existingPapers = plan.papers.filter(paper => revisions.has(paper.id)).length;
    const pendingRelations = new Set<string>();
    const relationship = this.db.prepare('SELECT 1 FROM relations WHERE id=?');
    const check = (from: string, to: string, kind: 'listed_in' | 'subcategory_of') => {
      const id = relationId(from, to, kind);
      if (!relationship.get(id)) pendingRelations.add(id);
    };
    let memberships = 0;
    for (const paper of plan.papers) {
      const groups = paper.memberships.filter(member => member.direct).map(member => member.groupId);
      if (!groups.length) groups.push(plan.rootId);
      for (const groupId of groups) check(paper.id, groupId, 'listed_in');
      memberships += groups.length;
    }
    const newMemberships = pendingRelations.size;
    for (const group of plan.groups) check(group.id, group.parentId, 'subcategory_of');
    const receipt: BibliographyReceipt = {
      status: 'preview', sourceVersionId: source.id, libraryId: library.id, manifestHash: source.sha256, expectedChangeSequence: library.changeSequence,
      collection: plan.collection, title: revisions.has(plan.rootId) ? this.page(plan.rootId).title : plan.title,
      entries: plan.entries, papers: plan.papers.length, duplicateEntries: plan.entries - plan.papers.length,
      newPapers: plan.papers.length - existingPapers, existingPapers, groups: plan.groups.length, newGroups: plan.groups.filter(group => !revisions.has(group.id)).length,
      metadataReported: plan.papers.filter(paper => paper.metadataSourceUrl).length,
      memberships, newMemberships, newAliases,
    };
    return { plan, source, receipt, revisions, pendingRelations };
  }

  private bibliographyAnchors(source: SourceVersion, titles: string[]) {
    let extraction: ExtractionSummary | undefined;
    const anchors = new Map<string, string>();
    return (pointer: string, quote: string, entry: number) => {
      if (!extraction) {
        const blocks: ExtractionBlock[] = [];
        for (let index = 0; index < titles.length; index += 3)
          blocks.push({ id: `entries-${index}`, text: titles.slice(index, index + 3).join('\n'), locator: { kind: 'json', pointer: '/entries' } });
        extraction = this.saveExtraction(source, {
          method: 'bibliography-manifest', methodVersion: '1', status: 'partial',
          warnings: ['The bibliography title index is partial. The archived JSON contains the complete submitted metadata.'], blocks,
        }, 'reported', !source.extraction);
        this.db.prepare('INSERT INTO bibliography_extractions VALUES(?)').run(extraction.id);
      }
      const stored = anchors.get(pointer);
      if (stored) return stored;
      const id = this.saveAnchor(extraction, `entries-${entry - entry % 3}`, { kind: 'json', pointer }, quote);
      anchors.set(pointer, id);
      return id;
    };
  }
  private page(id: string, revision?: number): WikiPage {
    const row = revision === undefined ? this.one('SELECT p.data FROM pages p JOIN page_heads h ON p.id=h.id AND p.revision=h.revision WHERE p.id=?', id) : this.one('SELECT data FROM pages WHERE id=? AND revision=?', id, revision);
    if (!row) fail('NOT_FOUND', 'Knowledge page revision was not found.');
    const page = JSON.parse(row!.data) as WikiPage;
    return { ...page, category: page.category ?? 'other' };
  }
  private currentPages(): WikiPage[] { return this.all(`SELECT p.data FROM ${PAGE_FROM} ORDER BY p.rowid DESC`).map(row => { const page = JSON.parse(row.data) as WikiPage; return { ...page, category: page.category ?? 'other' }; }); }
  private savePage(page: WikiPage): void {
    this.db.prepare('INSERT INTO pages VALUES(?,?,?)').run(page.id, page.revision, json(page));
    this.db.prepare('INSERT INTO page_heads VALUES(?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision').run(page.id, page.revision);
    this.db.prepare("DELETE FROM search_docs WHERE kind='page' AND id=?").run(page.id);
    this.db.prepare('INSERT INTO search_docs(kind,id,revision,title,body) VALUES(?,?,?,?,?)').run('page', page.id, page.revision, page.title, page.markdown);
  }
  edit(value: KnowledgeEditInput, guard?: WriteGuard): PageDetail {
    const input = knowledgeEditSchema.parse(value);
    return this.write(input.operationId, { kind: 'knowledge.edit', ...input }, guard, () => {
      const creating = 'action' in input;
      const before: WikiPage = creating
        ? { id: input.id, title: input.title, category: input.category ?? 'other', revision: 0, markdown: '', tags: [], citationIds: [], updatedAt: now() }
        : this.page(input.id);
      if (creating && input.libraryId !== this.library().id) fail('CONFLICT', 'The requested library is no longer active.');
      if (!creating && before.revision !== input.expectedRevision) fail('CONFLICT', 'Knowledge page changed.', before.revision);
      if (!input.markdown.trim() && creating) fail('INVALID_INPUT', 'Write some content before creating the article.');
      if (before.markdown === input.markdown) fail('INVALID_INPUT', 'Knowledge page text is unchanged.');
      const mutation = pageMutationSchema.parse({ id: input.id, expectedRevision: before.revision, markdown: input.markdown, title: before.title, tags: before.tags, citationIds: before.citationIds });
      this.validatePayload({ pages: [mutation], relations: [] });
      const page: WikiPage = { ...before, markdown: mutation.markdown, revision: before.revision + 1, updatedAt: now() };
      this.savePage(page);
      this.db.prepare('UPDATE library SET revision=revision+1').run();
      this.bump(creating ? 'page.created' : 'page.edited', page.id, page.revision);
      const detail = this.read(readSchema.parse({ kind: 'page', id: page.id, revision: page.revision })) as PageDetail;
      // Escaping control characters can exceed the wire limit even for small
      // UTF-8 bodies. Both the write response and its exact recovery receipt
      // must fit before this transaction can commit.
      const recovery: ChangesResult = { changes: [], hasMore: false, operation: { id: input.operationId, found: true, result: detail } };
      if (!this.withinResponseBudget('page', detail) || !this.withinResponseBudget('changes', recovery))
        fail('LIMIT_EXCEEDED', 'Page text and its operation receipt exceed the bounded response size.');
      return detail;
    });
  }
  catalogUpdate(value: KnowledgeCatalogUpdateInput, guard?: WriteGuard): CatalogUpdateResult {
    const input = knowledgeCatalogUpdateSchema.parse(value);
    return this.write(input.operationId, { operation: 'knowledge.catalog_update', ...input }, guard, () => {
      if (input.libraryId !== undefined && input.libraryId !== this.library().id) fail('CONFLICT', 'The requested library is no longer active.');
      if (input.kind === 'page') {
        const before = this.page(input.id);
        if (before.revision !== input.expectedRevision) fail('CONFLICT', 'Knowledge page changed.', before.revision);
        if (before.category === input.category) fail('INVALID_INPUT', 'Knowledge category is unchanged.');
        const mutation = pageMutationSchema.parse({ id: before.id, expectedRevision: before.revision, title: before.title, markdown: before.markdown, tags: before.tags, citationIds: before.citationIds, category: input.category });
        this.validatePayload({ pages: [mutation], relations: [] });
        const page: WikiPage = { ...before, category: input.category, revision: before.revision + 1, updatedAt: now() };
        this.savePage(page);
        this.db.prepare('UPDATE library SET revision=revision+1').run();
        this.bump('page.category_changed', page.id, page.revision);
        return { kind: 'page', id: page.id, pageRevision: page.revision, category: input.category };
      }
      const source = this.source(input.id), revision = source.folderRevision ?? 0;
      if (revision !== input.expectedFolderRevision) fail('CONFLICT', 'Source folder changed.', revision);
      if (json(source.folder ?? []) === json(input.folder)) fail('INVALID_INPUT', 'Source folder is unchanged.');
      const folderRevision = revision + 1;
      this.db.prepare('INSERT INTO source_folders VALUES(?,?,?) ON CONFLICT(source_id) DO UPDATE SET folder=excluded.folder,revision=excluded.revision').run(source.sourceId, json(input.folder), folderRevision);
      this.bump('source.folder_changed', source.sourceId, folderRevision);
      return { kind: 'source', id: input.id, folderRevision, folder: input.folder };
    });
  }
  deleteItem(value: KnowledgeDeleteInput, guard?: WriteGuard): DeletionSummary {
    const input = knowledgeDeleteSchema.parse(value);
    if (input.action === 'preview') return this.readSnapshot(() => this.deletionPlan(input).summary);
    return this.write(input.operationId, { ...input, kind: 'knowledge.delete', targetKind: input.kind }, guard, () => {
      const plan = this.deletionPlan(input);
      if (plan.summary.changeSequence !== input.expectedChangeSequence || plan.summary.impactHash !== input.impactHash) fail('CONFLICT', 'The library or deletion impact changed. Review the deletion impact again.');
      if (input.kind === 'source') {
        this.db.prepare('INSERT INTO deleted_source_versions VALUES(?)').run(input.id);
        this.db.prepare("DELETE FROM search_docs WHERE kind='source' AND id=?").run(input.id);
        this.bump('source.deleted', input.id);
      }
      for (const page of plan.removed) {
        this.db.prepare('DELETE FROM page_heads WHERE id=?').run(page.id);
        this.db.prepare("DELETE FROM search_docs WHERE kind='page' AND id=?").run(page.id);
        this.bump('page.deleted', page.id, page.revision);
      }
      for (const page of plan.updated) {
        const updated = { ...this.page(page.id, page.revision), citationIds: page.citationIds, revision: page.revision + 1, updatedAt: now() };
        this.savePage(updated);
        this.bump('page.updated', updated.id, updated.revision);
      }
      for (const edge of plan.removedEdges) this.db.prepare('DELETE FROM relations WHERE id=?').run(edge);
      for (const edge of plan.updatedEdges) this.db.prepare('UPDATE relations SET data=? WHERE id=?').run(json(edge), edge.id);
      if (plan.batch) this.cancelBatch(plan.batch);
      this.db.prepare('UPDATE library SET revision=revision+1').run();
      return plan.summary;
    });
  }

  private deletionPlan(input: Pick<KnowledgeDeleteInput, 'libraryId' | 'id' | 'kind'>) {
    const library = this.library();
    if (input.libraryId !== library.id) fail('CONFLICT', 'The requested library is no longer active.');
    const removed: DeletionPage[] = [], updated: DeletionPage[] = [];
    const removedAnchors = new Set<string>();
    let title: string, revision: number;
    if (input.kind === 'page') {
      const page = this.page(input.id);
      removed.push(page);
      title = page.title;
      revision = page.revision;
    } else {
      const source = this.source(input.id);
      title = source.displayName ?? source.name;
      revision = source.revision;
      for (const row of this.all('SELECT id FROM anchors WHERE source_id=?', input.id)) removedAnchors.add(row.id);
      const cited = this.all(`SELECT p.id, p.revision, json_extract(p.data,'$.title') AS title, json_extract(p.data,'$.citationIds') AS citations FROM ${PAGE_FROM}
        WHERE EXISTS(SELECT 1 FROM json_each(p.data,'$.citationIds') c JOIN anchors a ON a.id=c.value WHERE a.source_id=?) ORDER BY p.id`, input.id);
      for (const row of cited) {
        const citationIds = (JSON.parse(row.citations) as string[]).filter(id => !removedAnchors.has(id));
        const page: DeletionPage = { id: row.id, title: row.title, revision: Number(row.revision), citationIds };
        if (citationIds.length) updated.push(page);
        else removed.push(page);
      }
    }
    const removedNodes = new Set([input.id, ...removed.map(page => page.id)]);
    const removedEdges: string[] = [], updatedEdges: GraphEdge[] = [];
    for (const row of this.db.prepare('SELECT data FROM relations').iterate()) {
      const edge = JSON.parse(String(row.data)) as GraphEdge;
      if (removedNodes.has(edge.from) || removedNodes.has(edge.to)) removedEdges.push(edge.id);
      else if (removedAnchors.size) {
        const anchorIds = edge.anchorIds.filter(id => !removedAnchors.has(id));
        if (anchorIds.length !== edge.anchorIds.length) updatedEdges.push({ ...edge, anchorIds });
      }
    }
    const batch = this.activeBatch();
    const impact = {
      kind: input.kind, id: input.id, title, revision, changeSequence: library.changeSequence,
      removedPages: removed.length, updatedPages: updated.length, affectedRelations: removedEdges.length + updatedEdges.length,
      pageTitles: removed.slice(0, 5).map(page => page.title), cancelsBatch: Boolean(batch),
    };
    const summary: DeletionSummary = { ...impact, impactHash: hashBytes(json({ libraryId: library.id, ...impact })) };
    return { summary, removed, updated, removedEdges, updatedEdges, batch };
  }

  rename(value: KnowledgeRenameInput, guard?: WriteGuard): RenameResult {
    const input = knowledgeRenameSchema.parse(value);
    return this.write(input.operationId, { operation: 'knowledge.rename', ...input }, guard, () => {
      const library = this.library();
      if (input.kind === 'page') {
        const before = this.page(input.id);
        if (before.revision !== input.expectedRevision) fail('CONFLICT', 'Knowledge page changed.', before.revision);
        const page = { ...before, title: input.name, revision: before.revision + 1, updatedAt: now() };
        this.savePage(page);
        this.db.prepare('UPDATE library SET revision=?').run(library.revision + 1);
        this.bump('page.renamed', page.id, page.revision);
        return { kind: 'page', id: page.id, name: page.title, pageRevision: page.revision };
      }
      const source = input.kind === 'source' ? this.source(input.id) : undefined;
      if (input.kind === 'library' && input.id !== library.id) fail('NOT_FOUND', 'Knowledge library was not found.');
      const revision = source?.nameRevision ?? library.nameRevision;
      if (revision !== input.expectedNameRevision) fail('CONFLICT', 'Display name changed.', revision);
      const entityId = source?.sourceId ?? library.id;
      const nameRevision = revision + 1;
      this.db.prepare('INSERT INTO display_names VALUES(?,?,?,?) ON CONFLICT(kind,entity_id) DO UPDATE SET name=excluded.name,revision=excluded.revision').run(input.kind, entityId, input.name, nameRevision);
      if (source) for (const row of this.all('SELECT id,data FROM source_versions WHERE source_id=?', source.sourceId)) {
        const original = JSON.parse(row.data) as SourceVersion;
        this.db.prepare("UPDATE search_docs SET title=? WHERE kind='source' AND id=?").run(sourceSearchTitle({ ...original, displayName: input.name }), row.id);
      }
      this.bump(input.kind + '.renamed', entityId, nameRevision);
      return { kind: input.kind, id: input.id, name: input.name, nameRevision };
    });
  }
  read(value: ReadInput): Overview | PageDetail | SourceDetail | Anchor | AnchorPart | Candidate | EvidencePack {
    return this.readSnapshot(() => this.readItem(value));
  }
  private readItem(value: ReadInput): Overview | PageDetail | SourceDetail | Anchor | AnchorPart | Candidate | EvidencePack {
    const input = readSchema.parse(value);
    if (input.kind === 'library') return this.overview();
    if (input.kind === 'page') {
      const page = this.page(input.id!, input.revision);
      const anchors: AnchorPreview[] = [], sources: SourceVersion[] = [];
      const removed = input.revision !== undefined && !this.one('SELECT 1 FROM page_heads WHERE id=?', page.id);
      const result = (): PageDetail => ({ page, anchors, sources, ...(removed ? { removed: true } : {}), offset: input.offset, hasMore: input.offset + anchors.length < page.citationIds.length });
      for (const id of page.citationIds.slice(input.offset, input.offset + input.limit)) {
        const anchor = preview(this.stored<Anchor>('anchors', id));
        const source = sources.some(item => item.id === anchor.sourceVersionId) ? undefined : this.namedSource(this.stored<SourceVersion>('source_versions', anchor.sourceVersionId));
        anchors.push(anchor); if (source) sources.push(source);
        if (Buffer.byteLength(json(result())) > 96 * 1024 || !this.withinResponseBudget('page', result())) {
          anchors.pop(); if (source) sources.pop();
          if (!anchors.length) fail('LIMIT_EXCEEDED', 'Page and citation metadata exceed the bounded response size.');
          break;
        }
      }
      return result();
    }
    if (input.kind === 'source') {
      const source = this.source(input.id!, input.extractionId !== undefined || input.revision !== undefined);
      if (input.revision !== undefined && source.revision !== input.revision) fail('NOT_FOUND', 'Source revision does not match this version ID.');
      const extraction = input.extractionId ? this.stored<ExtractionSummary>('extractions', input.extractionId) : source.extraction;
      if (extraction && extraction.sourceVersionId !== source.id) fail('INVALID_INPUT', 'Extraction belongs to a different source version.');
      source.extraction = extraction ? extractionPreview(extraction) : undefined;
      const blocks: ExtractionBlock[] = extraction ? JSON.parse(this.one('SELECT blocks FROM extractions WHERE id=?', extraction.id)!.blocks) : [];
      const allAnchors = extraction ? this.all('SELECT data FROM anchors WHERE extraction_id=? ORDER BY rowid', extraction.id).map(row => JSON.parse(row.data) as Anchor) : [];
      const selected: ExtractionBlock[] = [], anchors: AnchorPreview[] = [], partialBlockIds: string[] = [];
      let diagnostics = extraction;
      const result = (): SourceDetail => ({ source, ...(diagnostics ? { extraction: diagnostics } : {}), blocks: selected, anchors, ...(partialBlockIds.length ? { partialBlockIds } : {}), offset: input.offset, hasMore: input.offset + selected.length < blocks.length });
      const fits = () => Buffer.byteLength(json(result())) <= 96 * 1024 && this.withinResponseBudget('source', result());
      for (const block of blocks.slice(input.offset, input.offset + input.limit)) {
        const anchor = allAnchors.find(value => value.blockId === block.id);
        selected.push(block); if (anchor) anchors.push(preview(anchor));
        if (!fits() && diagnostics) diagnostics = extractionPreview(diagnostics);
        if (!fits()) {
          selected.pop(); if (anchor) anchors.pop();
          if (selected.length) break;
          const locator = { ...block.locator }; if (locator.kind === 'table') delete locator.formula;
          selected.push({ ...block, text: safePrefix(block.text, 2000), locator });
          if (anchor) anchors.push(preview(anchor));
          partialBlockIds.push(block.id);
          if (!fits()) fail('LIMIT_EXCEEDED', 'Source metadata exceeds the bounded response size.');
        }
      }
      return result();
    }
    if (input.kind === 'anchor') {
      const anchor = this.stored<Anchor>('anchors', input.id!);
      if (input.part) {
        const full = input.part === 'quote' ? anchor.quote : anchor.locator.kind === 'table' ? anchor.locator.formula : undefined;
        if (full === undefined) fail('NOT_FOUND', 'This evidence anchor has no formula.');
        const characters = [...full!], offset = Math.min(input.textOffset ?? 0, characters.length), text = characters.slice(offset, offset + (input.textLength ?? 2000)).join('');
        return { anchorId: anchor.id, sourceVersionId: anchor.sourceVersionId, extractionId: anchor.extractionId, blockId: anchor.blockId, quoteHash: anchor.quoteHash, part: input.part, partHash: hashBytes(full!), offset, text, totalLength: characters.length, hasMore: offset + [...text].length < characters.length };
      }
      if (Buffer.byteLength(json(anchor)) > 96 * 1024 || !this.withinResponseBudget('anchor', anchor)) fail('LIMIT_EXCEEDED', 'Full anchor exceeds the response budget; read with part=quote or part=formula, textOffset and textLength.');
      return anchor;
    }
    if (input.kind === 'candidate') return this.stored<Candidate>('candidates', input.id!);
    return this.getPack(input.id!);
  }
  search(value: SearchInput): SearchResult {
    return this.readSnapshot(() => this.searchSnapshot(value));
  }
  private searchSnapshot(value: SearchInput): SearchResult {
    const input = searchSchema.parse(value);
    const terms = searchTerms(input.query, input.match);
    const phrases: string[] = [], short: string[] = [];
    for (const term of terms) {
      if ([...term].length >= 3 && !term.includes('\0')) phrases.push('"' + term.replaceAll('"', '""') + '"');
      else short.push(term);
    }
    const placeholders = input.kinds.map(() => '?').join(',');
    const conditions = [`kind IN (${placeholders})`];
    const parameters: (string | number)[] = [...input.kinds];
    if (phrases.length) {
      conditions.push('search_docs MATCH ?');
      parameters.push(phrases.join(' AND '));
    }
    for (const term of short) {
      // Trigram MATCH cannot match terms under three code points. instr keeps these literal.
      conditions.push('(instr(lower(title),lower(?))>0 OR instr(lower(body),lower(?))>0)');
      parameters.push(term, term);
    }
    const order = phrases.length ? 'bm25(search_docs),rowid' : 'rowid DESC';
    const rows = this.all(`SELECT * FROM search_docs WHERE ${conditions.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, ...parameters, input.limit + 1, input.offset);
    const hits: SearchHit[] = rows.slice(0, input.limit).map(row => {
      const source = row.kind === 'source' ? this.source(row.id) : undefined;
      return { kind: row.kind, id: row.id, revision: Number(row.revision), title: source ? source.displayName ?? source.name : row.title, snippet: searchSnippet(String(row.body), terms), ...(row.anchor_id ? { anchorId: row.anchor_id } : {}) };
    });
    return { query: input.query, hits, offset: input.offset, hasMore: rows.length > input.limit, strategy: phrases.length ? 'trigram' : 'literal' };
  }
  researchStart(value: ResearchStartInput, guard?: WriteGuard): ResearchScope {
    const input = researchStartSchema.parse(value);
    return this.write(input.operationId, { kind: 'research.start', ...input }, guard, () => {
      const seen = new Set<string>(), extractionIds: string[] = [];
      const sources = input.sourceIds.map((id, index) => {
        const path = ['sourceIds', index];
        if (seen.has(id)) throw new ResearchError('INVALID_INPUT', 'Select each source version once.', path);
        seen.add(id);
        if (!this.one('SELECT 1 FROM active_source_versions WHERE id=?', id))
          throw new ResearchError('NOT_FOUND', 'The selected archived source version is unavailable.', path);
        const source = this.source(id), extraction = source.extraction;
        if (!extraction || !extraction.blockCount || (extraction.status !== 'complete' && extraction.status !== 'partial'))
          throw new ResearchError('INVALID_INPUT', 'The selected source needs a usable extraction. Read its status and finish extraction before preparing research.', path);
        extractionIds.push(extraction.id);
        const title = source.displayName ?? source.title;
        const { warnings, warningsTruncated } = extractionPreview(extraction);
        return {
          number: index + 1, id, title, status: extraction.status, blocks: extraction.blockCount, warnings,
          provenance: extraction.provenance, ...(warningsTruncated ? { warningsTruncated: true as const } : {}),
        };
      });
      const { purpose, rulesText } = this.policy({ action: 'read' });
      const scope = { id: randomUUID(), version: 0 as const, sources, policy: { purpose, rulesText } };
      this.saveResearch({ ...scope, extractionIds, status: 'draft', nodes: [], relations: [] });
      this.bump('research.prepared', scope.id);
      return scope;
    });
  }

  researchEvidence(value: ResearchEvidenceInput): ResearchEvidenceResult {
    const input = researchEvidenceSchema.parse(value);
    return this.readSnapshot(() => {
      const record = this.stored<ResearchRecord>('research', input.id);
      if (record.status === 'draft') this.assertResearchSources(record);
      if (input.mode === 'passages') return this.researchPassages(record, input);
      const search = input.query ? new RegExp(input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu') : undefined;
      const windows = input.windows ?? record.sources.map(({ number }, index) => {
        if (search) {
          const saved = this.one('SELECT blocks FROM extractions WHERE id=?', record.extractionIds[index]);
          const blocks: ExtractionBlock[] = JSON.parse(saved!.blocks);
          for (const [blockIndex, block] of blocks.entries()) {
            const match = search.exec(block.text);
            if (match) return { source: number, block: blockIndex + 1, offset: Math.max(0, [...block.text.slice(0, match.index)].length - 100) };
          }
        }
        return { source: number, block: 1, offset: 0 };
      });
      const evidence = windows.map((window, index) => {
        const { source, block } = window, offset = window.offset ?? 0;
        const item = this.researchBlock(record, source, block, ['windows', index]);
        const text = [...item.text];
        if (offset >= text.length) throw new ResearchError('INVALID_INPUT', 'Use an offset inside this evidence block.', ['windows', index, 'offset']);
        const end = Math.min(offset + RESEARCH_LIMITS.window, text.length);
        return {
          ref: `${source}:${block}`, source, block, locator: researchLocator(item.locator), text: text.slice(offset, end).join(''), offset,
          ...(end < text.length ? { nextOffset: end } : {}),
          ...(block > 1 ? { previousBlock: block - 1 } : {}),
          ...(block < record.sources[source - 1].blocks ? { nextBlock: block + 1 } : {}),
        };
      });
      const related = input.query ? this.search(searchSchema.parse({ query: input.query, kinds: ['page'], limit: 5 })).hits.map(({ id, revision, title }) => ({ id, revision, title })) : [];
      return { id: record.id, evidence, related };
    });
  }

  private researchPassages(record: ResearchRecord, input: ResearchEvidenceInput): ResearchEvidenceResult {
    const terms = input.terms ?? (input.query && !input.windows ? [input.query] : undefined);
    let passages: ResearchPassage[];
    if (terms) {
      const groups = record.sources.map((source, index) => {
        const saved = this.one('SELECT blocks FROM extractions WHERE id=?', record.extractionIds[index]);
        return findPassages(source.number, JSON.parse(saved!.blocks) as ExtractionBlock[], terms);
      });
      // Give the first match from each source priority over any second match.
      passages = [0, 1].flatMap(index => groups.flatMap(group => group[index] ? [group[index]] : []));
    } else {
      const windows = input.windows ?? record.sources.map(source => ({ source: source.number, block: 1, offset: 0 }));
      passages = windows.flatMap((window, index) => {
        const { source, block } = window;
        const item = this.researchBlock(record, source, block, ['windows', index]);
        const passage = passageAt(source, block, record.sources[source - 1].blocks, item, window.offset ?? 0);
        if (!passage && input.windows) throw new ResearchError('INVALID_INPUT', 'Select an offset with text in this evidence block.', ['windows', index, 'offset']);
        return passage ? [passage] : [];
      });
    }
    const considered = input.windows ? [...new Set(input.windows.map(window => window.source))] : record.sources.map(source => source.number);
    const matched = new Set(passages.map(passage => passage.source));
    const query = input.query ?? terms?.[0];
    const related = query ? this.search(searchSchema.parse({ query, kinds: ['page'], limit: 5 })).hits.map(({ id, revision, title }) => ({ id, revision, title })) : [];
    const result: Extract<ResearchEvidenceResult, { mode: 'passages' }> = {
      id: record.id, mode: 'passages', related, missingSources: considered.filter(source => !matched.has(source)),
      passages: passages.map(passage => ({ ...passage, ref: researchPassageKey(record.id, passage.ref) })),
    };
    while (result.passages.length && Buffer.byteLength(json(result)) > RESEARCH_LIMITS.passageBytes) {
      result.passages.pop();
      result.truncated = true;
    }
    return result;
  }

  researchDraft(value: ResearchDraftInput, guard?: WriteGuard): ResearchDraftResult {
    const input = researchDraftSchema.parse(value);
    if (input.action === 'list') return this.listResearch(input);
    if (input.action === 'read') return readResearchDraft(this.stored<ResearchRecord>('research', input.id), input.detail);
    return this.write(input.operationId, { kind: 'research.save', ...input }, guard, () => {
      const record = this.researchAtVersion(input.id, input.version);
      if (record.status !== 'draft') throw new ResearchError('CONFLICT', 'This research is already published.', ['id'], record.version);
      this.assertResearchSources(record);
      const anchors = new Map<string, Anchor>();
      const next = patchResearch(record, input, (ref, path) => {
        const cached = anchors.get(ref);
        if (cached) return cached;
        const [source, block] = ref.split(':').map(Number);
        const item = this.researchBlock(record, source, block, path);
        const row = this.one("SELECT data FROM anchors WHERE extraction_id=? AND json_extract(data,'$.blockId')=? ORDER BY rowid LIMIT 1", record.extractionIds[source - 1], item.id);
        if (!row) throw new ResearchError('INTEGRITY', 'The saved extraction has no anchor for this block.', path);
        const anchor: Anchor = JSON.parse(row.data);
        anchors.set(ref, anchor);
        return anchor;
      });
      if (!this.withinResponseBudget('research_graph', researchGraph(next)))
        throw new ResearchError('LIMIT_EXCEEDED', 'Shorten the claims and quotes so the full draft can be reviewed.', ['nodes']);
      this.saveResearch(next);
      this.bump('research.updated', next.id, next.version);
      return researchReceipt(next);
    });
  }

  private listResearch(input: Extract<ResearchDraftInput, { action: 'list' }>): ResearchList {
    const sourceIds = input.sourceIds ? [...new Set(input.sourceIds)] : undefined;
    if (input.sourceIds && sourceIds!.length !== input.sourceIds.length)
      throw new ResearchError('INVALID_INPUT', 'Select each source version once.', ['sourceIds']);
    const filters = sourceIds ? `WHERE json_array_length(data,'$.sources')=? AND NOT EXISTS (
      SELECT 1 FROM json_each(?) AS picked WHERE NOT EXISTS (
        SELECT 1 FROM json_each(research.data,'$.sources') AS saved WHERE json_extract(saved.value,'$.id')=picked.value
      )
    )` : '';
    const rows = this.all(`SELECT id, json_extract(data,'$.version') AS version, json_extract(data,'$.status') AS status,
      json_extract(data,'$.sources') AS sources FROM research ${filters} ORDER BY rowid DESC LIMIT ? OFFSET ?`,
    ...(sourceIds ? [sourceIds.length, json(sourceIds)] : []), input.limit + 1, input.offset);
    const items = rows.slice(0, input.limit).map(row => ({
      id: String(row.id), version: Number(row.version), status: row.status as ResearchList['items'][number]['status'],
      sources: (JSON.parse(row.sources) as ResearchScope['sources']).map(({ id, title }) => ({ id, title: safePrefix(title, 120) })),
      target: { kind: 'research' as const, id: String(row.id), version: Number(row.version) },
    }));
    return { status: 'list', items, offset: input.offset, hasMore: rows.length > input.limit };
  }

  researchPublish(value: ResearchPublishInput, guard?: WriteGuard): ResearchReceipt {
    const input = researchPublishSchema.parse(value);
    return this.write(input.operationId, { kind: 'research.publish', ...input }, guard, () => {
      const record = this.researchAtVersion(input.id, input.version);
      if (record.status === 'published') return researchReceipt(record);
      this.assertResearchSources(record);
      const payload = researchPayload(record);
      const titles = new Map(payload.pages.map(({ title }, index) => [researchTitleKey(title), index]));
      for (const row of this.db.prepare(`SELECT json_extract(p.data,'$.title') AS title FROM ${PAGE_FROM}`).iterate()) {
        const index = titles.get(researchTitleKey(String(row.title)));
        if (index !== undefined)
          throw new ResearchError('CONFLICT', 'A current Wiki article already has this title. Revise the draft title or use the maintenance tools to update the existing page.', ['nodes', index, 'title']);
      }
      this.validatePayload(payload);
      this.commitPayload(payload);
      const wikiRevision = this.library().revision + 1;
      const published: ResearchRecord = { ...record, status: 'published', wikiRevision };
      this.saveResearch(published);
      this.db.prepare('UPDATE library SET revision=?').run(wikiRevision);
      this.bump('research.published', published.id, wikiRevision);
      return researchReceipt(published);
    });
  }

  researchView(id: string, version: number, summary: true): ResearchReceipt;
  researchView(id: string, version: number, summary?: false): ResearchGraph;
  researchView(id: string, version: number, summary = false): ResearchReceipt | ResearchGraph {
    return this.readSnapshot(() => {
      const record = this.researchAtVersion(id, version);
      if (record.status === 'draft') this.assertResearchSources(record);
      return summary ? researchReceipt(record) : researchGraph(record);
    });
  }

  private saveResearch(record: ResearchRecord) {
    this.db.prepare('INSERT INTO research VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(record.id, json(record));
  }

  private researchAtVersion(id: string, version: number): ResearchRecord {
    const record = this.stored<ResearchRecord>('research', id);
    if (record.version !== version)
      throw new ResearchError('CONFLICT', 'The research draft changed. Read its current version before editing or approving.', ['version'], record.version);
    return record;
  }

  private assertResearchSources(record: ResearchRecord) {
    for (const [index, source] of record.sources.entries()) {
      if (!this.one('SELECT 1 FROM active_source_versions WHERE id=?', source.id))
        throw new ResearchError('CONFLICT', 'A selected source version was removed. Prepare new research using available sources.', ['sourceIds', index]);
    }
  }

  private researchBlock(record: ResearchRecord, source: number, block: number, path: (string | number)[]): ExtractionBlock {
    const extractionId = record.extractionIds[source - 1];
    if (!extractionId) throw new ResearchError('INVALID_INPUT', 'Use a source number from this research scope.', path);
    const row = this.one('SELECT json_extract(blocks, ?) AS block FROM extractions WHERE id=?', `$[${block - 1}]`, extractionId);
    if (!row?.block) throw new ResearchError('INVALID_INPUT', 'Use an evidence block returned for the selected source.', path);
    return JSON.parse(row.block) as ExtractionBlock;
  }

  stage(value: StageInput, guard?: WriteGuard): Candidate {
    const input = stageSchema.parse(value);
    return this.write(input.operationId, { kind: 'stage', ...input }, guard, () => {
      const current = this.library();
      if (input.baseRevision !== current.revision) fail('CONFLICT', 'Library changed; read the latest revision.', current.revision);
      this.validatePayload(input.payload);
      if (input.organization) this.validateOrganization(input.organization, input.payload, input.baseRevision);
      const contentHash = hashBytes(json(input.organization ? { payload: input.payload, organization: input.organization } : input.payload));
      if (input.organization) {
        const batch = this.stored<OrganizationBatch>('organization_batches', input.organization.batchId);
        if (batch.candidateId) { const existing = this.stored<Candidate>('candidates', batch.candidateId); if (existing.contentHash === contentHash && existing.status === 'pending') return existing; fail('CONFLICT', 'This organization batch already has a different candidate.'); }
      }
      const candidate: Candidate = { id: randomUUID(), contentHash, baseRevision: input.baseRevision, status: 'pending', payload: input.payload, ...(input.organization ? { organization: input.organization } : {}), createdAt: now() };
      this.db.prepare('INSERT INTO candidates VALUES(?,?)').run(candidate.id, json(candidate));
      if (input.organization) { const batch = this.stored<OrganizationBatch>('organization_batches', input.organization.batchId); this.saveBatch({ ...batch, revision: batch.revision + 1, status: 'staged', candidateId: candidate.id, updatedAt: now() }); }
      this.bump('wiki.staged', candidate.id);
      return candidate;
    });
  }
  private validatePayload(payload: WritePayload) {
    const ids = new Set<string>();
    for (const mutation of payload.pages) {
      if (ids.has(mutation.id)) fail('INVALID_INPUT', 'A batch cannot update a page twice.');
      ids.add(mutation.id);
      if (this.one('SELECT id FROM source_versions WHERE id=?', mutation.id)) fail('INVALID_INPUT', 'Page ID collides with a source version.');
      const head = this.one('SELECT revision FROM page_heads WHERE id=?', mutation.id);
      if ((head ? Number(head.revision) : 0) !== mutation.expectedRevision) fail('CONFLICT', 'A page changed or does not match its expected revision.');
      if (!head && this.one('SELECT 1 FROM pages WHERE id=? LIMIT 1', mutation.id)) fail('CONFLICT', 'A deleted page ID cannot be reused.');
      for (const id of mutation.citationIds) this.assertActiveAnchor(id);
    }
    for (const id of payload.resolution?.anchorIds ?? []) this.assertActiveAnchor(id);
    for (const relation of payload.relations) {
      for (const id of [relation.from, relation.to]) if (!ids.has(id) && !this.one('SELECT id FROM page_heads WHERE id=?', id) && !this.one('SELECT id FROM active_source_versions WHERE id=?', id)) fail('NOT_FOUND', 'Relation target does not exist in the current catalog.');
      for (const id of relation.anchorIds) this.assertActiveAnchor(id);
    }
  }
  private assertActiveAnchor(id: string) {
    if (!this.one('SELECT 1 FROM anchors a JOIN active_source_versions s ON s.id=a.source_id WHERE a.id=?', id))
      fail('NOT_FOUND', 'Evidence was not found among the active sources in this library.');
  }
  apply(value: ApplyInput, guard?: WriteGuard): CommitResult {
    const input = applySchema.parse(value);
    // Keep the original operation fingerprint for the default apply action.
    const { action, ...fields } = input;
    return this.write(input.operationId, { kind: action === 'discard' ? 'discard' : 'apply', ...fields }, guard, () => {
      const candidate = this.stored<Candidate>('candidates', input.candidateId), library = this.library();
      if (candidate.status !== 'pending' || candidate.contentHash !== input.contentHash || candidate.baseRevision !== input.baseRevision) fail('CONFLICT', 'Candidate status, hash or base revision changed.', library.revision);
      if (action === 'discard') {
        if (candidate.organization) {
          const batch = this.stored<OrganizationBatch>('organization_batches', candidate.organization.batchId);
          if (batch.status !== 'staged' || batch.candidateId !== candidate.id || batch.manifestHash !== candidate.organization.manifestHash) fail('CONFLICT', 'Organization candidate is no longer active.');
          this.cancelBatch(batch);
        } else {
          this.db.prepare('UPDATE candidates SET data=? WHERE id=?').run(json({ ...candidate, status: 'cancelled' }), candidate.id);
        }
        this.bump('wiki.discarded', candidate.id, library.revision);
        return { candidateId: candidate.id, status: 'cancelled', pages: [], revision: library.revision };
      }
      if (library.revision !== input.baseRevision) fail('CONFLICT', 'Candidate or library revision changed.', library.revision);
      this.validatePayload(candidate.payload);
      if (candidate.organization) {
        this.validateOrganization(candidate.organization, candidate.payload, candidate.baseRevision);
        const batch = this.stored<OrganizationBatch>('organization_batches', candidate.organization.batchId);
        if (batch.status !== 'staged' || batch.candidateId !== candidate.id) fail('CONFLICT', 'Organization candidate is no longer active.');
      }
      const pages = this.commitPayload(candidate.payload);
      this.db.prepare('UPDATE candidates SET data=? WHERE id=?').run(json({ ...candidate, status: 'committed' }), candidate.id);
      const revision = library.revision + (candidate.payload.pages.length || candidate.payload.relations.length ? 1 : 0);
      if (candidate.organization) {
        const batch = this.stored<OrganizationBatch>('organization_batches', candidate.organization.batchId);
        for (const ref of candidate.organization.coveredRefs) this.db.prepare('INSERT INTO organization_receipts VALUES(?,?,?,?,?,?)').run(ref.sourceVersionId, ref.extractionId, batch.id, candidate.id, revision, now());
        this.saveBatch({ ...batch, status: 'applied', revision: batch.revision + 1, updatedAt: now() });
      }
      this.db.prepare('UPDATE library SET revision=?').run(revision);
      this.bump('wiki.committed', candidate.id, revision);
      return { candidateId: candidate.id, status: 'committed', pages, revision };
    });
  }
  private commitPayload(payload: WritePayload): PageSummary[] {
    const pages = payload.pages.map(mutation => {
      const category = mutation.category ?? (mutation.expectedRevision ? this.page(mutation.id).category : 'other') ?? 'other';
      const page: WikiPage = { id: mutation.id, revision: mutation.expectedRevision + 1, title: mutation.title, markdown: mutation.markdown, tags: mutation.tags, citationIds: mutation.citationIds, category, updatedAt: now() };
      this.savePage(page);
      return summary(page);
    });
    for (const relation of payload.relations) {
      const id = relationId(relation.from, relation.to, relation.kind);
      const edge: GraphEdge = { id, ...relation };
      this.db.prepare('INSERT INTO relations VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(id, json(edge));
    }
    return pages;
  }
  policy(value: KnowledgePolicyInput, guard?: WriteGuard): KnowledgePolicy {
    const input = knowledgePolicySchema.parse(value);
    const current = () => JSON.parse(this.one('SELECT data FROM knowledge_policy WHERE id=1')!.data) as KnowledgePolicy;
    if (input.action === 'read') return current();
    return this.write(input.operationId, { kind: 'knowledge.policy', ...input }, guard, () => {
      const before = current();
      if (before.revision !== input.expectedRevision) fail('CONFLICT', 'Knowledge policy changed.', before.revision);
      const policy: KnowledgePolicy = { revision: before.revision + 1, purpose: input.purpose, rulesText: input.rulesText, updatedAt: now() };
      this.db.prepare('UPDATE knowledge_policy SET data=? WHERE id=1').run(json(policy));
      this.bump('knowledge.policy.updated', this.library().id, policy.revision);
      return policy;
    });
  }
  links(value: KnowledgeLinksInput): KnowledgeLinks {
    return this.readSnapshot(() => this.readLinks(value));
  }
  private readLinks(value: KnowledgeLinksInput): KnowledgeLinks {
    const input = knowledgeLinksSchema.parse(value), page = summary(this.page(input.pageId));
    const pages = new Map(this.currentPages().map(item => [item.id, summary(item)]));
    const all: KnowledgeLinks['items'] = [];
    for (const row of this.all('SELECT data FROM relations ORDER BY id')) {
      const edge = JSON.parse(row.data) as GraphEdge, from = pages.get(edge.from), to = pages.get(edge.to);
      if (!from || !to || edge.kind === 'reference') continue;
      const direction = input.direction === 'in' ? (edge.to === input.pageId ? 'in' : undefined) : edge.from === input.pageId ? 'out' : edge.to === input.pageId ? 'in' : undefined;
      if (direction && (input.direction === 'both' || input.direction === direction)) all.push({ id: edge.id, from, to, kind: edge.kind, anchorIds: edge.anchorIds, direction });
    }
    const items: KnowledgeLinks['items'] = [];
    for (const item of all.slice(input.offset, input.offset + input.limit)) {
      items.push(item); if (Buffer.byteLength(json(items)) > 80 * 1024) { items.pop(); break; }
    }
    return { page, items, offset: input.offset, hasMore: input.offset + items.length < all.length };
  }
  bodyLinks(value: KnowledgeLinksInput): KnowledgeBodyLinks {
    const input = knowledgeLinksSchema.parse(value);
    return this.readSnapshot(() => {
      const current = this.page(input.pageId);
      const result: KnowledgeBodyLinks = { page: summary(current), libraryRevision: this.library().revision, items: [], offset: input.offset, hasMore: false };
      let skipped = 0;
      for (const link of this.readBodyLinks(current, result.page, input.direction)) {
        if (skipped < input.offset) { skipped++; continue; }
        if (result.items.length === input.limit) { result.hasMore = true; break; }
        result.items.push(link);
        if (!this.withinResponseBudget('body_links', result)) {
          result.items.pop();
          if (!result.items.length) fail('LIMIT_EXCEEDED', 'Article link metadata exceeds the bounded response size.');
          result.hasMore = true;
          break;
        }
      }
      return result;
    });
  }
  private *readBodyLinks(current: WikiPage, page: PageSummary, direction: KnowledgeLinksInput['direction']): IterableIterator<KnowledgeBodyLink> {
    const pages = this.all(`SELECT ${PAGE_METADATA} AS data FROM ${PAGE_FROM}`).map(row => JSON.parse(row.data) as PageSummary);
    const resolve = bodyLinkResolver(pages);
    if (direction !== 'in') {
      for (const group of bodyLinkGroups(current.markdown)) {
        const to = resolve(group.target);
        if (to) yield { ...group, from: page, to, status: 'resolved', direction: 'out' };
        else yield { ...group, from: page, status: to === null ? 'ambiguous' : 'missing', direction: 'out' };
      }
    }
    if (direction === 'out') return;

    // An exact title might span Markdown lines. Its first word still occurs
    // verbatim modulo ASCII case, so the SQL filter keeps those backlinks.
    const title = resolve({ kind: 'title', value: page.title })?.id === page.id ? page.title.split(/\s/, 1)[0] : '';
    const rows = this.db.prepare(`SELECT h.id, ${PAGE_MARKDOWN} AS markdown FROM ${PAGE_FROM}
      WHERE h.id <> ? AND (instr(${PAGE_MARKDOWN}, ?) > 0 OR (? <> '' AND instr(lower(${PAGE_MARKDOWN}), lower(?)) > 0))
      ORDER BY h.id`).iterate(page.id, page.id, title, title);
    for (const row of rows) {
      const from = resolve({ kind: 'id', value: String(row.id) })!;
      for (const group of bodyLinkGroups(String(row.markdown))) {
        if (resolve(group.target)?.id === page.id) yield { ...group, from, to: page, status: 'resolved', direction: 'in' };
      }
    }
  }
  health(value: KnowledgeHealthInput): KnowledgeHealth {
    return this.readSnapshot(() => this.readHealth(value));
  }
  private checkBodyLinks(pages: WikiPage[]) {
    const revision = this.library().revision;
    if (this.brokenLinkChecks?.revision === revision) return this.brokenLinkChecks.issues;
    const resolve = bodyLinkResolver(pages);
    const issues = new Map<string, { missing: number; ambiguous: number }>();
    for (const page of pages) {
      const counts = { missing: 0, ambiguous: 0 };
      for (const { target } of bodyLinkGroups(page.markdown)) {
        const to = resolve(target);
        if (to === null) counts.ambiguous++;
        else if (to === undefined) counts.missing++;
      }
      if (counts.missing || counts.ambiguous) issues.set(page.id, counts);
    }
    this.brokenLinkChecks = { revision, issues };
    return issues;
  }
  private readHealth(value: KnowledgeHealthInput): KnowledgeHealth {
    const input = knowledgeHealthSchema.parse(value), pages = this.currentPages(), pageMap = new Map(pages.map(page => [page.id, page]));
    const linkIssues = this.checkBodyLinks(pages);
    const sources = this.all('SELECT data FROM active_source_versions ORDER BY rowid').map(row => JSON.parse(row.data) as SourceVersion);
    const sourceMap = new Map(sources.map(source => [source.id, source])), latest = new Map<string, SourceVersion>();
    for (const source of sources) if (!latest.has(source.sourceId) || latest.get(source.sourceId)!.revision < source.revision) latest.set(source.sourceId, source);
    const findings: KnowledgeHealth['findings'] = [];
    const sourceSummary = (source: SourceVersion) => {
      const named = this.namedSource(source);
      return { id: source.id, sourceId: source.sourceId, revision: source.revision, title: named.displayName ?? named.name };
    };
    const add = (kind: KnowledgeHealthCheck, key: string, pageRefs: WikiPage[], sourceRefs: SourceVersion[] = [], brokenLinks?: KnowledgeHealth['findings'][number]['brokenLinks']) => {
      findings.push({ id: hashBytes(json([kind, key])), kind, pageRefs: pageRefs.slice(0, 10).map(summary), sourceRefs: sourceRefs.slice(0, 10).map(sourceSummary), truncated: pageRefs.length > 10 || sourceRefs.length > 10, ...(brokenLinks ? { brokenLinks } : {}) });
    };
    const connected = new Set<string>();
    for (const row of this.all('SELECT data FROM relations ORDER BY id')) {
      const edge = JSON.parse(row.data) as GraphEdge;
      if (edge.from !== edge.to && pageMap.has(edge.from) && pageMap.has(edge.to)) { connected.add(edge.from); connected.add(edge.to); }
      if (edge.kind === 'contradicts') add('contradictions', edge.id, [pageMap.get(edge.from), pageMap.get(edge.to)].filter((page): page is WikiPage => Boolean(page)), [sourceMap.get(edge.from), sourceMap.get(edge.to)].filter((source): source is SourceVersion => Boolean(source)));
    }
    const titles = new Map<string, WikiPage[]>();
    for (const page of pages) {
      if (!page.citationIds.length) add('uncited', page.id, [page]);
      if (!connected.has(page.id)) add('isolated', page.id, [page]);
      const brokenLinks = linkIssues.get(page.id);
      if (brokenLinks) add('broken_links', page.id, [page], [], brokenLinks);
      const title = page.title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
      titles.set(title, [...(titles.get(title) ?? []), page]);
      const outdated = new Map<string, SourceVersion>();
      for (const id of page.citationIds) {
        const anchor = this.stored<Anchor>('anchors', id), source = sourceMap.get(anchor.sourceVersionId)!;
        const newer = latest.get(source.sourceId)!;
        if (newer.revision > source.revision) { outdated.set(source.id, source); outdated.set(newer.id, newer); }
      }
      if (outdated.size) add('outdated_sources', page.id, [page], [...outdated.values()]);
    }
    for (const [title, group] of titles) if (group.length > 1) add('duplicate_titles', title, group);
    for (const source of sources) {
      const extraction = this.source(source.id).extraction;
      if (!extraction || !extraction.blockCount || !['complete', 'partial'].includes(extraction.status)) add('awaiting_extraction', source.id, [], [source]);
    }
    findings.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
    const totals: KnowledgeHealth['totals'] = { uncited: 0, duplicate_titles: 0, isolated: 0, contradictions: 0, outdated_sources: 0, awaiting_extraction: 0, broken_links: 0 };
    for (const item of findings) totals[item.kind]++;
    const filtered = input.checks ? findings.filter(item => input.checks!.includes(item.kind)) : findings;
    const selected: KnowledgeHealth['findings'] = [];
    for (const item of filtered.slice(input.offset, input.offset + input.limit)) {
      selected.push(item); if (Buffer.byteLength(json(selected)) > 80 * 1024) { selected.pop(); break; }
    }
    return { totals, findings: selected, offset: input.offset, hasMore: input.offset + selected.length < filtered.length };
  }
  private activeBatch(): OrganizationBatch | undefined {
    const row = this.one("SELECT data FROM organization_batches WHERE status IN ('open','staged')");
    return row ? JSON.parse(row.data) as OrganizationBatch : undefined;
  }
  private saveBatch(batch: OrganizationBatch) {
    this.db.prepare('INSERT INTO organization_batches VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data').run(batch.id, batch.status, json(batch));
  }
  private cancelBatch(batch: OrganizationBatch): OrganizationBatch {
    if (batch.candidateId) {
      const candidate = this.stored<Candidate>('candidates', batch.candidateId);
      this.db.prepare('UPDATE candidates SET data=? WHERE id=?').run(json({ ...candidate, status: 'cancelled' }), candidate.id);
    }
    const cancelled: OrganizationBatch = { ...batch, status: 'cancelled', revision: batch.revision + 1, updatedAt: now() };
    this.saveBatch(cancelled); this.bump('organization.cancelled', batch.id);
    return cancelled;
  }
  private refKey(ref: OrganizationSourceRef) { return ref.sourceVersionId + ':' + ref.extractionId; }
  organizationQueue(value: OrganizationQueueInput): OrganizationQueue {
    return this.readSnapshot(() => this.readOrganizationQueue(value));
  }
  private readOrganizationQueue(value: OrganizationQueueInput): OrganizationQueue {
    const input = organizationQueueSchema.parse(value), batch = this.activeBatch();
    const claimed = new Set(batch?.sourceRefs.map(ref => this.refKey(ref)) ?? []);
    const items: OrganizationQueue['items'] = [];
    let ready = 0, awaitingExtraction = 0;
    for (const row of this.all('SELECT id FROM active_source_versions ORDER BY rowid')) {
      const source = this.source(row.id), extraction = source.extraction;
      if (extraction && this.one('SELECT 1 FROM organization_receipts WHERE source_id=? AND extraction_id=?', source.id, extraction.id)) continue;
      const usable = extraction && extraction.blockCount > 0 && ['complete','partial'].includes(extraction.status);
      const state = usable ? (claimed.has(this.refKey({ sourceVersionId: source.id, extractionId: extraction.id })) ? 'in_batch' : 'ready') : 'awaiting_extraction';
      if (state === 'ready') ready++; else if (state === 'awaiting_extraction') awaitingExtraction++;
      if (input.state === 'all' || input.state === state) {
        const projected = extraction ? { ...extraction, warnings: extraction.warnings.slice(0, 3).map(warning => safePrefix(warning, 120)) } : undefined;
        items.push({ source: { ...source, ...(projected ? { extraction: projected } : {}) }, ...(projected ? { extraction: projected } : {}), state });
      }
    }
    const selected: OrganizationQueue['items'] = [];
    for (const item of items.slice(input.offset, input.offset + input.limit)) {
      selected.push(item); if (Buffer.byteLength(json(selected)) > 80 * 1024) { selected.pop(); break; }
    }
    return { ready, awaitingExtraction, ...(batch ? { activeBatch: { id: batch.id, revision: batch.revision, manifestHash: batch.manifestHash, status: batch.status, candidateId: batch.candidateId, sourceCount: batch.sourceRefs.length } } : {}), items: selected, offset: input.offset, hasMore: input.offset + selected.length < items.length };
  }
  organizationBatch(value: OrganizationBatchInput, guard?: WriteGuard): OrganizationBatch {
    const input = organizationBatchSchema.parse(value);
    if (input.action === 'read') return this.stored<OrganizationBatch>('organization_batches', input.id);
    return this.write(input.operationId, { kind: 'organization.' + input.action, ...input }, guard, () => {
      if (input.action === 'cancel') {
        const batch = this.stored<OrganizationBatch>('organization_batches', input.id);
        if (batch.revision !== input.expectedRevision || !['open','staged'].includes(batch.status)) fail('CONFLICT', 'Organization batch changed or is already closed.');
        return this.cancelBatch(batch);
      }
      const existing = this.activeBatch();
      if (existing) {
        if (input.rulesText !== undefined && input.rulesText !== (existing.additionalRulesText ?? existing.rulesText)) fail('CONFLICT', 'Cancel the active batch before changing its rules.');
        if (input.sourceRefs !== undefined && json([...input.sourceRefs].sort((a,b)=>this.refKey(a).localeCompare(this.refKey(b)))) !== json(existing.sourceRefs)) fail('CONFLICT', 'Cancel the active batch before changing its source scope.');
        return existing;
      }
      const refs = input.sourceRefs ?? this.all(`SELECT e.source_id,e.id FROM extractions e JOIN active_source_versions s ON s.id=e.source_id
        WHERE e.id=(${CURRENT_EXTRACTION.replace('?', 's.id')})
        AND json_extract(e.data,'$.blockCount')>0 AND json_extract(e.data,'$.status') IN ('complete','partial')
        AND NOT EXISTS(SELECT 1 FROM organization_receipts r WHERE r.source_id=e.source_id AND r.extraction_id=e.id)
        ORDER BY e.rowid LIMIT 10`).map(row => ({ sourceVersionId: String(row.source_id), extractionId: String(row.id) }));
      if (!refs.length) fail('NOT_FOUND', 'No extracted sources are ready for organization.');
      const keys = new Set<string>();
      for (const ref of refs) {
        const source = this.source(ref.sourceVersionId), extraction = source.extraction;
        if (!extraction || extraction.id !== ref.extractionId || !extraction.blockCount || !['complete','partial'].includes(extraction.status)) fail('CONFLICT', 'Organization sources must name the latest usable extraction.');
        if (keys.has(this.refKey(ref))) fail('INVALID_INPUT', 'Duplicate organization source reference.'); keys.add(this.refKey(ref));
        if (this.one('SELECT 1 FROM organization_receipts WHERE source_id=? AND extraction_id=?', ref.sourceVersionId, ref.extractionId)) fail('CONFLICT', 'This extraction has already been organized.');
      }
      const sourceRefs = [...refs].sort((a,b)=>this.refKey(a).localeCompare(this.refKey(b)));
      const policy = this.policy({ action: 'read' });
      const baseline = 'Organize only the selected source evidence. Preserve exact citations, disclose incomplete extraction, distinguish claims from facts, and propose reviewable incremental Wiki changes.';
      const rulesText = [policy.purpose ? 'Knowledge purpose:\n' + policy.purpose : '', baseline, policy.rulesText, input.rulesText].filter(Boolean).join('\n\n');
      const rulesHash = hashBytes(rulesText), baseRevision = this.library().revision, createdAt = now();
      const batch: OrganizationBatch = { id: randomUUID(), revision: 1, baseRevision, sourceRefs, rulesText, rulesHash, additionalRulesText: input.rulesText ?? '', policyRevision: policy.revision, manifestHash: hashBytes(json({ sourceRefs, rulesHash, baseRevision, policyRevision: policy.revision })), status: 'open', createdAt, updatedAt: createdAt };
      this.saveBatch(batch); this.bump('organization.prepared', batch.id); return batch;
    });
  }
  private validateOrganization(binding: OrganizationBinding, payload: Candidate['payload'], baseRevision: number) {
    const batch = this.stored<OrganizationBatch>('organization_batches', binding.batchId);
    if (!['open','staged'].includes(batch.status) || batch.manifestHash !== binding.manifestHash || batch.baseRevision !== baseRevision) fail('CONFLICT', 'Organization scope, rules or base revision changed.');
    const allowed = new Set(batch.sourceRefs.map(ref => this.refKey(ref))), covered = new Set<string>();
    const evidence = new Set([...payload.pages.flatMap(page => page.citationIds), ...payload.relations.flatMap(rel => rel.anchorIds), ...(payload.resolution?.anchorIds ?? [])].map(id => { const anchor = this.stored<Anchor>('anchors', id); return this.refKey({ sourceVersionId: anchor.sourceVersionId, extractionId: anchor.extractionId }); }));
    for (const ref of binding.coveredRefs) {
      const key = this.refKey(ref);
      if (covered.has(key) || !allowed.has(key) || !evidence.has(key)) fail('INVALID_INPUT', 'Covered sources must be unique batch references with actual cited extraction evidence.');
      if (this.one('SELECT 1 FROM organization_receipts WHERE source_id=? AND extraction_id=?', ref.sourceVersionId, ref.extractionId)) fail('CONFLICT', 'This extraction has already been organized.');
      covered.add(key);
    }
  }
  graph(value: GraphInput): KnowledgeGraph {
    return this.readSnapshot(() => this.readGraph(value));
  }
  private readGraph(value: GraphInput): KnowledgeGraph {
    const input = graphSchema.parse(value);
    const pages = this.currentPages();
    const nodes: GraphNode[] = pages.map(p => ({ id: p.id, kind: 'page', title: p.title, revision: p.revision, category: p.category ?? 'other' }));
    for (const row of this.all('SELECT id FROM active_source_versions ORDER BY rowid DESC')) {
      const source = this.source(row.id);
      nodes.push({ id: source.id, kind: 'source', title: source.displayName ?? source.name, revision: source.revision, status: source.extraction?.status ?? 'pending' });
    }
    const edges: GraphEdge[] = this.all('SELECT data FROM relations').map(row => JSON.parse(row.data));
    for (const page of pages) {
      const refs = new Map<string, string[]>();
      for (const id of page.citationIds) { const anchor = this.stored<Anchor>('anchors', id); refs.set(anchor.sourceVersionId, [...(refs.get(anchor.sourceVersionId) ?? []), id]); }
      for (const [to, anchorIds] of refs) edges.push({ id: hashBytes(json([page.id, to, 'reference'])), from: page.id, to, kind: 'reference', anchorIds });
    }
    let selected = nodes;
    if (input.centerId) {
      const ids = new Set([input.centerId]);
      for (let depth = 0; depth < input.depth; depth++) { const before = new Set(ids); for (const e of edges) { if (before.has(e.from)) ids.add(e.to); if (before.has(e.to)) ids.add(e.from); } }
      selected = [...ids].flatMap(id => nodes.filter(n => n.id === id));
      if (!selected.length) fail('NOT_FOUND', 'Graph center was not found.');
    }
    const clipped = selected.slice(0, input.limit), visible = new Set(clipped.map(n => n.id));
    const result: KnowledgeGraph = { nodes: clipped, edges: [], truncated: selected.length > clipped.length };
    for (const edge of edges.filter(e => visible.has(e.from) && visible.has(e.to))) {
      result.edges.push(edge);
      if (result.edges.length > 2000 || Buffer.byteLength(json(result)) > 64 * 1024) { result.edges.pop(); result.truncated = true; }
    }
    return result;
  }
  changes(value: ChangesInput): ChangesResult {
    const input = changesSchema.parse(value);
    const rows = input.limit === 0 ? [] : this.all('SELECT * FROM changes WHERE sequence>? ORDER BY sequence LIMIT ?', input.afterSequence, input.limit + 1);
    const operation = input.operationId ? this.one('SELECT result FROM operations WHERE id=?', input.operationId) : undefined;
    const result: ChangesResult = { changes: rows.slice(0, input.limit).map(r => ({ sequence: Number(r.sequence), kind: r.kind, entityId: r.entity_id, revision: Number(r.revision), createdAt: r.created_at })), hasMore: rows.length > input.limit, ...(input.operationId ? { operation: { id: input.operationId, found: Boolean(operation), ...(operation ? { result: operationPreview(JSON.parse(operation.result)) } : {}) } } : {}) };
    // Preserve an exact operation receipt first; change history can be fetched
    // independently without operationId when the combined response is full.
    // The write preflight reserved room for future library metadata. Recovery
    // consumes that room when needed, using the actual transport limit.
    while (!this.withinResponseBudget('changes', result, 0)) {
      if (!result.changes.length) fail('LIMIT_EXCEEDED', 'Operation receipt exceeds the bounded response size.');
      result.changes.pop(); result.hasMore = true;
    }
    return result;
  }
  private getPack(id: string): EvidencePack {
    const pack = this.stored<EvidencePack>('packs', id);
    if (!pack.retained && Date.parse(pack.expiresAt) <= Date.now()) fail('EXPIRED', 'Temporary evidence pack has expired.');
    return pack;
  }
  evidence(value: EvidenceInput, guard?: WriteGuard): EvidencePack {
    const input = evidenceSchema.parse(value);
    if (input.action === 'read') return this.getPack(input.id!);
    return this.write(input.operationId!, { kind: 'evidence', ...input }, guard, () => {
      if (input.action === 'create') {
        const anchors = new Set(input.anchorIds);
        for (const ref of input.pageRefs) for (const id of this.page(ref.id, ref.revision).citationIds) anchors.add(id);
        for (const id of anchors) this.stored<Anchor>('anchors', id);
        const createdAt = now(), expiresAt = input.expiresAt ?? new Date(Date.now() + 7 * 86400000).toISOString();
        if (Date.parse(expiresAt) <= Date.now()) fail('INVALID_INPUT', 'Evidence expiry must be in the future.');
        const anchorIds = [...anchors].sort();
        const pack: EvidencePack = { id: randomUUID(), revision: 1, manifestHash: hashBytes(json({ pageRefs: input.pageRefs, anchorIds })), pageRefs: input.pageRefs, anchorIds, createdAt, expiresAt, retained: false };
        this.db.prepare('INSERT INTO packs VALUES(?,?)').run(pack.id, json(pack));
        this.bump('evidence.created', pack.id, pack.revision);
        return pack;
      }
      const previous = this.getPack(input.id!);
      const pack = { ...previous, retained: input.action === 'retain', revision: previous.revision + 1 };
      this.db.prepare('UPDATE packs SET data=? WHERE id=?').run(json(pack), pack.id);
      this.bump('evidence.' + input.action, pack.id, pack.revision);
      return pack;
    });
  }
  export(value: ExportInput): ExportResult {
    const input = exportSchema.parse(value);
    const pack = input.packId ? this.getPack(input.packId) : undefined;
    if (pack && input.pageRefs.length) fail('INVALID_INPUT', 'Choose an evidence pack or explicit page references, not both.');
    const refs = pack?.pageRefs ?? input.pageRefs;
    const pages = refs.map(ref => this.page(ref.id, ref.revision));
    const ids = new Set(pack?.anchorIds ?? pages.flatMap(page => page.citationIds));
    const anchors = [...ids].map(id => this.stored<Anchor>('anchors', id));
    const sources = [...new Set(anchors.map(a => a.sourceVersionId))].map(id => this.stored<SourceVersion>('source_versions', id));
    const text = input.format === 'json' ? JSON.stringify({ schemaVersion: 1, library: this.library(), ...(pack ? { pack } : {}), pages, anchors, sources }, null, 2) : pages.map(page => `# ${page.title}\n\n${page.markdown}`).join('\n\n---\n\n') + (anchors.length ? '\n\n## Fixed source evidence\n\n' + anchors.map(a => `### ${a.id}\n\nSource: ${a.sourceVersionId}\nExtraction: ${a.extractionId}\nSHA-256: ${a.quoteHash}\nLocator: ${json(a.locator)}\n\n${a.quote}`).join('\n\n') : '');
    if (Buffer.byteLength(json({ text })) > 96 * 1024) fail('LIMIT_EXCEEDED', 'Export is too large; choose fewer pages or anchors.');
    return { name: `knowledge.${input.format === 'json' ? 'json' : 'md'}`, mimeType: input.format === 'json' ? 'application/json' : 'text/markdown', text };
  }
  close(): void { if (this.closed) return; this.closed = true; this.db.close(); }
}
