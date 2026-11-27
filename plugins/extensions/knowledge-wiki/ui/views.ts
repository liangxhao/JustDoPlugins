import { icon } from './icons';
import { categoryMessages, type Message } from './i18n';
import type { ExtractionSummary, PageCategory } from '../contracts';
import { markdownContent } from './markdown';
import { sourceReader, type SourceReadingState, type SourcePart } from './source-reader';

export interface ReferenceView extends SourcePart { sourceId: string; extractionId?: string; sourceTitle?: string }
export interface PageView { title: string; body: string; revision: string; references: ReferenceView[] }
export interface SourceView {
  title: string; filename: string; type: string; status: string; state?: string; revision: string; capturedAt: string;
  folder?: string[]; extraction?: Pick<ExtractionSummary, 'provenance' | 'method' | 'methodVersion' | 'warnings' | 'warningsTruncated'>;
  references: ReferenceView[];
}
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
function actionsDisclosure(label: string, actions: (HTMLButtonElement | undefined)[]) {
  const secondary = actions.filter((action): action is HTMLButtonElement => Boolean(action));
  if (!secondary.length) return;
  const disclosure = node('details', 'detail-actions-disclosure');
  const summary = node('summary', 'tool');
  summary.title = label; summary.setAttribute('aria-label', label);
  summary.append(icon('more'));
  const options = node('div', 'article-action-list');
  for (const action of secondary) {
    action.classList.replace('tool', 'menu-action');
    action.append(node('span', undefined, action.title));
    action.addEventListener('click', () => { disclosure.open = false; summary.focus(); }, { capture: true });
    options.append(action);
  }
  disclosure.append(summary, options);
  disclosure.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !disclosure.open) return;
    event.stopPropagation(); disclosure.open = false; summary.focus();
  });
  disclosure.addEventListener('focusout', event => {
    if (event.relatedTarget instanceof Node && !disclosure.contains(event.relatedTarget)) disclosure.open = false;
  });
  return disclosure;
}

export function reading(page: PageView, t: Translate, choose: (id: string, extractionId?: string) => void, controls: {
  back?: HTMLButtonElement;
  edit?: HTMLButtonElement;
  actions: HTMLButtonElement[];
}) {
  const article = node('article', 'reader article-reader');
  const heading = readerHeading(page.title, { back: controls.back });
  const actions = node('div', 'article-actions');
  if (controls.edit) actions.append(controls.edit);
  const menu = actionsDisclosure(t('articleActions'), controls.actions);
  if (menu) { menu.classList.add('article-actions-disclosure'); actions.append(menu); }
  const toolbar = node('div', 'article-reading-toolbar');
  toolbar.append(node('p', 'meta reader-metadata', page.revision), actions);
  heading.append(toolbar);
  article.append(heading);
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
  if (page.references.length) {
    const section = node('section', 'article-references');
    section.append(node('h3', undefined, t('references')));
    for (const reference of page.references) {
      const link = textAction('', () => choose(reference.sourceId, reference.extractionId), 'article-reference');
      link.title = [reference.sourceTitle, reference.label, reference.excerpt].filter(Boolean).join('\n');
      link.append(icon('pages'), node('span', 'article-reference-title', reference.sourceTitle ?? reference.label));
      if (reference.sourceTitle) link.append(node('span', 'meta article-reference-location', reference.label));
      link.append(icon('nextPage'));
      section.append(link);
    }
    article.append(section);
  }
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
  const parts = source.references.filter(part => part.excerpt?.trim());
  const readable = parts.length > 0;
  const header = readerHeading(source.title, {
    back: controls.back, status: statusBadge(source.status, source.state, true),
    actions: [readable ? controls.preview : undefined, controls.articles, controls.latest, readable ? controls.agentExtract : undefined],
  });
  header.classList.add('source-reader-heading');
  const menu = actionsDisclosure(t('sourceActions'), [controls.rename, readable ? controls.extract : undefined, controls.remove]);
  if (menu) { menu.classList.add('source-actions-disclosure'); header.append(menu); }
  if (readable) {
    const badges = node('div', 'source-reading-status');
    if (source.state === 'partial') badges.append(statusBadge(t('partial'), 'partial'));
    if (source.extraction?.provenance === 'reported') badges.append(node('span', 'badge source-reported', t('sourceReported')));
    if (badges.childElementCount) article.append(badges);
    article.append(sourceReader(parts, t, controls.readingState ?? { key: '', page: 0 }));
  } else {
    const state = node('section', 'source-empty-state');
    const marker = node('span', 'source-empty-icon'); marker.append(icon('pages'));
    const body = node('div', 'source-empty-copy');
    const hint = source.state === undefined ? 'sourcePendingHint' : source.state === 'needs-ocr' ? 'sourceOcrHint' :
      source.state === 'unsupported' ? 'sourceUnsupportedHint' : source.state === 'failed' ? 'sourceFailedHint' : undefined;
    body.append(node('h3', undefined, source.state === 'complete' || source.state === 'partial' ? t('sourceNoText') : source.status));
    if (hint) body.append(node('p', 'meta', t(hint)));
    if (!controls.preview) body.append(node('p', 'meta', t('sourcePreviewUnavailable')));
    const actions = node('div', 'source-empty-actions');
    if (controls.preview) controls.preview.append(node('span', undefined, t('previewOriginal')));
    for (const action of [controls.preview, controls.extract, controls.agentExtract]) if (action) actions.append(action);
    if (actions.childElementCount) body.append(actions);
    state.append(marker, body);
    article.append(state);
  }
  const metadata = node('details', 'source-original-metadata');
  metadata.append(node('summary', 'meta', t('sourceFileInfo')), node('p', 'meta', `${source.type} · ${source.filename}`), node('p', 'meta', source.revision));
  if (source.folder?.length) metadata.append(node('p', 'meta', `${t('archiveFolder')} · ${source.folder.join(' / ')}`));
  if (source.capturedAt) metadata.append(node('p', 'meta', source.capturedAt));
  if (source.extraction) {
    const { provenance, method, methodVersion, warnings, warningsTruncated } = source.extraction;
    metadata.append(node('p', 'meta', `${t(provenance === 'reported' ? 'sourceReported' : 'sourceLocal')} · ${method} ${methodVersion}`));
    for (const warning of warnings) metadata.append(node('p', 'meta', warning));
    if (warningsTruncated) metadata.append(node('p', 'meta', t('sourceWarningsTruncated')));
  }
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
