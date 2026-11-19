import { icon } from './icons';

export type WorkspaceMode = 'compact' | 'drawer' | 'wide';
export interface WorkspaceLabels {
  catalog: string;
  detail: string;
  showCatalog: string;
  hideCatalog: string;
  closeDetail: string;
  resizeCatalog: string;
  resizeDetail: string;
}
export interface WorkspacePresentation {
  catalogOpen: boolean;
  detailOpen: boolean;
  labels: WorkspaceLabels;
}
interface WorkspaceOptions {
  container: HTMLElement;
  onModeChange: (mode: WorkspaceMode) => void;
  onToggleCatalog: () => void;
  onCloseDetail: () => void;
}
type Panel = 'catalog' | 'detail';
let instance = 0;
const LIMITS = { catalog: { min: 220, max: 320 }, detail: { min: 280, max: 680 } };
const DIVIDER = 4;
const RAIL = 36;
const CENTER_MIN = 320;
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string) => {
  const result = document.createElement(tag); result.className = className; return result;
};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** A presentation-only shell. Business selections and all requests belong to its owner. */
export class WorkspaceShell {
  readonly element = node('div', 'wiki-workspace');
  readonly catalogHeaderContent = node('div', 'wiki-catalog-header-content');
  readonly catalog = node('div', 'wiki-workspace-catalog-content');
  readonly center = node('div', 'wiki-workspace-center-content');
  readonly detail = node('div', 'wiki-workspace-detail-content');
  private readonly catalogPanel = node('aside', 'wiki-workspace-catalog');
  private readonly centerPanel = node('section', 'wiki-workspace-center');
  private readonly detailPanel = node('aside', 'wiki-workspace-detail');
  private readonly detailHeaderContent = node('div', 'wiki-workspace-detail-heading');
  private readonly detailTitle = node('h2', 'wiki-workspace-heading');
  private readonly catalogToggle = node('button', 'tool');
  private readonly detailClose = node('button', 'tool');
  private readonly events = new AbortController();
  private readonly catalogDivider = this.divider('catalog');
  private readonly detailDivider = this.divider('detail');
  private readonly observer: ResizeObserver;
  private presentation?: WorkspacePresentation;
  private preferred = { catalog: 240, detail: 340 };
  private actual = { catalog: 240, detail: 340 };
  private maximum = { catalog: LIMITS.catalog.max, detail: LIMITS.detail.max };
  private activeDrag?: { panel: Panel; pointerId: number; startX: number; startWidth: number; handle: HTMLElement };
  private currentMode: WorkspaceMode;
  private disposed = false;

  constructor(private readonly options: WorkspaceOptions) {
    const prefix = `knowledge-workspace-${++instance}`;
    this.element.style.setProperty('--workspace-divider', `${DIVIDER}px`);
    this.element.style.setProperty('--workspace-center-min', `${CENTER_MIN}px`);
    this.catalog.id = `${prefix}-catalog-content`; this.detailPanel.id = `${prefix}-detail-panel`;
    this.catalogToggle.type = this.detailClose.type = 'button';
    this.catalogToggle.setAttribute('aria-controls', this.catalog.id);
    this.catalogDivider.setAttribute('aria-controls', this.catalogPanel.id = `${prefix}-catalog-panel`);
    this.detailDivider.setAttribute('aria-controls', this.detailPanel.id);
    this.detailClose.append(icon('back')); this.detailClose.classList.add('workspace-detail-close');
    const catalogHeader = node('header', 'wiki-workspace-panel-header'); catalogHeader.append(this.catalogHeaderContent, this.catalogToggle);
    this.detailHeaderContent.append(this.detailTitle);
    const detailHeader = node('div', 'wiki-workspace-panel-header'); detailHeader.append(this.detailHeaderContent, this.detailClose);
    this.catalogPanel.append(catalogHeader, this.catalog); this.centerPanel.append(this.center); this.detailPanel.append(detailHeader, this.detail);
    this.element.append(this.catalogPanel, this.catalogDivider, this.centerPanel, this.detailDivider, this.detailPanel);
    this.catalogToggle.addEventListener('click', () => options.onToggleCatalog(), { signal: this.events.signal });
    this.detailClose.addEventListener('click', () => options.onCloseDetail(), { signal: this.events.signal });
    this.currentMode = this.measureMode(); this.element.dataset.mode = this.currentMode;
    this.observer = new ResizeObserver(() => this.resize()); this.observer.observe(options.container);
  }

