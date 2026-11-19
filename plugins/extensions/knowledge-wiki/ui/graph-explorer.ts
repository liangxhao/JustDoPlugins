import type { GraphNode, KnowledgeGraph } from '../contracts';
import { graphNodeType, type GraphAnalysis, type GraphType } from './graph-analysis';
import type { GraphResearchTarget } from './graph-research';
import { icon } from './icons';
import { categoryMessages, type Locale, type Message } from './i18n';

export type GraphColorMode = 'type' | 'community';

interface ExplorerOptions {
  t: (key: Message) => string;
  onType: (type: GraphType | undefined) => void;
  onColor: (mode: GraphColorMode) => void;
  onLocate: (id: string) => void;
  onToggleInsights: (open: boolean) => void;
  onInsight: (ids: readonly string[]) => void;
  onResearch: (target: GraphResearchTarget) => void;
  researchAction: (target: GraphResearchTarget) => { action: 'send' | 'copy'; disabled?: boolean } | undefined;
}

interface ExplorerPresentation {
  graph: KnowledgeGraph;
  analysis: GraphAnalysis;
  locale: Locale;
  type?: GraphType;
  color: GraphColorMode;
  insightsOpen: boolean;
  blocked?: boolean;
}

const NODE_TYPES: readonly GraphType[] = ['overview', 'entity', 'concept', 'synthesis', 'other', 'source'];
const RESULT_LIMIT = 12;
const insightLabels = { isolated: 'graphInsightIsolated', bridge: 'graphInsightBridge', sparse: 'graphInsightSparse' } as const;
const researchLabels = {
  zh: { send: '交给 Agent 研究', copy: '复制研究请求' },
  en: { send: 'Ask Agent to research', copy: 'Copy research request' },
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function tool(className: string, glyph?: string): HTMLButtonElement {
  const button = element('button', className);
  button.type = 'button';
  if (glyph) button.append(icon(glyph));
  return button;
}

function option(value: string, text: string): HTMLOptionElement {
  const item = element('option');
  item.value = value;
  item.textContent = text;
  return item;
}

/** Presents only the loaded graph. Reading or changing objects belongs to the App. */
export class GraphExplorer {
  readonly toolbar = element('section', 'graph-explorer');
  readonly insightPanel = element('section', 'graph-insights-panel');
  private readonly typeSelect = element('select', 'graph-type-select');
  private readonly colorSelect = element('select', 'graph-color-select');
  private readonly locateToggle = tool('tool graph-locator-toggle', 'search');
  private readonly insightToggle = tool('tool graph-insights-toggle', 'health');
  private readonly insightCount = element('span', 'graph-insights-count');
  private readonly locator = element('div', 'graph-locator');
  private readonly search = element('input');
  private readonly results = element('div', 'graph-locate-results');
  private readonly scope = element('p', 'meta graph-insight-scope');
  private readonly insights = element('div', 'graph-insights-list');
  private current?: ExplorerPresentation;
  private searchOpen = false;
  private visibleNodes: GraphNode[] = [];
  private duplicateTitles = new Set<string>();
  private readonly researchButtons = new Map<HTMLButtonElement, GraphResearchTarget>();

  constructor(private readonly options: ExplorerOptions) {
    const controls = element('div', 'graph-explorer-controls');
    controls.append(this.typeSelect, this.colorSelect, this.locateToggle, this.insightToggle);
    this.insightToggle.append(this.insightCount);
    this.search.type = 'search';
    this.search.maxLength = 200;
    this.locator.id = 'wiki-graph-locator';
    this.locator.setAttribute('role', 'search');
    this.locator.append(this.search, this.results);
    this.insightPanel.id = 'wiki-graph-insights';
    this.insightPanel.append(this.scope, this.insights);
    this.locateToggle.setAttribute('aria-controls', this.locator.id);
    this.insightToggle.setAttribute('aria-controls', this.insightPanel.id);
    this.toolbar.append(controls, this.locator);

    this.typeSelect.addEventListener('change', () => {
      if (!this.enabled()) return;
      const type = NODE_TYPES.find(item => item === this.typeSelect.value);
      this.options.onType(type);
    });
    this.colorSelect.addEventListener('change', () => {
      if (this.enabled()) this.options.onColor(this.colorSelect.value === 'community' ? 'community' : 'type');
    });
    this.locateToggle.addEventListener('click', () => {
      if (this.enabled()) this.setSearchOpen(!this.searchOpen);
    });
    this.insightToggle.addEventListener('click', () => {
      if (this.enabled()) this.options.onToggleInsights(!this.current?.insightsOpen);
    });
    this.search.addEventListener('input', () => this.renderResults());
    this.search.addEventListener('keydown', event => {
      const first = this.results.querySelector('button');
      if (event.key !== 'ArrowDown' || !first) return;
      event.preventDefault();
      first.focus();
    });
    this.locator.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      this.setSearchOpen(false);
    });
    this.locator.hidden = true;
    this.results.hidden = true;
    this.localize();
  }

  update(presentation: ExplorerPresentation): void {
    const old = this.current;
    this.current = presentation;
    const languageChanged = old?.locale !== presentation.locale;
    const graphChanged = old?.graph !== presentation.graph;
    const scopeChanged = graphChanged || old?.type !== presentation.type;
    if (languageChanged) this.localize();
    if (scopeChanged || languageChanged) this.renderTypes(presentation.graph, presentation.type);
    const selectedType = presentation.type ?? '';
    this.typeSelect.value = [...this.typeSelect.options].some(item => item.value === selectedType) ? selectedType : '';
    this.colorSelect.value = presentation.color;
    if (scopeChanged || languageChanged) {
      this.visibleNodes = presentation.graph.nodes.filter(node => !presentation.type || graphNodeType(node) === presentation.type);
      const seen = new Set<string>();
      this.duplicateTitles.clear();
      for (const node of this.visibleNodes) {
        const name = this.normalized(node.title);
        if (seen.has(name)) this.duplicateTitles.add(name);
        seen.add(name);
      }
      this.renderResults();
    }
    if (scopeChanged || languageChanged || old?.analysis !== presentation.analysis) this.renderInsights();
    const count = presentation.analysis.insights.length;
    this.insightCount.textContent = String(count);
    this.insightCount.hidden = count === 0;
    this.insightToggle.setAttribute('aria-description', `${count} ${this.options.t('items')}`);
    this.insightToggle.setAttribute('aria-expanded', String(presentation.insightsOpen));
    this.locateToggle.setAttribute('aria-expanded', String(this.searchOpen));
    this.typeSelect.disabled = this.colorSelect.disabled = this.locateToggle.disabled = this.insightToggle.disabled = this.search.disabled = !this.enabled();
    for (const button of [...this.results.querySelectorAll('button'), ...this.insights.querySelectorAll('button')]) button.disabled = !this.enabled();
    this.updateResearchButtons(presentation.locale);
  }

  reset(): void {
    this.current = undefined;
    this.visibleNodes = [];
    this.duplicateTitles.clear();
    this.searchOpen = false;
    this.locator.hidden = true;
    this.search.value = '';
    this.results.hidden = true;
    this.results.replaceChildren();
    this.insights.replaceChildren();
    this.researchButtons.clear();
    this.typeSelect.replaceChildren();
    this.insightCount.hidden = true;
    this.locateToggle.setAttribute('aria-expanded', 'false');
    this.insightToggle.setAttribute('aria-expanded', 'false');
  }

  private enabled(): boolean {
    return Boolean(this.current && !this.current.blocked);
  }

  private normalized(text: string): string {
    return text.trim().normalize('NFKC').toLocaleLowerCase(this.current?.locale);
  }

  private typeLabel(type: GraphType): string {
    return this.options.t(type === 'source' ? 'sources' : categoryMessages[type]);
  }

  private localize(): void {
    const t = this.options.t;
    this.toolbar.setAttribute('aria-label', t('graphTools'));
    this.typeSelect.setAttribute('aria-label', t('graphTypeFilter'));
    this.colorSelect.setAttribute('aria-label', t('graphColorMode'));
    this.colorSelect.replaceChildren(option('type', t('graphColorType')), option('community', t('graphColorCommunity')));
    this.locateToggle.setAttribute('aria-label', t('graphLocate'));
    this.locateToggle.title = t('graphLocate');
    this.insightToggle.setAttribute('aria-label', t('graphInsights'));
    this.insightToggle.title = t('graphInsights');
    this.locator.setAttribute('aria-label', t('graphLocate'));
    this.search.setAttribute('aria-label', t('graphLocatePlaceholder'));
    this.search.placeholder = t('graphLocatePlaceholder');
    this.insightPanel.setAttribute('aria-label', t('graphInsights'));
    this.scope.textContent = t('graphInsightScope');
  }

  private renderTypes(graph: KnowledgeGraph, selected?: GraphType): void {
    const counts = new Map<GraphType, number>();
    for (const node of graph.nodes) {
      const type = graphNodeType(node);
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    const options = [option('', `${this.options.t('all')} · ${graph.nodes.length}`)];
    for (const type of NODE_TYPES) {
      const count = counts.get(type);
      if (count || type === selected) options.push(option(type, `${this.typeLabel(type)} · ${count ?? 0}`));
    }
    this.typeSelect.replaceChildren(...options);
  }

  private setSearchOpen(open: boolean): void {
    this.searchOpen = open;
    this.locator.hidden = !open;
    this.locateToggle.setAttribute('aria-expanded', String(open));
    if (open) {
      this.renderResults();
      this.search.focus();
    } else this.locateToggle.focus({ preventScroll: true });
  }

  private nodeButton(node: GraphNode, className: string): HTMLButtonElement {
    const button = tool(className);
    button.dataset.nodeId = node.id;
    const title = element('span', 'graph-result-title');
    title.textContent = node.title;
    title.title = node.title;
    const type = element('span', 'graph-result-type');
    type.textContent = this.typeLabel(graphNodeType(node));
    button.append(title, type);
    if (this.duplicateTitles.has(this.normalized(node.title))) {
      const identity = element('span', 'graph-result-id');
      identity.textContent = node.id;
      button.append(identity);
    }
    button.addEventListener('click', () => {
      if (!this.enabled() || !this.visibleNodes.some(visible => visible.id === node.id)) return;
      if (className === 'graph-locate-result') this.setSearchOpen(false);
      this.options.onLocate(node.id);
    });
    return button;
  }

  private renderResults(): void {
    const query = this.normalized(this.search.value);
    const focusedId = this.results.contains(document.activeElement) && document.activeElement instanceof HTMLButtonElement
      ? document.activeElement.dataset.nodeId : undefined;
    this.results.replaceChildren();
    this.results.hidden = !this.searchOpen || !query;
    if (this.results.hidden) return;
    const matches = this.visibleNodes.flatMap(node => {
      const title = this.normalized(node.title);
      const start = title.indexOf(query);
      if (start < 0) return [];
      return [{ node, rank: title === query ? 0 : start === 0 ? 1 : 2 }];
    }).sort((a, b) => a.rank - b.rank || a.node.title.localeCompare(b.node.title, this.current?.locale) || a.node.id.localeCompare(b.node.id));
    const status = element('p', 'meta graph-locate-status');
    status.setAttribute('role', 'status');
    if (matches.length) {
      for (const { node } of matches.slice(0, RESULT_LIMIT)) {
        const result = this.nodeButton(node, 'graph-locate-result');
        this.results.append(result);
        if (node.id === focusedId) result.focus({ preventScroll: true });
      }
      if (matches.length > RESULT_LIMIT) {
        status.textContent = this.options.t('graphLocateMore').replace('{count}', String(RESULT_LIMIT));
        this.results.append(status);
      }
    } else {
      status.textContent = this.options.t('graphNoMatch');
      this.results.append(status);
    }
  }

  private renderInsights(): void {
    this.insights.replaceChildren();
    this.researchButtons.clear();
    if (!this.current) return;
    const t = this.options.t;
    const nodes = new Map(this.visibleNodes.map(node => [node.id, node]));
    for (const insight of this.current.analysis.insights) {
      const related = insight.nodeIds.flatMap(id => {
        const node = nodes.get(id);
        return node ? [node] : [];
      });
      if (!related.length) continue;
      const entry = element('article', 'graph-insight');
      entry.dataset.insightKind = insight.kind;
      const headline = tool('graph-insight-activate', 'focusGraph');
      const label = element('span');
      label.textContent = t(insightLabels[insight.kind]);
      if (insight.community !== undefined) label.textContent += ` · ${t('graphCommunity').replace('{count}', String(insight.community + 1))}`;
      headline.append(label);
      headline.setAttribute('aria-label', `${label.textContent} · ${related[0].title}`);
      headline.addEventListener('click', () => {
        if (this.enabled()) this.options.onInsight(related.map(node => node.id));
      });
      const list = element('div', 'graph-insight-nodes');
      for (const node of related) {
        const row = element('div', 'graph-insight-node-row');
        const research = tool('tool graph-insight-research', 'agentExtract');
        const target = { kind: insight.kind, node };
        this.researchButtons.set(research, target);
        research.addEventListener('click', () => {
          if (!this.enabled() || !this.current?.insightsOpen || this.researchButtons.get(research) !== target) return;
          const action = this.options.researchAction(target);
          if (action && !action.disabled) this.options.onResearch(target);
        });
        row.append(this.nodeButton(node, 'graph-insight-node'), research);
        list.append(row);
      }
      entry.append(headline, list);
      this.insights.append(entry);
    }
    if (!this.insights.children.length) {
      const status = element('p', 'meta');
      status.textContent = t('graphNoInsights');
      this.insights.append(status);
    }
  }

  researchControl(target: GraphResearchTarget): HTMLButtonElement | undefined {
    for (const [button, entry] of this.researchButtons) {
      if (entry.node === target.node && entry.kind === target.kind && button.isConnected) return button;
    }
  }

  private updateResearchButtons(locale: Locale): void {
    for (const [button, target] of this.researchButtons) {
      const action = this.current?.insightsOpen ? this.options.researchAction(target) : undefined;
      button.hidden = !action;
      button.disabled = !this.enabled() || !action || Boolean(action.disabled);
      if (!action) continue;
      const label = researchLabels[locale][action.action];
      const duplicate = this.duplicateTitles.has(this.normalized(target.node.title));
      button.title = label;
      button.setAttribute('aria-label', `${label} · ${target.node.title}${duplicate ? ` · ${target.node.id}` : ''}`);
    }
  }
}
