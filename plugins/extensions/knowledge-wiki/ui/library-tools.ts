import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { KnowledgeHealth, KnowledgeHealthCheck, KnowledgePolicy, KnowledgeResult, LibraryRef } from '../contracts';
import * as data from './data';
import { icon } from './icons';
import type { Locale } from './i18n';
import './library-tools.css';

const copy = {
  zh: { health: '知识检查', policy: '用途与规则', close: '关闭', refresh: '刷新检查', loadMore: '加载更多', purpose: '知识库用途', rules: '基础整理规则', save: '保存规则', reload: '载入最新（覆盖草稿）', saving: '正在保存…', loading: '正在读取…', saved: '规则已保存；已有批次保持原规则快照。', newer: '已保存提交内容；随后输入的修改仍未保存。', unknown: '保存结果未确认，请先核对；不会自动重试。', resolve: '核对保存结果', empty: '当前未发现这些问题', explanation: '检查当前引用、显式关系和正文链接。', partial: '仅列出部分对象', more: '仅显示当前分页结果', error: '操作失败', uncited: '缺少引用', duplicate_titles: '同名知识', isolated: '未关联知识', contradictions: '已声明矛盾', outdated_sources: '引用已有新版本', awaiting_extraction: '待提取资料', broken_links: '正文链接问题', missingLink: '缺失目标', ambiguousLink: '重名目标' },
  en: { health: 'Knowledge checks', policy: 'Purpose and rules', close: 'Close', refresh: 'Refresh checks', loadMore: 'Load more', purpose: 'Knowledge library purpose', rules: 'Base organization rules', save: 'Save rules', reload: 'Load latest (replace draft)', saving: 'Saving…', loading: 'Loading…', saved: 'Rules saved. Existing batches keep their original rule snapshots.', newer: 'Submitted values saved. Later edits are still unsaved.', unknown: 'Save outcome unknown. Verify before another write; it will not retry automatically.', resolve: 'Verify save outcome', empty: 'None of these findings are currently present', explanation: 'Checks current citations, explicit relationships, and body links.', partial: 'Only some objects are listed', more: 'Only the current result page is shown', error: 'Operation failed', uncited: 'Missing citations', duplicate_titles: 'Duplicate titles', isolated: 'Unlinked knowledge', contradictions: 'Declared contradictions', outdated_sources: 'New source versions exist', awaiting_extraction: 'Awaiting extraction', broken_links: 'Body link issues', missingLink: 'Missing targets', ambiguousLink: 'Ambiguous targets' },
};
const handoffCopy = {
  zh: { all: '全部', filter: '检查类型', handoff: '交给 Agent 检查', copyRequest: '复制检查请求', sending: '正在交给宿主…', accepted: '检查请求已交给宿主。请在对话中确认并发送。', rejected: '宿主未接纳检查请求。', unconfirmed: '检查请求状态未确认，请先查看对话草稿。', copied: '已复制检查请求。', copyFailed: '无法复制检查请求。' },
  en: { all: 'All', filter: 'Check type', handoff: 'Ask Agent to investigate', copyRequest: 'Copy check request', sending: 'Handing off to the host…', accepted: 'The host received the check request. Confirm and send it in the conversation.', rejected: 'The host did not accept the check request.', unconfirmed: 'The check request is unconfirmed. Check the conversation draft first.', copied: 'Check request copied.', copyFailed: 'Could not copy the check request.' },
};
type Key = keyof typeof copy.zh;
type Finding = KnowledgeHealth['findings'][number];
type Handoff = { state: 'sending' | 'accepted' | 'rejected' | 'unconfirmed' | 'copied' | 'copyFailed' };
class LibraryBindingError extends Error {}
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
interface Options {
  app: Pick<App, 'getHostCapabilities' | 'sendMessage'>;
  call(name: string, args: Record<string, unknown>): Promise<KnowledgeResult>;
  library(): LibraryRef | undefined; locale(): Locale; blocked(): boolean;
  rejected(error: unknown): boolean; changed(): void;
  openPage(id: string, revision: number): void; openSource(id: string): void;
}

