import { markdownContent } from './markdown';
import type { Message } from './i18n';

interface EditablePage { id: string; revision: number; title: string; markdown: string }
export interface EditOutcome { state: 'saved' | 'rejected' | 'unknown'; message?: string }
interface Draft { markdown: string; title: string }
export class PageEditor {
  private readonly dialog = document.createElement('dialog');
  private readonly title = document.createElement('h2');
  private readonly name = document.createElement('input');
  private readonly input = document.createElement('textarea');
  private readonly preview = document.createElement('div');
  private readonly older = document.createElement('details');
  private readonly message = document.createElement('p');
  private readonly count = document.createElement('span');
  private readonly save = document.createElement('button');
  private readonly closeButton = document.createElement('button');
  private readonly verify = document.createElement('button');
  private readonly toggle = document.createElement('button');
  private readonly events = new AbortController();
  private readonly drafts = new Map<string, Draft>();
  private key = '';
  private original = '';
  private creating = false;
  private busy = false;
  private uncertain = false;
  private version = 0;
  private submit?: (markdown: string, title: string) => Promise<EditOutcome>;
  private resolve?: () => Promise<boolean>;
  constructor(private readonly t: (key: Message) => string) {
    this.dialog.className = 'page-editor'; this.dialog.setAttribute('aria-labelledby', 'page-editor-heading');
    this.title.id = 'page-editor-heading'; this.input.setAttribute('aria-label', 'Markdown');
    this.name.className = 'article-name-input'; this.name.hidden = true; this.name.maxLength = 160;
    this.input.spellcheck = false; this.input.maxLength = 49152;
    this.preview.className = 'editor-preview'; this.preview.hidden = true;
    this.message.className = 'editor-message'; this.message.setAttribute('role', 'status');
    this.count.className = 'meta'; this.save.className = 'action';
    for (const button of [this.save, this.closeButton, this.verify, this.toggle]) button.type = 'button';
    const header = document.createElement('header'); header.append(this.title, this.toggle);
    const footer = document.createElement('footer'); footer.append(this.count, this.closeButton, this.verify, this.save);
    this.older.className = 'editor-older-draft';
    this.dialog.append(header, this.name, this.input, this.preview, this.older, this.message, footer); document.body.append(this.dialog);
    this.name.addEventListener('input', () => { this.keepDraft(); this.update(); }, { signal: this.events.signal });
    this.input.addEventListener('input', () => { this.keepDraft(); this.update(); }, { signal: this.events.signal });
    this.closeButton.addEventListener('click', () => this.close(), { signal: this.events.signal });
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); if (!this.busy) this.close(); }, { signal: this.events.signal });
    this.toggle.addEventListener('click', () => {
      this.preview.hidden = !this.preview.hidden; this.input.hidden = !this.preview.hidden;
      if (!this.preview.hidden) this.preview.replaceChildren(markdownContent(this.input.value));
      this.update();
    }, { signal: this.events.signal });
    this.save.addEventListener('click', () => void this.commit(), { signal: this.events.signal });
    this.verify.addEventListener('click', () => void this.verifyOutcome(), { signal: this.events.signal });
  }
  open(libraryId: string, page: EditablePage, submit: (markdown: string, title: string) => Promise<EditOutcome>, resolve: () => Promise<boolean>) {
    if (this.busy) return;
    this.version++; this.creating = page.revision === 0;
    this.key = this.creating ? this.newDraftKey(libraryId) : `${libraryId}:${page.id}:${page.revision}`;
    this.original = page.markdown;
    this.submit = submit; this.resolve = resolve; this.uncertain = false;
    this.title.textContent = this.creating ? this.t('createArticle') : `${page.title} · v${page.revision}`;
    this.name.hidden = !this.creating;
    this.name.placeholder = this.t('articleTitle'); this.name.setAttribute('aria-label', this.name.placeholder);
    const draft = this.drafts.get(this.key);
    this.name.value = draft?.title ?? '';
    this.input.value = draft?.markdown ?? page.markdown;
    const previous = this.creating ? undefined : [...this.drafts].reverse().find(([key]) => key.startsWith(`${libraryId}:${page.id}:`) && key !== this.key);
    this.older.replaceChildren(); this.older.hidden = !previous; this.older.open = false;
    if (previous) {
      const label = document.createElement('summary'), draft = document.createElement('textarea');
      label.textContent = `${this.t('olderDraft')} · v${previous[0].split(':').at(-1)}`;
      draft.value = previous[1].markdown; draft.readOnly = true; draft.setAttribute('aria-label', this.t('olderDraft'));
      this.older.append(label, draft);
    }
    this.input.hidden = false; this.preview.hidden = true; this.message.textContent = '';
    this.update(); if (!this.dialog.open) this.dialog.showModal(); (this.creating ? this.name : this.input).focus();
  }
  private update() {
    const bytes = new TextEncoder().encode(this.input.value).byteLength;
    this.count.textContent = `${(bytes / 1024).toFixed(1)} / 48 KiB`;
    this.input.disabled = this.name.disabled = this.busy || this.uncertain;
    this.save.textContent = this.t('saveArticle'); this.save.disabled = this.busy || this.uncertain || bytes > 49152 || (this.creating && (!this.name.value.trim() || !this.input.value.trim()));
    this.closeButton.textContent = this.t('closeDraft'); this.closeButton.disabled = this.busy;
    this.verify.textContent = this.t('verifyEdit'); this.verify.disabled = this.busy; this.verify.hidden = !this.uncertain;
    this.toggle.textContent = this.t(this.preview.hidden ? 'previewArticle' : 'editMarkdown');
    this.dialog.setAttribute('aria-busy', String(this.busy));
  }
  private async commit() {
    if (this.busy || this.uncertain || !this.submit || new TextEncoder().encode(this.input.value).byteLength > 49152) return;
    const version = this.version; this.busy = true; this.update();
    try {
      const result = await this.submit(this.input.value, this.name.value.trim());
      if (version !== this.version) return;
      if (result.state === 'saved') { this.drafts.delete(this.key); this.dialog.close(); }
      else { this.uncertain = result.state === 'unknown'; this.message.textContent = result.message ?? this.t('error'); }
    } catch { if (version === this.version) this.message.textContent = this.t('error'); }
    finally { this.busy = false; if (version === this.version) this.update(); }
  }
  private async verifyOutcome() {
    if (this.busy || !this.resolve) return;
    const version = this.version; this.busy = true; this.update();
    try {
      if (await this.resolve() && version === this.version) { this.drafts.delete(this.key); this.dialog.close(); }
    } catch { if (version === this.version) this.message.textContent = this.t('unknown'); }
    finally { this.busy = false; if (version === this.version) this.update(); }
  }
  private newDraftKey(libraryId: string) { return `${libraryId}:new-article`; }
  clearNewDraft(libraryId: string) { this.drafts.delete(this.newDraftKey(libraryId)); }
  private keepDraft() {
    const title = this.creating ? this.name.value : '';
    if (this.input.value === this.original && !title) this.drafts.delete(this.key);
    else this.drafts.set(this.key, { markdown: this.input.value, title });
  }
  close() { this.version++; if (this.key) this.keepDraft(); this.dialog.close(); }
  resetLibrary() { this.close(); this.drafts.clear(); this.key = ''; }
  dispose() { this.resetLibrary(); this.events.abort(); this.dialog.remove(); }
}
