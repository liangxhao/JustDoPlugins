import type { Message } from './i18n';

export interface RenameOutcome { state: 'saved' | 'rejected' | 'unknown'; message?: string }
type Translate = (key: Message) => string;
interface DialogOptions {
  heading: Message;
  save: Message;
  verify: Message;
  original: string;
}
interface ValueOptions extends DialogOptions {
  label: Message;
  value: string;
  choices?: Array<{ value: string; label: string }>;
  maxLength?: number;
  selectionEnd?: number;
  placeholder?: string;
  required?: boolean;
}
export class RenameDialog {
  private readonly dialog = document.createElement('dialog');
  private readonly form = document.createElement('form');
  private readonly heading = document.createElement('h2');
  private readonly original = document.createElement('p');
  private readonly details = document.createElement('p');
  private readonly label = document.createElement('label');
  private readonly input = document.createElement('input');
  private readonly select = document.createElement('select');
  private readonly message = document.createElement('p');
  private readonly save = document.createElement('button');
  private readonly cancel = document.createElement('button');
  private readonly verify = document.createElement('button');
  private readonly events = new AbortController();
  private submit?: (name: string) => Promise<RenameOutcome>;
  private resolve?: () => Promise<boolean>;
  private restoreFocus?: () => void;
  private version = 0;
  private busy = false;
  private uncertain = false;
  private field: HTMLInputElement | HTMLSelectElement | undefined = this.input;
  constructor(private readonly t: Translate) {
    this.dialog.className = 'rename-dialog'; this.dialog.setAttribute('aria-labelledby', 'rename-heading');
    this.heading.id = 'rename-heading'; this.input.id = 'rename-input'; this.select.id = 'rename-select';
    this.label.htmlFor = this.input.id; this.original.className = 'meta';
    this.details.id = 'rename-details'; this.details.className = 'dialog-details'; this.details.hidden = true;
    this.input.autocomplete = 'off'; this.message.className = 'rename-message'; this.message.setAttribute('role', 'status');
    this.save.type = 'submit'; this.save.className = 'action';
    this.cancel.type = this.verify.type = 'button';
    this.cancel.addEventListener('click', () => this.close(), { signal: this.events.signal });
    this.dialog.addEventListener('cancel', event => { if (this.busy) event.preventDefault(); else this.version++; }, { signal: this.events.signal });
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      const restore = this.restoreFocus; this.restoreFocus = undefined;
      restore?.();
    }, { signal: this.events.signal });
    this.form.addEventListener('submit', event => { event.preventDefault(); void this.commit(); }, { signal: this.events.signal });
    this.verify.addEventListener('click', () => void this.verifyOutcome(), { signal: this.events.signal });
    const actions = document.createElement('footer'); actions.append(this.cancel, this.verify, this.save);
    this.form.append(this.heading, this.original, this.details, this.label, this.input, this.select, this.message, actions);
    this.dialog.append(this.form); document.body.append(this.dialog);
  }
  open(name: string, kind: 'source' | 'page' | 'library', submit: (name: string) => Promise<RenameOutcome>, resolve: () => Promise<boolean>) {
    const extension = kind === 'source' ? name.match(/\.[^.]+$/)?.[0] : undefined;
    this.openValue({ heading: 'rename', label: 'newName', save: 'saveName', verify: 'verifyRename', original: name, value: name,
      maxLength: kind === 'source' ? 255 : 160, required: true, selectionEnd: name.length - (extension?.length ?? 0),
    }, submit, resolve);
  }
  openValue(options: ValueOptions, submit: (value: string) => Promise<RenameOutcome>, resolve: () => Promise<boolean>) {
    if (this.busy) return;
    this.prepare(options, submit, resolve);
    this.label.hidden = false; this.label.textContent = this.t(options.label);
    this.field = options.choices ? this.select : this.input;
    this.input.hidden = this.field !== this.input; this.select.hidden = this.field !== this.select;
    this.label.htmlFor = this.field.id;
    if (options.choices) {
      this.select.replaceChildren(...options.choices.map(choice => new Option(choice.label, choice.value)));
    } else {
      this.input.maxLength = options.maxLength ?? 255;
      this.input.required = options.required ?? false;
      this.input.placeholder = options.placeholder ?? '';
    }
    this.field.value = options.value;
    this.show(this.field);
    if (this.field === this.input && options.selectionEnd !== undefined) this.input.setSelectionRange(0, options.selectionEnd);
  }
  openConfirmation(options: DialogOptions & { description: string }, submit: () => Promise<RenameOutcome>, resolve: () => Promise<boolean>, restoreFocus: () => void) {
    if (this.busy) return;
    this.prepare(options, submit, resolve);
    this.restoreFocus = restoreFocus;
    this.field = undefined;
    this.label.hidden = this.input.hidden = this.select.hidden = true;
    this.details.hidden = false; this.details.textContent = options.description;
    this.dialog.setAttribute('aria-describedby', this.details.id);
    this.save.classList.add('danger');
    this.show(this.cancel);
  }
  private prepare(options: DialogOptions, submit: (value: string) => Promise<RenameOutcome>, resolve: () => Promise<boolean>) {
    this.version++; this.submit = submit; this.resolve = resolve; this.uncertain = false;
    this.restoreFocus = undefined;
    this.heading.textContent = this.t(options.heading); this.original.textContent = options.original; this.message.textContent = '';
    this.details.hidden = true; this.dialog.removeAttribute('aria-describedby'); this.save.classList.remove('danger');
    this.cancel.textContent = this.t('cancel'); this.save.textContent = this.t(options.save); this.verify.textContent = this.t(options.verify);
  }
  private show(focus: HTMLElement) {
    this.update(); if (!this.dialog.open) this.dialog.showModal(); focus.focus();
  }
  private update() {
    this.input.disabled = this.field !== this.input || this.busy || this.uncertain;
    this.select.disabled = this.field !== this.select || this.busy || this.uncertain;
    this.save.disabled = this.busy || this.uncertain;
    this.cancel.disabled = this.busy; this.verify.disabled = this.busy; this.verify.hidden = !this.uncertain;
    this.form.setAttribute('aria-busy', String(this.busy));
  }
  private async commit() {
    if (this.busy || this.uncertain || !this.submit) return;
    const version = this.version; this.busy = true; this.update();
    try {
      const result = await this.submit(this.field?.value.trim() ?? '');
      if (version !== this.version) return;
      if (result.state === 'saved') this.close();
      else { this.uncertain = result.state === 'unknown'; this.message.textContent = result.message ?? this.t('error'); }
    } catch { if (version === this.version) this.message.textContent = this.t('error'); }
    finally { if (version === this.version) { this.busy = false; this.update(); } else this.busy = false; }
  }
  private async verifyOutcome() {
    if (this.busy || !this.resolve) return;
    const version = this.version; this.busy = true; this.update();
    try {
      if (await this.resolve() && version === this.version) this.close();
    } finally { this.busy = false; if (version === this.version) this.update(); }
  }
  close() { this.version++; this.dialog.close(); }
  dispose() { this.close(); this.events.abort(); this.dialog.remove(); }
}
