import type { z } from 'zod';
import type { KnowledgeResult } from '../contracts';
import { CatalogTree } from './catalog-tree';
import { collection } from './data';
import { icon } from './icons';
import type { Locale, Message } from './i18n';
import { candidateStatus, listRow, statusBadge } from './views';

type Collection = z.infer<typeof collection>;
export type CatalogKind = Collection['kind'];
type Selection = { kind: CatalogKind; id: string; revision?: number };
type Translate = (key: Message) => string;

interface CatalogOptions {
  request: (args: Record<string, unknown>) => Promise<KnowledgeResult>;
  groups: (args: Record<string, unknown>) => Promise<KnowledgeResult>;
  library: () => string | undefined;
  t: Translate;
  locale: () => Locale;
  blocked: () => boolean;
  canWrite: () => boolean;
  choose: (kind: CatalogKind, id: string, revision?: number) => void;
  remove: (kind: 'page' | 'source', id: string) => void;
  createPage: () => void;
}

const PAGE_SIZE = 20;
const SEARCH_DELAY = 180;
const kinds = ['page', 'source', 'candidate'] as const;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
};
const makeButton = (className: string, click: () => void, iconName?: string) => {
  const element = make('button', className);
  element.type = 'button';
  if (iconName) element.append(icon(iconName));
  element.addEventListener('click', click);
  return element;
};
function addOption(select: HTMLSelectElement, value: string, label: string) {
  const option = make('option');
  option.value = value;
  option.textContent = label;
  select.append(option);
}

export function extractionStatusMessage(status?: string): Message {
  switch (status) {
    case 'complete': return 'parsed';
    case 'partial': return 'partial';
    case 'needs-ocr': return 'needsOcr';
    case 'unsupported': return 'unsupported';
    case 'failed': return 'failed';
    default: return 'pending';
  }
}

interface Pane {
  kind: CatalogKind;
  root: HTMLElement;
  tree?: CatalogTree;
  controls: HTMLFormElement;
  filter: HTMLInputElement;
  sort: HTMLSelectElement;
  count: HTMLElement;
  total?: number;
  hasFolders: boolean;
  notice: HTMLElement;
  retry: HTMLButtonElement;
  list: HTMLElement;
  pager: HTMLElement;
  back: HTMLButtonElement;
  next: HTMLButtonElement;
  range: HTMLElement;
  query: string;
  searchTimer?: number;
  composing: boolean;
  offset: number;
  previous: number[];
  request: number;
  state: 'idle' | 'loading' | 'ready' | 'error';
  value?: Collection;
  rows: Map<HTMLButtonElement, Selection>;
}

/** Stable catalog controls and independent, library-bound reads for each directory. */
export class WikiCatalog {
  private readonly panes = new Map<CatalogKind, Pane>();
  private owner?: string;
  private locale?: Locale;
  private selected?: Selection;
  private pageSource?: { id: string; title: string };
  private readonly sourceScope = make('div', 'catalog-source-scope');
  private readonly sourceName = make('span');
  private readonly clearSource = makeButton('tool', () => this.filterBySource(), 'close');
  private readonly addPage = makeButton('tool', () => this.options.createPage(), 'newArticle');

  constructor(private readonly options: CatalogOptions) {
    this.sourceScope.append(icon('sourceArticles'), this.sourceName, this.clearSource);
    for (const kind of kinds) this.panes.set(kind, this.makePane(kind));
  }

  element(kind: CatalogKind): HTMLElement {
    return this.panes.get(kind)!.root;
  }

  placeCount(kind: CatalogKind, host?: HTMLElement): void {
    const { count, controls } = this.panes.get(kind)!;
    if (host && count.parentElement !== host) host.replaceChildren(count);
    else if (!host && count.parentElement !== controls) controls.append(count);
  }

  openFolder(folder: string[]): void {
    this.syncOwner();
    this.panes.get('source')!.tree?.openFolder(folder);
  }

  filterBySource(source?: { id: string; title: string }): void {
    this.syncOwner();
    if (this.pageSource?.id === source?.id && this.pageSource?.title === source?.title) return;
    this.pageSource = source;
    const pane = this.panes.get('page')!;
    this.cancelSearch(pane);
    this.invalidateEntries(pane, true);
    pane.tree?.reset(); pane.tree?.setQuery(pane.query);
    this.renderRows(pane);
    this.ensurePane(pane);
  }

  clearRemovedSource(id: string): void {
    if (this.pageSource?.id === id) this.filterBySource();
  }

  ensure(kind: CatalogKind): void {
    this.syncOwner();
    this.ensurePane(this.panes.get(kind)!);
  }

  refresh(kind: CatalogKind): void {
    this.syncOwner();
    const pane = this.panes.get(kind)!;
    if (pane.composing) return;
    this.cancelSearch(pane);
    pane.tree?.refresh();
    if (pane.state !== 'loading') void this.load(pane, pane.offset, pane.previous);
  }

