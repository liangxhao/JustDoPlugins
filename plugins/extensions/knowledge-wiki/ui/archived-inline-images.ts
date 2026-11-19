import type { App } from '@modelcontextprotocol/ext-apps';

import { ARCHIVED_IMAGE_MAX_BYTES, archivedImageUri, inspectArchivedImage, type ArchivedImage } from '../archived-image';
import './archived-inline-images.css';

const MAX_IMAGES = 8;
const MAX_ACTIVE_READS = 2;
const MAX_ARTICLE_PIXELS = 32_000_000;
const MAX_BASE64 = Math.ceil(ARCHIVED_IMAGE_MAX_BYTES / 3) * 4;
const PLACEHOLDER = 'span.wiki-image-source[data-wiki-image-source]';

type Entry = {
  state: 'queued' | 'loading' | 'ready' | 'failed';
  url?: string;
  image?: ArchivedImage;
};

type Scope = {
  key: string;
  root: ParentNode;
  controller: AbortController;
  entries: Map<string, Entry>;
  pixels: number;
};

/** Loads only the currently shown article's exact, already-archived image resources. */
export class ArchivedInlineImages {
  private scope?: Scope;
  private activeReads = 0;
  private disposed = false;

  constructor(private readonly app: Pick<App, 'readServerResource' | 'getHostCapabilities'>) {}

  update(root: ParentNode | undefined, scopeKey: string | undefined): void {
    if (this.disposed) return;
    if (!root || !scopeKey || !this.app.getHostCapabilities()?.serverResources) {
      this.clear();
      return;
    }
    if (this.scope?.key !== scopeKey) {
      this.clear();
      this.scope = { key: scopeKey, root, controller: new AbortController(), entries: new Map(), pixels: 0 };
    }
    const scope = this.scope!;
    scope.root = root;
    for (const placeholder of this.placeholders(scope)) {
      const uri = archivedImageUri(placeholder.dataset.wikiImageSource ?? '');
      if (uri && !scope.entries.has(uri) && scope.entries.size < MAX_IMAGES) scope.entries.set(uri, { state: 'queued' });
    }
    this.render(scope);
    this.pump();
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private placeholders(scope: Scope): HTMLElement[] {
    return Array.from(scope.root.querySelectorAll<HTMLElement>(PLACEHOLDER)).slice(0, MAX_IMAGES);
  }

  private clear(): void {
    const scope = this.scope;
    if (!scope) return;
    this.scope = undefined;
    scope.controller.abort();
    for (const placeholder of this.placeholders(scope)) {
      if (placeholder.querySelector('img.wiki-inline-image')) placeholder.textContent = placeholder.dataset.wikiImageAlt ?? '';
    }
    for (const entry of scope.entries.values()) if (entry.url) URL.revokeObjectURL(entry.url);
  }

  private render(scope: Scope): void {
    for (const placeholder of this.placeholders(scope)) {
      const uri = archivedImageUri(placeholder.dataset.wikiImageSource ?? '');
      const entry = uri ? scope.entries.get(uri) : undefined;
      if (!placeholder.isConnected || entry?.state !== 'ready' || !entry.url || !entry.image) continue;
      if (placeholder.querySelector('img.wiki-inline-image')) continue;
      const image = document.createElement('img');
      image.className = 'wiki-inline-image';
      image.alt = placeholder.dataset.wikiImageAlt ?? placeholder.textContent ?? '';
      placeholder.dataset.wikiImageAlt = image.alt;
      image.width = entry.image.width;
      image.height = entry.image.height;
      image.decoding = 'async';
      image.src = entry.url;
      placeholder.replaceChildren(image);
    }
  }

  private pump(): void {
    const scope = this.scope;
    if (!scope || this.disposed) return;
    for (const [uri, entry] of scope.entries) {
      if (this.activeReads >= MAX_ACTIVE_READS) break;
      if (entry.state !== 'queued') continue;
      this.activeReads++;
      entry.state = 'loading';
      void this.load(scope, uri, entry).finally(() => {
        this.activeReads--;
        this.pump();
      });
    }
  }

  private async load(scope: Scope, uri: string, entry: Entry): Promise<void> {
    try {
      const result = await this.app.readServerResource({ uri }, { signal: scope.controller.signal, timeout: 10_000 });
      if (scope !== this.scope) return;
      const content = result.contents[0];
      if (result.contents.length !== 1 || !content || content.uri !== uri ||
        (content.mimeType !== 'image/png' && content.mimeType !== 'image/jpeg') ||
        !('blob' in content) || 'text' in content || typeof content.blob !== 'string' || content.blob.length > MAX_BASE64) return;
      const binary = atob(content.blob);
      if (!binary.length || binary.length > ARCHIVED_IMAGE_MAX_BYTES || btoa(binary) !== content.blob) return;
      const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      const image = inspectArchivedImage(content.mimeType, bytes);
      if (!image || scope.pixels + image.width * image.height > MAX_ARTICLE_PIXELS) return;
      entry.url = URL.createObjectURL(new Blob([bytes], { type: image.mimeType }));
      entry.image = image;
      scope.pixels += image.width * image.height;
      const probe = document.createElement('img');
      probe.src = entry.url;
      await probe.decode();
      if (scope !== this.scope) return;
      entry.state = 'ready';
      this.render(scope);
    } catch {
      // An unavailable resource or browser decode leaves the original title available.
    } finally {
      if (entry.state === 'loading') {
        entry.state = 'failed';
        if (entry.url) URL.revokeObjectURL(entry.url);
        if (entry.image) scope.pixels -= entry.image.width * entry.image.height;
        entry.url = undefined;
        entry.image = undefined;
      }
    }
  }
}
