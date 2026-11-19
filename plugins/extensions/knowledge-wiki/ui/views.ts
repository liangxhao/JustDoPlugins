import { icon } from './icons';
import { categoryMessages, type Message } from './i18n';
import type { PageCategory } from '../contracts';
import { markdownContent } from './markdown';
import { sourceReader, type SourceReadingState, type SourcePart } from './source-reader';

export interface ReferenceView extends SourcePart { sourceId: string; extractionId?: string }
export interface PageView { title: string; body: string; revision: string; references: ReferenceView[] }
export interface SourceView { title: string; filename: string; type: string; status: string; state?: string; revision: string; folder?: string[]; references: ReferenceView[] }
export interface ArticleRevisionView { title: string; body: string; category?: PageCategory }
interface ArticleChangeView extends ArticleRevisionView {
  expectedRevision: number;
  previous?: ArticleRevisionView;
}
export interface CandidateView {
  status: 'pending' | 'committed' | 'cancelled';
  articles: ArticleChangeView[];
  references: ReferenceView[];
  relations: { from: string; fromId: string; to: string; toId: string; kind: 'related' | 'supports' | 'contradicts'; anchors: string[] }[];
  resolution?: { reason: string; anchorIds: string[] };
  organization?: { id: string; rules: string; sources: { title: string; id: string; extractionId: string; status: string; covered: boolean }[] };
}
export type Translate = (key: Message) => string;
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
export function textAction(label: string, click: () => void, className = 'action') {
  const element = node('button', className, label);
  element.type = 'button'; element.addEventListener('click', click);
  return element;
}
const statusIcons: Record<string, string> = {
  complete: 'complete', committed: 'complete', failed: 'failed', cancelled: 'failed',
  partial: 'partial', 'needs-ocr': 'partial', unsupported: 'partial',
};
export function statusBadge(label: string, state = 'pending', iconOnly = false) {
  const badge = node('span', `badge state-badge state-${state}`);
  badge.title = label;
  badge.append(icon(statusIcons[state] ?? 'pending'));
  if (iconOnly) {
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', label);
  } else badge.append(node('span', undefined, label));
  return badge;
}
export function readerHeading(title: string, options: {
  back?: HTMLButtonElement;
  status?: HTMLElement;
  actions?: (HTMLButtonElement | undefined)[];
} = {}) {
  const header = node('header', 'reader-heading');
  const heading = node('h2', undefined, title); heading.title = title;
  if (options.back) { options.back.classList.add('reader-action'); header.append(options.back); }
  header.append(heading);
  if (options.status) header.append(options.status);
  const actions = (options.actions ?? []).filter((action): action is HTMLButtonElement => Boolean(action));
  if (actions.length) {
    const controls = node('div', 'reader-actions');
    for (const action of actions) { action.classList.add('reader-action'); controls.append(action); }
    header.append(controls);
  }
  return header;
}
export function references(items: ReferenceView[], choose: (id: string, extractionId?: string) => void) {
  const section = node('div');
  items.forEach(item => {
    const pill = textAction(item.label, () => choose(item.sourceId, item.extractionId), 'pill');
    if (item.excerpt) pill.title = item.excerpt;
    section.append(pill);
  });
  return section;
}
export function listRow(title: string, subtitle: string, kind: string, click: () => void) {
  const row = node('button', 'row'); row.type = 'button'; row.title = title;
  row.append(icon(kind), node('span', 'name', title), node('span', 'meta', subtitle));
  row.addEventListener('click', click);
  return row;
}
export function reading(page: PageView, t: Translate, choose: (id: string, extractionId?: string) => void, back?: HTMLButtonElement, rename?: HTMLButtonElement, actions: HTMLButtonElement[] = []) {
  const article = node('article', 'reader');
  article.append(readerHeading(page.title, { back, actions: [rename, ...actions] }), node('p', 'meta reader-metadata', page.revision));
  // Knowledge content stays inert: no raw HTML, scripts, images or remote embeds.
  const body = markdownContent(page.body || t('noBody'), { wikiLinks: true, archivedImages: true });
  const headings = [...body.querySelectorAll<HTMLHeadingElement>('h3,h4,h5,h6')].slice(0, 40);
  if (headings.length > 1) {
    const outline = node('details', 'article-outline'); outline.append(node('summary', undefined, t('contents')));
    const navigation = node('nav'); navigation.setAttribute('aria-label', t('contents'));
    for (const heading of headings) {
      const jump = textAction(heading.textContent ?? '', () => { heading.scrollIntoView({ block: 'start' }); heading.tabIndex = -1; heading.focus({ preventScroll: true }); }, 'outline-item');
      jump.dataset.level = heading.tagName; navigation.append(jump);
    }
    outline.append(navigation); article.append(outline);
  }
  article.append(body);
  if (page.references.length) article.append(node('h3', undefined, t('references')), references(page.references, choose));
  return article;
}
export function sourceDetail(source: SourceView, t: Translate, controls: {
  back?: HTMLButtonElement;
  preview?: HTMLButtonElement;
  extract?: HTMLButtonElement;
  latest?: HTMLButtonElement;
  agentExtract?: HTMLButtonElement;
  rename?: HTMLButtonElement;
  articles?: HTMLButtonElement;
  remove?: HTMLButtonElement;
  readingState?: SourceReadingState;
} = {}) {
  const article = node('article', 'reader source-reader-view');
  const header = readerHeading(source.title, {
    back: controls.back, status: statusBadge(source.status, source.state, true), actions: [controls.rename, controls.preview, controls.articles, controls.extract, controls.latest, controls.agentExtract, controls.remove],
  });
  header.classList.add('source-reader-heading');
  article.append(sourceReader(source.references, t, controls.readingState ?? { key: '', page: 0 }));
  const metadata = node('details', 'source-original-metadata');
  metadata.append(node('summary', 'meta', t('original')), node('p', 'meta', `${source.type} · ${source.filename}`), node('p', 'meta', source.revision));
  if (source.folder?.length) metadata.append(node('p', 'meta', `${t('archiveFolder')} · ${source.folder.join(' / ')}`));
  article.append(metadata);
  return { article, header };
}
export function candidateStatus(status: CandidateView['status'], t: Translate): string {
  return t(({ pending: 'reviewPending', committed: 'updated', cancelled: 'cancelled' } as const)[status]);
}

