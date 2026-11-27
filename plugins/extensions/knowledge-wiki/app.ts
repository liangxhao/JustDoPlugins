import './ui/styles.css';
import './ui/graph.css';
import './ui/collections.css';
import './ui/markdown.css';
import './ui/workspace.css';
import './ui/catalog-tree.css';
import './ui/graph-explorer.css';
import './ui/research-graph.css';
import './ui/home.css';

import { createAppContextPublisher, registerAppContextPreparation } from '../../../shared/app-context';
import { applySharedHeader, createApp, isReadOnlyAppView } from '../../../shared/app-presentation';
import { icon } from './ui/icons';
import { categoryMessages, messages, type Locale, type Message } from './ui/i18n';
import { z } from 'zod';
import { resultSchema, knowledgeRenameSchema, knowledgeCatalogUpdateSchema, pageCategorySchema, sourceFolderSchema, type CatalogUpdateResult, type KnowledgeCatalogUpdateInput, type KnowledgeResult, type Overview, type PageDetail, type SourceDetail, type Candidate, type KnowledgeGraph, type SearchResult, type SearchHit, type LibraryRef, type Anchor, type Locator, type InitialTarget } from './contracts';
import * as data from './ui/data';
import { drawGraph, createGraphState, type GraphHandle } from './ui/graph';
import { analyzeGraph, graphNodeType, type GraphAnalysis, type GraphType } from './ui/graph-analysis';
import { GraphExplorer, type GraphColorMode } from './ui/graph-explorer';
import { buildGraphResearchPrompt, type GraphResearchTarget } from './ui/graph-research';
import { ResearchGraphView } from './ui/research-graph';
import { researchDraftResultSchema, researchGraphSchema, researchListSchema, researchPublishedSchema, researchReceiptSchema, type ResearchGraph } from './research-contracts';
import { RenameDialog } from './ui/rename';
import { PageEditor } from './ui/page-editor';
import { WorkspaceShell } from './ui/workspace';
import { WikiCatalog, extractionStatusMessage } from './ui/catalog';
import { selectedFileBytes, IMPORT_MAX_BYTES } from './ui/files';
import { reading, sourceDetail, candidateDetail, candidateStatus, listRow, readerHeading, references, statusBadge, type ArticleRevisionView, type ReferenceView } from './ui/views';
import { OrganizationPanel } from './ui/organization';
import { KNOWLEDGE_VERSION } from './version';
import type { OrganizationBatch } from './contracts';
import type { KnowledgeBodyLinks, KnowledgeLinks, KnowledgeLinksInput } from './contracts';
import { LibraryTools } from './ui/library-tools';
import { UrlImportPanel } from './ui/url-import';
import { ArchivedInlineImages } from './ui/archived-inline-images';
import { ARCHIVED_IMAGE_MAX_BYTES, archivedImageMimeType } from './archived-image';
import { managedFileSchema, OPEN_MANAGED_FILE, originalPreview, PREPARE_MANAGED_FILE, RESOURCE_PREVIEW, safeOriginalFilename } from './source-preview';
import { buildExtractionPrompt } from './extraction-prompt';
import { sourceFormat } from './source-format';
import { searchTerms } from './search-terms';
import { deletionSummarySchema, idSchema, knowledgeEditSchema, type DeletionSummary } from './contracts';

