import type { z } from 'zod';
import { sourceFolderSchema, type KnowledgeResult } from '../contracts';
import { catalogGroups } from './data';
import { icon } from './icons';
import { categoryMessages, type Message } from './i18n';

type Groups = z.infer<typeof catalogGroups>;
type Scope = { category: string } | { folder: string[] };

interface CatalogTreeOptions {
  kind: 'page' | 'source';
  entries: HTMLElement;
  t: (key: Message) => string;
  library: () => string | undefined;
  blocked: () => boolean;
  request: (args: Record<string, unknown>) => Promise<KnowledgeResult>;
  scopeChanged: (resetPage?: boolean) => void;
  totalChanged: (total?: number) => void;
  foldersChanged: (hasFolders: boolean) => void;
}

const PAGE_SIZE = 20;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

function button(className: string, click: () => void, iconName?: string): HTMLButtonElement {
  const element = make('button', className);
  element.type = 'button';
  if (iconName) element.append(icon(iconName));
  element.addEventListener('click', click);
  return element;
}

/** Group and folder navigation. The directory entries keep their own request window. */
export class CatalogTree {
  readonly element = make('div', 'catalog-tree');
  private readonly breadcrumb = make('nav', 'catalog-breadcrumb');
  private readonly groupRows = make('div', 'catalog-group-rows');
  private readonly status = make('p', 'meta');
  private readonly retry = button('action wiki-catalog-retry', () => this.refresh(), 'refresh');
  private readonly pager = make('nav', 'collection-pager catalog-folder-pager');
  private readonly range = make('span', 'meta');
  private readonly back = button('tool', () => {
    void this.load(this.previous.at(-1) ?? 0, this.previous.slice(0, -1));
  }, 'previousPage');
  private readonly next = button('tool', () => {
    const value = this.value;
    if (!value?.hasMore || !value.items.length) return;
    void this.load(value.offset + value.items.length, [...this.previous, value.offset]);
  }, 'nextPage');
  private folder: string[] = [];
  private category?: string | null;
  private query = '';
  private value?: Groups;
  private offset = 0;
  private previous: number[] = [];
  private state: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  private epoch = 0;

  constructor(private readonly options: CatalogTreeOptions) {
    this.status.setAttribute('role', 'status');
    this.pager.append(this.back, this.range, this.next);
    this.element.append(this.breadcrumb, this.status, this.retry, this.groupRows, this.pager, options.entries);
    this.update(true);
  }

  get scope(): Scope | undefined {
    if (this.options.kind === 'source') return { folder: [...this.folder] };
    if (this.category && this.value?.items.some(item => item.key === this.category)) return { category: this.category };
  }

  setQuery(query: string): void {
    if (this.query === query) return;
    this.query = query;
    if (query && this.category === null) this.category = undefined;
    this.resetGroupWindow();
  }

  openFolder(folder: string[]): void {
    if (this.options.kind !== 'source') return;
    const path = sourceFolderSchema.safeParse(folder);
    if (!path.success) return;
    this.changeFolder(path.data);
  }

  ensure(): void {
    if (this.state === 'idle') this.refresh();
  }

  refresh(): void {
    if (this.state !== 'loading') void this.load(this.offset, this.previous);
  }

  seedEmpty(): void {
    this.epoch++;
    this.offset = 0;
    this.previous = [];
    this.category = undefined;
    const empty = { items: [], total: 0, offset: 0, hasMore: false };
    this.value = this.options.kind === 'page'
      ? { ...empty, kind: 'page', groupBy: 'category' }
      : { ...empty, kind: 'source', groupBy: 'folder' };
    this.state = 'ready';
    this.drawGroups();
  }

  invalidate(): void {
    this.epoch++;
    this.value = undefined;
    this.state = 'idle';
    if (this.options.kind === 'page') this.options.totalChanged();
    this.drawGroups();
  }

  reset(): void {
    this.folder = [];
    this.category = undefined;
    this.query = '';
    this.resetGroupWindow();
  }

