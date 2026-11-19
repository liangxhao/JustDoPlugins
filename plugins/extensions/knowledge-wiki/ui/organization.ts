import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { KnowledgeResult, LibraryRef, OrganizationBatch, OrganizationQueue, OrganizationQueueItem, OrganizationQueueSummary, OrganizationSourceRef, SourceDetail } from '../contracts';
import { buildOrganizationPrompt } from '../organization-prompt';
import * as data from './data';
import { icon } from './icons';
import type { Locale } from './i18n';
import { statusBadge } from './views';
import './organization.css';

const strings = {
  zh: {
    title: '整理资料', close: '关闭整理面板', ready: '可整理', waiting: '待提取', rules: '整理规则（可选）', prepare: '准备批次', send: '交给宿主', copy: '复制请求', cancel: '取消批次', refresh: '刷新队列', loading: '正在读取…', working: '正在提交…', empty: '暂无待整理资料', partial: '部分提取', complete: '已提取', scope: '本批范围', request: '请求内容', handoff: '宿主可能要求确认并加入草稿，最后由你在对话中发送。', accepted: '宿主已接收请求，请在宿主确认并发送；不代表 Agent 已运行。', rejected: '宿主未接纳请求，准备好的批次已保留。', unknown: '发送结果未确认。请先检查宿主草稿，不要重复发送。', unsupported: '宿主不支持消息请求。可复制下面已准备好的请求。', copied: '请求已复制', copyError: '无法复制，请选择请求文字复制。', error: '操作失败', writeUnknown: '批次操作结果未确认，请刷新核对；不会自动重试。', staged: '已有候选，请进入审核', applied: '批次已应用', cancelled: '批次已取消', review: '查看候选', awaiting: '等待宿主确认…', noEligible: '没有可准备的资料', batch: '批次', open: '已准备', rulesBound: '规则随批次固定', omitted: '本候选未覆盖的资料仍保留在队列中。',
    queueFilter: '筛选资料状态', all: '全部', previousPage: '上一页', nextPage: '下一页', selected: '已选 {count}/10 份', clearSelection: '清空选择', selectSource: '选择资料 {name}，版本 {revision}', staleSelection: '所选资料不再可整理，或提取版本已改变。请刷新队列后重新选择。', defaultSelection: '未选时自动取前 10 份可整理资料。',
  },
  en: {
    title: 'Organize sources', close: 'Close organization panel', ready: 'Ready', waiting: 'Awaiting extraction', rules: 'Organization rules (optional)', prepare: 'Prepare batch', send: 'Hand off to host', copy: 'Copy request', cancel: 'Cancel batch', refresh: 'Refresh queue', loading: 'Loading…', working: 'Submitting…', empty: 'No sources awaiting organization', partial: 'Partial extraction', complete: 'Extracted', scope: 'Batch scope', request: 'Request content', handoff: 'The host may ask for confirmation and add a draft. Send it from the conversation.', accepted: 'The host accepted the request. Confirm and send it in the host; this does not prove the Agent has started.', rejected: 'The host did not accept the request. The prepared batch is kept.', unknown: 'Delivery is unconfirmed. Check the host draft before sending again.', unsupported: 'The host does not support messages. Copy the prepared request below.', copied: 'Request copied', copyError: 'Cannot copy. Select and copy the request text.', error: 'Operation failed', writeUnknown: 'Batch outcome unknown. Refresh to verify; it will not retry automatically.', staged: 'Candidate available for review', applied: 'Batch applied', cancelled: 'Batch cancelled', review: 'Review candidate', awaiting: 'Waiting for host confirmation…', noEligible: 'No eligible sources', batch: 'Batch', open: 'Prepared', rulesBound: 'Rules are fixed with this batch', omitted: 'Sources not covered by the candidate remain in the queue.',
    queueFilter: 'Filter by source status', all: 'All', previousPage: 'Previous page', nextPage: 'Next page', selected: '{count}/10 selected', clearSelection: 'Clear selection', selectSource: 'Select source {name}, version {revision}', staleSelection: 'A selected source is unavailable, already organized, or has a newer extraction. Refresh and select sources again.', defaultSelection: 'With no selection, the first 10 ready sources are used.',
  },
};
type Key = keyof typeof strings.zh;
type Delivery = 'sending' | 'accepted' | 'rejected' | 'unknown';
type QueueState = 'all' | 'ready' | 'awaiting_extraction';
const BATCH_LIMIT = 10;
const QUEUE_MAX_OFFSET = 10000;
const queueFilters: ReadonlyArray<[QueueState, Key]> = [['all', 'all'], ['ready', 'ready'], ['awaiting_extraction', 'waiting']];
class LibraryBindingError extends Error {}
interface Options {
  app: App;
  call(name: string, args: Record<string, unknown>): Promise<KnowledgeResult>;
  library(): LibraryRef | undefined;
  locale(): Locale;
  rejected(error: unknown): boolean;
  blocked(): boolean;
  summary(value: OrganizationQueueSummary): void;
  review(id: string): void;
  changed(): void;
}
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;
};