  get mode(): WorkspaceMode { return this.currentMode; }
  get modeMatchesWidth(): boolean { return this.currentMode === this.measureMode(); }

  setDetailHeader(header: HTMLElement = this.detailTitle): void {
    if (this.detailHeaderContent.firstElementChild !== header) this.detailHeaderContent.replaceChildren(header);
  }

  update(presentation: WorkspacePresentation): void {
    if (this.disposed) return;
    this.presentation = presentation;
    const { labels, catalogOpen, detailOpen } = presentation;
    this.catalogPanel.setAttribute('aria-label', labels.catalog);
    this.detailPanel.setAttribute('aria-label', labels.detail); this.detailTitle.textContent = labels.detail;
    this.catalogToggle.replaceChildren(icon(catalogOpen ? 'back' : 'sources'));
    this.catalogToggle.title = catalogOpen ? labels.hideCatalog : labels.showCatalog;
    this.catalogToggle.setAttribute('aria-label', this.catalogToggle.title);
    this.catalogToggle.setAttribute('aria-expanded', String(catalogOpen));
    this.detailClose.title = labels.closeDetail; this.detailClose.setAttribute('aria-label', labels.closeDetail);
    this.catalogDivider.setAttribute('aria-label', labels.resizeCatalog); this.detailDivider.setAttribute('aria-label', labels.resizeDetail);
    this.catalogHeaderContent.hidden = this.catalog.hidden = !catalogOpen;
    this.catalogDivider.hidden = !catalogOpen; this.detailDivider.hidden = this.detailPanel.hidden = !detailOpen;
    if (this.activeDrag && (this.activeDrag.panel === 'catalog' ? !catalogOpen : !detailOpen)) this.endDrag();
    this.element.dataset.catalogOpen = String(catalogOpen); this.element.dataset.detailOpen = String(detailOpen);
    this.resize();
  }

  private measureMode(): WorkspaceMode {
    const width = this.options.container.clientWidth;
    return width >= 1120 ? 'wide' : width >= 760 ? 'drawer' : 'compact';
  }

  private resize(): void {
    if (this.disposed) return;
    const next = this.measureMode(), changed = next !== this.currentMode;
    this.currentMode = next; this.element.dataset.mode = next;
    this.layoutWidths();
    if (changed) {
      this.endDrag();
      this.options.onModeChange(next);
    }
  }