function articleChange(change: ArticleChangeView, t: Translate) {
  const section = node('section', 'review-card article-change');
  const header = node('header', 'review-card-heading');
  header.append(node('h3', undefined, change.title), node('span', 'meta', t(change.expectedRevision ? 'editArticle' : 'newArticle')));
  const comparison = node('div', change.expectedRevision ? 'revision-comparison has-previous' : 'revision-comparison');
  const showsCategory = change.category !== undefined && change.category !== (change.previous?.category ?? 'other');
  const category = (value: PageCategory) => node('p', 'meta', `${t('articleCategory')} · ${t(categoryMessages[value])}`);
  if (change.expectedRevision) {
    const before = node('section', 'revision-pane revision-before');
    before.append(node('h4', undefined, `${t('before')} · v${change.expectedRevision}`));
    if (change.previous) {
      if (change.previous.title !== change.title) before.append(node('p', 'revision-title', change.previous.title));
      if (showsCategory) before.append(category(change.previous.category ?? 'other'));
      before.append(markdownContent(change.previous.body));
    } else before.append(node('p', 'meta', t('previousUnavailable')));
    comparison.append(before);
  }
  const after = node('section', 'revision-pane revision-after');
  after.append(node('h4', undefined, t('after')));
  if (showsCategory && change.category) after.append(category(change.category));
  after.append(markdownContent(change.body));
  comparison.append(after);
  section.append(header, comparison);
  return section;
}

export function candidateDetail(candidate: CandidateView, t: Translate, choose: (id: string, extractionId?: string) => void, back?: HTMLButtonElement) {
  const article = node('article', 'reader candidate-review');
  article.append(readerHeading(t('reviewTitle'), { back, status: statusBadge(candidateStatus(candidate.status, t), candidate.status) }));
  for (const change of candidate.articles) article.append(articleChange(change, t));
  if (candidate.resolution) {
    const resolution = node('section', 'review-card candidate-resolution');
    resolution.append(node('h3', undefined, t('noChange')), markdownContent(candidate.resolution.reason));
    const evidence = node('details'); evidence.append(node('summary', 'meta', t('references')));
    candidate.resolution.anchorIds.forEach(id => evidence.append(node('p', 'meta', id)));
    resolution.append(evidence);
    article.append(resolution);
  }
  if (candidate.relations.length) {
    const relations = node('section', 'review-card candidate-relations');
    relations.append(node('h3', undefined, t('relations')));
    for (const relation of candidate.relations) {
      const section = node('section', 'relation-review');
      const line = node('p', 'relation-line');
      line.append(node('span', undefined, relation.from), node('span', 'badge', t(relation.kind)), node('span', undefined, relation.to));
      section.append(line);
      const metadata = node('details'); metadata.append(node('summary', 'meta', t('references')));
      metadata.append(node('p', 'meta', `${relation.fromId} → ${relation.toId}`));
      for (const anchorId of relation.anchors) metadata.append(node('p', 'meta', anchorId));
      if (!relation.anchors.length) metadata.append(node('p', 'meta', t('noRelationEvidence')));
      section.append(metadata); relations.append(section);
    }
    article.append(relations);
  }
  if (candidate.references.length) {
    const evidence = node('section', 'review-card candidate-references');
    evidence.append(node('h3', undefined, t('references')));
    for (const reference of candidate.references) {
      const entry = node('div', 'reference-review');
      entry.append(textAction(reference.label, () => choose(reference.sourceId, reference.extractionId), 'pill'));
      if (reference.excerpt) entry.append(node('blockquote', 'reference-excerpt', reference.excerpt));
      evidence.append(entry);
    }
    article.append(evidence);
  }
  if (candidate.organization) {
    const section = node('section', 'review-card candidate-organization');
    section.append(node('h3', undefined, t('batch')));
    for (const source of candidate.organization.sources) {
      const entry = node('details', 'batch-source');
      const summary = node('summary');
      summary.append(node('span', undefined, source.title), node('span', 'meta', `${source.status} · ${t(source.covered ? 'covered' : 'notCovered')}`));
      entry.append(summary, node('p', 'meta', source.id), node('p', 'meta', source.extractionId));
      section.append(entry);
    }
    section.append(node('h4', undefined, t('rules')), markdownContent(candidate.organization.rules));
    const metadata = node('details');
    metadata.append(node('summary', 'meta', t('batch')), node('p', 'meta', candidate.organization.id));
    section.append(metadata);
    article.append(section);
  }
  return article;
}