/** Own action lifecycle: opening or handing off never changes the reader's target. */
export class OrganizationPanel {
  private dialog = element('dialog', 'organization-dialog');
  private body = element('section', 'organization-body');
  private controls = element('div', 'organization-controls');
  private title = element('h2');
  private rules = element('textarea');
  private events = new AbortController();
  private queue?: OrganizationQueue;
  private queueState: QueueState = 'all';
  private pageStarts = [0];
  private selectedSources = new Map<string, OrganizationSourceRef>();
  private staleSelection = false;
  private batch?: OrganizationBatch;
  private batchLibraryId?: string;
  private boundLibraryId?: string;
  private details: SourceDetail[] = [];
  private disposed = false;
  private epoch = 0;
  private busy = false;
  private writing = false;
  private uncertainOperation?: { id: string; sourceRefs?: OrganizationSourceRef[] };
  private message = '';
  private deliveries = new Map<string, Delivery>();
  private deliveryKey() { return this.batch ? `${this.batchLibraryId}:${this.batch.id}:${this.batch.manifestHash}` : ''; }
  private remember(key: string, state: Delivery) {
    this.deliveries.set(key, state);
    // Only one batch can remain active; keep a bounded tail of terminal batches.
    while (this.deliveries.size > 32) {
      const oldest = [...this.deliveries.keys()].find(value => value !== key && value !== this.deliveryKey());
      if (!oldest) break;
      this.deliveries.delete(oldest);
    }
  }
  private t = (key: Key) => strings[this.options.locale()][key];

