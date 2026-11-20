import type { Locator } from '../contracts';
import type { ResearchGraph } from '../research-contracts';
import { createGraphState, drawGraph, type GraphHandle } from './graph';
import { extractionStatusMessage } from './catalog';
import type { Locale, Message } from './i18n';

const nodeLabels = {
  paper: 'researchPaper', concept: 'categoryConcept', method: 'researchMethod',
  finding: 'researchFinding', limitation: 'researchLimitation', comparison: 'researchComparison',
} as const satisfies Record<ResearchGraph['nodes'][number]['kind'], Message>;
const relationLabels = {
  studies: 'researchStudies', uses_method: 'researchUsesMethod', reports: 'researchReports',
  qualifies: 'researchQualifies', supports: 'supports', contradicts: 'contradicts',
  compares: 'researchCompares', analogy: 'researchAnalogy',
} as const satisfies Record<ResearchGraph['relations'][number]['kind'], Message>;
type Evidence = ResearchGraph['relations'][number]['evidence'];

function element<K extends keyof HTMLElementTagNameMap>(name: K, className?: string, text?: string) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Both review and published results use the same fixed graph and evidence. */
export class ResearchGraphView {
  readonly element = element('section', 'research-graph');
  private readonly heading = element('h2');
  private readonly status = element('span', 'badge');
  private readonly actions = element('div', 'research-graph-actions');
  private readonly snapshot = element('p', 'meta research-graph-snapshot');
  private readonly body = element('div', 'research-graph-body');
  private key?: string;
  private handle?: GraphHandle;

  constructor() {
    const header = element('header', 'research-graph-header');
    header.append(this.heading, this.status, this.actions);
    this.element.append(header, this.snapshot, this.body);
  }

  update(graph: ResearchGraph, locale: Locale, t: (key: Message) => string, locator: (value: Locator) => string, controls: HTMLElement[], unavailable: boolean) {
    this.element.dataset.status = unavailable ? 'unavailable' : graph.status;
    this.heading.textContent = t('researchGraph');
    this.status.textContent = t(unavailable ? 'researchStale' : graph.status === 'published' ? 'researchPublished' : 'researchDraft');
    this.snapshot.hidden = graph.status !== 'published' || graph.wikiRevision === undefined;
    this.snapshot.textContent = this.snapshot.hidden ? '' : t('researchSnapshot').replace('{revision}', String(graph.wikiRevision));
    this.actions.replaceChildren(...controls);
    const key = JSON.stringify([graph.id, graph.version, locale]);
    if (this.key === key) return;
    this.key = key;
    this.handle?.();
    this.body.replaceChildren();

    const sources = element('ul', 'research-graph-sources');
    sources.setAttribute('aria-label', t('sources'));
    for (const source of graph.sources) {
      const item = element('li');
      const provenance = t(source.provenance === 'reported' ? 'researchReportedExtraction' : 'researchLocalExtraction');
      item.append(element('strong', undefined, source.title), element('span', 'meta', `${t(extractionStatusMessage(source.status))} · ${provenance}`));
      if (source.warnings.length || source.warningsTruncated) {
        const details = element('details');
        details.append(element('summary', 'meta', t('researchExtractionNotes')));
        for (const warning of source.warnings) details.append(element('p', 'meta', warning));
        if (source.warningsTruncated) details.append(element('p', 'meta', t('researchDiagnosticsOmitted')));
        item.append(details);
      }
      sources.append(item);
    }
    this.body.append(sources);
    if (graph.missingSources.length) {
      const names = graph.missingSources.map(number => graph.sources.find(source => source.number === number)?.title ?? String(number));
      this.body.append(element('p', 'meta research-missing-sources', t('researchMissingSources').replace('{sources}', names.join(locale === 'zh' ? '、' : ', '))));
    }

    const panel = element('div', 'graph research-graph-canvas');
    const canvas = element('div', 'graph-canvas');
    const fit = element('button', 'action', t('fit'));
    fit.type = 'button'; fit.addEventListener('click', () => this.handle?.fit());
    const graphControls = element('div', 'graph-controls'); graphControls.append(fit);
    panel.append(canvas, graphControls); this.body.append(panel);

    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    const relationList = element('section', 'research-graph-list');
    relationList.append(element('h3', undefined, t('researchRelations')));
    const relationDetails = new Map<string, HTMLDetailsElement>();
    for (const relation of graph.relations) {
      const from = byId.get(relation.from), to = byId.get(relation.to);
      if (!from || !to) continue;
      const details = element('details', 'research-relation');
      details.dataset.relationId = relation.id;
      details.append(
        element('summary', undefined, `${from.title} → ${t(relationLabels[relation.kind])} → ${to.title}`),
        element('p', 'research-assertion', relation.text),
        this.evidence(relation.evidence, graph.sources, t, locator),
      );
      relationDetails.set(relation.id, details);
      relationList.append(details);
    }
    if (!relationDetails.size) relationList.append(element('p', 'meta', t('researchNoRelations')));
    this.body.append(relationList);

    const topicList = element('section', 'research-graph-list');
    topicList.append(element('h3', undefined, t('researchClaims')));
    const nodeDetails = new Map<string, HTMLDetailsElement>();
    for (const node of graph.nodes) {
      const details = element('details', 'research-topic');
      details.append(element('summary', undefined, `${node.title} · ${t(nodeLabels[node.kind])}`));
      for (const claim of node.claims) {
        details.append(element('p', 'research-assertion', claim.text), this.evidence(claim.evidence, graph.sources, t, locator));
      }
      nodeDetails.set(node.id, details);
      topicList.append(details);
    }
    this.body.append(topicList);

    const reveal = (details: HTMLDetailsElement | undefined) => {
      if (!details) return;
      details.open = true;
      details.querySelector('summary')?.focus({ preventScroll: true });
      details.scrollIntoView({ block: 'nearest' });
    };
    const nodes = graph.nodes.map(node => ({
      id: node.id, label: node.title, kind: node.kind === 'paper' ? 'source' as const : 'page' as const,
      tone: `research-${node.kind}`, description: t(nodeLabels[node.kind]),
    }));
    const links = graph.relations.map(relation => ({
      id: relation.id, source: relation.from, target: relation.to, kind: relation.kind, label: t(relationLabels[relation.kind]),
    }));
    this.handle = drawGraph(canvas, nodes, links, undefined, node => {
      this.handle?.select(node.id);
      reveal(nodeDetails.get(node.id));
    }, false, createGraphState(), undefined, {
      label: t('researchGraph'),
      choose: link => reveal(link.id ? relationDetails.get(link.id) : undefined),
    });
  }

  private evidence(items: Evidence, sources: ResearchGraph['sources'], t: (key: Message) => string, locator: (value: Locator) => string) {
    const list = element('ul', 'research-evidence');
    if (!items.length) list.append(element('li', 'meta', t('noRelationEvidence')));
    for (const item of items) {
      const entry = element('li');
      entry.dataset.anchorId = item.anchorId;
      const source = sources.find(source => source.number === item.source);
      entry.append(
        element('span', 'meta', `${source?.title ?? item.source} · ${locator(item.locator)}`),
        element('blockquote', undefined, item.quote),
      );
      list.append(entry);
    }
    return list;
  }

  clear() {
    this.handle?.();
    this.handle = undefined;
    this.key = undefined;
    this.actions.replaceChildren();
    this.body.replaceChildren();
    this.element.remove();
  }
}