const app = createApp({ name: 'Knowledge Wiki', version: KNOWLEDGE_VERSION }, { tools: {} });
const inlineImages = new ArchivedInlineImages(app);
const HOST_MODEL_CONTEXT = 'openai/modelContext';
const contextPublisher = createAppContextPublisher(app);
const events = new AbortController();
let disposed = false;
let locale: Locale = 'zh';
let tab: 'graph' | 'pages' | 'sources' | 'candidates' = 'graph';
let searchOpen = false;
let query = '';
let busy = false;
let feedback = '';
let feedbackError = false;
let generation = 0;
let library: LibraryRef | undefined;
let overview: Overview | undefined;
let graph: KnowledgeGraph | undefined;
type ResearchTarget = Extract<InitialTarget, { kind: 'research' }>;
let researchTarget: ResearchTarget | undefined;
let researchData: ResearchGraph | undefined;
let researchUnavailable = false;
let lastReadOnlyContext = false;
const researchPanel = new ResearchGraphView();
let searchResult: SearchResult | undefined;
let searchKind = '';
let catalogKind: 'page' | 'source' = 'page';
let catalogOpen = true;
let importProgress: { total: number; completed: number; current: string; cancelled: boolean } | undefined;
let pageDetail: PageDetail | undefined;
let pageLinks: KnowledgeLinks | undefined;
let bodyLinks: { owner: string; pageId: string; pageRevision: number; libraryRevision: number; direction: KnowledgeLinksInput['direction']; result?: KnowledgeBodyLinks; error?: string } | undefined;
let sourceData: SourceDetail | undefined;
const agentRequests = new Map<string, 'sending' | 'accepted' | 'unknown'>();
let manualAgentRequest: { dialog: HTMLDialogElement; current: () => boolean } | undefined;
let pendingPreview: { sourceId: string; libraryId: string; generation: number; controller: AbortController } | undefined;
let candidateData: Candidate | undefined;
let candidateReady = false;
let candidatePrevious = new Map<string, ArticleRevisionView>();
let candidateReferences: ReferenceView[] = [];
let candidateBatch: OrganizationBatch | undefined;
let candidateBatchSources: SourceDetail[] = [];
function clearCandidateReview() {
  candidateReady = false;
  candidatePrevious.clear();
  candidateReferences = [];
  candidateBatch = undefined;
  candidateBatchSources = [];
}
let selected: { kind: 'page' | 'source' | 'candidate'; id: string; revision?: number; extractionId?: string } | undefined;
let sharedReferenceKey: string | undefined;
let contextMayContainReference = false;
let pendingShare: Promise<void> | undefined;
let shareSequence = 0;
let fullReading = false;
let graphPreview = false;
let interactive = false;
const sourceReadingState = { key: '', page: 0 };
let graphDispose: GraphHandle | undefined;
let graphRequest = 0;
let graphLoading = false;
let graphType: GraphType | undefined;
let graphColor: GraphColorMode = 'type';
let graphToolsOpen = false;
let insightsOpen = false;
let insightMarks: readonly string[] = [];
const graphState = createGraphState();
let graphScope: { centerId: string; depth: 1 | 2 } | undefined;
let graphBeforeFocus: { graph: KnowledgeGraph; x: number; y: number; zoom: number } | undefined;
let writeBusy = false;
let libraryReadToken: number | undefined;
let overviewSequence: number | undefined;
const uncertainOperations = new Map<string, string>();
const pendingDeletions = new Map<string, { operationId: string; plan: DeletionSummary }>();
const pendingCreations = new Map<string, { operationId: string; id: string; title: string; markdown: string }>();
const pendingDiscards = new Map<string, { operationId: string; candidateId: string }>();
const pendingResearchPublications = new Map<string, { operationId: string; target: ResearchTarget }>();
const discardReceipt = z.object({ candidateId: idSchema, status: z.literal('cancelled'), pages: z.tuple([]), revision: z.number().int().nonnegative() }).strict();
const uncertainOperation = () => library ? uncertainOperations.get(library.id) : undefined;
const rememberUncertainOperation = (operationId?: string) => {
  if (!library) return;
  if (operationId) uncertainOperations.set(library.id, operationId);
  else uncertainOperations.delete(library.id);
};
let targetFocus = false;
let lastInitialKey = '';
let menuOpen = false;
const t = (key: Message) => messages[locale][key].replace('{limit}', String(IMPORT_MAX_BYTES / 1024 / 1024));
const el = <K extends keyof HTMLElementTagNameMap>(name: K, className?: string, text?: string) => {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const toolbar = el('header');
toolbar.dataset.appToolbar = '';
const title = el('h1');
title.dataset.appTitle = '';
toolbar.append(title);
const content = el('main');
content.dataset.appContent = '';
const status = el('p', 'status');
status.setAttribute('role', 'status');
const searchRow = el('div', 'search-row');
const searchInput = el('input');
searchInput.type = 'search';
searchInput.maxLength = 200;
searchRow.append(searchInput);
const searchSubmit = el('button', 'action'); searchSubmit.type = 'button'; searchRow.append(searchSubmit);
const view = el('section');
content.append(searchRow, status, view);
document.body.append(toolbar, content);
const workspace = new WorkspaceShell({
  container: content,
  onModeChange: () => { if (canShowWorkspace()) render(false); },
  onToggleCatalog: () => { catalogOpen = !catalogOpen; renderWorkspaceCatalog(); },
  onCloseDetail: closeReading,
});
workspace.element.hidden = true;
content.append(workspace.element);
const catalogTabs = el('div', 'wiki-catalog-tabs');
const catalogHeaderCount = el('div', 'wiki-catalog-header-count');
const catalogBody = el('div');
workspace.catalogHeaderContent.append(catalogTabs, catalogHeaderCount);
workspace.catalog.append(catalogBody);
const catalog = new WikiCatalog({
  request: args => call('knowledge_list', args),
  groups: args => call('knowledge_groups', args),
  library: () => library?.id,
  t, locale: () => locale,
  blocked: () => writeBusy || isReadOnlyAppView(app),
  canWrite: () => Boolean(library) && !deletionBlocked(),
  choose: (kind, id) => void choose(kind, id),
  remove: (kind, id) => void openDelete(kind, id),
  createPage: openNewEditor,
});
const graphExplorer = new GraphExplorer({
  t,
  onType: type => { graphType = type; insightMarks = []; render(); },
  onColor: color => { graphColor = color; render(); },
  onLocate: locateGraphNode,
  onToggleInsights: open => { insightsOpen = open; if (!open) insightMarks = []; render(); },
  onInsight: ids => { insightMarks = ids; graphDispose?.markInsights(ids); },
  onResearch: target => void researchGraphNode(target),
  researchAction: graphResearchAction,
});
const fileInput = el('input'); fileInput.type = 'file'; fileInput.hidden = true; document.body.append(fileInput);
fileInput.multiple = true;
function pickImport(folder = false) {
  if (writeBusy || uncertainOperation() || organization.blocksWrites() || libraryTools.blocksWrites()) return;
  fileInput.toggleAttribute('webkitdirectory', folder);
  fileInput.click();
}
const searchKinds = el('select'); searchKinds.setAttribute('aria-label', 'Search scope'); searchRow.insertBefore(searchKinds, searchSubmit);
const importStatus = el('div', 'import-progress'); importStatus.hidden = true; content.insertBefore(importStatus, view);
const historyDialog = el('dialog', 'history-dialog'); document.body.append(historyDialog);
let historyVersion = 0;
historyDialog.addEventListener('close', () => { historyVersion++; });
const menu = el('div', 'action-menu'); menu.id = 'knowledge-actions'; menu.hidden = true; document.body.append(menu);
class BusinessError extends Error {
  constructor(message: string, readonly code?: string, readonly path?: (string | number)[]) { super(message); }
}
const organization: OrganizationPanel = new OrganizationPanel({
  app, call, library: () => library, locale: () => locale,
  rejected: error => error instanceof BusinessError,
  blocked: () => writeBusy || Boolean(uncertainOperation()) || libraryTools.blocksWrites(),
  summary: value => { if (overview) overview.organization = value; renderToolbar(); },
  review: id => { tab = 'candidates'; void choose('candidate', id); },
  changed: () => render(),
});
const libraryTools: LibraryTools = new LibraryTools({
  app, call, library: () => library, locale: () => locale,
  rejected: error => error instanceof BusinessError,
  blocked: () => writeBusy || Boolean(uncertainOperation()) || organization.blocksWrites(),
  changed: () => render(),
  openPage: (id, revision) => void choose('page', id, revision),
  openSource: id => void choose('source', id),
});
const urlImport = new UrlImportPanel({ app, library: () => library, locale: () => locale });
const renameDialog = new RenameDialog(t);
const pageEditor = new PageEditor(t);

async function call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<KnowledgeResult> {
  if (disposed) throw new Error('CLOSED');
  const response = await app.callServerTool({ name, arguments: args }, signal ? { signal } : undefined);
  if (disposed) throw new Error('CLOSED');
  if (response.isError) {
    const failure = z.object({ state: z.enum(['rejected', 'unknown']), error: z.object({ message: z.string().max(1000), code: z.string().max(80).optional(), path: z.array(z.union([z.string(), z.number()])).optional() }) }).safeParse(response.structuredContent);
    if (failure.success && failure.data.state === 'rejected') {
      const { message, code, path } = failure.data.error;
      throw new BusinessError(message, code, path);
    }
    throw new Error(t('unknown'));
  }
  return resultSchema.parse(response.structuredContent);
}
function acceptLibrary(value: LibraryRef) {
  if (library && library.id !== value.id) {
    renameDialog.close();
    pageEditor.resetLibrary(); historyDialog.close(); historyVersion++;
    organization.resetLibrary(); libraryTools.resetLibrary(); urlImport.resetLibrary();
    bodyLinks = undefined; manualAgentRequest?.dialog.close();
    overview = undefined; overviewSequence = undefined; graph = undefined; searchResult = undefined; selected = undefined;
    clearResearch();
    pageDetail = undefined; sourceData = undefined; candidateData = undefined; query = ''; searchInput.value = '';
    clearCandidateReview();
    pageLinks = undefined; graphScope = undefined; graphBeforeFocus = undefined; graphState.positions.clear(); graphState.x = 0; graphState.y = 0; graphState.zoom = 1; graphState.signature = '';
    catalog.reset(); catalogKind = 'page'; catalogOpen = true; searchKind = '';
    mountedCatalog = undefined; catalogScroll.page = catalogScroll.source = 0; readingKey = ''; readingScroll = 0; graphPreview = false;
    graphRequest++; graphLoading = false;
    graphType = undefined; graphColor = 'type'; graphToolsOpen = insightsOpen = false; insightMarks = []; graphExplorer.reset();
  }
  library = value;
}
async function read<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>, token: number): Promise<T | undefined> {
  const owner = library?.id;
  const response = await call(name, args);
  if (disposed || token !== generation) return;
  if (owner && response.library.id !== owner && !(name === 'knowledge_read' && args.kind === 'library')) throw new BusinessError(t('error'));
  const value = schema.parse(response.data); acceptLibrary(response.library); return value;
}
function overviewTotal(value: Overview, kind: 'page' | 'source' | 'candidate') {
  return value.totals[kind === 'page' ? 'pages' : kind === 'source' ? 'sources' : 'candidates'];
}
function adoptOverview(value: Overview) {
  const sequence = library?.changeSequence;
  if (overview && overviewSequence !== sequence) catalog.invalidate();
  overview = value;
  overviewSequence = sequence;
  for (const kind of ['page', 'source', 'candidate'] as const) {
    if (overviewTotal(value, kind) === 0) catalog.seedEmpty(kind);
  }
}
async function runRead(work: (token: number) => Promise<void>, isLibraryRead = false) {
  if (disposed || writeBusy) return;
  const token = ++generation;
  if (isLibraryRead) libraryReadToken = token;
  busy = true; feedback = ''; feedbackError = false; render();
  try { await work(token); }
  catch (error) { if (token === generation && !disposed) setFeedback(error instanceof Error ? error.message : t('error'), true); }
  finally {
    if (libraryReadToken === token) libraryReadToken = undefined;
    if (token === generation && !disposed) { busy = false; render(); }
  }
}
async function loadLibrary(deletion?: DeletionSummary) {
  if (disposed || writeBusy || libraryReadToken === generation || isReadOnlyAppView(app)) return;
  let deletionOwner = deletion ? library?.id : undefined;
  const refreshGraph = ++graphRequest;
  graphLoading = false;
  await runRead(async token => {
    let discardedOwner: string | undefined;
    const pendingOperation = uncertainOperation();
    const owner = library?.id;
    const publication = owner ? pendingResearchPublications.get(owner) : undefined;
    if (owner && publication && publication.operationId === pendingOperation) {
      try { await recoverResearchPublication(owner, publication, token); }
      catch { if (token === generation && !disposed) setFeedback(t('unknown'), true); }
      if (token !== generation || disposed) return;
    } else if (pendingOperation) {
      const checked = await call('knowledge_changes', { operationId: pendingOperation, limit: 0 });
      if (token !== generation || disposed) return;
      const state = z.object({ operation: z.object({ id: z.string(), found: z.boolean(), result: z.unknown().optional() }).optional() }).parse(checked.data);
      if (!state.operation?.found) { setFeedback(t('unknown'), true); return; }
      const pending = owner && pendingDeletions.get(owner);
      if (pending && pending.operationId === pendingOperation) {
        if (checked.type !== 'changes' || checked.library.id !== owner || state.operation.id !== pendingOperation || !matchesDeletion(pending.plan, state.operation.result)) throw new Error(t('unknown'));
        pendingDeletions.delete(owner);
        deletion = pending.plan;
        deletionOwner = owner;
      }
      const created = owner && pendingCreations.get(owner);
      if (created && created.operationId === pendingOperation) {
        if (checked.type !== 'changes' || checked.library.id !== owner || state.operation.id !== pendingOperation || !matchSavedPage(state.operation.result, created, 1)) throw new Error(t('unknown'));
        pendingCreations.delete(owner); pageEditor.clearNewDraft(owner); catalog.invalidate();
      }
      const discarded = owner && pendingDiscards.get(owner);
      if (discarded && discarded.operationId === pendingOperation) {
        if (checked.type !== 'changes' || checked.library.id !== owner || state.operation.id !== pendingOperation || !matchesDiscard(state.operation.result, discarded.candidateId, checked.library.revision)) throw new Error(t('unknown'));
        pendingDiscards.delete(owner); adoptDiscard(discarded.candidateId);
        discardedOwner = owner;
      }
      rememberUncertainOperation();
    }
    if (deletion) adoptDeletion(deletion);
    let value: Overview | undefined;
    try { value = await read('knowledge_read', { kind: 'library' }, data.overview, token); }
    catch (error) {
      const rateLimited = error instanceof Error && /(?:^|:\s*)MCP App request rate limit reached$/i.test(error.message.trim());
      throw new BusinessError(t(rateLimited ? 'libraryRateLimited' : 'libraryReadFailed'));
    }
    if (!value) return;
    if (deletionOwner !== library?.id) deletion = undefined;
    if (value) {
      adoptOverview(value);
      if (graphScope && graphRequest === refreshGraph) {
        const scope = graphScope;
        try {
          const focused = await read('knowledge_graph', { ...scope, limit: 40 }, data.graph, token);
          if (focused && graphRequest === refreshGraph && graphScope === scope) {
            graph = focused;
            if (graphBeforeFocus) graphBeforeFocus.graph = value.graph;
          }
        } catch (error) {
          if (!(error instanceof BusinessError && error.code === 'NOT_FOUND')) throw error;
          if (token === generation && graphRequest === refreshGraph && graphScope === scope) {
            graphScope = undefined; graphBeforeFocus = undefined; graph = value.graph;
          }
        }
      } else if (!graph || graphRequest === refreshGraph) graph = value.graph;
    }
    const target = selected;
    if (target?.kind === 'page') {
      const { id, revision } = target;
      try {
        const current = await read('knowledge_read', { kind: 'page', id, ...(revision === undefined ? {} : { revision }) }, data.pageDetail, token);
        if (!current || target !== selected) return;
        if (current.page.id !== id || (revision !== undefined && current.page.revision !== revision)) throw new BusinessError(t('error'));
        pageDetail = current;
        if (current.removed) pageLinks = undefined; else await loadLinks(id, token);
      } catch (error) {
        if (!(error instanceof BusinessError && error.code === 'NOT_FOUND')) throw error;
        if (target === selected && token === generation) { clearDeletedReader(); catalog.invalidate(); }
      }
    } else if (target?.kind === 'source') {
      const { id, extractionId } = target;
      try {
        const current = await read('knowledge_read', { kind: 'source', id, ...(extractionId === undefined ? {} : { extractionId }) }, data.sourceDetail, token);
        if (!current || target !== selected) return;
        if (current.source.id !== id || (extractionId !== undefined && current.extraction?.id !== extractionId)) throw new BusinessError(t('error'));
        sourceData = current;
      } catch (error) {
        if (!(error instanceof BusinessError && error.code === 'NOT_FOUND')) throw error;
        if (target === selected && token === generation) { clearDeletedReader(); catalog.invalidate(); catalog.clearRemovedSource(id); }
      }
    } else if (target?.kind === 'candidate') {
      const current = await read('knowledge_read', { kind: 'candidate', id: target.id }, data.candidate, token);
      if (!current || target !== selected) return;
      if (current.id !== target.id) throw new BusinessError(t('error'));
      await hydrateCandidate(current, token);
    }
    if (token !== generation || disposed) return;
    if (!searchResult && (!fullReading || workspaceActive())) {
      const kind = workspaceActive() ? catalogKind : collectionKind();
      if (kind && (!workspaceActive() || catalogOpen) && overviewTotal(value, kind) > 0) catalog.refresh(kind);
    }
    if (value && tab === 'graph' && !fullReading && (!selected || selected.kind === 'candidate')) {
      const firstPage = value.pages[0];
      if (firstPage) {
        const detail = await read('knowledge_read', { kind: 'page', id: firstPage.id, revision: firstPage.revision }, data.pageDetail, token);
        if (detail) { pageDetail = detail; selected = { kind: 'page', id: firstPage.id, revision: firstPage.revision }; }
      }
    }
    if (deletion && token === generation) setFeedback(t('deletedItem'));
    if (discardedOwner && library?.id === discardedOwner && token === generation) setFeedback(t('candidateDiscarded'));
  }, true);
}
function clearResearch() {
  researchTarget = undefined;
  researchData = undefined;
  researchUnavailable = false;
  researchPanel.clear();
}
function exitResearch() {
  if (writeBusy || isReadOnlyAppView(app)) return;
  clearResearch();
  lastInitialKey = '';
  targetFocus = false;
  void loadLibrary();
}
async function loadResearchGraph(target: ResearchTarget, owner: string, token: number) {
  if (isReadOnlyAppView(app)) return;
  let response: KnowledgeResult;
  try { response = await call('research_graph_read', { id: target.id, version: target.version }); }
  catch (error) {
    if (token === generation && !disposed && researchTarget === target && library?.id === owner && !isReadOnlyAppView(app) &&
        error instanceof BusinessError && (error.code === 'CONFLICT' || error.code === 'NOT_FOUND')) {
      researchUnavailable = true;
      throw new BusinessError(t('researchUnavailable'), error.code, error.path);
    }
    throw error;
  }
  if (disposed || token !== generation || researchTarget !== target || library?.id !== owner || isReadOnlyAppView(app)) return;
  if (response.type !== 'research_graph' || response.library.id !== owner) throw new BusinessError(t('error'));
  const value = researchGraphSchema.parse(response.data);
  if (value.id !== target.id || value.version !== target.version || (researchData?.status === 'published' && value.status !== 'published'))
    throw new BusinessError(t('error'));
  researchData = value;
  researchUnavailable = false;
  acceptLibrary(response.library);
}
function checkedResearchPublication(value: unknown, target: ResearchTarget) {
  const receipt = researchPublishedSchema.parse(value);
  if (receipt.id !== target.id || receipt.version !== target.version || receipt.target.id !== target.id || receipt.target.version !== target.version)
    throw new Error(t('unknown'));
  return receipt;
}
async function recoverResearchPublication(owner: string, pending: { operationId: string; target: ResearchTarget }, token: number) {
  const response = await call('knowledge_changes', { operationId: pending.operationId, limit: 0 });
  if (disposed || token !== generation || library?.id !== owner) return;
  const state = z.object({ operation: z.object({ id: idSchema, found: z.boolean(), result: z.unknown().optional() }).optional() }).parse(response.data);
  if (response.type !== 'changes' || response.library.id !== owner || !state.operation?.found || state.operation.id !== pending.operationId)
    throw new Error(t('unknown'));
  const receipt = checkedResearchPublication(state.operation.result, pending.target);
  pendingResearchPublications.delete(owner);
  rememberUncertainOperation();
  acceptLibrary(response.library);
  return receipt;
}
async function refreshResearch(latest = false) {
  const original = researchTarget, owner = library?.id;
  if (!original || !owner || isReadOnlyAppView(app)) return;
  await runRead(async token => {
    let target = original;
    if (latest) {
      const response = await call('research_draft', { action: 'read', id: original.id });
      if (disposed || token !== generation || researchTarget !== original || library?.id !== owner || isReadOnlyAppView(app)) return;
      const receipt = researchDraftResultSchema.parse(response.data);
      if (response.type !== 'research_draft' || response.library.id !== owner || receipt.status === 'list' || receipt.id !== original.id ||
          receipt.version < original.version || receipt.target.id !== original.id || receipt.target.version !== receipt.version)
        throw new BusinessError(t('error'));
      if (receipt.version !== original.version) { clearResearch(); researchTarget = target = receipt.target; }
    }
    const pending = pendingResearchPublications.get(owner);
    let verifiedCurrent = false, unresolved = false;
    if (pending) {
      try {
        const receipt = await recoverResearchPublication(owner, pending, token);
        verifiedCurrent = Boolean(receipt && receipt.id === target.id && receipt.version === target.version);
        if (receipt && verifiedCurrent && researchData) researchData = { ...researchData, status: 'published', wikiRevision: receipt.wikiRevision };
      } catch { unresolved = true; }
      if (disposed || token !== generation || researchTarget !== target || library?.id !== owner) return;
    }
    try {
      await loadResearchGraph(target, owner, token);
      if (disposed || token !== generation) return;
      if (verifiedCurrent) setFeedback(t('researchPublished'));
      if (unresolved) setFeedback(t('unknown'), true);
    } catch (error) {
      if (!verifiedCurrent || disposed || token !== generation) throw error;
      setFeedback(t('researchRefreshFailed'));
    }
  });
}
async function publishResearch() {
  const target = researchTarget, current = researchData, owner = library?.id;
  if (!target || !current?.nodes.length || current.status !== 'draft' || !owner || disposed || busy || writeBusy ||
      researchUnavailable || current.missingSources.length || uncertainOperation() || organization.blocksWrites() ||
      libraryTools.blocksWrites() || isReadOnlyAppView(app)) return;
  const token = ++generation, operationId = crypto.randomUUID();
  writeBusy = busy = true; feedback = ''; render();
  let committed = false;
  try {
    const response = await call('research_publish', { id: target.id, version: target.version, operationId });
    if (disposed || token !== generation || researchTarget !== target || library?.id !== owner) return;
    if (response.type !== 'research_published' || response.library.id !== owner) throw new Error(t('unknown'));
    const receipt = checkedResearchPublication(response.data, target);
    committed = true;
    researchData = { ...current, status: 'published', wikiRevision: receipt.wikiRevision };
    acceptLibrary(response.library); catalog.invalidate();
    setFeedback(t('researchPublished'));
    await loadResearchGraph(target, owner, token);
  } catch (error) {
    if (!disposed && token === generation) {
      if (committed) setFeedback(t('researchRefreshFailed'));
      else if (error instanceof BusinessError) {
        researchUnavailable = error.code === 'NOT_FOUND' ||
          (error.code === 'CONFLICT' && (error.path?.[0] === 'version' || error.path?.[0] === 'sourceIds'));
        setFeedback(researchUnavailable ? t('researchUnavailable') : error.message, true);
      }
      else {
        pendingResearchPublications.set(owner, { operationId, target });
        rememberUncertainOperation(operationId); setFeedback(t('unknown'), true);
      }
    }
  } finally {
    if (!disposed && token === generation) { writeBusy = busy = false; render(); }
  }
}
async function activateResearch(target: ResearchTarget) {
  if (researchTarget?.id !== target.id || researchTarget.version !== target.version) clearResearch();
  researchTarget = target;
  targetFocus = true;
  selected = undefined; pageDetail = undefined; sourceData = undefined; candidateData = undefined;
  clearCandidateReview(); searchResult = undefined; searchOpen = false; fullReading = false; tab = 'graph';
  graphScope = undefined; graphBeforeFocus = undefined;
  if (isReadOnlyAppView(app)) render();
  else await refreshResearch();
}
async function searchKnowledge(offset = 0) {
  const requestedQuery = query.trim();
  if (requestedQuery !== searchResult?.query) offset = 0;
  if (!requestedQuery) { searchResult = undefined; render(); return; }
  graphRequest++; graphLoading = false; graphPreview = false;
  insightsOpen = false; insightMarks = [];
  await runRead(async token => {
    const value = await read('knowledge_search', { query: requestedQuery, match: 'all', ...(searchKind ? { kinds: [searchKind] } : {}), offset, limit: 20 }, data.search, token);
    if (value) { searchResult = value; selected = undefined; fullReading = false; }
  });
}
function collectionKind() { return tab === 'pages' ? 'page' : tab === 'sources' ? 'source' : tab === 'candidates' ? 'candidate' : undefined; }
function canShowWorkspace() { return tab === 'graph' && Boolean(library) && !targetFocus && !searchResult; }
function workspaceActive() { return workspace.mode !== 'compact' && canShowWorkspace(); }
async function loadLinks(pageId: string, token: number, offset = 0) {
  const value = await read('knowledge_links', { pageId, direction: 'both', offset, limit: 20 }, data.links, token);
  if (!value || token !== generation) return;
  if (value.page.id !== pageId || value.offset !== offset) throw new BusinessError(t('error'));
  pageLinks = value;
}
async function loadBodyLinks(page: PageDetail['page'], direction: KnowledgeLinksInput['direction'] = 'both', append = false) {
  const owner = library;
  if (!owner || busy || writeBusy || selected?.kind !== 'page' || selected.id !== page.id) return;
  const previous = append ? bodyLinks?.result : undefined;
  const request: NonNullable<typeof bodyLinks> = { owner: owner.id, pageId: page.id, pageRevision: page.revision, libraryRevision: owner.revision, direction, result: previous };
  bodyLinks = request;
  const offset = previous ? previous.offset + previous.items.length : 0;
  const active = document.activeElement;
  const focus = active?.closest('.article-links');
  await runRead(async token => {
    try {
      const response = await call('knowledge_graph', { mode: 'body_links', pageId: page.id, direction, offset, limit: 20 });
      if (token !== generation || bodyLinks !== request || disposed) return;
      const next = data.bodyLinks.parse(response.data);
      if (response.type !== 'body_links' || response.library.id !== owner.id || next.page.id !== page.id || next.offset !== offset ||
          next.items.some(link => (direction !== 'both' && direction !== link.direction) ||
            (link.direction === 'in' ? link.to?.id !== page.id : link.from.id !== page.id))) throw new BusinessError(t('error'));
      if (next.page.revision !== page.revision || response.library.revision !== next.libraryRevision || (previous && previous.libraryRevision !== next.libraryRevision)) {
        request.error = t('articleLinksChanged'); request.result = undefined; return;
      }
      acceptLibrary(response.library);
      request.libraryRevision = next.libraryRevision;
      request.result = previous ? { ...next, offset: previous.offset, items: [...previous.items, ...next.items] } : next;
    } catch (error) {
      if (token === generation && bodyLinks === request && !disposed) {
        request.error = error instanceof BusinessError && error.code === 'NOT_FOUND' ? t('articleLinksChanged') : t('articleLinksUnavailable');
      }
    }
  });
  if (bodyLinks === request && !request.result && !request.error) bodyLinks = undefined;
  if (focus && document.activeElement === document.body && bodyLinks === request) {
    const selector = active instanceof HTMLButtonElement && active.dataset.articleLinkDirection !== undefined
      ? `[data-article-link-direction="${direction}"]` : '.article-links-toggle';
    readingSurface?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
  }
}
async function loadPageReferences() {
  const current = pageDetail;
  if (!current?.hasMore || busy || writeBusy) return;
  await runRead(async token => {
    const offset = current.offset + current.anchors.length;
    const next = await read('knowledge_read', { kind: 'page', id: current.page.id, revision: current.page.revision, offset }, data.pageDetail, token);
    if (!next) return;
    if (next.page.id !== current.page.id || next.page.revision !== current.page.revision || next.offset !== offset) throw new BusinessError(t('error'));
    pageDetail = { ...current, anchors: [...current.anchors, ...next.anchors], sources: [...new Map([...current.sources, ...next.sources].map(source => [source.id, source])).values()], hasMore: next.hasMore };
  });
}
async function focusGraph(depth: 1 | 2 = 1, explicitCenter?: string) {
  const centerId = explicitCenter ?? (selected?.kind !== 'candidate' ? selected?.id : undefined);
  const previous = graph ?? overview?.graph;
  const owner = library?.id;
  if (!centerId || !owner || writeBusy || disposed) return;
  const request = ++graphRequest;
  graphLoading = true;
  const camera = { x: graphState.x, y: graphState.y, zoom: graphState.zoom };
  render();
  try {
    const result = await call('knowledge_graph', { centerId, depth, limit: 40 });
    if (disposed || graphRequest !== request || library?.id !== owner || writeBusy) return;
    if (result.library.id !== owner || result.type !== 'graph') throw new BusinessError(t('error'));
    const value = data.graph.parse(result.data);
    if (!value.nodes.some(node => node.id === centerId)) throw new BusinessError(t('error'));
    if (!graphScope && previous) graphBeforeFocus = { graph: previous, ...camera };
    if (!workspaceActive()) fullReading = false;
    graphScope = { centerId, depth }; graph = value; tab = 'graph'; searchResult = undefined;
    insightMarks = [];
    graphState.x = 0; graphState.y = 0; graphState.zoom = 1;
  } catch (error) {
    if (graphRequest === request && !disposed) setFeedback(error instanceof Error ? error.message : t('error'), true);
  } finally {
    if (graphRequest === request && !disposed) { graphLoading = false; render(); }
  }
}
function returnGraph() {
  graphRequest++; graphLoading = false;
  insightMarks = [];
  if (graphBeforeFocus) { graph = graphBeforeFocus.graph; graphState.x = graphBeforeFocus.x; graphState.y = graphBeforeFocus.y; graphState.zoom = graphBeforeFocus.zoom; }
  else { graph = undefined; void loadLibrary(); }
  graphBeforeFocus = undefined; graphScope = undefined; render();
}
function currentLinksView(revision: number) {
  const links = pageLinks;
  if (!links || (!links.items.length && !links.offset)) return;
  const section = el('section', 'current-links');
  section.append(el('h3', undefined, t(links.page.revision === revision ? 'currentLinks' : 'latestLinks')));
  for (const link of links.items) {
    const other = link.direction === 'in' ? link.from : link.to;
    const row = listRow(other.title, `${t(link.kind)} · ${t(link.direction === 'in' ? 'incoming' : 'outgoing')}`, 'pages', () => void choose('page', other.id, other.revision));
    section.append(row);
    if (link.anchorIds.length) {
      const evidence = el('details'); evidence.append(el('summary', 'meta', `${t('references')} · ${link.anchorIds.length}`));
      for (const [index, id] of link.anchorIds.entries()) {
        const label = link.anchorIds.length === 1 ? t('openReference') : `${t('references')} ${index + 1}`;
        const button = el('button', 'pill', label); button.type = 'button'; button.dataset.referenceId = id;
        button.addEventListener('click', () => void runRead(async token => {
          const anchor = await read('knowledge_read', { kind: 'anchor', id }, data.anchor, token);
          if (anchor) await choose('source', anchor.sourceVersionId, undefined, true, anchor.extractionId);
        })); evidence.append(button);
      }
      section.append(evidence);
    }
  }
  if (links.offset > 0 || links.hasMore) {
    const controls = el('div', 'reader-actions');
    const turnPage = (label: 'previousPage' | 'nextPage', offset: number) => {
      const control = action(label, () => void runRead(token => loadLinks(links.page.id, token, offset)));
      control.disabled = busy || writeBusy;
      controls.append(control);
    };
    if (links.offset > 0) turnPage('previousPage', Math.max(0, links.offset - 20));
    if (links.hasMore && links.items.length) turnPage('nextPage', links.offset + links.items.length);
    section.append(controls);
  }
  return section;
}
function bodyLinksView(page: PageDetail['page']) {
  const section = el('section', 'article-links');
  const current = bodyLinks && bodyLinks.owner === library?.id && bodyLinks.pageId === page.id
    && bodyLinks.pageRevision === page.revision && bodyLinks.libraryRevision === library?.revision ? bodyLinks : undefined;
  const toggle = button('articleBodyLinks', () => {
    if (!current) { void loadBodyLinks(page); return; }
    const focus = document.activeElement === toggle;
    bodyLinks = undefined; render();
    if (focus) readingSurface?.querySelector<HTMLButtonElement>('.article-links-toggle')?.focus({ preventScroll: true });
  }, 'copyArticleLink');
  toggle.classList.add('article-links-toggle');
  toggle.append(el('span', undefined, t('articleBodyLinks')));
  toggle.setAttribute('aria-expanded', String(Boolean(current)));
  toggle.disabled = busy || writeBusy;
  const header = el('div', 'article-links-header'); header.append(toggle); section.append(header);
  if (!current) return section;
  const filters = el('div', 'article-links-filters');
  filters.setAttribute('role', 'group'); filters.setAttribute('aria-label', t('articleLinkDirection'));
  for (const [direction, label] of [['both', 'all'], ['out', 'articleOutLinks'], ['in', 'articleBacklinks']] as const) {
    const filter = action(label, () => { if (direction !== current.direction) void loadBodyLinks(page, direction); });
    filter.className = 'pill'; filter.disabled = busy || writeBusy;
    filter.setAttribute('aria-pressed', String(direction === current.direction));
    filter.dataset.articleLinkDirection = direction; filters.append(filter);
  }
  section.append(filters);
  if (current.error) {
    section.append(el('p', 'meta', current.error));
    const retry = action('refresh', () => void loadBodyLinks(page, current.direction));
    retry.disabled = busy || writeBusy; section.append(retry);
  }
  if (!current.result) {
    if (busy) section.append(el('p', 'meta', t('loading')));
    return section;
  }
  const { items, hasMore } = current.result;
  if (items.some(link => link.status !== 'resolved')) {
    const edit = button('editMarkdown', openEditor, 'rename');
    edit.disabled = busy || deletionBlocked(); header.append(edit);
  }
  if (!items.length) section.append(el('p', 'meta', t('noArticleBodyLinks')));
  for (const link of items) {
    const other = link.direction === 'in' ? link.from : link.to;
    const count = link.occurrences > 1 ? ` · ×${link.occurrences}` : '';
    if (link.status === 'resolved' && other) {
      const alias = link.direction === 'out' && link.label !== other.title ? ` · ${link.label}` : '';
      const row = listRow(other.title, t(link.direction === 'in' ? 'incoming' : 'outgoing') + alias + count, 'pages', () => void choose('page', other.id, other.revision));
      row.disabled = busy || writeBusy; section.append(row);
    } else {
      const row = el('div', 'article-link-issue');
      const target = el('span', undefined, link.label === link.target.value ? link.label : `${link.label} · ${link.target.value}`);
      const badge = statusBadge(t(link.status === 'ambiguous' ? 'wikiLinkAmbiguous' : 'wikiLinkMissing'), 'partial', true);
      row.append(badge, target, el('span', 'meta', t(link.status === 'ambiguous' ? 'articleLinkAmbiguous' : 'articleLinkMissing') + count));
      section.append(row);
    }
  }
  if (hasMore && items.length < 200 && !current.error) {
    const more = action('loadMore', () => void loadBodyLinks(page, current.direction, true));
    more.disabled = busy || writeBusy; section.append(more);
  } else if (hasMore) section.append(el('p', 'meta', t('moreResults')));
  return section;
}
function locatorLabel(locator: Locator) {
  switch (locator.kind) {
    case 'pdf': return `PDF · ${locale === 'zh' ? '第' : 'p.'}${locator.page}${locale === 'zh' ? '页' : ''}`;
    case 'docx': return `Word · ${locale === 'zh' ? `第 ${locator.paragraph} 段` : `Paragraph ${locator.paragraph}`}`;
    case 'slide': return `PPT · ${locator.slide}${locator.notes ? ` · ${locale === 'zh' ? '备注' : 'notes'}` : ''}`;
    case 'table': return `${locator.sheet} · ${locator.range}`;
    case 'text': {
      const single = locator.startLine === locator.endLine;
      const range = single ? String(locator.startLine) : `${locator.startLine}–${locator.endLine}`;
      return locale === 'zh' ? `第 ${range} 行` : `${single ? 'Line' : 'Lines'} ${range}`;
    }
    case 'web': return `${locator.heading || (locale === 'zh' ? '网页' : 'Web')} · ¶${locator.paragraph}`;
    case 'json': return locator.pointer || '/';
    case 'unlocated': return locator.description;
  }
}
const anchorView = (anchor: Anchor): ReferenceView => ({ sourceId: anchor.sourceVersionId, extractionId: anchor.extractionId, label: `${locatorLabel(anchor.locator)}${anchor.quoteTruncated || anchor.locatorTruncated ? (locale === 'zh' ? ' · 摘录' : ' · excerpt') : ''}`, excerpt: `${anchor.quote}${anchor.quoteTruncated ? '…' : ''}` });
const chooseReference = (id: string, extractionId?: string) => void choose('source', id, undefined, true, extractionId);
async function choose(kind: 'page' | 'source' | 'candidate', id: string, revision?: number, open = true, extractionId?: string) {
  if (writeBusy || disposed) return;
  historyVersion++; historyDialog.close();
  insightsOpen = false; insightMarks = [];
  selected = { kind, id, revision, extractionId }; fullReading = open; graphPreview = !open && tab === 'graph';
  pageDetail = undefined; pageLinks = undefined; sourceData = undefined; candidateData = undefined;
  clearCandidateReview();
  await runRead(async token => {
    if (kind === 'page') {
      const value = await read('knowledge_read', { kind, id, ...(revision ? { revision } : {}) }, data.pageDetail, token);
      if (value && token === generation && selected?.id === id) {
        if (value.page.id !== id || (revision !== undefined && value.page.revision !== revision)) throw new BusinessError(t('error'));
        pageDetail = value; if (!value.removed) await loadLinks(id, token);
      }
    }
    if (kind === 'source') {
      const value = await read('knowledge_read', { kind, id, ...(extractionId ? { extractionId } : {}) }, data.sourceDetail, token);
      if (value && token === generation && selected?.id === id) {
        if (value.source.id !== id || (extractionId !== undefined && value.extraction?.id !== extractionId)) throw new BusinessError(t('error'));
        sourceData = value;
      }
    }
    if (kind === 'candidate') {
      const candidate = await read('knowledge_read', { kind, id }, data.candidate, token);
      if (!candidate) return;
      await hydrateCandidate(candidate, token);
    }
  });
}
async function hydrateCandidate(candidate: Candidate, token: number) {
      if (disposed || token !== generation) return;
      candidateData = candidate;
      clearCandidateReview();
      if (candidate.organization) {
        const response = await call('organization_batch', { action: 'read', id: candidate.organization.batchId });
        if (disposed || token !== generation) return;
        const batch = data.organizationBatch.parse(response.data);
        if (response.library.id !== library?.id || batch.id !== candidate.organization.batchId || batch.manifestHash !== candidate.organization.manifestHash || candidate.organization.coveredRefs.some(ref => !batch.sourceRefs.some(source => source.sourceVersionId === ref.sourceVersionId && source.extractionId === ref.extractionId))) throw new BusinessError(t('error'));
        const sources: SourceDetail[] = [];
        for (const ref of batch.sourceRefs) {
          const detail = await read('knowledge_read', { kind: 'source', id: ref.sourceVersionId, extractionId: ref.extractionId, limit: 1 }, data.sourceDetail, token);
          if (!detail || token !== generation || disposed) return;
          if (detail.source.id !== ref.sourceVersionId || detail.extraction?.id !== ref.extractionId) throw new BusinessError(t('error'));
          sources.push(detail);
        }
        if (token !== generation || disposed) return;
        candidateBatch = batch; candidateBatchSources = sources;
      }
      const previous = new Map<string, ArticleRevisionView>();
      for (const page of candidate.payload.pages) {
        if (token !== generation || disposed) return;
        if (page.expectedRevision) {
          const value = await read('knowledge_read', { kind: 'page', id: page.id, revision: page.expectedRevision }, data.pageDetail, token);
          if (!value) return;
          if (value.page.id !== page.id || value.page.revision !== page.expectedRevision) throw new BusinessError(t('error'));
          previous.set(page.id, { title: value.page.title, body: value.page.markdown, category: value.page.category });
        }
      }
      const citationIds = [...new Set([...candidate.payload.pages.flatMap(page => page.citationIds), ...candidate.payload.relations.flatMap(relation => relation.anchorIds), ...(candidate.payload.resolution?.anchorIds ?? [])])];
      if (citationIds.length > 128) throw new BusinessError(locale === 'zh' ? '候选引用超过 128 条，请拆分后审核。' : 'More than 128 candidate references. Split this candidate before review.');
      const loadedReferences: ReferenceView[] = [];
      for (const anchorId of citationIds) {
        if (token !== generation || disposed) return;
        const value = await read('knowledge_read', { kind: 'anchor', id: anchorId }, data.anchor, token);
        if (!value) return;
        if (value.id !== anchorId) throw new BusinessError(t('error'));
        loadedReferences.push(anchorView(value));
      }
      if (token !== generation || disposed) return;
      candidatePrevious = previous;
      candidateReferences = loadedReferences;
      candidateReady = !candidateBatch || (candidateBatch.status === 'staged' && candidateBatch.candidateId === candidate.id);
}
async function openSearchHit(hit: SearchHit) {
  if (hit.kind !== 'source' || !hit.anchorId) { searchResult = undefined; await choose(hit.kind, hit.id, hit.revision); return; }
  await runRead(async token => {
    const anchor = await read('knowledge_read', { kind: 'anchor', id: hit.anchorId }, data.anchor, token);
    if (!anchor || token !== generation || disposed) return;
    if (anchor.sourceVersionId !== hit.id) throw new BusinessError(t('error'));
    searchResult = undefined;
    await choose('source', hit.id, hit.revision, true, anchor.extractionId);
  });
}
async function followArticleLink(link: HTMLButtonElement) {
  const owner = library?.id;
  if (!owner || busy || writeBusy || selected?.kind !== 'page' || !pageDetail || !link.isConnected) return;
  const target = selected;
  const restoreFocus = document.activeElement === link;
  const linkedTitle = link.dataset.wikiPageTitle, linkedId = link.dataset.wikiPageId;
  const linkIndex = [...(link.closest('.reader')?.querySelectorAll('.wiki-page-link') ?? [])].indexOf(link);
  let destination: typeof selected | undefined;
  await runRead(async token => {
    let pageId = idSchema.safeParse(linkedId).data;
    if (!pageId && linkedTitle) {
      const response = await read('knowledge_list', { kind: 'page', exactTitle: linkedTitle, limit: 2 }, data.collection, token);
      if (!response) return;
      if (response.kind !== 'page') throw new BusinessError(t('error'));
      if (response.total > 1) { setFeedback(t('wikiLinkAmbiguous'), true); return; }
      pageId = response.items[0]?.id;
    }
    if (!pageId) { setFeedback(t('wikiLinkMissing'), true); return; }
    try {
      const current = await read('knowledge_read', { kind: 'page', id: pageId }, data.pageDetail, token);
      if (!current || current.page.id !== pageId || target !== selected || library?.id !== owner) return;
      selected = destination = { kind: 'page', id: pageId }; pageDetail = current; pageLinks = undefined; sourceData = undefined;
      searchResult = undefined; fullReading = true; graphPreview = false; insightsOpen = false; insightMarks = [];
      await loadLinks(pageId, token);
    } catch (error) {
      if (!(error instanceof BusinessError && error.code === 'NOT_FOUND')) throw error;
      if (token === generation) setFeedback(t('wikiLinkMissing'), true);
    }
  });
  if (!restoreFocus || disposed || library?.id !== owner || document.activeElement !== document.body) return;
  const reader = [...content.querySelectorAll<HTMLElement>('.reader')].find(node => node.getClientRects().length);
  if (destination && selected === destination) {
    const heading = reader?.querySelector<HTMLElement>('.reader-heading h2');
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  } else if (selected === target) {
    const sameLink = reader?.querySelectorAll<HTMLButtonElement>('.wiki-page-link')[linkIndex];
    if (sameLink && sameLink.dataset.wikiPageId === linkedId && sameLink.dataset.wikiPageTitle === linkedTitle) sameLink.focus({ preventScroll: true });
  }
}
async function copyArticleLink(page: PageDetail['page']) {
  const label = page.title.replace(/[\[\]\\\r\n]/g, ' ').trim() || t('pages');
  try {
    await navigator.clipboard.writeText(`[${label}](knowledge://pages/${page.id})`);
    if (pageDetail?.page.id === page.id) setFeedback(t('articleLinkCopied'));
  } catch { if (pageDetail?.page.id === page.id) setFeedback(t('copyFailed'), true); }
}
async function copyImageReference(source: SourceDetail['source']) {
  const label = (source.displayName ?? source.name).replace(/[\[\]\\\r\n]/g, ' ').trim() || t('original');
  const owner = library?.id;
  try {
    await navigator.clipboard.writeText(`![${label}](${source.resourceUri})`);
    if (library?.id === owner && sourceData?.source.id === source.id) setFeedback(t('imageReferenceCopied'));
  } catch { if (library?.id === owner && sourceData?.source.id === source.id) setFeedback(t('copyFailed'), true); }
}
function showSourceArticles(source: SourceDetail['source']) {
  if (source.removed || writeBusy || !library) return;
  const wide = workspaceActive();
  catalog.filterBySource({ id: source.id, title: source.displayName ?? source.name });
  targetFocus = false; searchResult = undefined; searchOpen = false;
  if (wide) { catalogKind = 'page'; catalogOpen = true; }
  else { tab = 'pages'; fullReading = graphPreview = false; }
  render();
}
async function importFiles(files: File[], folderSelected = false) {
  if (writeBusy || disposed || uncertainOperation() || organization.blocksWrites() || libraryTools.blocksWrites()) return;
  if (!files.length) return;
  if (files.length > 50) { fileInput.value = ''; setFeedback(t('tooManyFiles'), true); return; }
  if (files.some(file => file.size > IMPORT_MAX_BYTES)) { fileInput.value = ''; setFeedback(t('maxSize'), true); return; }
  const folders = new Map<File, string[]>();
  if (folderSelected) for (const file of files) {
    const parts = file.webkitRelativePath.split('/');
    const name = parts.pop();
    const folder = sourceFolderSchema.safeParse(parts);
    if (name !== file.name || !folder.success || !folder.data.length) {
      fileInput.value = ''; setFeedback(t('invalidArchiveFolder'), true); return;
    }
    folders.set(file, folder.data);
  }
  const inWorkspace = workspaceActive();
  const token = ++generation;
  writeBusy = true; busy = true; feedback = ''; render();
  let operationId: string | undefined;
  let owner: string | undefined;
  let lastFolder: string[] | undefined;
  importProgress = { total: files.length, completed: 0, current: '', cancelled: false };
  try {
    // Bind the library before a first write so an unknown outcome always has
    // an exact library owner, including files selected before the initial read.
    if (!library) {
      const current = await read('knowledge_read', { kind: 'library' }, data.overview, token);
      if (!current) return;
      adoptOverview(current); graph = current.graph;
    }
    owner = library?.id;
    if (!owner) return;
    for (const file of files) {
      if (disposed || token !== generation || importProgress.cancelled) break;
      importProgress.current = file.name; render();
      const base64 = await selectedFileBytes(file);
      if (disposed || token !== generation || importProgress.cancelled) break;
      operationId = crypto.randomUUID();
      const folder = folders.get(file);
      const imported = await call('source_import', { operationId, libraryId: owner, deduplicate: true, title: file.name.slice(0, 160) || 'Source', name: file.name.slice(0, 255), mimeType: file.type || 'application/octet-stream', base64, ...(folder ? { folder } : {}), ...(hasSourceViewCapability(OPEN_MANAGED_FILE) ? { editable: true } : {}) });
      const archived = data.source.parse(imported.data);
      if (imported.library.id !== owner) throw new Error('LIBRARY_MISMATCH');
      operationId = undefined;
      if (disposed || token !== generation) return;
      acceptLibrary(imported.library); catalog.invalidate();
      if (folderSelected) lastFolder = archived.folder;
      sourceData = { source: archived, blocks: [], anchors: [], offset: 0, hasMore: false };
      selected = { kind: 'source', id: archived.id };
      if (inWorkspace) catalogKind = 'source'; else tab = 'sources';
      fullReading = true; searchResult = undefined;
      if (!archived.extraction) {
        operationId = crypto.randomUUID();
        try {
          const extracted = await call('source_extract', { operationId, libraryId: owner, sourceVersionId: archived.id, reuse: true, action: 'run' });
          z.object({ source: data.source, extraction: data.extraction }).parse(extracted.data);
          if (extracted.library.id !== owner) throw new Error('LIBRARY_MISMATCH');
          if (disposed || token !== generation) return;
          acceptLibrary(extracted.library);
        } catch (error) {
          if (!(error instanceof BusinessError && error.code === 'CONFLICT')) throw error;
          // Another caller already populated the extraction. Read it below.
        }
        operationId = undefined;
        if (disposed || token !== generation) return;
      }
      importProgress.completed++;
      const current = await read('knowledge_read', { kind: 'source', id: archived.id }, data.sourceDetail, token);
      if (current) sourceData = current;
    }
    if (disposed || token !== generation) return;
    feedback = `${t(importProgress.cancelled ? 'importStopped' : 'importComplete')} · ${importProgress.completed}/${files.length}`;
    const latest = await read('knowledge_read', { kind: 'library' }, data.overview, token);
    if (latest) { adoptOverview(latest); graph = latest.graph; }
  } catch (error) {
    if (!disposed && token === generation) {
      // A transport or malformed response may follow a successful write; never replay it.
      if (error instanceof BusinessError) setFeedback(error.message, true);
      else if (operationId && owner) { uncertainOperations.set(owner, operationId); setFeedback(t('unknown'), true); }
      else setFeedback(error instanceof Error && error.message === 'FILE_TOO_LARGE' ? t('maxSize') : t('error'), true);
    }
  } finally {
    if (!disposed && token === generation) {
      if (lastFolder) catalog.openFolder(lastFolder);
      importProgress = undefined; writeBusy = false; busy = false; fileInput.value = ''; render();
    }
  }
}
async function extractCurrentSource(refresh: boolean) {
  const source = sourceData?.source, owner = library?.id;
  if (!owner || !source || selected?.kind !== 'source' || isReadOnlyAppView(app) || writeBusy || uncertainOperation() || organization.blocksWrites() || libraryTools.blocksWrites()) return;
  const token = ++generation;
  let operationId: string | undefined = crypto.randomUUID();
  writeBusy = true; busy = true; feedback = ''; render();
  try {
    const scope = { libraryId: owner, sourceVersionId: source.id, expectedExtractionId: source.extraction?.id ?? null };
    let action = refresh ? 'refresh' : 'run';
    let response: KnowledgeResult;
    try {
      response = await call('source_extract', { ...scope, operationId, action });
    } catch (error) {
      if (!refresh || !(error instanceof BusinessError) ||
        error.code !== 'HISTORICAL_SOURCE' && (error.code !== 'NOT_FOUND' || source.editable)) throw error;
      if (disposed || token !== generation) return;
      operationId = crypto.randomUUID();
      action = 'run';
      response = await call('source_extract', { ...scope, operationId, action });
    }
    const { source: returned, extraction } = z.object({ source: data.source, extraction: data.extraction }).parse(response.data);
    if (disposed || token !== generation) return;
    if (response.type !== 'extraction' || response.library.id !== owner || returned.sourceId !== source.sourceId ||
      extraction.sourceVersionId !== returned.id || returned.extraction?.id !== extraction.id ||
      (returned.id === source.id ? returned.revision !== source.revision : action !== 'refresh' || returned.revision !== source.revision + 1)) throw new Error('TARGET_MISMATCH');
    operationId = undefined;
    acceptLibrary(response.library);
    catalog.invalidate();
    if (returned.id !== source.id) sourceData = { source: returned, blocks: [], anchors: [], offset: 0, hasMore: false };
    selected = { kind: 'source', id: returned.id };
    const current = await read('knowledge_read', { kind: 'source', id: returned.id }, data.sourceDetail, token);
    if (current && current.source.id === returned.id) sourceData = current;
  } catch (error) {
    if (!disposed && token === generation) {
      if (error instanceof BusinessError) setFeedback(error.message, true);
      else if (operationId) { rememberUncertainOperation(operationId); setFeedback(t('unknown'), true); }
      else setFeedback(t('error'), true);
    }
  } finally { if (!disposed && token === generation) { writeBusy = false; busy = false; render(); } }
}
function adoptRename(renamed: z.infer<typeof data.renamed>) {
  if (renamed.kind !== 'library') catalog.invalidate();
  if (renamed.kind === 'page' && selected?.kind === 'page' && selected.id === renamed.id) {
    selected = { kind: 'page', id: renamed.id, revision: renamed.pageRevision };
    if (pageDetail?.page.id === renamed.id) pageDetail = { ...pageDetail, page: { ...pageDetail.page, title: renamed.name, revision: renamed.pageRevision } };
  } else if (renamed.kind === 'source' && sourceData?.source.id === renamed.id) {
    sourceData = { ...sourceData, source: { ...sourceData.source, displayName: renamed.name, nameRevision: renamed.nameRevision } };
  }
}
function openRename(kind: 'source' | 'page' | 'library') {
  const capturedLibrary = library;
  if (!capturedLibrary || busy || writeBusy || uncertainOperation() || organization.blocksWrites() || libraryTools.blocksWrites()) return;
  const target = kind === 'source' ? sourceData?.source : kind === 'page' ? pageDetail?.page : capturedLibrary;
  if (!target) return;
  const currentName = kind === 'source' ? sourceData!.source.displayName ?? sourceData!.source.name : target.title;
  const expectation = kind === 'page' ? { expectedRevision: target.revision } : { expectedNameRevision: kind === 'source' ? sourceData!.source.nameRevision : capturedLibrary.nameRevision };
  renameDialog.open(currentName, kind, async name => {
    if (library?.id !== capturedLibrary.id || writeBusy || uncertainOperation() || organization.blocksWrites() || libraryTools.blocksWrites()) return { state: 'rejected', message: t('error') };
    if (name === currentName) return { state: 'saved' };
    const input = knowledgeRenameSchema.safeParse({ kind, id: target.id, operationId: crypto.randomUUID(), ...expectation, name });
    if (!input.success) return { state: 'rejected', message: t('invalidName') };
    const token = ++generation; writeBusy = true; busy = true; feedback = ''; render();
    let confirmed = false;
    try {
      const response = await call('knowledge_rename', input.data);
      const renamed = data.renamed.parse(response.data);
      if (disposed || generation !== token || library?.id !== capturedLibrary.id) return { state: 'rejected', message: t('error') };
      if (response.library.id !== capturedLibrary.id || renamed.kind !== kind || renamed.id !== target.id) throw new Error('Rename result mismatch');
      confirmed = true; acceptLibrary(response.library); setFeedback(t('renamed'));
      adoptRename(renamed);
      const latest = await read('knowledge_read', { kind: 'library' }, data.overview, token);
      if (latest) { adoptOverview(latest); graph = latest.graph; }
      if (kind === 'source' && selected?.id === target.id) {
        const detail = await read('knowledge_read', { kind: 'source', id: target.id, ...(selected.extractionId ? { extractionId: selected.extractionId } : {}) }, data.sourceDetail, token);
        if (detail) sourceData = detail;
      } else if (kind === 'page' && selected?.id === target.id) {
        const detail = await read('knowledge_read', { kind: 'page', id: target.id, ...(renamed.kind === 'page' ? { revision: renamed.pageRevision } : {}) }, data.pageDetail, token);
        if (detail) { pageDetail = detail; await loadLinks(target.id, token); }
      }
      return { state: 'saved' };
    } catch (error) {
      if (confirmed) { setFeedback(t('renameRefreshFailed')); return { state: 'saved' }; }
      if (error instanceof BusinessError) return { state: 'rejected', message: error.code === 'CONFLICT' ? t('nameConflict') : error.message };
      uncertainOperations.set(capturedLibrary.id, input.data.operationId); setFeedback(t('unknown'), true);
      return { state: 'unknown', message: t('unknown') };
    } finally { if (!disposed && token === generation) { writeBusy = false; busy = false; render(); } }
  }, async () => {
    const operationId = uncertainOperations.get(capturedLibrary.id);
    if (!operationId || library?.id !== capturedLibrary.id) return false;
    try {
      const response = await call('knowledge_changes', { operationId, limit: 0 });
      const checked = z.object({ operation: z.object({ found: z.boolean(), result: z.unknown().optional() }) }).parse(response.data);
      if (!checked.operation.found || disposed || library?.id !== capturedLibrary.id || response.library.id !== capturedLibrary.id) return false;
      const renamed = data.renamed.parse(checked.operation.result);
      if (renamed.kind !== kind || renamed.id !== target.id) return false;
      adoptRename(renamed); acceptLibrary(response.library); uncertainOperations.delete(capturedLibrary.id);
      await loadLibrary(); return true;
    } catch { return false; }
  });
}
function matchesPlacement(input: KnowledgeCatalogUpdateInput, result: CatalogUpdateResult) {
  if (result.id !== input.id) return false;
  return input.kind === 'page'
    ? result.kind === 'page' && result.category === input.category && result.pageRevision === input.expectedRevision + 1
    : result.kind === 'source' && result.folderRevision === input.expectedFolderRevision + 1 && JSON.stringify(result.folder) === JSON.stringify(input.folder);
}
function deletionBlocked() {
  return busy || writeBusy || Boolean(uncertainOperation()) || organization.blocksWrites() || libraryTools.blocksWrites();
}
function matchesDeletion(plan: DeletionSummary, value: unknown) {
  const receipt = deletionSummarySchema.safeParse(value);
  return receipt.success && JSON.stringify(receipt.data) === JSON.stringify(plan);
}
function clearDeletedReader() {
  selected = undefined; targetFocus = false; fullReading = graphPreview = false;
  pageDetail = undefined; sourceData = undefined; pageLinks = undefined;
}
function adoptDeletion(plan: DeletionSummary) {
  catalog.invalidate();
  if (plan.kind === 'source') catalog.clearRemovedSource(plan.id);
  if (selected?.kind === plan.kind && selected.id === plan.id) clearDeletedReader();
  insightsOpen = false; insightMarks = [];
}
async function openDelete(kind: 'page' | 'source', id: string) {
  const owner = library?.id;
  if (!owner || deletionBlocked() || disposed) return;
  const fromCatalog = Boolean(document.activeElement?.classList.contains('catalog-delete'));
  const target = { libraryId: owner, kind, id };
  await runRead(async token => {
    const result = await call('knowledge_delete', { action: 'preview', ...target });
    if (disposed || token !== generation || library?.id !== owner) return;
    const plan = deletionSummarySchema.parse(result.data);
    if (result.type !== 'delete_preview' || result.library.id !== owner || plan.kind !== kind || plan.id !== id) throw new Error(t('error'));
    const description = [t(kind === 'page' ? 'deletePageImpact' : 'deleteSourceImpact')];
    if (kind === 'source' && plan.removedPages) {
      const titles = plan.pageTitles.join(' · ');
      description.push(`${t('deletePagesImpact').replace('{count}', String(plan.removedPages))}\n${titles}${plan.removedPages > plan.pageTitles.length ? ' …' : ''}`);
    }
    if (plan.updatedPages) description.push(t('deleteCitationsImpact').replace('{count}', String(plan.updatedPages)));
    if (plan.affectedRelations) description.push(t('deleteRelationsImpact').replace('{count}', String(plan.affectedRelations)));
    if (plan.cancelsBatch) description.push(t('deleteBatchImpact'));
    description.push(t('deleteHistoryImpact'));
    let stale = false;
    renameDialog.openConfirmation({ heading: kind === 'page' ? 'deletePage' : 'deleteSource', save: 'confirmDelete', verify: 'verifyDelete', original: `${plan.title} · v${plan.revision}`, description: description.join('\n\n') }, async () => {
      if (stale || disposed || library?.id !== owner || deletionBlocked()) return { state: 'rejected', message: t(stale ? 'deleteConflict' : 'error') };
      const operationId = crypto.randomUUID();
      const writing = ++generation;
      writeBusy = true; busy = true; feedback = ''; render();
      let confirmed = false;
      try {
        const applied = await call('knowledge_delete', { action: 'delete', ...target, operationId, expectedChangeSequence: plan.changeSequence, impactHash: plan.impactHash });
        if (applied.type !== 'deleted' || applied.library.id !== owner || !matchesDeletion(plan, applied.data)) throw new Error(t('unknown'));
        if (disposed || generation !== writing || library?.id !== owner) return { state: 'rejected' };
        confirmed = true; acceptLibrary(applied.library);
        return { state: 'saved' };
      } catch (error) {
        if (disposed || generation !== writing || library?.id !== owner) return { state: 'rejected' };
        if (error instanceof BusinessError) {
          stale = error.code === 'CONFLICT' || error.code === 'NOT_FOUND';
          return { state: 'rejected', message: stale ? t('deleteConflict') : error.message };
        }
        pendingDeletions.set(owner, { operationId, plan }); rememberUncertainOperation(operationId);
        setFeedback(t('unknown'), true);
        return { state: 'unknown', message: t('unknown') };
      } finally {
        if (!disposed && generation === writing) {
          writeBusy = false; busy = false;
          if (confirmed) void loadLibrary(plan); else render();
        }
      }
    }, async () => {
      const pending = pendingDeletions.get(owner);
      if (!pending || pending.plan !== plan || library?.id !== owner || disposed) return false;
      await loadLibrary();
      return !disposed && library?.id === owner && !pendingDeletions.has(owner);
    }, () => {
      if (disposed || library?.id !== owner) return;
      const control = [...content.querySelectorAll<HTMLButtonElement>('button[data-delete-target]')].find(node =>
        node.dataset.deleteTarget === id && node.classList.contains('catalog-delete') === fromCatalog && !node.disabled && node.getClientRects().length);
      control?.focus({ preventScroll: true });
    });
  });
}
function adoptPlacement(result: CatalogUpdateResult, target: NonNullable<typeof selected>) {
  catalog.invalidate();
  if (result.kind === 'page') {
    const project = (value: KnowledgeGraph) => {
      if (!value.nodes.some(node => node.id === result.id && node.kind === 'page' && node.revision < result.pageRevision)) return value;
      return { ...value, nodes: value.nodes.map(node => node.id === result.id && node.kind === 'page' && node.revision < result.pageRevision
        ? { ...node, category: result.category, revision: result.pageRevision } : node) };
    };
    const overviewGraph = overview?.graph;
    const nextOverviewGraph = overviewGraph && project(overviewGraph);
    if (overview && nextOverviewGraph) overview.graph = nextOverviewGraph;
    if (graph) graph = graph === overviewGraph ? nextOverviewGraph : project(graph);
    if (graphBeforeFocus) graphBeforeFocus.graph = project(graphBeforeFocus.graph);
  }
  // An unknown result can be verified after the host opens another revision.
  // Apply the projection only to the exact reader the operation started from.
  if (selected !== target) return;
  if (result.kind === 'page' && selected?.kind === 'page' && selected.id === result.id && pageDetail?.page.id === result.id) {
    selected = { ...selected, revision: result.pageRevision };
    pageDetail = { ...pageDetail, page: { ...pageDetail.page, category: result.category, revision: result.pageRevision } };
  } else if (result.kind === 'source' && selected?.kind === 'source' && selected.id === result.id && sourceData?.source.id === result.id) {
    sourceData = { ...sourceData, source: { ...sourceData.source, folder: result.folder, folderRevision: result.folderRevision } };
  }
}
function openPlacement(kind: 'page' | 'source') {
  const owner = library?.id;
  const target = selected;
  const page = kind === 'page' ? pageDetail?.page : undefined;
  const source = kind === 'source' ? sourceData?.source : undefined;
  const current = page ?? source;
  const blocked = () => writeBusy || Boolean(uncertainOperation()) || organization.blocksWrites() || libraryTools.blocksWrites();
  if (!owner || !target || target.kind !== kind || !current || current.id !== target.id || busy || blocked()) return;
  const initial = page ? (page.category ?? 'other') : (source?.folder ?? []).join('/');
  let pending: KnowledgeCatalogUpdateInput | undefined;
  renameDialog.openValue({
    heading: page ? 'classifyArticle' : 'moveSourceFolder', label: page ? 'articleCategory' : 'archiveFolder',
    save: 'savePlacement', verify: 'verifyPlacement', original: page?.title ?? source?.displayName ?? source?.name ?? '', value: initial,
    choices: page ? pageCategorySchema.options.map(value => ({ value, label: t(categoryMessages[value]) })) : undefined,
    maxLength: 647, placeholder: t('folderInputHint'),
  }, async value => {
    if (disposed || library?.id !== owner || selected !== target || blocked()) return { state: 'rejected', message: t('error') };
    if (value === initial) return { state: 'saved' };
    const base = { kind, id: current.id, libraryId: owner, operationId: crypto.randomUUID() };
    const validated = knowledgeCatalogUpdateSchema.safeParse(page
      ? { ...base, category: value, expectedRevision: page.revision }
      : { ...base, folder: value ? value.split('/') : [], expectedFolderRevision: source?.folderRevision ?? 0 });
    if (!validated.success) return { state: 'rejected', message: t(page ? 'error' : 'invalidArchiveFolder') };
    const input = validated.data;
    const token = ++generation;
    graphRequest++; graphLoading = false;
    insightsOpen = false; insightMarks = [];
    writeBusy = true; busy = true; feedback = ''; render();
    try {
      const response = await call('knowledge_catalog_update', input);
      const result = data.catalogUpdated.parse(response.data);
      if (disposed || generation !== token || selected !== target || library?.id !== owner) return { state: 'rejected', message: t('error') };
      if (response.type !== 'catalog_update' || response.library.id !== owner || !matchesPlacement(input, result)) throw new Error('CATALOG_UPDATE_MISMATCH');
      acceptLibrary(response.library); adoptPlacement(result, target); setFeedback(t('placementSaved'));
      return { state: 'saved' };
    } catch (error) {
      if (disposed || generation !== token || library?.id !== owner) return { state: 'rejected', message: t('error') };
      if (error instanceof BusinessError) return { state: 'rejected', message: error.code === 'CONFLICT' ? t('placementConflict') : error.message };
      pending = input; uncertainOperations.set(owner, input.operationId); setFeedback(t('unknown'), true);
      return { state: 'unknown', message: t('unknown') };
    } finally {
      if (!disposed && generation === token) { writeBusy = false; busy = false; render(); }
    }
  }, async () => {
    const input = pending;
    if (!input || disposed || library?.id !== owner || uncertainOperations.get(owner) !== input.operationId) return false;
    try {
      const response = await call('knowledge_changes', { operationId: input.operationId, limit: 0 });
      const checked = z.object({ operation: z.object({ id: z.string(), found: z.boolean(), result: z.unknown().optional() }) }).parse(response.data);
      if (!checked.operation.found || checked.operation.id !== input.operationId || response.type !== 'changes' || disposed || library?.id !== owner || response.library.id !== owner || uncertainOperations.get(owner) !== input.operationId) return false;
      const result = data.catalogUpdated.parse(checked.operation.result);
      if (!matchesPlacement(input, result)) return false;
      uncertainOperations.delete(owner); acceptLibrary(response.library); adoptPlacement(result, target); setFeedback(t('placementSaved')); render();
      return true;
    } catch { return false; }
  });
}
function candidateIsStale(candidate: Candidate) {
  return library !== undefined && candidate.baseRevision !== library.revision;
}
function adoptEdit(value: PageDetail) {
  if (pageDetail?.page.id !== value.page.id) {
    pageLinks = undefined; sourceData = undefined;
    graphScope = undefined; graphBeforeFocus = undefined;
  }
  searchResult = undefined; searchOpen = false; insightsOpen = false; insightMarks = []; graphPreview = false;
  pageDetail = value; selected = { kind: 'page', id: value.page.id, revision: value.page.revision };
  fullReading = true; catalog.invalidate();
}
function openEditor() {
  editArticle(false);
}
function openNewEditor() {
  editArticle(true);
}
function matchSavedPage(value: unknown, expected: { id: string; title: string; markdown: string }, revision: number): PageDetail | undefined {
  const parsed = data.pageDetail.safeParse(value);
  if (!parsed.success) return;
  const { page } = parsed.data;
  if (page.id === expected.id && page.revision === revision && page.title === expected.title && page.markdown === expected.markdown) return parsed.data;
}
function editArticle(creating: boolean) {
  const owner = library?.id;
  const original = creating ? { id: crypto.randomUUID(), title: '', revision: 0, markdown: '' } : pageDetail?.page;
  if (!owner || !original || deletionBlocked()) return;
  let operationId: string | undefined;
  let submitted: { id: string; title: string; markdown: string } | undefined;
  const revision = original.revision + 1;
  pageEditor.open(owner, original, async (markdown, title) => {
    if (disposed || library?.id !== owner || writeBusy || uncertainOperation() || organization.blocksWrites() || libraryTools.blocksWrites()) return { state: 'rejected', message: t('error') };
    if (markdown === original.markdown) return { state: 'saved' };
    operationId = crypto.randomUUID();
    const fields = { operationId, id: original.id, markdown };
    const validated = knowledgeEditSchema.safeParse(creating ? { ...fields, action: 'create', libraryId: owner, title } : { ...fields, expectedRevision: original.revision });
    if (!validated.success) return { state: 'rejected', message: t('invalidName') };
    const token = ++generation;
    submitted = { id: original.id, title: creating ? title : original.title, markdown };
    writeBusy = true; busy = true; render();
    let confirmed = false;
    try {
      const response = await call('knowledge_edit', validated.data);
      const detail = matchSavedPage(response.data, submitted, revision);
      if (response.type !== 'page' || response.library.id !== owner || !detail) throw new Error('EDIT_MISMATCH');
      confirmed = true;
      if (disposed || token !== generation || library?.id !== owner) return { state: 'saved' };
      acceptLibrary(response.library); adoptEdit(detail); setFeedback(t('updated'));
      const latest = await read('knowledge_read', { kind: 'library' }, data.overview, token);
      if (latest) { adoptOverview(latest); graph = latest.graph; }
      return { state: 'saved' };
    } catch (error) {
      if (confirmed) { setFeedback(t('updatedRefreshFailed')); return { state: 'saved' }; }
      if (error instanceof BusinessError) return { state: 'rejected', message: error.code === 'CONFLICT' ? t('editConflict') : error.message };
      uncertainOperations.set(owner, operationId); setFeedback(t('unknown'), true);
      if (creating) pendingCreations.set(owner, { operationId, ...submitted });
      return { state: 'unknown', message: t('unknown') };
    } finally { if (!disposed && token === generation) { writeBusy = false; busy = false; render(); } }
  }, async () => {
    if (!operationId || !submitted || library?.id !== owner || disposed) return false;
    const response = await call('knowledge_changes', { operationId, limit: 0 });
    const state = z.object({ operation: z.object({ id: z.string(), found: z.boolean(), result: z.unknown().optional() }) }).parse(response.data);
    if (response.type !== 'changes' || !state.operation.found || state.operation.id !== operationId || disposed || library?.id !== owner || response.library.id !== owner) return false;
    const detail = matchSavedPage(state.operation.result, submitted, revision);
    if (!detail) return false;
    if (creating) pendingCreations.delete(owner);
    uncertainOperations.delete(owner); acceptLibrary(response.library); adoptEdit(detail); await loadLibrary(); return true;
  });
}
async function openHistory(offset = 0, previous: number[] = []) {
  const owner = library?.id, current = pageDetail?.page;
  if (!owner || !current || busy || writeBusy) return;
  const version = ++historyVersion;
  const targetGeneration = generation;
  const heading = el('h2', undefined, t('history')); heading.id = 'history-heading';
  historyDialog.setAttribute('aria-labelledby', heading.id);
  const close = action('closeHistory', () => historyDialog.close());
  historyDialog.replaceChildren(heading, el('p', 'history-note', t('historyHint')), el('p', 'meta', t('loading')), close);
  if (!historyDialog.open) historyDialog.showModal();
  try {
    const response = await call('knowledge_history', { id: current.id, offset, limit: 20 });
    const value = data.history.parse(response.data);
    if (disposed || version !== historyVersion || generation !== targetGeneration || pageDetail?.page.id !== current.id || library?.id !== owner || response.library.id !== owner) return;
    if (value.id !== current.id || value.offset !== offset) throw new Error('HISTORY_MISMATCH');
    const list = el('div', 'list');
    for (const item of value.items) list.append(listRow(item.title, `v${item.revision} · ${new Date(item.updatedAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en')}`, 'pages', () => { historyDialog.close(); void choose('page', item.id, item.revision); }));
    const footer = el('footer');
    if (previous.length) footer.append(action('previousPage', () => void openHistory(previous.at(-1)!, previous.slice(0, -1))));
    footer.append(el('span', 'meta', `${value.offset + (value.items.length ? 1 : 0)}–${value.offset + value.items.length} / ${value.total}`));
    if (value.hasMore && value.items.length) footer.append(action('nextPage', () => void openHistory(value.offset + value.items.length, [...previous, value.offset])));
    footer.append(close); historyDialog.replaceChildren(heading, el('p', 'history-note', t('historyHint')), list, footer);
  } catch (error) {
    if (!disposed && version === historyVersion) historyDialog.replaceChildren(heading, el('p', 'error', error instanceof Error ? error.message : t('error')), close);
  }
}
async function openResearchHistory(offset = 0, previous: number[] = []) {
  const owner = library?.id;
  if (!owner || disposed || writeBusy || isReadOnlyAppView(app)) return;
  const version = ++historyVersion, targetGeneration = generation;
  const current = () => !disposed && !isReadOnlyAppView(app) && historyDialog.open && version === historyVersion &&
    targetGeneration === generation && library?.id === owner;
  const heading = el('h2', undefined, t('researchHistory')); heading.id = 'history-heading';
  historyDialog.setAttribute('aria-labelledby', heading.id);
  const close = action('closeHistory', () => historyDialog.close());
  historyDialog.replaceChildren(heading, el('p', 'meta', t('loading')), close);
  if (!historyDialog.open) historyDialog.showModal();
  try {
    const response = await call('research_draft', { action: 'list', offset, limit: 6 });
    if (!current()) return;
    const value = researchListSchema.parse(response.data);
    if (response.type !== 'research_draft' || response.library.id !== owner || value.offset !== offset ||
        value.items.some(item => item.target.id !== item.id || item.target.version !== item.version)) throw new Error(t('error'));
    heading.textContent = t('researchHistory');
    const list = el('div', 'list');
    if (!value.items.length) list.append(el('p', 'meta', t('researchHistoryEmpty')));
    for (const item of value.items) {
      const sourceTitles = item.sources.map(source => source.title).join(' · ');
      const state = t(item.status === 'published' ? 'researchPublished' : 'researchDraft');
      list.append(listRow(sourceTitles, `${state} · v${item.version}`, 'graph', () => {
        if (!current() || writeBusy) return;
        historyDialog.close();
        lastInitialKey = '';
        graphRequest++; graphLoading = graphPreview = false;
        insightsOpen = false; insightMarks = [];
        void activateResearch(item.target);
      }));
    }
    const footer = el('footer');
    if (previous.length) footer.append(action('previousPage', () => void openResearchHistory(previous.at(-1)!, previous.slice(0, -1))));
    if (value.hasMore && value.items.length) footer.append(action('nextPage', () => void openResearchHistory(offset + value.items.length, [...previous, offset])));
    footer.append(close);
    historyDialog.replaceChildren(heading, list, footer);
  } catch (error) {
    if (current()) historyDialog.replaceChildren(heading, el('p', 'error', error instanceof Error ? error.message : t('error')), close);
  }
}
async function exportPage(format: 'markdown' | 'json') {
  const current = pageDetail?.page, owner = library?.id;
  if (!current || !owner || busy || writeBusy) return;
  await runRead(async token => {
    const exported = await read('knowledge_export', { format, pageRefs: [{ id: current.id, revision: current.revision }] }, data.exported, token);
    if (!exported || library?.id !== owner) return;
    const name = [...current.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')].slice(0, 120).join('') || 'knowledge';
    const result = await app.downloadFile({ contents: [{ type: 'resource', resource: { uri: `file:///${encodeURIComponent(name)}.${format === 'markdown' ? 'md' : 'json'}`, mimeType: exported.mimeType, text: exported.text } }] });
    if (!disposed && token === generation) setFeedback(t(result.isError ? 'exportCancelled' : 'exportComplete'));
  });
}
async function applyCandidate() {
  if (!candidateData || !candidateReady || candidateIsStale(candidateData) || busy || writeBusy || uncertainOperation() || organization.blocksWrites() || libraryTools.blocksWrites() || candidateData.status !== 'pending') return;
  const candidate = candidateData;
  const token = ++generation;
  const operationId = crypto.randomUUID();
  writeBusy = true; busy = true; feedback = ''; render();
  let committed = false;
  try {
    const response = await call('wiki_apply', { operationId, candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision });
    data.commit.parse(response.data);
    if (disposed || token !== generation) return;
    committed = true;
    acceptLibrary(response.library); catalog.invalidate(); candidateData = { ...candidate, status: 'committed' }; setFeedback(t('updated'));
    const latest = await read('knowledge_read', { kind: 'library' }, data.overview, token);
    if (latest) { adoptOverview(latest); graph = latest.graph; }
  } catch (error) {
    if (!disposed && token === generation) {
      if (committed) setFeedback(t('updatedRefreshFailed'));
      else if (error instanceof BusinessError) setFeedback(error.message, true);
      else { rememberUncertainOperation(operationId); setFeedback(t('unknown'), true); }
    }
  } finally { if (!disposed && token === generation) { busy = false; writeBusy = false; render(); } }
}
function matchesDiscard(value: unknown, candidateId: string, libraryRevision: number) {
  const receipt = discardReceipt.safeParse(value);
  return receipt.success && receipt.data.candidateId === candidateId && receipt.data.revision <= libraryRevision;
}
function adoptDiscard(candidateId: string) {
  catalog.invalidate();
  if (selected?.kind === 'candidate' && selected.id === candidateId && candidateData?.id === candidateId) {
    candidateData = { ...candidateData, status: 'cancelled' };
    candidateReady = false;
  }
}
function discardCandidate() {
  const owner = library?.id, candidate = candidateData, target = selected;
  if (!owner || !candidate || candidate.status !== 'pending' || target?.kind !== 'candidate' || target.id !== candidate.id || deletionBlocked() || disposed) return;
  const request = { action: 'discard', candidateId: candidate.id, contentHash: candidate.contentHash, baseRevision: candidate.baseRevision };
  const titles = candidate.payload.pages.slice(0, 3).map(page => page.title).join(' · ');
  let stale = false;
  renameDialog.openConfirmation({
    heading: 'discardCandidate', save: 'confirmDiscardCandidate', verify: 'verifyDiscardCandidate',
    original: titles ? titles + (candidate.payload.pages.length > 3 ? ' …' : '') : t('noChange'),
    description: t(candidate.organization ? 'discardBatchCandidateImpact' : 'discardCandidateImpact'),
  }, async () => {
    if (stale || disposed || library?.id !== owner || selected !== target || candidateData !== candidate || deletionBlocked()) return { state: 'rejected', message: t(stale ? 'discardCandidateConflict' : 'error') };
    const operationId = crypto.randomUUID(), token = ++generation;
    writeBusy = true; busy = true; feedback = ''; render();
    let confirmed = false;
    try {
      const response = await call('wiki_apply', { ...request, operationId });
      if (response.type !== 'commit' || response.library.id !== owner || !matchesDiscard(response.data, candidate.id, response.library.revision)) throw new Error(t('unknown'));
      if (disposed || token !== generation || library?.id !== owner) return { state: 'saved' };
      confirmed = true;
      acceptLibrary(response.library); adoptDiscard(candidate.id); setFeedback(t('candidateDiscarded'));
      const latest = await read('knowledge_read', { kind: 'library' }, data.overview, token);
      if (latest) { adoptOverview(latest); graph = latest.graph; }
      return { state: 'saved' };
    } catch (error) {
      if (disposed || token !== generation || library?.id !== owner) return { state: 'rejected' };
      if (confirmed) { setFeedback(t('discardRefreshFailed')); return { state: 'saved' }; }
      if (error instanceof BusinessError) {
        stale = error.code === 'CONFLICT' || error.code === 'NOT_FOUND';
        return { state: 'rejected', message: stale ? t('discardCandidateConflict') : error.message };
      }
      pendingDiscards.set(owner, { operationId, candidateId: candidate.id }); rememberUncertainOperation(operationId);
      setFeedback(t('unknown'), true);
      return { state: 'unknown', message: t('unknown') };
    } finally { if (!disposed && token === generation) { writeBusy = false; busy = false; render(); } }
  }, async () => {
    if (disposed || library?.id !== owner || pendingDiscards.get(owner)?.candidateId !== candidate.id) return false;
    await loadLibrary();
    return !disposed && library?.id === owner && !pendingDiscards.has(owner);
  }, () => {
    if (disposed || library?.id !== owner || selected !== target) return;
    const control = content.querySelector<HTMLButtonElement>('.candidate-actions .discard-candidate');
    if (control && !control.disabled) control.focus({ preventScroll: true });
  });
}
function currentContextReference() {
  if (!library || !selected) return;
  const { kind, id } = selected;
  const identity = { libraryId: library.id, kind, id };
  let revision: number | undefined;
  let extractionId: string | undefined;
  let candidateVersion: string | undefined;
  if (kind === 'page') {
    if (pageDetail?.page.id !== id) return;
    revision = pageDetail.page.revision;
  } else if (kind === 'source') {
    if (sourceData?.source.id !== id) return;
    revision = sourceData.source.revision;
    extractionId = sourceData.extraction?.id;
  } else {
    if (candidateData?.id !== id) return;
    candidateVersion = `${candidateData.contentHash}:${candidateData.status}`;
  }
  const reference = {
    ...identity,
    ...(revision === undefined ? {} : { revision }),
    ...(extractionId === undefined ? {} : { extractionId }),
  };
  const serialized = JSON.stringify(reference);
  return {
    reference,
    text: `Knowledge selection: ${serialized}`,
    key: candidateVersion ? `${serialized}:${candidateVersion}` : serialized,
  };
}

function contextTargetGuard(key: string | undefined) {
  const target = selected;
  const token = generation;
  const sequence = shareSequence;
  return () => !disposed && token === generation && target === selected && sequence === shareSequence && key === currentContextReference()?.key;
}

function hostReportsContextDiscarded() {
  return app.getHostCapabilities()?.experimental?.[HOST_MODEL_CONTEXT] !== undefined
    && app.getHostContext()?.[HOST_MODEL_CONTEXT] === null;
}

function shareContext() {
  if (!contextPublisher.supportsText()) { setFeedback(t('contextUnavailable')); return; }
  const selection = currentContextReference();
  if (!selection) return;
  shareSequence++;
  const isCurrent = contextTargetGuard(selection.key);
  const publication = contextPublisher.publish(selection.text, () => {
    if (!isCurrent()) return false;
    // A delayed or missing receipt may still follow a host-side update.
    contextMayContainReference = true;
    return true;
  }).then(() => {
    if (!isCurrent() || hostReportsContextDiscarded()) return;
    sharedReferenceKey = selection.key;
    setFeedback(t('contextDone'));
  }, () => {
    if (isCurrent()) setFeedback(t('error'), true);
  });
  pendingShare = publication;
  void publication.finally(() => {
    if (pendingShare === publication) pendingShare = undefined;
  });
}

registerAppContextPreparation(app, 'Prepare the explicitly shared reference for the current knowledge selection.', async signal => {
  signal?.throwIfAborted();
  const selection = currentContextReference();
  const isCurrent = contextTargetGuard(selection?.key);
  await pendingShare;
  signal?.throwIfAborted();
  if (!isCurrent()) throw new Error('CONFLICT: Knowledge selection changed during context preparation.');
  if (hostReportsContextDiscarded()) {
    contextMayContainReference = false;
    sharedReferenceKey = undefined;
  }
  if (selection && sharedReferenceKey === selection.key) {
    return { prepared: true, status: 'ready', snapshot: selection.reference };
  }
  if (contextMayContainReference) {
    await contextPublisher.publish(null, isCurrent, signal);
    contextMayContainReference = false;
    sharedReferenceKey = undefined;
  }
  return { prepared: true, status: 'no-target', snapshot: null };
});
async function copyInstruction() {
  try { await navigator.clipboard.writeText(t('instructionText')); setFeedback(t('copied')); }
  catch { setFeedback(t('copyFailed'), true); }
}

function button(key: Message, action: () => void, iconName: string = key) {
  const button = el('button', 'tool');
  button.type = 'button';
  button.setAttribute('aria-label', t(key));
  button.title = t(key);
  button.append(icon(iconName));
  button.addEventListener('click', action, { signal: events.signal });
  return button;
}
function action(key: Message, run: () => void) {
  const node = el('button', 'action', t(key));
  node.type = 'button';
  node.addEventListener('click', run, { signal: events.signal });
  return node;
}
function setFeedback(message: string, error = false) {
  if (disposed) return;
  feedback = message;
  feedbackError = error;
  renderStatus();
}
function previewIsCurrent(request: NonNullable<typeof pendingPreview>) {
  return !disposed && !insightsOpen && (fullReading || (workspaceActive() && graphPreview)) && !searchResult &&
    selected?.kind === 'source' && selected.id === request.sourceId &&
    library?.id === request.libraryId && generation === request.generation;
}
function hasSourceViewCapability(method: string) {
  return (app.getHostCapabilities()?.experimental?.[method] as { version?: unknown } | undefined)?.version === 1;
}
function sourcePreviewAction(source: SourceDetail['source']) {
  const managed = !source.removed && !selected?.extractionId && !isReadOnlyAppView(app) && hasSourceViewCapability(OPEN_MANAGED_FILE);
  const archived = hasSourceViewCapability(RESOURCE_PREVIEW) ? originalPreview(source) : undefined;
  if (!managed && !archived) return undefined;
  const control = button('previewOriginal', () => {
    if (pendingPreview || !library || busy || writeBusy) return;
    const request = { sourceId: source.id, libraryId: library.id, generation, controller: new AbortController() };
    if (!previewIsCurrent(request)) return;
    pendingPreview = request;
    control.disabled = true;
    const open = async () => {
      const signal = request.controller.signal;
      const current = () => !signal.aborted && previewIsCurrent(request) && (!managed || !isReadOnlyAppView(app));
      let opening = false;
      try {
        if (!current()) return;
        let path: string | undefined;
        if (managed) {
          try {
            const result = await call(PREPARE_MANAGED_FILE, { libraryId: request.libraryId, sourceVersionId: request.sourceId }, signal);
            if (!current()) return;
            const prepared = managedFileSchema.parse(result.data);
            if (result.type !== 'source_managed_file' || result.library.id !== request.libraryId ||
              prepared.sourceVersionId !== request.sourceId ||
              prepared.path !== `files/${source.sourceId}/${safeOriginalFilename(source.name)}`) throw new Error('PREVIEW_MISMATCH');
            path = prepared.path;
          } catch (error) {
            if (!(error instanceof BusinessError && error.code === 'HISTORICAL_SOURCE' && archived)) throw error;
          }
        }
        if (!current()) return;
        const target = path ? { method: OPEN_MANAGED_FILE, params: { path } } :
          { method: RESOURCE_PREVIEW, params: archived! };
        opening = true;
        const result = await app.request(target, z.object({ isError: z.boolean().optional() }), { signal });
        if (result.isError && current()) setFeedback(t('previewFailed'), true);
      } catch {
        if (current()) setFeedback(t(opening ? 'originalOpenUnknown' : 'previewFailed'), true);
      } finally {
        if (pendingPreview === request) {
          pendingPreview = undefined;
          const currentControl = content.querySelector<HTMLButtonElement>('[data-original-preview]');
          if (currentControl && previewIsCurrent(request)) currentControl.disabled = busy || writeBusy;
        }
      }
    };
    void open();
  });
  control.dataset.originalPreview = '';
  control.disabled = Boolean(pendingPreview) || busy || writeBusy;
  return control;
}
function agentRequestAction(key: string): { action: 'send' | 'copy'; disabled: boolean } {
  const state = agentRequests.get(key);
  return {
    action: app.getHostCapabilities()?.message?.text && state !== 'accepted' ? 'send' : 'copy',
    disabled: busy || writeBusy || state === 'sending' || state === 'unknown',
  };
}
function showManualAgentRequest(text: string, current: () => boolean) {
  if (!current() || manualAgentRequest?.dialog.open) return;
  const dialog = el('dialog', 'history-dialog agent-request-dialog');
  const title = el('h2', undefined, t('agentRequestText')); title.id = 'agent-request-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const draft = el('textarea'); draft.value = text; draft.readOnly = true; draft.setAttribute('aria-label', t('agentRequestText'));
  const close = action('closeHistory', () => dialog.close());
  dialog.append(title, el('p', 'meta', t('agentRequestManualCopy')), draft, close);
  dialog.addEventListener('close', () => {
    if (manualAgentRequest?.dialog === dialog) manualAgentRequest = undefined;
    dialog.remove();
  }, { once: true });
  manualAgentRequest = { dialog, current };
  document.body.append(dialog); dialog.showModal(); draft.focus(); draft.select();
}
async function handoffAgentRequest(key: string, text: string, current: () => boolean, labels: {
  copied: Message; accepted: Message; rejected: Message; unknown: Message;
}, findControl: () => HTMLButtonElement | undefined) {
  const control = agentRequestAction(key);
  if (!current() || control.disabled) return;
  if (control.action === 'copy') {
    try { await navigator.clipboard.writeText(text); if (current()) setFeedback(t(labels.copied)); }
    catch { showManualAgentRequest(text, current); }
    return;
  }
  const owner = library?.id;
  const restoreFocus = document.activeElement === findControl();
  agentRequests.set(key, 'sending'); render();
  try {
    const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }, { signal: events.signal });
    if (agentRequests.get(key) !== 'sending') return;
    if (result.isError) agentRequests.delete(key);
    else agentRequests.set(key, 'accepted');
    if (current()) setFeedback(t(result.isError ? labels.rejected : labels.accepted), Boolean(result.isError));
  } catch {
    if (agentRequests.get(key) !== 'sending') return;
    agentRequests.set(key, 'unknown');
    if (current()) setFeedback(t(labels.unknown), true);
  } finally {
    if (!disposed && library?.id === owner) {
      render();
      if (restoreFocus && current() && document.activeElement === document.body) {
        const control = findControl();
        if (control?.getClientRects().length && !control.disabled) control.focus({ preventScroll: true });
        else if (!status.hidden) { status.tabIndex = -1; status.focus({ preventScroll: true }); }
      }
    }
  }
}
function sourceExtractionAction(source: SourceDetail['source']) {
  const libraryId = library?.id;
  if (!libraryId) return;
  const extractionId = source.extraction?.id;
  const key = JSON.stringify(['extraction', libraryId, source.id, extractionId]);
  const option = agentRequestAction(key);
  const current = () => !disposed && library?.id === libraryId && selected?.kind === 'source' && !selected.extractionId &&
    selected.id === source.id && sourceData?.extraction?.id === extractionId && !sourceData?.source.removed &&
    Boolean(readingSurface?.querySelector('.source-reader-view'));
  const enhance = source.extraction?.status === 'complete';
  const label = option.action === 'send' ? (enhance ? 'agentEnhance' : 'agentExtract') : 'copyExtractionRequest';
  const control = button(label, () => void handoffAgentRequest(key, buildExtractionPrompt(libraryId, source, locale), current, {
    copied: 'extractionCopied', accepted: 'extractionAccepted', rejected: 'extractionRejected', unknown: 'extractionUnknown',
  }, () => readingSurface?.querySelector<HTMLButtonElement>('[data-extraction-agent-request]') ?? undefined), 'agentExtract');
  control.dataset.extractionAgentRequest = '';
  control.disabled = option.disabled;
  return control;
}
function closeMenu() {
  menuOpen = false; menu.hidden = true;
  toolbar.querySelector('[aria-controls="knowledge-actions"]')?.setAttribute('aria-expanded', 'false');
}
function renderStatus() {
  status.textContent = busy ? t('loading') : feedback;
  status.hidden = !busy && !feedback;
  status.className = `status${feedbackError ? ' error' : ''}${busy ? ' loading' : ''}`;
  importStatus.hidden = !importProgress;
  if (importProgress) {
    const progress = el('progress'); progress.max = importProgress.total; progress.value = importProgress.completed;
    const cancel = action('stopImport', () => { if (importProgress) { importProgress.cancelled = true; renderStatus(); } }); cancel.disabled = importProgress.cancelled;
    importStatus.replaceChildren(el('span', undefined, `${importProgress.completed}/${importProgress.total} · ${importProgress.current}`), progress, cancel);
  }
}
function renderToolbar() {
  title.textContent = library && library.nameRevision > 0 ? library.title : t('title'); title.title = title.textContent;
  for (const child of [...toolbar.children]) if (child !== title) child.remove();
  if (researchTarget) {
    closeMenu();
    searchRow.hidden = true;
    if (isReadOnlyAppView(app)) return;
    const refresh = button('refresh', () => void refreshResearch());
    const fullLibrary = button('allKnowledge', exitResearch, 'sources');
    refresh.disabled = busy || writeBusy; fullLibrary.disabled = writeBusy;
    toolbar.append(el('span', 'toolbar-spacer'));
    if (researchUnavailable) {
      const latest = button('researchLatest', () => void refreshResearch(true), 'history');
      latest.disabled = busy || writeBusy;
      toolbar.append(latest);
    }
    toolbar.append(refresh, fullLibrary);
    return;
  }
  const options: { key: Message; run: () => void; icon?: string; active?: boolean }[] = [];
  const navigation = targetFocus ? ['graph', 'pages'] as const
    : workspaceActive() ? ['graph', 'candidates'] as const
    : ['graph', 'pages', 'sources', 'candidates'] as const;
  for (const key of navigation) options.push({ key, active: key === tab, run: () => {
    if (writeBusy) return;
    graphRequest++; graphLoading = false;
    insightsOpen = false; insightMarks = [];
    generation++; busy = false; tab = key;
    fullReading = graphPreview = false;
    searchResult = undefined;
    if (!library && key !== 'graph') void loadLibrary(); else render();
  } });
  const searchAction = () => {
    searchOpen = !searchOpen;
    searchRow.hidden = !searchOpen;
    if (searchOpen) searchInput.focus();
  };
  if (library) {
    if (!isReadOnlyAppView(app)) options.push({ key: 'researchHistory', icon: 'history', run: () => void openResearchHistory() });
    options.push({ key: 'renameLibrary', icon: 'rename', run: () => openRename('library') });
    options.push({ key: 'createArticle', icon: 'newArticle', run: openNewEditor });
    options.push({ key: 'allKnowledge', icon: 'sources', run: () => { targetFocus = false; fullReading = graphPreview = insightsOpen = false; insightMarks = []; searchOpen = false; searchResult = undefined; tab = 'graph'; graphScope = undefined; graphBeforeFocus = undefined; void loadLibrary(); } }, { key: 'refresh', run: () => void loadLibrary() });
    if (!targetFocus) options.push({ key: 'import', run: () => pickImport() }, { key: 'importFolder', icon: 'sources', run: () => pickImport(true) }, { key: 'importUrls', icon: 'copyArticleLink', run: () => urlImport.open() });
    if (selected) options.push({ key: 'context', run: () => void shareContext() });
    if (selected?.kind === 'page' && pageDetail && (fullReading || tab === 'graph')) {
      if (!pageDetail.removed) options.push({ key: 'editMarkdown', icon: 'rename', run: openEditor }, { key: 'classifyArticle', icon: 'policy', run: () => openPlacement('page') });
      options.push({ key: 'history', run: () => void openHistory() }, { key: 'exportMarkdown', icon: 'export', run: () => void exportPage('markdown') }, { key: 'exportJson', icon: 'export', run: () => void exportPage('json') });
    }
    if (selected?.kind === 'source' && sourceData && !sourceData.source.removed && (fullReading || tab === 'graph')) {
      options.push({ key: 'moveSourceFolder', icon: 'sources', run: () => openPlacement('source') });
      const source = sourceData.source;
      if (source.byteLength <= ARCHIVED_IMAGE_MAX_BYTES && archivedImageMimeType(source.mimeType))
        options.push({ key: 'copyImageReference', icon: 'copyArticleLink', run: () => void copyImageReference(source) });
    }
    options.push({ key: 'instruction', run: () => void copyInstruction() });
    options.push({ key: 'organize', run: () => void organization.open() });
    options.push({ key: 'health', run: () => void libraryTools.open('health') }, { key: 'policy', run: () => void libraryTools.open('policy') });
  }
  const computed = getComputedStyle(toolbar);
  const available = toolbar.clientWidth - parseFloat(computed.paddingLeft) - parseFloat(computed.paddingRight) - (document.documentElement.hasAttribute('data-shared-header') ? 0 : title.offsetWidth + 8);
  const nav = options.filter(option => ['graph', 'pages', 'sources', 'candidates'].includes(option.key));
  const shown = available >= 250 ? nav : available >= 110 ? [nav.find(option => option.active) ?? nav[0]] : [];
  for (const option of shown) {
    const control = button(option.key, option.run, option.icon);
    control.classList.toggle('active', Boolean(option.active)); control.setAttribute('aria-pressed', String(Boolean(option.active))); toolbar.append(control);
  }
  toolbar.append(el('span', 'toolbar-spacer'));
  if (available >= 75) toolbar.append(button('search', searchAction));
  const more = button('more', () => {
    menuOpen = !menuOpen; menu.hidden = !menuOpen; more.setAttribute('aria-expanded', String(menuOpen));
    if (menuOpen) menu.querySelector('button')?.focus();
  });
  more.setAttribute('aria-expanded', String(menuOpen)); more.setAttribute('aria-controls', menu.id); toolbar.append(more);
  menu.replaceChildren(); menu.hidden = !menuOpen;
  if (available < 75) options.unshift({ key: 'search', run: searchAction });
  for (const option of options.filter(option => !shown.includes(option))) {
    const item = button(option.key, () => { closeMenu(); option.run(); }, option.icon);
    item.className = 'menu-action'; item.append(el('span', undefined, t(option.key)));
    if (option.key === 'organize' && overview?.organization) item.append(el('span', 'badge', String(overview.organization.ready + (overview.organization.activeBatch?.sourceCount ?? 0))));
    const catalogWrite = option.key === 'import' || option.key === 'importFolder' || option.key === 'classifyArticle' || option.key === 'moveSourceFolder';
    item.disabled = writeBusy || (catalogWrite && (Boolean(uncertainOperation()) || organization.blocksWrites() || libraryTools.blocksWrites())); menu.append(item);
  }
  menu.style.top = `${toolbar.getBoundingClientRect().bottom + 6}px`;
  menu.setAttribute('aria-label', t('more'));
  for (const node of toolbar.querySelectorAll('button')) node.disabled = writeBusy;
  searchRow.hidden = !searchOpen;
  searchInput.placeholder = t('search');
  searchKinds.setAttribute('aria-label', t('searchScope'));
  searchKinds.replaceChildren();
  for (const [value, key] of [['', 'all'], ['page', 'pages'], ['source', 'sources']] as const) { const option = el('option', undefined, t(key)); option.value = value; searchKinds.append(option); }
  searchKinds.value = searchKind;
  searchInput.setAttribute('aria-label', t('search'));
  searchSubmit.textContent = t('search'); searchSubmit.disabled = writeBusy;
}
function renderEmpty() {
  view.replaceChildren(emptyLibraryView());
}
function emptyLibraryView() {
  const empty = el('div', 'empty wiki-home');
  const ready = Boolean(overview), loading = busy && libraryReadToken === generation;
  empty.dataset.state = loading ? 'loading' : ready ? 'ready' : 'unloaded';
  empty.setAttribute('aria-busy', String(loading));
  const mark = el('div', 'wiki-home-mark');
  mark.append(icon('read'));
  empty.append(mark, el('h2', undefined, t(ready ? 'libraryReadyEmptyTitle' : 'emptyTitle')),
    el('p', undefined, t(ready ? 'libraryReadyEmptyText' : 'emptyText')));
  if (isReadOnlyAppView(app)) return empty;
  const actions = el('div', 'wiki-home-actions');
  const homeButton = (key: Message, iconName: string, run: () => void) => {
    const control = action(key, run);
    control.classList.add('wiki-home-button');
    control.disabled = busy || writeBusy;
    control.replaceChildren(icon(iconName), el('span', undefined, t(key)));
    return control;
  };
  if (library && ready) actions.append(homeButton('import', 'import', () => pickImport()));
  actions.append(homeButton(loading ? 'libraryOpening' : ready ? 'refreshLibrary' : 'load', ready ? 'refresh' : 'read',
    () => void loadLibrary()));
  if (library && !ready) actions.append(homeButton('import', 'import', () => pickImport()));
  empty.append(actions);
  return empty;
}
function extractionStatus(status?: string) {
  return t(extractionStatusMessage(status));
}
function highlighted(text: string, term: string) {
  const fragment = document.createDocumentFragment();
  const terms = searchTerms(term, 'all').sort((a, b) => b.length - a.length);
  if (!terms.length) { fragment.append(text); return fragment; }
  const expression = new RegExp(terms.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu');
  let offset = 0, count = 0;
  for (const match of text.matchAll(expression)) {
    if (++count > 50) break;
    fragment.append(text.slice(offset, match.index), el('mark', undefined, match[0])); offset = match.index + match[0].length;
  }
  fragment.append(text.slice(offset)); return fragment;
}
function deleteButton(kind: 'page' | 'source', id: string) {
  const control = button(kind === 'page' ? 'deletePage' : 'deleteSource', () => void openDelete(kind, id), 'trash');
  control.dataset.deleteTarget = id;
  control.disabled = deletionBlocked();
  return control;
}
function renderReading(host: HTMLElement, close?: HTMLButtonElement) {
  if (!selected) return;
  const back = close;
  if (selected.kind === 'page' && pageDetail) {
    const page = pageDetail.page;
    const removed = pageDetail.removed;
    const revision = `v${page.revision}${removed ? ` · ${t('deletedHistory')}` : page.category && page.category !== 'other' ? ` · ${t(categoryMessages[page.category])}` : ''}`;
    const history = button('history', () => void openHistory());
    const actions = removed ? [history] : [
      button('rename', () => openRename('page')), button('copyArticleLink', () => void copyArticleLink(page)), history, deleteButton('page', page.id),
    ];
    const sources = new Map(pageDetail.sources.map(source => [source.id, source.displayName ?? source.title]));
    const references = pageDetail.anchors.map(anchor => ({ ...anchorView(anchor), sourceTitle: sources.get(anchor.sourceVersionId) }));
    const article = reading({ title: page.title, body: page.markdown, revision, references }, t, chooseReference, {
      back, actions, edit: removed ? undefined : button('editMarkdown', openEditor, 'rename'),
    });
    if (pageDetail.hasMore) {
      const more = action('loadMoreReferences', () => void loadPageReferences()); more.disabled = busy || writeBusy;
      article.querySelector('.article-references')?.append(more);
    }
    if (!removed) {
      if (selected.revision === undefined || (pageLinks?.page.id === page.id && pageLinks.page.revision === page.revision)) article.append(bodyLinksView(page));
      const links = currentLinksView(page.revision);
      if (links) article.append(links);
    }
    host.append(article);
  }
  if (selected.kind === 'source' && sourceData) {
    const source = sourceData.source;
    const state = sourceData.extraction?.status ?? source.extraction?.status;
    const format = sourceFormat(source);
    const refresh = !selected.extractionId && !isReadOnlyAppView(app) && hasSourceViewCapability(OPEN_MANAGED_FILE);
    let extract: HTMLButtonElement | undefined;
    if (!source.removed && format && !isReadOnlyAppView(app) && (refresh || (state !== 'complete' && (state !== 'partial' || format === 'pdf')))) {
      extract = button(state ? 'reextract' : 'parseFile', () => void extractCurrentSource(refresh), 'reextract');
      extract.disabled = busy || writeBusy || Boolean(uncertainOperation()) || organization.blocksWrites() || libraryTools.blocksWrites();
    }
    const latest = selected.extractionId && !source.removed ? button('latestExtraction', () => void choose('source', source.id), 'history') : undefined;
    if (latest) latest.disabled = busy || writeBusy;
    const readerKey = `${library?.id}:${source.id}:${sourceData.extraction?.id ?? ''}`;
    if (sourceReadingState.key !== readerKey) { sourceReadingState.key = readerKey; sourceReadingState.page = 0; }
    const { article: detail, header } = sourceDetail({
      title: source.displayName ?? source.name, filename: source.name, type: source.mimeType,
      status: source.removed ? t('deletedHistory') : extractionStatus(state), state: source.removed ? 'cancelled' : state, revision: `v${source.revision} · ${source.byteLength} B`, folder: source.folder,
      capturedAt: source.capturedAt, extraction: sourceData.extraction,
      references: sourceData.blocks.map(block => ({
        sourceId: source.id, label: locatorLabel(block.locator), locator: block.locator,
        partial: sourceData?.partialBlockIds?.includes(block.id), excerpt: block.text,
      })),
    }, t, { back, preview: sourcePreviewAction(source), articles: source.removed ? undefined : button('sourceArticles', () => showSourceArticles(source)), extract, latest, agentExtract: selected.extractionId || source.removed ? undefined : sourceExtractionAction(source), rename: source.removed ? undefined : button('rename', () => openRename('source')), remove: source.removed ? undefined : deleteButton('source', source.id), readingState: sourceReadingState });
    if (host !== workspace.detail) detail.prepend(header);
    if (sourceData.hasMore) detail.append(el('p', 'meta', t('moreResults')), action('loadMore', () => {
      const current = sourceData;
      if (!current) return;
      void runRead(async token => {
        const next = await read('knowledge_read', { kind: 'source', id: current.source.id, ...(current.extraction ? { extractionId: current.extraction.id } : {}), offset: current.offset + current.blocks.length }, data.sourceDetail, token);
        if (next) sourceData = { ...current, blocks: [...current.blocks, ...next.blocks], partialBlockIds: [...(current.partialBlockIds ?? []), ...(next.partialBlockIds ?? [])], anchors: [...current.anchors, ...next.anchors], hasMore: next.hasMore };
      });
    }));
    host.append(detail);
    if (host === workspace.detail) return header;
  }
  if (selected.kind === 'candidate' && candidateData) {
    const nameOf = (id: string) => candidateData?.payload.pages.find(page => page.id === id)?.title ?? overview?.pages.find(page => page.id === id)?.title ?? id;
    const binding = candidateData.organization;
    const organizationView = candidateBatch ? { id: candidateBatch.id, rules: candidateBatch.rulesText, sources: candidateBatchSources.map(source => ({ title: source.source.title, id: source.source.id, extractionId: source.extraction!.id, status: extractionStatus(source.extraction?.status), covered: Boolean(binding?.coveredRefs.some(ref => ref.sourceVersionId === source.source.id && ref.extractionId === source.extraction?.id)) })) } : undefined;
    const detail = candidateDetail({
      status: candidateData.status,
      articles: candidateData.payload.pages.map(page => ({
        title: page.title, body: page.markdown, expectedRevision: page.expectedRevision, category: page.category,
        previous: candidatePrevious.get(page.id),
      })),
      references: candidateReferences,
      relations: candidateData.payload.relations.map(relation => ({ from: nameOf(relation.from), fromId: relation.from, to: nameOf(relation.to), toId: relation.to, kind: relation.kind, anchors: relation.anchorIds })),
      organization: organizationView,
      resolution: candidateData.payload.resolution,
    }, t, chooseReference, back);
    if (candidateData.status === 'pending') {
      const apply = action(candidateData.payload.resolution ? 'confirmResolution' : 'approve', () => void applyCandidate());
      const stale = candidateIsStale(candidateData);
      apply.disabled = stale || !candidateReady || busy || writeBusy || Boolean(uncertainOperation()) || organization.blocksWrites() || libraryTools.blocksWrites();
      if (stale) detail.append(el('p', 'meta', t(binding ? 'staleBatchCandidate' : 'staleCandidate')));
      const discard = button('discardCandidate', discardCandidate, 'trash');
      discard.classList.add('discard-candidate'); discard.disabled = deletionBlocked();
      const actions = el('footer', 'candidate-actions'); actions.append(discard, apply); detail.append(actions);
    }
    host.append(detail);
  }
}

const graphRegion = el('section', 'graph-view');
const graphOptions = el('div', 'wiki-graph-options');
graphOptions.append(graphExplorer.toolbar);
graphOptions.id = 'wiki-graph-options';
let graphProjection: { loaded: KnowledgeGraph; type?: GraphType; visible: KnowledgeGraph; analysis: GraphAnalysis } | undefined;
let graphScene: { value: KnowledgeGraph; locale: Locale; interactive: boolean; color: GraphColorMode; heading: HTMLElement; graphContainer: HTMLElement; optionsToggle: HTMLButtonElement; scope: HTMLElement; summary: HTMLElement } | undefined;
let mountedCatalog: 'page' | 'source' | undefined;
const catalogScroll = { page: 0, source: 0 };
let catalogLabels: Locale | undefined;
let readingKey = '';
let readingScroll = 0;
let readingSurface: HTMLElement | undefined;
let readingScrollFrame: number | undefined;

function closeReading() {
  if (writeBusy) return;
  if (insightsOpen) { insightsOpen = false; insightMarks = []; }
  else fullReading = graphPreview = false;
  render();
  const focus = [...content.querySelectorAll<HTMLElement | SVGElement>('.graph-node.selected, .row[aria-current="true"], .wiki-graph-heading .tool, .wiki-workspace-catalog .tool')];
  focus.find(node => node.getClientRects().length && node.matches('.graph-node.selected, .row[aria-current="true"]'))?.focus({ preventScroll: true });
  if (document.activeElement === document.body || document.activeElement instanceof HTMLElement && !document.activeElement.getClientRects().length) {
    focus.find(node => node.getClientRects().length)?.focus({ preventScroll: true });
  }
}

function openCatalog(kind: 'page' | 'source') {
  if (writeBusy) return;
  catalogKind = kind; catalogOpen = true;
  renderWorkspaceCatalog();
}

function renderWorkspaceCatalog() {
  workspace.update({ catalogOpen, detailOpen: insightsOpen || readingSurface === workspace.detail, labels: {
    catalog: t('workspaceCatalog'), detail: t(insightsOpen ? 'graphInsights' : 'workspaceDetail'), showCatalog: t('showCatalog'), hideCatalog: t('hideCatalog'),
    closeDetail: t('closeDetail'), resizeCatalog: t('resizeCatalog'), resizeDetail: t('resizeDetail'),
  } });
  if (catalogLabels !== locale) {
    catalogLabels = locale;
    catalogTabs.replaceChildren(
      action('pages', () => openCatalog('page')),
      action('sources', () => openCatalog('source')),
    );
  }
  for (const [index, control] of [...catalogTabs.querySelectorAll('button')].entries()) {
    control.setAttribute('aria-pressed', String(index === (catalogKind === 'page' ? 0 : 1)));
    control.disabled = writeBusy;
  }
  catalog.placeCount(catalogKind, catalogHeaderCount);
  const current = catalog.element(catalogKind);
  if (catalogBody.firstElementChild !== current) {
    if (mountedCatalog) catalogScroll[mountedCatalog] = workspace.catalog.scrollTop;
    catalogBody.replaceChildren(current);
    mountedCatalog = catalogKind;
    workspace.catalog.scrollTop = catalogScroll[catalogKind];
  }
  if (catalogOpen) catalog.ensure(catalogKind);
}

function currentGraphProjection() {
  const loaded = graph ?? overview?.graph;
  if (!loaded?.nodes.length) { graphProjection = undefined; return; }
  if (graphProjection?.loaded === loaded && graphProjection.type === graphType) return graphProjection;
  const nodes = graphType ? loaded.nodes.filter(node => graphNodeType(node) === graphType) : loaded.nodes;
  const ids = new Set(nodes.map(node => node.id));
  const visible = { ...loaded, nodes, edges: loaded.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)) };
  insightMarks = [];
  graphProjection = { loaded, type: graphType, visible, analysis: analyzeGraph(visible) };
  return graphProjection;
}
function graphResearchContext(target: GraphResearchTarget) {
  const owner = library?.id;
  if (!owner || disposed || !insightsOpen || tab !== 'graph' || searchResult) return;
  const projection = currentGraphProjection();
  if (!projection?.visible.nodes.includes(target.node) ||
      !projection.analysis.insights.some(insight => insight.kind === target.kind && insight.nodeIds.includes(target.node.id))) return;
  const scope = { ...graphScope, type: graphType, partial: projection.loaded.truncated || Boolean(graphScope || graphType) };
  const key = JSON.stringify(['graph', owner, target.kind, target.node.kind, target.node.id, target.node.revision, scope]);
  return { key, owner, scope };
}
function graphResearchAction(target: GraphResearchTarget) {
  const context = graphResearchContext(target);
  return context ? agentRequestAction(context.key) : undefined;
}
async function researchGraphNode(target: GraphResearchTarget) {
  const context = graphResearchContext(target);
  if (!context) return;
  const { key, owner, scope } = context;
  await handoffAgentRequest(key, buildGraphResearchPrompt(owner, target, scope, locale), () => graphResearchContext(target)?.key === key, {
    copied: 'graphResearchCopied', accepted: 'graphResearchAccepted', rejected: 'graphResearchRejected', unknown: 'graphResearchUnknown',
  }, () => graphExplorer.researchControl(target));
}