  constructor(private options: Options) {
    const header = element('header', 'organization-header');
    this.title.id = 'organization-title';
    this.dialog.setAttribute('aria-labelledby', this.title.id);
    const close = element('button', 'tool', '×'); close.type = 'button';
    close.addEventListener('click', () => this.dialog.close(), { signal: this.events.signal });
    close.setAttribute('aria-label', this.t('close'));
    header.append(this.title, close);
    this.rules.maxLength = 800; this.rules.rows = 3;
    this.dialog.append(header, this.body, this.controls); document.body.append(this.dialog);
    // Closing a panel cannot retract a request already handed to the host.
  }
  blocksWrites() { return this.writing || Boolean(this.uncertainOperation); }
  resetLibrary() {
    this.epoch++; this.dialog.close(); this.queue = undefined; this.batch = undefined; this.details = [];
    this.batchLibraryId = undefined; this.boundLibraryId = undefined; this.uncertainOperation = undefined;
    this.queueState = 'all'; this.pageStarts = [0]; this.selectedSources.clear(); this.staleSelection = false;
    this.rules.value = ''; this.message = ''; this.deliveries.clear(); this.busy = false; this.writing = false;
  }
  async open() {
    if (this.disposed) return;
    if (this.boundLibraryId && this.boundLibraryId !== this.options.library()?.id) this.resetLibrary();
    if (!this.dialog.open) this.dialog.showModal();
    await this.refresh();
  }
  private action(label: string, click: () => void, disabled = false) {
    const node = element('button', 'action', label); node.type = 'button'; node.disabled = disabled;
    node.addEventListener('click', click); return node;
  }
  private async checked(name: string, args: Record<string, unknown>, epoch: number) {
    const expected = this.options.library()?.id;
    if (!expected || (this.boundLibraryId && this.boundLibraryId !== expected)) throw new LibraryBindingError(this.t('error'));
    this.boundLibraryId = expected;
    const value = await this.options.call(name, args);
    if (this.disposed || epoch !== this.epoch) return;
    if (!expected || value.library.id !== expected || this.options.library()?.id !== expected) throw new Error(this.t('error'));
    return value;
  }
  private async loadDetails(epoch: number) {
    const batch = this.batch;
    if (!batch) return;
    const details: SourceDetail[] = [];
    for (const ref of batch.sourceRefs) {
      const response = await this.checked('knowledge_read', { kind: 'source', id: ref.sourceVersionId, extractionId: ref.extractionId, limit: 1 }, epoch);
      if (!response) return;
      const value = data.sourceDetail.parse(response.data);
      if (value.source.id !== ref.sourceVersionId || value.extraction?.id !== ref.extractionId) throw new Error(this.t('error'));
      details.push(value);
    }
    if (!this.disposed && epoch === this.epoch) this.details = details;
  }
  private async loadQueue(epoch: number, pageStarts = this.pageStarts, state = this.queueState): Promise<boolean> {
    const offset = pageStarts.at(-1)!;
    const response = await this.checked('organization_queue', { offset, state }, epoch);
    if (!response) return false;
    const queue = data.organizationQueue.parse(response.data);
    if (queue.offset !== offset) throw new Error(this.t('error'));
    // After concurrent changes a later page can disappear. Return to the
    // beginning without changing the explicit sources chosen by the reader.
    if (!queue.items.length && offset !== 0) return this.loadQueue(epoch, [0], state);
    this.queue = queue; this.pageStarts = pageStarts; this.queueState = state;
    if (queue.ready < this.selectedSources.size || queue.items.some(item => {
      const selected = this.selectedSources.get(item.source.id);
      return selected && (item.state !== 'ready' || selected.extractionId !== item.extraction?.id);
    })) this.staleSelection = true;
    this.options.summary(queue);
    return true;
  }
  private checkBatchScope(batch: OrganizationBatch, refs?: OrganizationSourceRef[]) {
    if (!refs) return;
    if (batch.sourceRefs.length !== refs.length || refs.some(expected => !batch.sourceRefs.some(ref =>
      ref.sourceVersionId === expected.sourceVersionId && ref.extractionId === expected.extractionId))) throw new Error(this.t('error'));
  }
  async refresh(pageStarts = this.pageStarts, state = this.queueState) {
    if (this.disposed || this.busy || this.deliveries.get(this.deliveryKey()) === 'sending') return;
    const epoch = ++this.epoch; this.busy = true; this.message = ''; this.render();
    try {
      if (this.uncertainOperation) {
        const pending = this.uncertainOperation;
        const checked = await this.checked('knowledge_changes', { operationId: pending.id }, epoch);
        if (!checked) return;
        const operation = z.object({ operation: z.object({ id: z.string(), found: z.boolean(), result: z.unknown().optional() }).optional() }).parse(checked.data).operation;
        if (!operation?.found || operation.id !== pending.id) { this.message = this.t('writeUnknown'); return; }
        const batch = data.organizationBatch.parse(operation.result);
        this.checkBatchScope(batch, pending.sourceRefs);
        this.batch = batch; this.batchLibraryId = checked.library.id; this.uncertainOperation = undefined;
        this.selectedSources.clear(); this.staleSelection = false;
      }
      if (!await this.loadQueue(epoch, pageStarts, state)) return;
      if (this.queue?.activeBatch) {
        const active = await this.checked('organization_batch', { action: 'read', id: this.queue.activeBatch.id }, epoch);
        if (!active) return;
        this.batch = data.organizationBatch.parse(active.data); this.batchLibraryId = active.library.id;
      } else if (this.batch && ['open', 'staged'].includes(this.batch.status)) {
        const current = await this.checked('organization_batch', { action: 'read', id: this.batch.id }, epoch);
        if (!current) return;
        this.batch = data.organizationBatch.parse(current.data); this.batchLibraryId = current.library.id;
      }
      await this.loadDetails(epoch);
    } catch (error) { if (!this.disposed && epoch === this.epoch) this.message = error instanceof Error ? error.message : this.t('error'); }
    finally { if (!this.disposed && epoch === this.epoch) { this.busy = false; this.options.changed(); this.render(); } }
  }
  private async mutate(action: 'prepare' | 'cancel') {
    if (this.disposed || this.busy || this.options.blocked() || this.uncertainOperation) return;
    if (action === 'prepare' && (this.staleSelection || !this.queue?.ready)) return;
    if (!this.boundLibraryId || this.boundLibraryId !== this.options.library()?.id) { this.resetLibrary(); this.message = this.t('error'); this.render(); return; }
    const epoch = ++this.epoch, operationId = crypto.randomUUID();
    const sourceRefs = action === 'prepare' && this.selectedSources.size ? [...this.selectedSources.values()] : undefined;
    this.busy = true; this.writing = true; this.message = ''; this.options.changed(); this.render();
    try {
      const args = action === 'prepare' ? { action, operationId, ...(sourceRefs ? { sourceRefs } : {}), ...(this.rules.value.trim() ? { rulesText: this.rules.value.trim() } : {}) } : { action, operationId, id: this.batch?.id, expectedRevision: this.batch?.revision };
      const response = await this.checked('organization_batch', args, epoch);
      if (!response) return;
      const batch = data.organizationBatch.parse(response.data);
      this.checkBatchScope(batch, sourceRefs);
      this.batch = batch; this.batchLibraryId = response.library.id; this.details = [];
      this.selectedSources.clear(); this.staleSelection = false;
      await this.loadDetails(epoch);
      await this.loadQueue(epoch);
    } catch (error) {
      if (!this.disposed && epoch === this.epoch) {
        if (error instanceof LibraryBindingError || this.options.rejected(error)) {
          this.staleSelection = Boolean(sourceRefs && error instanceof Error && 'code' in error && ['NOT_FOUND', 'CONFLICT'].includes(String(error.code)));
          this.message = this.staleSelection ? '' : error instanceof Error ? error.message : this.t('error');
        } else { this.uncertainOperation = { id: operationId, sourceRefs }; this.message = this.t('writeUnknown'); }
      }
    } finally { if (!this.disposed && epoch === this.epoch) { this.busy = false; this.writing = false; this.options.changed(); this.render(); } }
  }
  private prompt() {
    const library = this.options.library();
    return library && this.batch && library.id === this.batchLibraryId ? buildOrganizationPrompt(library, this.batch, this.options.locale()) : '';
  }
  private async send() {
    const batch = this.batch;
    if (this.boundLibraryId && this.boundLibraryId !== this.options.library()?.id) { this.resetLibrary(); this.render(); return; }
    if (!batch || batch.status !== 'open' || this.busy || this.uncertainOperation || this.details.length !== batch.sourceRefs.length || !this.options.app.getHostCapabilities()?.message?.text) return;
    const key = this.deliveryKey(), prior = this.deliveries.get(key);
    if (prior && prior !== 'rejected') return;
    const text = this.prompt();
    if (!text || text.length > 3500) { this.message = this.t('error'); this.render(); return; }
    const epoch = this.epoch;
    this.remember(key, 'sending'); this.render();
    try {
      const result = await this.options.app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }, { signal: this.events.signal });
      if (this.disposed || epoch !== this.epoch) return;
      this.remember(key, result.isError ? 'rejected' : 'accepted');
    } catch { if (!this.disposed && epoch === this.epoch) this.remember(key, 'unknown'); }
    finally { if (!this.disposed && epoch === this.epoch) this.render(); }
  }
  private async copy() {
    const epoch = this.epoch;
    try { await navigator.clipboard.writeText(this.prompt()); if (!this.disposed && epoch === this.epoch) { this.message = this.t('copied'); this.render(); } }
    catch { if (!this.disposed && epoch === this.epoch) { this.message = this.t('copyError'); this.render(); } }
  }
  private selectSource(item: OrganizationQueueItem, checked: boolean) {
    if (this.busy || this.staleSelection || this.uncertainOperation || this.options.blocked() || this.boundLibraryId !== this.options.library()?.id) return;
    if (!checked) this.selectedSources.delete(item.source.id);
    else if (item.state === 'ready' && item.extraction && this.selectedSources.size < BATCH_LIMIT) {
      this.selectedSources.set(item.source.id, { sourceVersionId: item.source.id, extractionId: item.extraction.id });
    }
    this.render();
  }
  private pagerButton(key: 'previousPage' | 'nextPage', click: () => void, disabled: boolean) {
    const button = element('button', 'tool'); button.type = 'button'; button.disabled = disabled;
    button.dataset.queueControl = key;
    button.title = this.t(key); button.setAttribute('aria-label', this.t(key)); button.append(icon(key));
    button.addEventListener('click', click);
    return button;
  }
  private async navigateQueue(pageStarts: number[], state: QueueState, control: string) {
    const refresh = this.refresh(pageStarts, state);
    const epoch = this.epoch;
    await refresh;
    if (!this.dialog.open || this.disposed || this.epoch !== epoch || this.busy) return;
    const available = [...this.body.querySelectorAll<HTMLElement>('[data-queue-control]:not(:disabled)')];
    (available.find(node => node.dataset.queueControl === control) ?? available.at(-1))?.focus({ preventScroll: true });
  }
  private renderQueue(focusedSource?: string) {
    const selectionBlocked = this.busy || this.staleSelection || Boolean(this.uncertainOperation) || this.options.blocked();
    const queue = this.queue;
    const bar = element('div', 'organization-queue-bar');
    const filter = element('select', 'filter'); filter.dataset.queueControl = 'filter'; filter.setAttribute('aria-label', this.t('queueFilter')); filter.disabled = this.busy;
    for (const [value, key] of queueFilters) filter.add(new Option(this.t(key), value));
    filter.value = this.queueState;
    filter.addEventListener('change', () => {
      const nextState = queueFilters.find(([state]) => state === filter.value)?.[0];
      if (nextState) void this.navigateQueue([0], nextState, 'filter');
    });
    bar.append(filter);
    if (this.selectedSources.size) {
      bar.append(element('span', 'meta', this.t('selected').replace('{count}', String(this.selectedSources.size))));
      bar.append(this.action(this.t('clearSelection'), () => { this.selectedSources.clear(); this.render(); }, selectionBlocked));
    } else if (queue?.ready) bar.append(element('span', 'meta', this.t('defaultSelection')));
    this.body.append(bar);
    const list = element('div', 'list');
    let restore: HTMLInputElement | undefined;
    for (const item of queue?.items ?? []) {
      const title = item.source.displayName ?? item.source.name;
      const row = element('label', 'row organization-queue-item'); row.title = title;
      const checkbox = element('input'); checkbox.type = 'checkbox'; checkbox.dataset.queueSource = item.source.id;
      checkbox.setAttribute('aria-label', this.t('selectSource').replace('{revision}', String(item.source.revision)).replace('{name}', () => title));
      checkbox.checked = this.selectedSources.has(item.source.id);
      checkbox.disabled = selectionBlocked || item.state !== 'ready' || !item.extraction || (!checkbox.checked && this.selectedSources.size >= BATCH_LIMIT);
      checkbox.addEventListener('change', () => this.selectSource(item, checkbox.checked));
      if (item.source.id === focusedSource && !checkbox.disabled) restore = checkbox;
      const status = item.state === 'awaiting_extraction' ? 'pending' : item.extraction?.status === 'partial' ? 'partial' : 'complete';
      row.append(checkbox, element('span', 'name', title), statusBadge(this.t(status === 'pending' ? 'waiting' : status === 'partial' ? 'partial' : 'ready'), status, true));
      list.append(row);
    }
    this.body.append(list.children.length ? list : element('p', 'meta', this.t('empty')));
    if (queue && (queue.offset > 0 || queue.hasMore)) {
      const page = element('div', 'organization-queue-pagination');
      const nextOffset = queue.offset + queue.items.length;
      page.append(this.pagerButton('previousPage', () => void this.navigateQueue(this.pageStarts.slice(0, -1), this.queueState, 'previousPage'), this.busy || this.pageStarts.length === 1),
        element('span', 'meta', `${queue.offset + 1}–${nextOffset}`),
        this.pagerButton('nextPage', () => void this.navigateQueue([...this.pageStarts, nextOffset], this.queueState, 'nextPage'), this.busy || !queue.hasMore || nextOffset > QUEUE_MAX_OFFSET));
      this.body.append(page);
    }
    restore?.focus({ preventScroll: true });
  }
  render() {
    if (this.disposed) return;
    const focusedRules = document.activeElement === this.rules;
    const focusedSource = document.activeElement instanceof HTMLInputElement ? document.activeElement.dataset.queueSource : undefined;
    const scrollTop = this.body.scrollTop;
    const selection = { start: this.rules.selectionStart, end: this.rules.selectionEnd };
    this.title.textContent = this.t('title');
    this.dialog.querySelector('header button')?.setAttribute('aria-label', this.t('close'));
    this.body.replaceChildren(); this.controls.replaceChildren();
    const state = this.deliveries.get(this.deliveryKey());
    const afterDelivery = state ? this.t(state === 'unknown' ? 'unknown' : state === 'sending' ? 'awaiting' : state) : '';
    const status = element('p', 'status', this.busy ? this.t(this.writing ? 'working' : 'loading') : this.staleSelection ? this.t('staleSelection') : state === 'unknown' ? afterDelivery : this.message || afterDelivery);
    status.setAttribute('role', 'status'); if (status.textContent) this.body.append(status);
    if (state === 'unknown' && this.message) this.body.append(element('p', 'meta', this.message));
    if (this.queue) this.body.append(element('p', 'meta', `${this.t('ready')} ${this.queue.ready} · ${this.t('waiting')} ${this.queue.awaitingExtraction}`));
    const active = this.batch && !['cancelled', 'applied'].includes(this.batch.status);
    if (!active) {
      if (this.batch) this.body.append(element('p', 'badge', this.t(this.batch.status === 'applied' ? 'applied' : 'cancelled')));
      const label = element('label', 'rules-label', this.t('rules')); label.htmlFor = 'organization-rules'; this.rules.id = label.htmlFor;
      this.rules.disabled = this.busy; this.body.append(label, this.rules);
      this.renderQueue(focusedSource);
      this.controls.append(this.action(this.t('prepare'), () => void this.mutate('prepare'), this.busy || !this.queue?.ready || this.options.blocked() || Boolean(this.uncertainOperation) || this.staleSelection));
    } else if (this.batch) {
      const batch = this.batch;
      this.body.append(element('h3', undefined, `${this.t('scope')} · ${batch.sourceRefs.length}`));
      this.details.forEach(detail => {
        const row = element('div', 'row'); row.title = detail.source.name;
        row.append(element('span', 'name', detail.source.displayName ?? detail.source.name), element('span', 'meta', `v${detail.source.revision} · ${detail.extraction?.status === 'partial' ? this.t('partial') : this.t('complete')}`)); this.body.append(row);
      });
      this.body.append(element('h3', undefined, this.t('rules')), element('p', 'organization-rules', batch.rulesText));
      const metadata = element('details'); metadata.append(element('summary', 'meta', this.t('batch')), element('p', 'meta', `${batch.id} · ${this.t('rulesBound')}`)); this.body.append(metadata);
      if (batch.status === 'staged' && batch.candidateId) {
        this.body.append(element('p', 'meta', this.t('staged')));
        this.controls.append(this.action(this.t('review'), () => { this.dialog.close(); this.options.review(batch.candidateId!); }));
      } else {
        const supported = Boolean(this.options.app.getHostCapabilities()?.message?.text);
        this.body.append(element('p', 'meta', this.t(supported ? 'handoff' : 'unsupported')));
        const preview = element('details'); preview.append(element('summary', undefined, this.t('request')));
        const draft = element('textarea', 'organization-draft'); draft.readOnly = true; draft.value = this.prompt(); draft.setAttribute('aria-label', this.t('request')); preview.append(draft); this.body.append(preview);
        if (supported) this.controls.append(this.action(this.t('send'), () => void this.send(), this.busy || Boolean(state && state !== 'rejected') || Boolean(this.uncertainOperation) || this.details.length !== batch.sourceRefs.length));
        this.controls.append(this.action(this.t('copy'), () => void this.copy(), this.busy));
      }
      this.controls.append(this.action(this.t('cancel'), () => void this.mutate('cancel'), this.busy || state === 'sending' || Boolean(this.uncertainOperation)));
    }
    this.controls.append(this.action(this.t('refresh'), () => {
      if (this.staleSelection) { this.selectedSources.clear(); this.staleSelection = false; }
      void this.refresh();
    }, this.busy || state === 'sending'));
    this.body.scrollTop = this.staleSelection ? 0 : scrollTop;
    if (focusedRules && !this.rules.disabled) { this.rules.focus({ preventScroll: true }); this.rules.setSelectionRange(selection.start, selection.end); }
  }
  dispose() { this.disposed = true; this.epoch++; this.events.abort(); this.dialog.close(); this.dialog.remove(); }
}