  /** Seed a directory known to contain zero entries from the current library overview. */
  seedEmpty(kind: CatalogKind): void {
    this.syncOwner();
    const pane = this.panes.get(kind)!;
    this.cancelSearch(pane);
    this.invalidateEntries(pane, true);
    pane.value = { kind, items: [], total: 0, offset: 0, hasMore: false };
    pane.state = 'ready';
    pane.tree?.seedEmpty();
    this.setCount(pane, 0);
    this.renderRows(pane);
  }

  invalidate(): void {
    for (const pane of this.panes.values()) {
      this.invalidateEntries(pane);
      pane.tree?.invalidate();
      this.renderRows(pane);
    }
  }

  update(selected?: Selection): void {
    this.syncOwner();
    this.selected = selected;
    const locale = this.options.locale();
    const translated = locale !== this.locale;
    this.locale = locale;
    for (const pane of this.panes.values()) {
      if (translated) {
        this.translate(pane);
        this.renderRows(pane);
      } else this.renderStatus(pane);
      pane.tree?.update(translated);
    }
  }

  reset(): void {
    this.owner = undefined;
    this.selected = undefined;
    this.pageSource = undefined;
    for (const pane of this.panes.values()) {
      this.cancelSearch(pane);
      pane.filter.value = '';
      pane.sort.value = 'updated';
      pane.query = '';
      pane.composing = false;
      pane.offset = 0;
      pane.previous = [];
      this.setCount(pane);
      pane.tree?.reset();
    }
    this.invalidate();
  }

  private syncOwner(): void {
    const current = this.options.library();
    if (current === this.owner) return;
    this.reset();
    this.owner = current;
  }