function healthReviewPrompt(libraryId: string, finding: Finding, locale: Locale) {
  const scope = {
    libraryId,
    findingId: finding.id,
    check: finding.kind,
    pages: finding.pageRefs.slice(0, 10).map(({ id, revision }) => ({ id, revision })),
    sources: finding.sourceRefs.slice(0, 10).map(({ id, revision }) => ({ id, revision })),
    truncated: finding.truncated,
  };
  const instructions = locale === 'zh'
    ? '请检查这条 Knowledge Wiki 发现。先读当前知识库并核对 ID，再通过 knowledge_health 按检查类型复核该发现，重读列出的文章和资料。发现消失或版本有变化时，先说明变化。只检查这条发现和列出的对象。若有可追溯证据支持修改，用 wiki_commit 提交待审核候选并说明改动，等待我确认后再应用。若当前缺少证据或需要补解析，请说明下一步。'
    : 'Investigate this Knowledge Wiki finding. Read the current library and verify its ID, then recheck the finding with knowledge_health for the specified check type. Reread the listed articles and sources. Report a resolved finding or changed revisions before proceeding. Limit the investigation to this finding and the listed objects. If traceable evidence supports a change, stage a review candidate with wiki_commit and explain the changes. Wait for my confirmation before applying the candidate. Report any missing evidence or extraction needed.';
  const linkInstructions = finding.kind === 'broken_links' ? (locale === 'zh'
    ? '用 knowledge_graph(mode=body_links,direction=out) 读取实际缺失或重名目标。目标无法唯一核实时保留待确认状态。'
    : 'Use knowledge_graph(mode=body_links,direction=out) to find the missing or ambiguous targets. Leave the link unresolved when a destination cannot be verified.') : '';
  return [instructions, linkInstructions, JSON.stringify(scope)].filter(Boolean).join('\n\n');
}