  update(translated = false): void {
    if (translated) {
      const t = this.options.t;
      this.retry.replaceChildren(icon('refresh'), t('catalogRetryGroups'));
      this.breadcrumb.setAttribute('aria-label', t('catalogFolders'));
      this.pager.setAttribute('aria-label', t('catalogFolderPagination'));
      this.back.setAttribute('aria-label', t('previousPage'));
      this.next.setAttribute('aria-label', t('nextPage'));
      this.drawGroups();
    } else this.updateStatus();
  }

  private changeFolder(folder: string[]): void {
    if (this.folder.length === folder.length && folder.every((part, i) => this.folder[i] === part)) return;
    this.folder = [...folder];
    this.resetGroupWindow();
    this.options.scopeChanged();
    this.ensure();
  }

  private resetGroupWindow(): void {
    this.offset = 0;
    this.previous = [];
    this.invalidate();
  }

  private drawGroups(): void {
    const activeElement = document.activeElement;
    const entries = this.options.entries;
    const toggleKey = activeElement instanceof HTMLElement ? activeElement.dataset.groupKey : undefined;
    const crumbDepth = activeElement instanceof HTMLElement ? activeElement.dataset.folderDepth : undefined;
    const hadBranch = this.groupRows.contains(entries);
    this.breadcrumb.replaceChildren();
    const folder = this.options.kind === 'source';
    if (folder && this.folder.length) {
      const route = [this.options.t('catalogRoot'), ...this.folder];
      route.forEach((label, depth) => {
        const crumb = button('catalog-crumb', () => {
          if (this.options.blocked()) return;
          this.changeFolder(this.folder.slice(0, depth));
          this.breadcrumb.querySelector<HTMLButtonElement>('[aria-current]')?.focus({ preventScroll: true });
        });
        crumb.textContent = crumb.title = label;
        crumb.setAttribute('aria-label', label);
        crumb.dataset.folderDepth = String(depth);
        if (depth === route.length - 1) crumb.setAttribute('aria-current', 'location');
        this.breadcrumb.append(crumb);
      });
    }

    if (hadBranch) this.element.append(entries);
    this.groupRows.replaceChildren();
    const items = this.value?.items ?? [];
    const order = Object.keys(categoryMessages);
    const ordered = folder ? items : items.slice().sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    for (const item of ordered) {
      const key = item.key;
      const label = folder ? key : this.options.t(categoryMessages[key as keyof typeof categoryMessages] ?? 'categoryOther');
      const expanded = !folder && this.category === key;
      const toggle = button(folder ? 'catalog-folder-row' : 'catalog-group-toggle', () => {
        if (this.options.blocked() || this.state !== 'ready') return;
        if (folder) {
          this.changeFolder([...this.folder, key]);
          this.breadcrumb.querySelector<HTMLButtonElement>('[aria-current]')?.focus({ preventScroll: true });
        } else {
          this.category = this.category === key ? null : key;
          this.drawGroups();
          this.options.scopeChanged();
        }
      }, folder ? 'sources' : 'pages');
      if (folder) toggle.dataset.folderName = key;
      else {
        toggle.dataset.groupKey = key;
        toggle.setAttribute('aria-expanded', String(expanded));
      }
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('aria-description', `${item.count} ${this.options.t('items')}`);
      toggle.title = label;
      const name = make('span', 'catalog-group-name'), count = make('span', 'catalog-group-count');
      name.textContent = label;
      count.textContent = String(item.count);
      toggle.append(name, count);
      const group = folder ? undefined : make('section', 'catalog-group');
      if (group) {
        group.dataset.groupKey = key;
        group.append(toggle);
        this.groupRows.append(group);
      } else this.groupRows.append(toggle);
      if (expanded) {
        const branch = make('div', 'catalog-group-branch');
        branch.append(entries);
        group?.append(branch);
      }
      if (toggleKey === key) toggle.focus({ preventScroll: true });
    }
    this.updateStatus();
    if (folder) this.options.foldersChanged(Boolean(this.value?.total));
    if (crumbDepth !== undefined) {
      const crumb = [...this.breadcrumb.querySelectorAll('button')].find(button => button.dataset.folderDepth === crumbDepth);
      crumb?.focus({ preventScroll: true });
    } else if (hadBranch && activeElement instanceof HTMLElement && entries.contains(activeElement)) {
      activeElement.focus({ preventScroll: true });
    }
  }