function updateGraphExplorer(projection: NonNullable<typeof graphProjection>) {
  graphExplorer.update({ graph: projection.loaded, analysis: projection.analysis, locale, type: graphType, color: graphColor, insightsOpen, blocked: writeBusy });
}

function locateGraphNode(id: string) {
  if (disposed || writeBusy || tab !== 'graph' || searchResult) return;
  const target = currentGraphProjection()?.visible.nodes.find(node => node.id === id);
  if (!target) return;
  graphDispose?.locate(id);
  void choose(target.kind, id, target.kind === 'page' ? target.revision : undefined, workspaceActive());
}

function renderGraph(host: HTMLElement, expanded: boolean) {
  if (graphRegion.parentElement !== host) host.replaceChildren(graphRegion);
  const projection = currentGraphProjection();
  if (!projection) {
    graphDispose?.(); graphDispose = undefined; graphScene = undefined;
    graphRegion.replaceChildren(emptyLibraryView());
    return;
  }
  const { loaded, visible: value, analysis } = projection;
  const activeControl = document.activeElement;
  if (!graphScene || graphScene.value !== value || graphScene.locale !== locale || graphScene.interactive !== interactive || graphScene.color !== graphColor) {
    graphDispose?.();
    const heading = el('header', 'wiki-graph-heading');
    const count = t(graphType ? 'graphFilteredCount' : 'graphCount').replace('{nodes}', String(value.nodes.length))
      .replace('{visible}', String(value.nodes.length)).replace('{loaded}', String(loaded.nodes.length)).replace('{edges}', String(value.edges.length));
    heading.append(el('h2', undefined, t('graphTitle')), el('span', 'meta', count));
    if (value.truncated || graphScope) heading.append(el('span', 'badge', t('graphPartial')));
    heading.append(button('refresh', () => void loadLibrary()));
    const scope = el('div', 'graph-scope');
    const panel = el('div', 'panel graph-panel');
    const graphContainer = el('div', 'graph'), canvas = el('div', 'graph-canvas');
    graphContainer.append(canvas);
    const controls = el('div', 'graph-controls');
    const toggle = button(interactive ? 'stopInteract' : 'interact', () => { interactive = !interactive; render(); }, 'interact');
    toggle.setAttribute('aria-pressed', String(interactive));
    const optionsToggle = button('graphTools', () => { graphToolsOpen = !graphToolsOpen; render(); }, 'more');
    optionsToggle.setAttribute('aria-controls', graphOptions.id);
    controls.append(button('fit', () => graphDispose?.fit()), button('zoomOut', () => graphDispose?.zoom(.8)), button('zoomIn', () => graphDispose?.zoom(1.25)), toggle, optionsToggle);
    graphContainer.append(controls);
    if (!value.nodes.length) graphContainer.append(el('p', 'meta graph-filter-empty', t('graphNoMatch')));
    const legend = el('div', 'graph-legend');
    legend.append(el('span', undefined, t(graphColor === 'type' ? 'graphColorType' : 'graphColorCommunity')));
    const explanation = el('details', 'graph-legend-details'), legendTitle = el('summary');
    legendTitle.setAttribute('aria-label', t('legend')); legendTitle.title = t('legend'); legendTitle.append(icon('legend'));
    const keys = el('div', 'graph-key-panel');
    const groupKeys = new Map<string, { tone: string; label: string; count: number }>();
    const graphItems = value.nodes.map(node => {
      const type = graphNodeType(node);
      const community = analysis.communities.get(node.id) ?? 0;
      const group = graphColor === 'type' ? type : `community-${community}`;
      const tone = graphColor === 'type' ? `type-${type}` : `community-${community % 8}`;
      const label = graphColor === 'community' ? t('graphCommunity').replace('{count}', String(community + 1))
        : t(type === 'source' ? 'sources' : categoryMessages[type]);
      const entry = groupKeys.get(group);
      if (entry) entry.count++;
      else groupKeys.set(group, { tone, label, count: 1 });
      return { id: node.id, label: node.title, kind: node.kind, tone, description: label };
    });
    for (const item of groupKeys.values()) {
      const key = el('p', 'graph-node-key', `${item.label} · ${item.count}`);
      key.dataset.tone = item.tone;
      keys.append(key);
    }
    for (const kind of ['reference', 'related', 'supports', 'contradicts', 'listed_in', 'subcategory_of'] as const) {
      if ((kind === 'listed_in' || kind === 'subcategory_of') && !value.edges.some(edge => edge.kind === kind)) continue;
      keys.append(el('p', `graph-key-line ${kind}`, kind === 'reference' ? t('references') : t(kind)));
    }
    keys.append(el('p', 'meta', t('graphHint')));
    explanation.append(legendTitle, keys); graphContainer.append(legend, explanation);
    const summary = el('div', 'graph-summary');
    panel.append(graphContainer, summary); graphRegion.replaceChildren(heading, scope, panel);
    graphScene = { value, locale, interactive, color: graphColor, heading, graphContainer, optionsToggle, scope, summary };
    graphDispose = drawGraph(canvas, graphItems, value.edges.map(edge => ({ source: edge.from, target: edge.to, kind: edge.kind, label: edge.kind === 'reference' ? t('references') : t(edge.kind) })), selected?.id,
      item => {
        const node = value.nodes.find(node => node.id === item.id);
        void choose(item.kind, item.id, node?.kind === 'page' ? node.revision : undefined, workspaceActive());
      }, interactive, graphState, () => { interactive = false; render(); });
  }
  graphDispose?.select(selected?.id);
  graphDispose?.markInsights(insightMarks);
  const { heading, graphContainer, optionsToggle, scope, summary } = graphScene;
  heading.hidden = !expanded;
  optionsToggle.hidden = expanded;
  optionsToggle.disabled = writeBusy;
  optionsToggle.setAttribute('aria-expanded', String(!expanded && graphToolsOpen));
  graphOptions.hidden = !expanded && !graphToolsOpen;
  graphOptions.classList.toggle('compact-graph-options', !expanded);
  const optionsHost = expanded ? graphRegion : graphContainer;
  if (graphOptions.parentElement !== optionsHost) {
    if (expanded) heading.after(graphOptions);
    else graphContainer.append(graphOptions);
  }
  updateGraphExplorer(projection);
  if (activeControl instanceof HTMLElement && graphOptions.contains(activeControl) && activeControl.isConnected && !graphOptions.hidden && document.activeElement !== activeControl) activeControl.focus({ preventScroll: true });
  const focusId = selected?.kind !== 'candidate' ? selected?.id : undefined;
  scope.hidden = !graphScope && !(expanded && focusId);
  scope.replaceChildren();
  if (graphScope) {
    const { centerId, depth } = graphScope;
    const toggle = action(depth === 1 ? 'twoHops' : 'oneHop', () => void focusGraph(depth === 1 ? 2 : 1, centerId));
    toggle.disabled = graphLoading || writeBusy;
    scope.append(action('overviewGraph', returnGraph), toggle);
  } else if (expanded && focusId) {
    const focus = action('focusGraph', () => void focusGraph());
    focus.disabled = graphLoading || writeBusy;
    scope.append(focus);
    if (!fullReading && !graphPreview && (sourceData || pageDetail)) scope.append(action('read', () => { fullReading = true; render(); }));
  }
  summary.replaceChildren(); summary.hidden = expanded;
  if (expanded) return;
  const actions = (kind: 'page' | 'source') => [button('rename', () => openRename(kind)), button('read', () => { fullReading = true; render(); }), button('focusGraph', () => void focusGraph())];
  if (pageDetail && selected?.kind === 'page') {
    const article = el('article', 'summary');
    article.append(readerHeading(pageDetail.page.title, { actions: actions('page') }), el('p', undefined, pageDetail.page.markdown.replace(/^#{1,6}\s+/gm, '').slice(0, 220)));
    article.append(references(pageDetail.anchors.slice(0, 3).map(anchorView), chooseReference)); summary.append(article);
  } else if (sourceData && selected?.kind === 'source') {
    const article = el('article', 'summary source-summary');
    const state = sourceData.extraction?.status ?? sourceData.source.extraction?.status;
    article.append(readerHeading(sourceData.source.displayName ?? sourceData.source.name, { status: statusBadge(extractionStatus(state), state), actions: actions('source') }));
    summary.append(article);
  }
  if (value.truncated) summary.append(el('p', 'meta', t('graphPartial')));
}

function renderView() {
  if (researchTarget) {
    readingSurface = undefined;
    workspace.element.hidden = true;
    view.hidden = false;
    view.classList.remove('graph-view-host');
    content.classList.remove('wiki-workspace-layout', 'wiki-compact-reading', 'graph-layout');
    graphDispose?.(); graphDispose = undefined; graphScene = undefined; graphRegion.remove();
    const readOnly = isReadOnlyAppView(app);
    if (!researchData || readOnly) {
      if (readOnly) view.replaceChildren(el('h2', undefined, t('researchGraph')), el('p', 'meta', t('researchHistoryRestore')));
      else view.replaceChildren();
      return;
    }
    const controls: HTMLElement[] = [];
    if (researchData.status === 'draft') {
      const publish = action('publishResearch', () => void publishResearch());
      publish.disabled = !researchData.nodes.length || Boolean(researchData.missingSources.length) || researchUnavailable ||
        busy || writeBusy || Boolean(uncertainOperation()) || organization.blocksWrites() || libraryTools.blocksWrites();
      controls.push(publish);
    }
    researchPanel.update(researchData, locale, t, locatorLabel, controls, researchUnavailable);
    if (view.firstElementChild !== researchPanel.element) view.replaceChildren(researchPanel.element);
    return;
  }
  const expanded = workspaceActive();
  const insights = tab === 'graph' && insightsOpen && !searchResult ? currentGraphProjection() : undefined;
  const showDetail = expanded && !insights && (fullReading || graphPreview) && Boolean(selected);
  readingSurface = showDetail ? workspace.detail : !expanded && !insights && !searchResult && fullReading && selected ? content : undefined;
  if (readingSurface && selected) {
    const key = JSON.stringify([library?.id, selected.kind, selected.id, selected.revision, selected.extractionId]);
    if (readingKey !== key) { readingKey = key; readingScroll = 0; }
  }
  workspace.element.hidden = !expanded;
  view.hidden = expanded;
  content.classList.toggle('wiki-workspace-layout', expanded);
  content.classList.toggle('wiki-compact-reading', readingSurface === content);
  const compactGraph = tab === 'graph' && !insights && !fullReading && !searchResult;
  content.classList.toggle('graph-layout', expanded || (compactGraph && Boolean((graph ?? overview?.graph)?.nodes.length)));
  catalog.update(selected);
  if (expanded) {
    view.replaceChildren();
    renderWorkspaceCatalog();
    renderGraph(workspace.center, true);
    workspace.detail.replaceChildren();
    let detailHeader: HTMLElement | undefined;
    if (insights) workspace.detail.append(graphExplorer.insightPanel);
    else if (showDetail) {
      detailHeader = renderReading(workspace.detail);
      if (!workspace.detail.children.length && busy) workspace.detail.append(el('p', 'meta', t('loading')));
    }
    workspace.setDetailHeader(detailHeader);
    return;
  }
  workspace.setDetailHeader();
  workspace.detail.replaceChildren();
  view.classList.toggle('graph-view-host', compactGraph);
  if (compactGraph) { renderGraph(view, false); return; }
  graphRegion.remove();
  view.replaceChildren();
  if (insights) {
    updateGraphExplorer(insights);
    const header = readerHeading(t('graphInsights'), { back: button('back', closeReading) });
    view.append(header, graphExplorer.insightPanel);
    return;
  }
  if (searchResult) {
    const list = el('div', 'list');
    if (!searchResult.hits.length) list.append(el('p', 'meta', t('noResults')));
    for (const hit of searchResult.hits) {
      const row = listRow(hit.title, hit.kind === 'page' ? t('pages') : t('sources'), hit.kind === 'page' ? 'pages' : 'sources', () => void openSearchHit(hit));
      row.classList.add('search-result');
      const name = row.querySelector('.name')!; name.replaceChildren(highlighted(hit.title, searchResult.query));
      const snippet = el('span', 'search-snippet'); snippet.append(highlighted(hit.snippet, searchResult.query)); name.append(snippet);
      row.title = `${hit.title}\n${hit.snippet}`; list.append(row);
    }
    const pager = el('nav', 'collection-pager');
    const back = button('previousPage', () => void searchKnowledge(Math.max(0, searchResult!.offset - 20))); back.disabled = !searchResult.offset || busy;
    const more = button('nextPage', () => void searchKnowledge(searchResult!.offset + searchResult!.hits.length)); more.disabled = !searchResult.hasMore || !searchResult.hits.length || busy;
    pager.append(back, el('span', 'meta', `${searchResult.offset + (searchResult.hits.length ? 1 : 0)}–${searchResult.offset + searchResult.hits.length}`), more);
    view.append(list, pager); return;
  }
  if (fullReading && selected) {
    renderReading(view, button('back', closeReading));
  } else {
    const kind = collectionKind();
    if (kind && library) {
      catalog.placeCount(kind);
      view.append(catalog.element(kind));
      catalog.ensure(kind);
    }
    else renderEmpty();
  }
}
function saveReadingScroll() {
  if (readingSurface && readingScrollFrame === undefined && workspace.modeMatchesWidth) readingScroll = readingSurface.scrollTop;
}
// Capture scrolling in the active layout. A resize can reset an old scroll
// container before the observer reports the new layout, so ignore that event.
for (const surface of [content, workspace.detail]) {
  surface.addEventListener('scroll', () => { if (surface === readingSurface) saveReadingScroll(); }, { passive: true, signal: events.signal });
}
function cancelReadingScrollRestore() {
  if (readingScrollFrame !== undefined) cancelAnimationFrame(readingScrollFrame);
  readingScrollFrame = undefined;
}
function restoreReadingAfterResize(surface: HTMLElement, position: number) {
  cancelReadingScrollRestore();
  const key = readingKey;
  // The browser can finish adjusting nested scroll containers after the first
  // layout pass. Restore the same document once the new layout has painted.
  readingScrollFrame = requestAnimationFrame(() => {
    readingScrollFrame = requestAnimationFrame(() => {
      readingScrollFrame = undefined;
      if (!disposed && surface === readingSurface && key === readingKey && workspace.modeMatchesWidth) surface.scrollTop = position;
    });
  });
}
function render(captureReading = true) {
  if (disposed) return;
  if (manualAgentRequest && !manualAgentRequest.current()) manualAgentRequest.dialog.close();
  if (pendingPreview && !previewIsCurrent(pendingPreview)) {
    pendingPreview.controller.abort();
    pendingPreview = undefined;
  }
  const scroll = content.scrollTop;
  const previousReading = readingSurface;
  if (captureReading) saveReadingScroll();
  const focusId = document.activeElement instanceof Element ? document.activeElement.closest<SVGGElement>('.graph-node[data-node-id]')?.dataset.nodeId : undefined;
  renderToolbar(); renderStatus(); renderView();
  const article = pageDetail?.page;
  const reader = article && selected?.kind === 'page' && selected.id === article.id ? readingSurface?.querySelector('.reader .markdown') ?? undefined : undefined;
  inlineImages.update(reader, reader && library && article ? `${library.id}:${article.id}:${article.revision}` : undefined);
  if (readingSurface) {
    readingSurface.scrollTop = readingScroll;
    if (!captureReading && readingScroll) restoreReadingAfterResize(readingSurface, readingScroll);
  } else if (!previousReading) content.scrollTop = scroll;
  if (focusId && !graphRegion.closest('[hidden]')) [...graphRegion.querySelectorAll<SVGGElement>('[data-node-id]')].find(node => node.dataset.nodeId === focusId && node !== document.activeElement)?.focus({ preventScroll: true });
}
searchInput.addEventListener('input', () => { query = searchInput.value; }, { signal: events.signal });
searchInput.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void searchKnowledge(); } }, { signal: events.signal });
searchSubmit.addEventListener('click', () => void searchKnowledge(), { signal: events.signal });
searchKinds.addEventListener('change', () => { searchKind = searchKinds.value; void searchKnowledge(); }, { signal: events.signal });
fileInput.addEventListener('change', () => {
  const files = [...fileInput.files ?? []];
  const folderSelected = fileInput.hasAttribute('webkitdirectory');
  if (folderSelected) fileInput.removeAttribute('webkitdirectory');
  void importFiles(files, folderSelected);
}, { signal: events.signal });
toolbar.addEventListener('focusin', event => {
  if (!(event.target instanceof HTMLButtonElement)) return;
  const target = event.target;
  const style = getComputedStyle(toolbar);
  const rect = target.getBoundingClientRect(), host = toolbar.getBoundingClientRect();
  const left = host.left + parseFloat(style.paddingLeft), right = host.right - parseFloat(style.paddingRight);
  if (rect.left < left) toolbar.scrollLeft -= left - rect.left;
  if (rect.right > right) toolbar.scrollLeft += rect.right - right;
}, { signal: events.signal });
document.addEventListener('pointerdown', event => {
  if (!(event.target instanceof Node) || menu.contains(event.target) || toolbar.contains(event.target)) return;
  closeMenu();
}, { signal: events.signal });
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !menuOpen) return;
  closeMenu(); toolbar.querySelector<HTMLButtonElement>('[aria-controls="knowledge-actions"]')?.focus();
}, { signal: events.signal });
document.addEventListener('click', event => {
  if (!(event.target instanceof Element)) return;
  const article = event.target.closest<HTMLButtonElement>('.reader .wiki-page-link');
  if (article) { void followArticleLink(article); return; }
  const link = event.target.closest<HTMLAnchorElement>('.markdown a');
  if (!link) return;
  event.preventDefault();
  void app.openLink({ url: link.href }).then(result => { if (result.isError) setFeedback(t('error'), true); }, () => setFeedback(t('error'), true));
}, { signal: events.signal });
const applyContext = () => {
  if (disposed) return;
  applySharedHeader(app);
  const context = app.getHostContext();
  const readOnly = isReadOnlyAppView(app), readOnlyChanged = readOnly !== lastReadOnlyContext;
  lastReadOnlyContext = readOnly;
  if (readOnlyChanged && readOnly && historyDialog.open) { historyVersion++; historyDialog.close(); }
  const nextLocale: Locale = context?.locale?.startsWith('zh') ? 'zh' : 'en';
  document.documentElement.dataset.theme = context?.theme ?? 'light';
  if (locale !== nextLocale) { locale = nextLocale; urlImport.render(); render(); }
  else if (readOnlyChanged && researchTarget) render();
  else renderToolbar();
  organization.render();
  libraryTools.render();
  if (readOnlyChanged && !readOnly && researchTarget && !writeBusy) void refreshResearch();
};
app.onhostcontextchanged = applyContext;
async function initialResult(result: KnowledgeResult) {
  if (disposed || writeBusy) return;
  const target: InitialTarget = result.initialTarget ?? { kind: 'library' };
  const identity = JSON.stringify([result.library.id, target, result.type, result.library.revision, result.library.changeSequence]);
  if (lastInitialKey === identity) return;
  const expectedType = { library: 'overview', query: 'search', page: 'page', source: 'source', changeSet: 'candidate', research: 'research_view' }[target.kind];
  if (result.type !== expectedType) throw new Error('TARGET_MISMATCH');
  // Validate the payload before recording deduplication identity.
  if (result.type === 'overview') data.overview.parse(result.data);
  if (result.type === 'graph') data.graph.parse(result.data);
  if (result.type === 'page') data.pageDetail.parse(result.data);
  if (result.type === 'source') data.sourceDetail.parse(result.data);
  if (result.type === 'search') data.search.parse(result.data);
  if (target.kind === 'page') { const value = data.pageDetail.parse(result.data); if (value.page.id !== target.id || value.page.revision !== target.revision) throw new Error('TARGET_MISMATCH'); }
  if (target.kind === 'source' && data.sourceDetail.parse(result.data).source.id !== target.id) throw new Error('TARGET_MISMATCH');
  if (target.kind === 'query' && data.search.parse(result.data).query !== target.query.trim()) throw new Error('TARGET_MISMATCH');
  if (target.kind === 'changeSet') { const value = data.candidate.parse(result.data); if (value.id !== target.id || value.contentHash !== target.contentHash) throw new Error('TARGET_MISMATCH'); }
  if (target.kind === 'research') {
    const value = researchReceiptSchema.parse(result.data);
    if (value.id !== target.id || value.version !== target.version || value.target.id !== target.id || value.target.version !== target.version)
      throw new Error('TARGET_MISMATCH');
  }
  lastInitialKey = identity;
  historyVersion++; historyDialog.close();
  graphRequest++; graphLoading = graphPreview = false;
  insightsOpen = false; insightMarks = [];
  ++generation; busy = false; feedback = ''; feedbackError = false; acceptLibrary(result.library);
  targetFocus = target.kind !== 'library';
  if (target.kind === 'research') {
    await activateResearch(target);
    return;
  }
  clearResearch();
  if (result.type === 'overview') {
    const value = data.overview.parse(result.data);
    adoptOverview(value);
    graph = value.graph;
  }
  if (result.type === 'graph') graph = data.graph.parse(result.data);
  if (target.kind === 'library') { selected = undefined; fullReading = false; tab = 'graph'; searchResult = undefined; graphScope = undefined; graphBeforeFocus = undefined; render(); return; }
  if (target.kind === 'query') {
    selected = undefined; pageDetail = undefined; sourceData = undefined; candidateData = undefined; fullReading = false;
    query = target.query; searchInput.value = query; searchKind = '';
    if (result.type === 'search') { searchResult = data.search.parse(result.data); render(); }
    else await searchKnowledge();
    return;
  }
  if (target.kind === 'page') {
    searchResult = undefined;
    tab = 'pages';
    if (result.type === 'page') {
      const value = data.pageDetail.parse(result.data);
      if (value.page.id !== target.id || value.page.revision !== target.revision) throw new Error('TARGET_MISMATCH');
      pageDetail = value; pageLinks = undefined; selected = { kind: 'page', id: target.id, revision: target.revision }; fullReading = true; render();
      if (!value.removed) await runRead(token => loadLinks(value.page.id, token));
    }
    else await choose('page', target.id, target.revision);
  }
  if (target.kind === 'source') {
    tab = 'sources';
    if (result.type === 'source') {
      const value = data.sourceDetail.parse(result.data);
      if (value.source.id !== target.id) throw new Error('TARGET_MISMATCH');
      sourceData = value;
      selected = { kind: 'source', id: target.id, extractionId: value.extraction?.id };
      fullReading = true; searchResult = undefined; render();
    } else await choose('source', target.id);
  }
  if (target.kind === 'changeSet') {
    tab = 'candidates';
    if (result.type === 'candidate') {
      const value = data.candidate.parse(result.data);
      if (value.id !== target.id || value.contentHash !== target.contentHash) throw new Error('TARGET_MISMATCH');
      selected = { kind: 'candidate', id: value.id }; fullReading = true; searchResult = undefined;
      candidateData = value;
      clearCandidateReview();
      await runRead(token => hydrateCandidate(value, token));
    } else await choose('candidate', target.id);
  }
}
app.ontoolresult = result => {
  if (disposed) return;
  if (result.isError) { setFeedback(t('error'), true); return; }
  const parsed = resultSchema.safeParse(result.structuredContent);
  if (!parsed.success) { setFeedback(t('error'), true); return; }
  void initialResult(parsed.data).catch(() => { if (!disposed) setFeedback(t('error'), true); });
};
let toolbarWidth = 0;
const toolbarObserver = new ResizeObserver(() => {
  if (disposed || toolbar.clientWidth === toolbarWidth) return;
  toolbarWidth = toolbar.clientWidth; renderToolbar();
});
toolbarObserver.observe(toolbar);
app.onteardown = async () => {
  cancelReadingScrollRestore();
  manualAgentRequest?.dialog.remove(); manualAgentRequest = undefined;
  disposed = true; generation++; graphRequest++; historyVersion++; historyDialog.remove(); inlineImages.dispose(); pageEditor.dispose(); uncertainOperations.clear(); pendingDeletions.clear(); pendingCreations.clear(); pendingDiscards.clear(); pendingResearchPublications.clear(); agentRequests.clear(); events.abort(); toolbarObserver.disconnect(); workspace.dispose(); catalog.reset(); graphExplorer.reset(); graphDispose?.(); clearResearch(); organization.dispose(); libraryTools.dispose(); urlImport.dispose(); renameDialog.dispose();
  contextPublisher.close(); sharedReferenceKey = undefined; contextMayContainReference = false; pendingShare = undefined;
  pendingPreview?.controller.abort();
  pendingPreview = undefined;
  return {};
};
render();
void app.connect().then(applyContext).catch(() => setFeedback(t('error'), true));