export class LibraryTools {
  private dialog = el('dialog', 'organization-dialog library-dialog');
  private header = el('h2'); private body = el('section', 'organization-body'); private actions = el('div', 'organization-controls');
  private purpose = el('textarea'); private rules = el('textarea');
  private mode: 'health' | 'policy' = 'health'; private health?: KnowledgeHealth; private policy?: KnowledgePolicy;
  private check?: KnowledgeHealthCheck;
  private readonly handoffs = new Map<string, Handoff>();
  private busy = false; private writing = false; private disposed = false; private epoch = 0; private editVersion = 0;
  private uncertain?: { id: string; editVersion: number }; private message = ''; private libraryId?: string;
  private events = new AbortController();
  private deferredMode?: 'health' | 'policy';
  private t = (key: Key) => copy[this.options.locale()][key];
  private h = (key: keyof typeof handoffCopy.zh) => handoffCopy[this.options.locale()][key];
  constructor(private options: Options) {
    const header = el('header', 'organization-header'), close = el('button', 'tool', '×'); close.type = 'button';
    this.header.id = 'library-tools-title'; this.dialog.setAttribute('aria-labelledby', this.header.id);
    close.addEventListener('click', () => this.dialog.close(), { signal: this.events.signal }); close.setAttribute('aria-label', this.t('close'));
    header.append(this.header, close); this.dialog.append(header, this.body, this.actions); document.body.append(this.dialog);
    this.purpose.id = 'library-purpose'; this.purpose.maxLength = 800; this.purpose.rows = 3;
    this.rules.id = 'library-rules'; this.rules.maxLength = 1600; this.rules.rows = 6;
    [this.purpose, this.rules].forEach(input => input.addEventListener('input', () => { this.editVersion++; }, { signal: this.events.signal }));
  }
  blocksWrites() { return this.writing || Boolean(this.uncertain); }
  resetLibrary() {
    this.epoch++; this.dialog.close(); this.policy = undefined; this.health = undefined; this.uncertain = undefined;
    this.libraryId = undefined; this.purpose.value = ''; this.rules.value = ''; this.editVersion++;
    this.busy = false; this.writing = false; this.message = '';
    this.deferredMode = undefined; this.check = undefined; this.handoffs.clear();
  }
  async open(mode: 'health' | 'policy') {
    if (this.disposed) return;
    if (this.libraryId && this.libraryId !== this.options.library()?.id) this.resetLibrary();
    if (this.mode !== mode && this.busy && !this.writing) { this.epoch++; this.busy = false; }
    if (this.busy && this.writing) this.deferredMode = mode;
    this.mode = mode; if (!this.dialog.open) this.dialog.showModal(); this.render();
    if (mode === 'health') await this.readHealth(false);
    else if (!this.policy && !this.busy) await this.readPolicy();
  }
  private action(key: Key, run: () => void, disabled = false) { const button = el('button', 'action', this.t(key)); button.type = 'button'; button.disabled = disabled; button.addEventListener('click', run); return button; }
  private async request(name: string, args: Record<string, unknown>, epoch: number) {
    const id = this.options.library()?.id;
    if (!id || (this.libraryId && this.libraryId !== id)) throw new LibraryBindingError(this.t('error'));
    this.libraryId = id;
    const response = await this.options.call(name, args);
    if (this.disposed || epoch !== this.epoch) return;
    if (!id || response.library.id !== id || this.options.library()?.id !== id) throw new Error(this.t('error'));
    if (this.libraryId && this.libraryId !== id) throw new Error(this.t('error')); this.libraryId = id;
    return response;
  }
  private async readHealth(append: boolean) {
    if (this.busy || this.disposed) return;
    const epoch = ++this.epoch; this.busy = true; this.message = ''; this.render();
    try {
      const offset = append && this.health ? this.health.offset + this.health.findings.length : 0;
      const response = await this.request('knowledge_health', { offset, limit: 20, ...(this.check ? { checks: [this.check] } : {}) }, epoch);
      if (!response) return; const value = data.health.parse(response.data);
      this.health = append && this.health ? { ...value, offset: this.health.offset, findings: [...this.health.findings, ...value.findings] } : value;
    } catch (error) { if (epoch === this.epoch && !this.disposed) this.message = error instanceof Error ? error.message : this.t('error'); }
    finally { if (epoch === this.epoch && !this.disposed) { this.busy = false; this.render(); } }
  }
  private async selectCheck(check?: KnowledgeHealthCheck) {
    if (this.busy || this.check === check || !this.health) return;
    this.check = check;
    this.health = { ...this.health, offset: 0, findings: [], hasMore: false };
    await this.readHealth(false);
    if (this.disposed || !this.dialog.open || this.mode !== 'health' || this.check !== check) return;
    if (!this.dialog.contains(document.activeElement)) this.body.querySelector<HTMLButtonElement>(`[data-health-check="${check ?? ''}"]`)?.focus();
  }
  private async handoff(finding: Finding) {
    const owner = this.libraryId;
    if (this.disposed || this.mode !== 'health' || this.busy || this.options.blocked() || !owner || owner !== this.options.library()?.id ||
      !this.health?.findings.includes(finding) || !/^[a-f0-9]{64}$/.test(finding.id)) return;
    const prior = this.handoffs.get(finding.id)?.state;
    if (prior === 'sending' || prior === 'accepted' || prior === 'unconfirmed') return;
    const text = healthReviewPrompt(owner, finding, this.options.locale());
    const supportsMessage = Boolean(this.options.app.getHostCapabilities()?.message?.text);
    const handoff: Handoff = { state: 'sending' };
    this.handoffs.set(finding.id, handoff);
    this.render();
    let state: Handoff['state'];
    try {
      if (supportsMessage) {
        const result = await this.options.app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }, { signal: this.events.signal });
        state = result.isError ? 'rejected' : 'accepted';
      } else {
        await navigator.clipboard.writeText(text);
        state = 'copied';
      }
    } catch { state = supportsMessage ? 'unconfirmed' : 'copyFailed'; }
    if (this.disposed || owner !== this.options.library()?.id || this.handoffs.get(finding.id) !== handoff) return;
    handoff.state = state;
    if (this.mode === 'health') this.render();
  }
  private acceptPolicy(value: KnowledgePolicy, replace: boolean) { this.policy = value; if (replace) { this.purpose.value = value.purpose; this.rules.value = value.rulesText; } }
  private async readPolicy() {
    if (this.busy || this.disposed) return;
    const epoch = ++this.epoch, editVersion = this.editVersion; this.busy = true; this.message = ''; this.render();
    try {
      if (this.uncertain) {
        const response = await this.request('knowledge_changes', { operationId: this.uncertain.id }, epoch);
        if (!response) return;
        const operation = z.object({ operation: z.object({ found: z.boolean(), result: z.unknown().optional() }).optional() }).parse(response.data).operation;
        if (!operation?.found) { this.message = this.t('unknown'); return; }
        this.acceptPolicy(data.policy.parse(operation.result), this.editVersion === this.uncertain.editVersion);
        this.message = this.t(this.editVersion === this.uncertain.editVersion ? 'saved' : 'newer'); this.uncertain = undefined; return;
      }
      const response = await this.request('knowledge_policy', { action: 'read' }, epoch); if (!response) return;
      this.acceptPolicy(data.policy.parse(response.data), editVersion === this.editVersion);
      if (editVersion !== this.editVersion) this.message = this.options.locale() === 'zh' ? '已读取最新规则；读取期间输入的草稿已保留。' : 'Latest rules read. Edits made while loading were preserved.';
    } catch (error) { if (epoch === this.epoch && !this.disposed) this.message = error instanceof Error ? error.message : this.t('error'); }
    finally { if (epoch === this.epoch && !this.disposed) { this.busy = false; this.options.changed(); this.render(); } }
  }
  private async save() {
    if (this.busy || this.disposed || !this.policy || this.uncertain || this.options.blocked()) return;
    if (!this.libraryId || this.libraryId !== this.options.library()?.id) { this.resetLibrary(); this.message = this.t('error'); this.render(); return; }
    const epoch = ++this.epoch, operationId = crypto.randomUUID(), editVersion = this.editVersion;
    const input = { action: 'update', operationId, expectedRevision: this.policy.revision, purpose: this.purpose.value, rulesText: this.rules.value };
    this.busy = true; this.writing = true; this.message = ''; this.options.changed(); this.render();
    try {
      const response = await this.request('knowledge_policy', input, epoch); if (!response) return;
      this.acceptPolicy(data.policy.parse(response.data), editVersion === this.editVersion); this.message = this.t(editVersion === this.editVersion ? 'saved' : 'newer');
    } catch (error) {
      if (epoch === this.epoch && !this.disposed) {
        if (error instanceof LibraryBindingError || this.options.rejected(error)) this.message = error instanceof Error ? error.message : this.t('error');
        else { this.uncertain = { id: operationId, editVersion }; this.message = this.t('unknown'); }
      }
    } finally {
      if (epoch === this.epoch && !this.disposed) {
        this.busy = false; this.writing = false; this.options.changed(); this.render();
        const deferred = this.deferredMode; this.deferredMode = undefined;
        if (deferred === 'health' && this.mode === 'health') void this.readHealth(false);
        else if (deferred === 'policy' && this.mode === 'policy' && !this.policy) void this.readPolicy();
      }
    }
  }
  render() {
    if (this.disposed) return;
    const focused = document.activeElement === this.purpose ? this.purpose : document.activeElement === this.rules ? this.rules : undefined;
    const selection = focused ? [focused.selectionStart, focused.selectionEnd] : undefined;
    const healthScroll = this.body.scrollTop;
    this.header.textContent = this.t(this.mode); this.dialog.querySelector('header button')?.setAttribute('aria-label', this.t('close'));
    this.body.replaceChildren(); this.actions.replaceChildren();
    const status = el('p', 'status', this.busy ? this.t(this.writing ? 'saving' : 'loading') : this.message); status.setAttribute('role', 'status'); if (status.textContent) this.body.append(status);
    if (this.mode === 'health') {
      this.body.append(el('p', 'meta', this.t('explanation')));
      if (this.health) {
        const totals = el('div', 'health-totals'); totals.setAttribute('role', 'group'); totals.setAttribute('aria-label', this.h('filter'));
        const checks = Object.entries(this.health.totals) as [KnowledgeHealthCheck, number][];
        const addFilter = (label: string, count: number, check?: KnowledgeHealthCheck) => {
          const control = el('button', 'pill health-filter', `${label} ${count}`); control.type = 'button';
          control.disabled = this.busy; control.dataset.healthCheck = check ?? '';
          control.setAttribute('aria-pressed', String(check === this.check));
          control.addEventListener('click', () => void this.selectCheck(check));
          totals.append(control);
        };
        addFilter(this.h('all'), checks.reduce((total, [, count]) => total + count, 0));
        for (const [kind, count] of checks) addFilter(this.t(kind), count, kind);
        this.body.append(totals);
        this.health.findings.forEach(finding => {
          const section = el('section', 'health-finding'); section.dataset.findingId = finding.id; section.dataset.checkType = finding.kind;
          const heading = el('div', 'health-finding-heading'); heading.append(el('h3', undefined, this.t(finding.kind)));
          const supportsMessage = Boolean(this.options.app.getHostCapabilities()?.message?.text);
          const state = this.handoffs.get(finding.id)?.state;
          const requestAgent = el('button', 'tool health-handoff'); requestAgent.type = 'button';
          requestAgent.title = this.h(supportsMessage ? 'handoff' : 'copyRequest'); requestAgent.setAttribute('aria-label', requestAgent.title);
          requestAgent.append(icon(supportsMessage ? 'agentExtract' : 'instruction'));
          requestAgent.disabled = this.busy || this.options.blocked() || state === 'sending' || state === 'accepted' || state === 'unconfirmed';
          requestAgent.addEventListener('click', () => void this.handoff(finding)); heading.append(requestAgent); section.append(heading);
          if (state) { const message = el('p', 'meta health-handoff-status', this.h(state)); message.setAttribute('role', 'status'); section.append(message); }
          if (finding.brokenLinks) section.append(el('p', 'meta', `${this.t('missingLink')} ${finding.brokenLinks.missing} · ${this.t('ambiguousLink')} ${finding.brokenLinks.ambiguous}`));
          finding.pageRefs.forEach(page => { const link = el('button', 'row'); link.type = 'button'; link.textContent = page.title; link.addEventListener('click', () => { this.dialog.close(); this.options.openPage(page.id, page.revision); }); section.append(link); });
          finding.sourceRefs.forEach(source => { const link = el('button', 'row'); link.type = 'button'; link.textContent = `${source.title} · v${source.revision}`; link.addEventListener('click', () => { this.dialog.close(); this.options.openSource(source.id); }); section.append(link); });
          if (finding.truncated) section.append(el('p', 'meta', this.t('partial'))); this.body.append(section);
        });
        if (!this.busy && !this.health.findings.length) this.body.append(el('p', 'meta', this.t('empty')));
        if (this.health.hasMore) this.body.append(el('p', 'meta', this.t('more')));
        if (this.health.hasMore && this.health.findings.length < 200) this.actions.append(this.action('loadMore', () => void this.readHealth(true), this.busy));
      }
      this.actions.append(this.action('refresh', () => void this.readHealth(false), this.busy));
      this.body.scrollTop = healthScroll;
    } else {
      const purpose = el('label', 'rules-label', this.t('purpose')); purpose.htmlFor = this.purpose.id;
      const rules = el('label', 'rules-label', this.t('rules')); rules.htmlFor = this.rules.id;
      this.purpose.disabled = !this.policy; this.rules.disabled = !this.policy;
      this.body.append(purpose, this.purpose, rules, this.rules);
      if (this.policy) this.body.append(el('p', 'meta', `v${this.policy.revision} · ${this.policy.updatedAt}`));
      this.actions.append(this.action('save', () => void this.save(), this.busy || !this.policy || Boolean(this.uncertain) || this.options.blocked()), this.action(this.uncertain ? 'resolve' : 'reload', () => void this.readPolicy(), this.busy));
    }
    if (focused && selection) { focused.focus({ preventScroll: true }); focused.setSelectionRange(selection[0], selection[1]); }
  }
  dispose() { this.disposed = true; this.epoch++; this.events.abort(); this.dialog.close(); this.dialog.remove(); }
}