  private updateStatus(): void {
    const t = this.options.t;
    const blocked = this.options.blocked();
    const loading = this.state === 'loading';
    const folder = this.options.kind === 'source';
    this.breadcrumb.hidden = !folder || !this.folder.length;
    this.groupRows.hidden = !this.value?.items.length;
    const emptyGroups = this.state === 'ready' && !folder && !this.value?.items.length;
    this.status.hidden = !loading && this.state !== 'error' && !emptyGroups;
    this.status.className = loading ? 'status loading' : this.state === 'error' ? 'status error' : 'meta';
    this.status.textContent = loading ? t('loading') : this.state === 'error' ? t('error') : emptyGroups ? t('noResults') : '';
    this.retry.hidden = this.state !== 'error';
    this.retry.disabled = blocked;
    this.pager.hidden = !folder || !(this.offset || this.value?.hasMore);
    this.back.disabled = blocked || loading || !this.offset;
    this.next.disabled = blocked || loading || !this.value?.hasMore || !this.value.items.length;
    const value = this.value;
    this.range.textContent = value ? `${value.offset + (value.items.length ? 1 : 0)}–${value.offset + value.items.length} / ${value.total}` : '';
    this.options.entries.hidden = !folder && (!this.scope || !this.groupRows.contains(this.options.entries));
    for (const control of this.breadcrumb.querySelectorAll('button')) control.disabled = blocked;
    for (const control of this.groupRows.querySelectorAll<HTMLButtonElement>('.catalog-folder-row, .catalog-group-toggle')) control.disabled = blocked || loading;
  }

  private async load(offset: number, previous: number[]): Promise<void> {
    const owner = this.options.library();
    const groupBy = this.options.kind === 'page' ? 'category' : 'folder';
    if (!owner || this.options.blocked()) return;
    const epoch = ++this.epoch;
    const isCurrent = () => epoch === this.epoch && owner === this.options.library();
    this.offset = offset;
    this.previous = previous;
    this.state = 'loading';
    this.updateStatus();
    try {
      const response = await this.options.request({
        kind: this.options.kind, groupBy, offset, limit: PAGE_SIZE, query: this.query,
        ...(groupBy === 'folder' ? { folder: [...this.folder] } : {}),
      });
      if (!isCurrent()) return;
      if (response.library.id !== owner || response.type !== 'groups') throw new Error('Catalog groups response mismatch');
      const value = catalogGroups.parse(response.data);
      if (value.kind !== this.options.kind || value.groupBy !== groupBy || value.offset !== offset) throw new Error('Catalog groups page mismatch');
      if (offset > 0 && !value.items.length) {
        await this.load(0, []);
        return;
      }
      const previousScope = this.scope;
      const previousCategory = previousScope && 'category' in previousScope ? previousScope.category : undefined;
      this.value = value;
      this.state = 'ready';
      if (groupBy === 'category') {
        const active = this.category;
        if (this.category !== null && !value.items.some(item => item.key === this.category))
          this.category = (value.items.find(item => item.key === 'other') ?? value.items[0])?.key;
        const complete = value.offset === 0 && !value.hasMore && value.items.length === value.total;
        this.options.totalChanged(complete ? value.items.reduce((sum, item) => sum + item.count, 0) : undefined);
        if (previousCategory !== (this.category ?? undefined)) this.options.scopeChanged(active !== this.category);
      }
    } catch {
      if (!isCurrent()) return;
      this.value = undefined;
      this.state = 'error';
      if (groupBy === 'category') this.options.totalChanged();
    }
    if (isCurrent()) this.drawGroups();
  }
}