  private layoutWidths(): void {
    const presentation = this.presentation;
    if (!presentation) return;
    const style = getComputedStyle(this.options.container);
    const shellStyle = getComputedStyle(this.element);
    const fallback = this.options.container.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
      - (parseFloat(shellStyle.borderLeftWidth) || 0) - (parseFloat(shellStyle.borderRightWidth) || 0);
    const width = Math.max(0, this.element.clientWidth || fallback);
    let catalog = clamp(this.preferred.catalog, LIMITS.catalog.min, LIMITS.catalog.max);
    let detail = clamp(this.preferred.detail, LIMITS.detail.min, LIMITS.detail.max);
    const catalogSlot = presentation.catalogOpen ? catalog + DIVIDER : RAIL;
    if (this.currentMode === 'wide' && presentation.detailOpen) {
      const remaining = width - CENTER_MIN - catalogSlot - DIVIDER;
      detail = clamp(detail, LIMITS.detail.min, Math.max(LIMITS.detail.min, remaining));
      const availableCatalog = width - CENTER_MIN - detail - DIVIDER * 2;
      if (presentation.catalogOpen) catalog = clamp(catalog, LIMITS.catalog.min, Math.max(LIMITS.catalog.min, availableCatalog));
    } else if (this.currentMode === 'drawer') {
      detail = clamp(detail, LIMITS.detail.min, Math.max(LIMITS.detail.min, width - catalogSlot - DIVIDER));
    }
    this.actual = { catalog, detail };
    this.maximum = {
      catalog: this.currentMode === 'wide' && presentation.detailOpen
        ? clamp(width - CENTER_MIN - detail - DIVIDER * 2, LIMITS.catalog.min, LIMITS.catalog.max) : LIMITS.catalog.max,
      detail: this.currentMode === 'wide'
        ? clamp(width - CENTER_MIN - (presentation.catalogOpen ? catalog + DIVIDER : RAIL) - DIVIDER, LIMITS.detail.min, LIMITS.detail.max)
        : clamp(width - (presentation.catalogOpen ? catalog + DIVIDER : RAIL) - DIVIDER, LIMITS.detail.min, LIMITS.detail.max),
    };
    this.element.style.setProperty('--workspace-catalog-width', `${catalog}px`);
    this.element.style.setProperty('--workspace-detail-width', `${detail}px`);
    for (const panel of ['catalog', 'detail'] as const) {
      const divider = panel === 'catalog' ? this.catalogDivider : this.detailDivider;
      divider.setAttribute('aria-valuemin', String(LIMITS[panel].min));
      divider.setAttribute('aria-valuemax', String(Math.floor(this.maximum[panel])));
      divider.setAttribute('aria-valuenow', String(Math.round(this.actual[panel])));
    }
  }

  private divider(panel: Panel): HTMLDivElement {
    const handle = node('div', 'wiki-workspace-divider'); handle.dataset.workspaceResize = panel;
    handle.tabIndex = 0; handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical');
    handle.addEventListener('keydown', event => {
      if (event.key === 'Escape' && this.activeDrag?.handle === handle) { event.preventDefault(); this.endDrag(); return; }
      if (this.disposed || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const direction = panel === 'catalog' ? 1 : -1;
      const step = event.shiftKey ? 32 : 16;
      const desired = event.key === 'Home' ? LIMITS[panel].min : event.key === 'End' ? this.maximum[panel]
        : this.actual[panel] + (event.key === 'ArrowRight' ? step : -step) * direction;
      this.preferred[panel] = clamp(desired, LIMITS[panel].min, this.maximum[panel]); this.layoutWidths();
    }, { signal: this.events.signal });
    handle.addEventListener('pointerdown', event => {
      if (this.disposed || event.button !== 0 || this.currentMode === 'compact') return;
      event.preventDefault(); this.endDrag(); handle.focus();
      this.activeDrag = { panel, pointerId: event.pointerId, startX: event.clientX, startWidth: this.actual[panel], handle };
      handle.setPointerCapture(event.pointerId); this.element.classList.add('workspace-resizing');
    }, { signal: this.events.signal });
    handle.addEventListener('pointermove', event => {
      const drag = this.activeDrag;
      if (!drag || drag.handle !== handle || drag.pointerId !== event.pointerId || this.disposed) return;
      const desired = drag.startWidth + (event.clientX - drag.startX) * (panel === 'catalog' ? 1 : -1);
      this.preferred[panel] = clamp(desired, LIMITS[panel].min, this.maximum[panel]); this.layoutWidths();
    }, { signal: this.events.signal });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, event => {
      if (this.activeDrag?.handle === handle && this.activeDrag.pointerId === (event as PointerEvent).pointerId) this.endDrag();
    }, { signal: this.events.signal });
    return handle;
  }

  private endDrag(): void {
    const drag = this.activeDrag; this.activeDrag = undefined; this.element.classList.remove('workspace-resizing');
    if (drag?.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.endDrag(); this.observer.disconnect(); this.events.abort(); this.element.remove();
  }
}