  private makePane(kind: CatalogKind): Pane {
    const root = make('section', 'wiki-catalog');
    const controls = make('form', 'collection-controls');
    const queryControl = make('label', 'collection-query');
    const filter = make('input', 'catalog-query');
    filter.type = 'search';
    filter.maxLength = 200;
    queryControl.append(icon('search'), filter);
    const sortControl = make('label', 'collection-sort-control');
    const sort = make('select', 'catalog-sort');
    addOption(sort, 'updated', '');
    addOption(sort, 'name', '');
    sortControl.append(icon('sort'), sort);
    const count = make('span', 'catalog-count');
    count.hidden = true;
    controls.append(queryControl, sortControl, count);
    if (kind === 'page') controls.append(this.addPage);

    const entries = make('div', 'catalog-entries');
    const list = make('div', 'list');
    const notice = make('p', 'meta');
    notice.setAttribute('role', 'status');
    const pager = make('nav', 'collection-pager');
    const range = make('span', 'meta');
    const retry = makeButton('action wiki-catalog-retry', () => this.refresh(kind), 'refresh');
    const back = makeButton('tool', () => {
      const offset = pane.previous.at(-1) ?? 0;
      void this.load(pane, offset, pane.previous.slice(0, -1));
    }, 'previousPage');
    const next = makeButton('tool', () => {
      const value = pane.value;
      if (!value?.hasMore || !value.items.length) return;
      void this.load(pane, value.offset + value.items.length, [...pane.previous, value.offset]);
    }, 'nextPage');
    pager.append(back, range, next);
    entries.append(notice, retry, list, pager);
    const pane: Pane = {
      kind, root, controls, filter, sort, count, notice, retry, list, pager, back, next, range,
      query: '', composing: false, hasFolders: false, offset: 0, previous: [], request: 0, state: 'idle', rows: new Map(),
    };
    if (kind === 'page' || kind === 'source') {
      pane.tree = new CatalogTree({
        kind, entries, t: this.options.t, library: this.options.library, blocked: this.options.blocked,
        request: args => this.options.groups({ ...args, ...this.sourceFilter(kind) }),
        scopeChanged: (resetPage = true) => {
          this.invalidateEntries(pane, resetPage);
          this.renderRows(pane);
          if (pane.searchTimer === undefined && !pane.composing) void this.load(pane, pane.offset, pane.previous);
        },
        totalChanged: total => this.setCount(pane, total),
        foldersChanged: hasFolders => {
          if (pane.hasFolders === hasFolders) return;
          pane.hasFolders = hasFolders;
          this.renderStatus(pane);
        },
      });
      root.append(controls);
      if (kind === 'page') root.append(this.sourceScope);
      root.append(pane.tree.element);
    } else root.append(controls, entries);
    controls.addEventListener('submit', event => {
      event.preventDefault();
      if (!pane.composing) this.queueSearch(pane, true);
    });
    filter.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || pane.composing) return;
      event.preventDefault();
      this.queueSearch(pane, true);
    });
    filter.addEventListener('input', () => { if (!pane.composing) this.queueSearch(pane); });
    filter.addEventListener('compositionstart', () => { pane.composing = true; });
    filter.addEventListener('compositionend', () => {
      pane.composing = false;
      this.queueSearch(pane);
      this.ensurePane(pane);
    });
    sort.addEventListener('change', () => {
      this.cancelSearch(pane);
      this.invalidateEntries(pane, true);
      this.renderRows(pane);
      this.ensurePane(pane);
    });
    this.translate(pane);
    this.renderStatus(pane);
    return pane;
  }

  private translate(pane: Pane): void {
    const t = this.options.t;
    const search = pane.kind === 'page' ? 'catalogPageSearch' : pane.kind === 'source' ? 'catalogSourceSearch' : 'catalogCandidateSearch';
    pane.filter.placeholder = t(search);
    pane.filter.setAttribute('aria-label', t(search));
    pane.sort.setAttribute('aria-label', t('sort'));
    pane.sort.options[0].textContent = t('sortUpdated');
    pane.sort.options[1].textContent = t('sortName');
    pane.retry.replaceChildren(icon('refresh'), t('load'));
    pane.pager.setAttribute('aria-label', t('pageNavigation'));
    pane.back.setAttribute('aria-label', t('previousPage'));
    pane.back.title = t('previousPage');
    pane.next.setAttribute('aria-label', t('nextPage'));
    pane.next.title = t('nextPage');
    if (pane.kind === 'page') {
      this.addPage.title = t('createArticle'); this.addPage.setAttribute('aria-label', this.addPage.title);
      this.clearSource.title = t('clearSourceFilter'); this.clearSource.setAttribute('aria-label', this.clearSource.title);
    }
    this.setCount(pane, pane.total);
  }

  private setCount(pane: Pane, total?: number): void {
    pane.total = total;
    const t = this.options.t;
    const text = total === undefined ? '' : pane.kind === 'candidate' ? `${total} ${t('items')}`
      : t(pane.kind === 'page' ? 'catalogPageCount' : 'catalogSourceCount').replace('{count}', String(total));
    if (pane.count.textContent !== text) pane.count.textContent = text;
    pane.count.hidden = total === undefined;
  }

  private renderRows(pane: Pane): void {
    const { value, list } = pane;
    const t = this.options.t;
    const focused = document.activeElement instanceof HTMLButtonElement ? pane.rows.get(document.activeElement) : undefined;
    pane.rows.clear();
    list.replaceChildren();
    const append = (name: string, subtitle: string, iconName: string, selection: Selection) => {
      const row = listRow(name, subtitle, iconName, () => {
        if (!this.options.blocked() && pane.state === 'ready') this.options.choose(selection.kind, selection.id, selection.revision);
      });
      pane.rows.set(row, selection);
      const { kind, id } = selection;
      if (kind === 'candidate') list.append(row);
      else {
        const entry = make('div', 'catalog-entry');
        const remove = makeButton('tool catalog-delete', () => this.options.remove(kind, id), 'trash');
        remove.dataset.deleteTarget = id;
        remove.title = `${t(kind === 'page' ? 'deletePage' : 'deleteSource')} · ${name}`;
        remove.setAttribute('aria-label', remove.title);
        entry.append(row, remove); list.append(entry);
      }
      return row;
    };
    if (value?.kind === 'page') for (const page of value.items) append(page.title, `v${page.revision}`, 'pages', { kind: 'page', id: page.id, revision: page.revision });
    if (value?.kind === 'source') for (const source of value.items) {
      const row = append(source.displayName ?? source.name, '', 'sources', { kind: 'source', id: source.id });
      const state = source.extraction?.status ?? 'pending';
      const status = statusBadge(t(extractionStatusMessage(state)), state, true);
      status.classList.add('catalog-source-status');
      status.dataset.extractionState = state;
      row.querySelector('.meta')?.replaceWith(status);
    }
    if (value?.kind === 'candidate') for (const candidate of value.items) append(candidate.titles.join(' · ') || t('noChange'), candidateStatus(candidate.status, t), 'candidates', { kind: 'candidate', id: candidate.id });
    this.renderStatus(pane);
    if (focused) {
      const restored = [...pane.rows].find(([, item]) => item.id === focused.id && item.revision === focused.revision)?.[0];
      restored?.focus({ preventScroll: true });
    }
  }

  private renderStatus(pane: Pane): void {
    const t = this.options.t;
    const loading = pane.state === 'loading';
    const blocked = this.options.blocked();
    const disabled = loading || blocked;
    if (pane.kind === 'page') {
      this.addPage.disabled = !this.options.canWrite();
      this.clearSource.disabled = blocked;
      this.sourceScope.hidden = !this.pageSource;
      const label = this.pageSource ? `${t('sourceFilter')} · ${this.pageSource.title}` : '';
      this.sourceName.textContent = this.sourceName.title = label;
    }
    const value = pane.value;
    pane.root.setAttribute('aria-busy', String(loading));
    pane.filter.disabled = pane.sort.disabled = blocked;
    pane.sort.title = `${t('sort')} · ${pane.sort.selectedOptions[0]?.textContent ?? ''}`;
    pane.notice.className = loading ? 'status loading' : pane.state === 'error' ? 'status error' : 'meta';
    pane.notice.hidden = !loading && pane.state !== 'error' && !(value && value.items.length === 0 && !pane.hasFolders);
    const notice = loading ? t('loading') : pane.state === 'error' ? t('error') : value?.items.length === 0 ? t('noResults') : '';
    if (pane.notice.textContent !== notice) pane.notice.textContent = notice;
    pane.retry.hidden = pane.state !== 'error' && pane.state !== 'idle';
    pane.retry.disabled = disabled;
    pane.pager.hidden = !value || (!value.offset && !value.hasMore);
    pane.back.disabled = disabled || !value?.offset;
    pane.next.disabled = disabled || !value?.hasMore || !value.items.length;
    pane.range.textContent = value ? `${value.offset + (value.items.length ? 1 : 0)}–${value.offset + value.items.length} / ${value.total}` : '';
    for (const [row, item] of pane.rows) {
      row.disabled = disabled;
      const selected = this.selected;
      const current = selected?.kind === item.kind && selected.id === item.id
        && (selected.revision === undefined || item.revision === undefined || selected.revision === item.revision);
      row.setAttribute('aria-current', String(current));
    }
    for (const button of pane.list.querySelectorAll<HTMLButtonElement>('.catalog-delete')) button.disabled = disabled || !this.options.canWrite();
  }

  private invalidateEntries(pane: Pane, resetPage = false): void {
    pane.request++;
    pane.state = 'idle';
    pane.value = undefined;
    if (pane.kind !== 'page') this.setCount(pane);
    if (resetPage) { pane.offset = 0; pane.previous = []; }
  }

  private ensurePane(pane: Pane): void {
    if (pane.searchTimer !== undefined || pane.composing) return;
    pane.tree?.ensure();
    if (pane.state === 'idle') void this.load(pane, pane.offset, pane.previous);
  }

  private cancelSearch(pane: Pane): void {
    window.clearTimeout(pane.searchTimer);
    pane.searchTimer = undefined;
  }

  private queueSearch(pane: Pane, immediate = false): void {
    const query = pane.filter.value.trim();
    const changed = query !== pane.query;
    if (!changed && pane.searchTimer === undefined) return;
    this.cancelSearch(pane);
    if (changed) {
      pane.query = query;
      this.invalidateEntries(pane, true);
      pane.tree?.setQuery(query);
      this.renderRows(pane);
    }
    if (immediate || !query) { this.ensurePane(pane); return; }
    pane.searchTimer = window.setTimeout(() => {
      pane.searchTimer = undefined;
      this.ensurePane(pane);
    }, SEARCH_DELAY);
  }

  private async load(pane: Pane, offset: number, previous: number[]): Promise<void> {
    const owner = this.owner;
    const scope = pane.tree ? pane.tree.scope : {};
    if (!owner || !scope || owner !== this.options.library() || this.options.blocked()) return;
    const request = ++pane.request;
    const current = () => pane.request === request && this.owner === owner && this.options.library() === owner;
    pane.offset = offset;
    pane.previous = previous;
    pane.state = 'loading';
    this.renderStatus(pane);
    try {
      const response = await this.options.request({
        kind: pane.kind, query: pane.query, sort: pane.sort.value,
        order: pane.sort.value === 'name' ? 'asc' : 'desc', offset, limit: PAGE_SIZE,
        ...scope, ...this.sourceFilter(pane.kind),
      });
      if (!current()) return;
      if (response.library.id !== owner || response.type !== 'list') throw new Error('Catalog response mismatch');
      const value = collection.parse(response.data);
      if (value.kind !== pane.kind || value.offset !== offset) throw new Error('Catalog page mismatch');
      if (offset > 0 && !value.items.length) {
        // The directory can shrink while the user is viewing a later page.
        pane.offset = 0;
        pane.previous = [];
        pane.state = 'idle';
        await this.load(pane, 0, []);
        return;
      }
      pane.value = value;
      pane.state = 'ready';
      if (pane.kind !== 'page') this.setCount(pane, value.total);
    } catch {
      if (!current()) return;
      pane.value = undefined;
      pane.state = 'error';
      if (pane.kind !== 'page') this.setCount(pane);
    }
    if (current()) this.renderRows(pane);
  }
  private sourceFilter(kind: CatalogKind): { sourceVersionId?: string } {
    return kind === 'page' && this.pageSource ? { sourceVersionId: this.pageSource.id } : {};
  }
}
