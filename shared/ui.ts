import './ui.css';
import { openedFile, readOpenedFile } from './opened-file';

import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import { type AppDocument, type DocumentParser, DOCUMENT_CHUNK_BYTES, type Kind, MAX_DOCUMENT_BYTES, validateData } from './contracts';
import { applySharedHeader, createApp, isReadOnlyAppView } from './app-presentation';
import { createAppContextPublisher } from './app-context';
import {
  HISTORY_DOCUMENT_METHOD,
  historyDocumentChunkSchema,
  historyDocumentDescriptionSchema,
  historyDocumentIdentitySchema,
  historyDocumentSizeSchema,
  historySnapshotKind,
  historySnapshotReferenceSchema,
  type HistoryDocumentReference,
  type HistorySnapshotReference,
} from './history-document-contract';
import { registerLiveTools, contextText, liveEditorPrefixes, type LiveEditor, type LiveSaveMode, type LiveSaveResult } from './live-app';
import { acceptsSnapshotPreparation, createLiveEditorProfile, LIVE_EDITOR_CAPABILITY } from './live-editor-contract';
import {
  base64FromBytes,
  bytesFromBinaryString,
  FILE_DEEP_LINK_PREFIX,
  FILE_RESOURCE_PREFIX,
  FILE_TOKEN_PATTERN,
  MAX_FILE_BYTES,
  OPEN_FILE_TOOL,
} from './file-contracts';

declare const __APP_VERSION__: string;

export interface Editor extends LiveEditor {
  load(document: AppDocument, signal: AbortSignal): Promise<void>;
  hasSource?(): boolean;
  commitEdit?(): Promise<void>;
  snapshot(): Promise<Record<string, unknown>>;
  exportFile(format?: string): Promise<
    ({ text: string } | { blob: string }) & { extension: string; mimeType: string }
  >;
  serializeSource?(source: {
    bytes: Uint8Array;
    data: Record<string, unknown>;
    name: string;
  }): Promise<{ bytes: Uint8Array; data: Record<string, unknown> }>;
  dispose(): Promise<void>;
}
type Language = 'zh' | 'en';
type SourceFile = NonNullable<AppDocument['sourceFile']>;
type PreviewOrigin = { source?: SourceFile; saved?: boolean };
type RenderedFilePreview = { stage: HTMLElement; localize(language: Language): void; dispose?(): void };
export interface TextFilePreview {
  text: string;
  appearance: 'source' | 'empty' | 'warning' | 'partial';
  labels: Record<Language, { title: string; description: string }>;
}
export interface InteractiveFilePreview {
  render(stage: HTMLElement, signal: AbortSignal): Promise<{
    localize(language: Language): void;
    dispose(): void;
  }>;
}
type FilePreview = TextFilePreview | InteractiveFilePreview;
export type ImportedFile =
  | { data: Record<string, unknown>; original?: TextFilePreview; fallback?: TextFilePreview }
  | { preview: FilePreview };

class ToolResultError extends Error {}

type DocumentToolResult = AppDocument & {
  dataBytes?: number;
  documents: { id: string; title: string; updatedAt: string }[];
  offset?: number;
  hasMore?: boolean;
  library?: boolean;
};

const strings = {
  zh: {
    library: '文档',
    new: '新建',
    import: '导入数据',
    export: '导出 CSV',
    save: '保存',
    saved: '已保存',
    dirty: '未保存',
    reload: '重新读取',
    saving: '正在保存',
    discard: '放弃未保存的修改？',
    cancel: '取消',
    discardAction: '放弃修改',
    title: '未命名',
    context: '已同步到对话',
    error: '操作失败',
    readOnly: '只读预览',
    sourceView: '查看原文',
    backToEditor: '返回分析',
    filePreviewSaved: '分析已保存到文档库',
    fileOpenFailed: '无法打开文件',
    fileReasonUnavailable: '没有收到更详细的失败原因。',
    reopenFile: '文件版本已变化或读取许可已失效。请从工作区重新打开文件。',
    missingReader: '宿主未提供分段读取能力。请在插件首页导入文件。',
    fileReadFailed: '宿主读取文件失败',
    fileResourceMissing: '宿主没有返回该文件的内容。',
    fileReferenceInvalid: '宿主返回的文件引用无效。请从工作区重新打开。',
    fileEncodingInvalid: '宿主返回的文件数据编码无效。',
    fileContentInvalid: '宿主返回的资源没有文本或二进制文件内容。',
    fileSavedButOpenFailed: '文件已导入文档库，但编辑器未能打开它。',
    historyNoResult: '这张历史卡片没有可恢复的结果。',
    historyFile: '此历史卡片未保留源文件。可以从工作区重新打开原文件。',
    historyLibrary: '这是插件入口的历史卡片。可以重新打开插件查看文档库。',
    historyHostUnavailable: '当前宿主无法从历史卡片读取保存版本。可以在文档库按标题查找。',
    historyLoading: '正在读取保存的结果…',
    historyNotFound: '找不到已保存的数据。',
    historySnapshotNotFound: '找不到这张卡片当时保存的版本。',
    historyReadFailed: '暂时无法读取保存的结果。',
    historyShowingLatest: '正在查看当前保存版本。',
    conflict: '文件已被其他程序修改，请重新读取后再保存',
    saveNotWritten: '本次保存未写入源文件，当前编辑已保留，可以再次保存。',
    saveUnknown: '保存结果未确认，请核对文件后重新打开',
    importSpreadsheet: '导入表格',
    exportSpreadsheet: '导出 XLSX',
    rename: '重命名',
    confirm: '确定',
    saveCopy: '保存副本',
    copiedWithEdits: '副本已保存，当前新增修改仍未保存',
    documentTitle: '文档标题',
    welcome: '从你的数据开始',
    welcomeSpreadsheet: '导入 XLSX、CSV、TSV 或完整工作簿 JSON。',
    analysisTitle: '探索你的数据',
    welcomeAnalysis: '导入表格查看数据，再创建图表来比较类别或查看趋势。',
    analysisSample: '创建示例分析',
    analysisSampleOpenFailed: '示例已保存，可以从分析库重新打开。',
    analysisRecent: '已保存的分析',
    analysisSearch: '搜索分析',
    analysisSearchLoaded: '搜索已加载的分析',
    analysisEmpty: '还没有已保存的分析',
    analysisNoMatches: '没有找到匹配的分析',
    analysisChangeSearch: '试试其他标题关键词。',
    analysisExport: '导出',
    analysisExportFormat: '文件格式',
    welcomeModel: '新建脚本模型，或打开 Sculta-Pipe 脚本和网格文件。',
    welcomePlot: '从空白图开始，打开 Plotly JSON，或导入带表头的 CSV、TSV。首列用作横轴，其余各列分别绘制成曲线。',
    plotTitle: '科研与工程制图',
    plotSample: '误差棒与置信带示例',
    plotSampleOpenFailed: '示例已保存，可以从文档库重新打开。',
    importModel: '打开文件',
    agentHelp: '也可以让 Agent 用你的数据创建内容，再一起修改当前文档。',
    recentDocuments: '已保存的文档',
    searchDocuments: '搜索文档',
    noDocuments: '还没有已保存的文档',
    noMatches: '没有匹配的文档',
    loadMore: '加载更早的文档',
    searchLoaded: '搜索已加载的文档',
    supportedFormats: '支持格式',
    savedDraftUnchecked: '已保存，当前编辑状态未能核对；请检查后继续',
    copyDraftUnchecked: '副本已保存，当前内容仍保留；请检查后继续',
    downloadFailed: '导出失败',
  },
  en: {
    library: 'Documents',
    new: 'New',
    import: 'Import data',
    export: 'Export CSV',
    save: 'Save',
    saved: 'Saved',
    dirty: 'Unsaved',
    reload: 'Reload',
    saving: 'Saving',
    discard: 'Discard unsaved changes?',
    cancel: 'Cancel',
    discardAction: 'Discard',
    title: 'Untitled',
    context: 'Shared with conversation',
    error: 'Operation failed',
    readOnly: 'Read-only',
    sourceView: 'Show source',
    backToEditor: 'Back to analysis',
    filePreviewSaved: 'Analysis saved to the library',
    fileOpenFailed: 'Could not open the file',
    fileReasonUnavailable: 'No further details were provided.',
    reopenFile: 'The file changed or access expired. Reopen the file from the workspace.',
    missingReader: 'The host does not support chunked file reads. Import the file from the library.',
    fileReadFailed: 'The host could not read the file',
    fileResourceMissing: 'The host did not return the contents of this file.',
    fileReferenceInvalid: 'The host returned an invalid file reference. Reopen the file from the workspace.',
    fileEncodingInvalid: 'The host returned file data with invalid encoding.',
    fileContentInvalid: 'The host resource did not contain text or binary file data.',
    fileSavedButOpenFailed: 'The file was imported into the library, but the editor could not open it.',
    historyNoResult: 'This history card has no recoverable result.',
    historyFile: 'This history card did not retain the source file. You can reopen it from the workspace.',
    historyLibrary: 'This is a history card for the app launcher. Reopen the app to browse saved documents.',
    historyHostUnavailable: 'This host cannot read the saved version from history. You can search for the title in the library.',
    historyLoading: 'Reading the saved result…',
    historyNotFound: 'The saved data could not be found.',
    historySnapshotNotFound: 'The original saved version for this card could not be found.',
    historyReadFailed: 'Could not read the saved result.',
    historyShowingLatest: 'Viewing the current saved version.',
    conflict: 'The file changed outside this app. Reload before saving.',
    saveNotWritten: 'The source file was not changed. Your edits are still open and you can save again.',
    saveUnknown: 'Save result is unknown. Check the file and reopen it.',
    importSpreadsheet: 'Import spreadsheet',
    exportSpreadsheet: 'Export XLSX',
    rename: 'Rename',
    confirm: 'OK',
    saveCopy: 'Save copy',
    copiedWithEdits: 'Copy saved. New edits remain unsaved in this document.',
    documentTitle: 'Document title',
    welcome: 'Start with your data',
    welcomeSpreadsheet: 'Import XLSX, CSV, TSV or full workbook JSON.',
    analysisTitle: 'Explore your data',
    welcomeAnalysis: 'Import a table to inspect your data, then create a chart to compare categories or see trends.',
    analysisSample: 'Create sample analysis',
    analysisSampleOpenFailed: 'The sample was saved. You can reopen it from the library.',
    analysisRecent: 'Saved analyses',
    analysisSearch: 'Search analyses',
    analysisSearchLoaded: 'Search loaded analyses',
    analysisEmpty: 'No saved analyses yet',
    analysisNoMatches: 'No matching analyses',
    analysisChangeSearch: 'Try a different title or keyword.',
    analysisExport: 'Export',
    analysisExportFormat: 'File format',
    welcomeModel: 'Start a scripted model or open a Sculta-Pipe script or mesh file.',
    welcomePlot: 'Start a blank figure, open Plotly JSON, or import CSV or TSV with headers. The first column sets the x-axis. Each remaining column becomes a series.',
    plotTitle: 'Scientific and engineering plots',
    plotSample: 'Error bars and confidence bands',
    plotSampleOpenFailed: 'The sample was saved. You can reopen it from Documents.',
    importModel: 'Open file',
    agentHelp: 'You can also ask your agent to create content from your data and refine the current document with you.',
    recentDocuments: 'Saved documents',
    searchDocuments: 'Search documents',
    noDocuments: 'No saved documents yet',
    noMatches: 'No matching documents',
    loadMore: 'Load older documents',
    searchLoaded: 'Search loaded documents',
    supportedFormats: 'Supported formats',
    savedDraftUnchecked: 'Saved. The current draft could not be checked; review it before continuing.',
    copyDraftUnchecked: 'Copy saved. The current draft is retained; review it before continuing.',
    downloadFailed: 'Could not export the file.',
  },
};
const icons: Record<string, string> = {
  library: '<rect x="2" y="2" width="12" height="12" rx="2"/><path d="M2 6h12M6 6v8"/>',
  new: '<path d="M8 3v10M3 8h10"/>',
  import: '<path d="M8 2v8m-3-3 3 3 3-3M2 11v3h12v-3"/>',
  export: '<path d="M8 10V2M5 5l3-3 3 3M2 10v4h12v-4"/>',
  reload: '<path d="M13 6A5 5 0 1 0 13 10M13 2v4H9"/>',
  rename: '<path d="m3 10 7-7 3 3-7 7H3zM9 4l3 3"/>',
  save: '<path d="M3.5 2.5h7l3 3v7.5a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3.5a1 1 0 0 1 1-1Z M5.5 2.5V6h4.75 M5.5 13.5V9.25h5v4.25"/>',
  saveCopy: '<rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M3 10.5V4a1 1 0 0 1 1-1h6.5 M7.75 9.25h3 M9.25 7.75v3"/>',
  analysis: '<path d="M2.5 13.5h11 M4 10.5V8 M8 10.5V4 M12 10.5V6"/>',
  search: '<circle cx="7" cy="7" r="4.25"/><path d="m10 10 3.25 3.25"/>',
  open: '<path d="m6.5 4.5 3.5 3.5-3.5 3.5"/>',
  fileCode: '<path d="M4 1.75h5.5L13 5.25v8.5a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-12Z M9.5 1.75v3.5H13 M7 7.75l-1.5 1.5L7 10.75m3-3 1.5 1.5-1.5 1.5"/>',
  fileEmpty: '<path d="M4 1.75h5.5L13 5.25v8.5a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-12Z M9.5 1.75v3.5H13 M6.75 9.5h3.5"/>',
  warning: '<path d="M7.1 2.9 1.9 12a1 1 0 0 0 .87 1.5h10.46a1 1 0 0 0 .87-1.5L8.9 2.9a1 1 0 0 0-1.8 0ZM8 6.5v3m0 2h.01"/>',
  partial: '<path d="M2 3.5h12M2 6.5h9M2 9.5h7m-7 3h3m3 0h.01m3 0h.01m3 0h.01"/>',
  chartAdd: '<path d="M2.5 3.5v10h11M5.5 10V8m3 2V5.5m2.75 1.25V2.25m-2.25 2.25h4.5"/>',
  duplicate: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 2.5h-6.5A1.5 1.5 0 0 0 2.5 4v6.5"/>',
  close: '<path d="m4.25 4.25 7.5 7.5m0-7.5-7.5 7.5"/>',
  lock: '<rect x="3.5" y="7" width="9" height="7" rx="1.25"/><path d="M5.5 7V4.75a2.5 2.5 0 0 1 5 0V7M8 10v1.5"/>',
  link: '<path d="m7 5.5 2-2a2.5 2.5 0 1 1 3.5 3.5l-2 2m-1.5 1.5-2 2a2.5 2.5 0 1 1-3.5-3.5l2-2m.5 3 4-4"/>',
  filterClear: '<path d="M2 3h12l-4 4.75M2 3l4.5 5.25v4l2 1.25v-3m2-.5 3 3m0-3-3 3"/>',
  layout: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6h12M8 6v7.5"/>',
};
export const iconMarkup = (name: string) => `<svg viewBox="0 0 16 16" aria-hidden="true">${icons[name]}</svg>`;
const previewIcons = { empty: 'fileEmpty', warning: 'warning', partial: 'partial' } as const;
export function mountApp(
  label: string,
  factory: (
    container: HTMLElement,
    changed: (phase?: 'draft' | 'cancel') => void,
    app: App,
    initialDocument: AppDocument,
    requestContext: () => void,
    runAction: (operation: () => Promise<void>) => Promise<void>,
    signal: AbortSignal,
    prepareDocumentData: (data: unknown, signal?: AbortSignal) => Promise<unknown>,
    openImport: () => void,
  ) => Promise<Editor>,
  options: {
    kind: Kind;
    allowEmptyDocument?: boolean;
    browserProxy?: boolean;
    parseDocument?: DocumentParser;
    immutableSnapshot?: (data: unknown) => boolean;
    importFile(file: File, signal: AbortSignal): Promise<ImportedFile>;
    applySchema: z.ZodObject;
    querySchema?: z.ZodObject;
    inspectSchema?: z.ZodObject;
    exportFormats?: { value: string; zh: string; en: string }[];
    accept?: string;
    maxFileBytes?: number | ((name: string) => number);
    spreadsheet?: boolean;
    sample?: (locale: Language) => { title: string; data: Record<string, unknown> };
  },
) {
  let locale: Language = 'zh';
  let current: AppDocument | undefined,
    editor: Editor | undefined,
    dirty = false,
    busy = false,
    generation = 0;
  let filePreview: (PreviewOrigin & RenderedFilePreview) | undefined;
  let editorSource: { stage: HTMLElement; preview: TextFilePreview } | undefined;
  let editVersion = 0;
  let sourceBytes: Uint8Array | undefined;
  let sourceData: Record<string, unknown> | undefined;
  let saveUncertain = false;
  let disposed = false;
  let initialized = false;
  let idle = Promise.resolve();
  let finishIdle: (() => void) | undefined;
  let incoming = Promise.resolve();
  let contextTimer: ReturnType<typeof setTimeout> | undefined;
  let contextSequence = 0;
  let sharingContext = false, contextRequested = false;
  let libraryDocuments: { id: string; title: string; updatedAt: string }[] = [];
  let libraryQuery = '';
  let libraryHasMore = false;
  let libraryOffset = 0;
  let libraryLoaded = false;
  type HistoryCardReference = HistorySnapshotReference |
    (Pick<HistoryDocumentReference, 'id' | 'kind'> & Partial<HistoryDocumentReference>);
  let historyDisplay: {
    message: keyof typeof strings.zh;
    retry?: HistoryCardReference;
  } | undefined;
  const events = new AbortController();
  const profile = createLiveEditorProfile(liveEditorPrefixes[options.kind], {
    query: Boolean(options.querySchema), inspect: Boolean(options.inspectSchema), save: true,
  });
  const app = createApp({ name: label, version: __APP_VERSION__ }, {
    tools: {}, experimental: {
      [LIVE_EDITOR_CAPABILITY]: profile,
      ...(options.browserProxy ? { 'ui/browser-get': { version: 1 } } : {}),
    },
  }, { autoResize: false });
  const readOnlyView = () => isReadOnlyAppView(app);
  const contextPublisher = createAppContextPublisher(app);
  const snapshotPreparation = () => acceptsSnapshotPreparation(
    app.getHostCapabilities()?.experimental?.[LIVE_EDITOR_CAPABILITY],
  );
  const t = (key: keyof typeof strings.zh) => strings[locale][key];
  const analysisLibrary = options.kind === 'perspective';
  const modelLibrary = options.kind === 'sculta';
  const plotLibrary = options.kind === 'plotly';
  const snapshotHistory = historySnapshotKind.safeParse(options.kind).success;
  const importLabel = () => t(options.spreadsheet ? 'importSpreadsheet' : modelLibrary ? 'importModel' : 'import');
  const fileByteLimit = (name: string) => typeof options.maxFileBytes === 'function'
    ? options.maxFileBytes(name) : options.maxFileBytes ?? MAX_FILE_BYTES;
  const allowEmptyDocument = options.allowEmptyDocument !== false;
  document.documentElement.dataset.appKind = options.kind;
  document.body.innerHTML = `<header data-app-toolbar><div class="toolbar-row"><button data-action="library"></button><input data-app-title class="title" maxlength="120" aria-label="Title"/><span id="status" role="status"></span><span class="toolbar-actions"><button data-action="rename"></button>${allowEmptyDocument ? '<button data-action="new"></button>' : ''}<button data-action="import"></button><button data-action="export"></button><button data-action="reload"></button><button data-action="saveCopy" aria-describedby="status"></button></span><span class="toolbar-save"><button data-action="sourceView" hidden></button><button data-action="save" aria-describedby="status"></button></span></div></header><div data-app-content><p class="file-open-error" role="alert" tabindex="0" hidden><strong></strong><span></span></p><div class="history-result" hidden><p role="status"></p><button type="button" hidden></button></div><main id="editor" hidden></main><main id="library"></main></div><input type="file" id="file" accept=".csv,.tsv,.json"/>`;
  const container = document.querySelector<HTMLElement>('#editor')!;
  async function withInputLocked<T>(operation: () => Promise<T>) {
    const stages = Array.from(container.children, child => ({
      element: child as HTMLElement,
      inert: (child as HTMLElement).inert,
    }));
    for (const stage of stages) stage.element.inert = true;
    try {
      return await operation();
    } finally {
      for (const stage of stages) stage.element.inert = stage.inert;
    }
  }
  const library = document.querySelector<HTMLElement>('#library')!;
  const title = document.querySelector<HTMLInputElement>('.title')!;
  const status = document.querySelector<HTMLElement>('#status')!;
  const readOnlyIcon = document.createElement('span');
  readOnlyIcon.dataset.readOnlyIndicator = '';
  readOnlyIcon.setAttribute('role', 'img');
  readOnlyIcon.innerHTML = iconMarkup('lock');
  const fileError = document.querySelector<HTMLElement>('.file-open-error')!;
  const fileErrorHeading = fileError.querySelector('strong')!;
  const fileErrorDetail = fileError.querySelector('span')!;
  const historyPanel = document.querySelector<HTMLElement>('.history-result')!;
  const historyMessage = historyPanel.querySelector('p')!;
  const historyAction = historyPanel.querySelector('button')!;
  const file = document.querySelector<HTMLInputElement>('#file')!;
  const toolbarActions = document.querySelector('.toolbar-actions')!;
  const toolbarSave = document.querySelector('.toolbar-save')!;
  const sourceToggle = toolbarSave.querySelector<HTMLButtonElement>('[data-action="sourceView"]')!;
  const saveCopy = toolbarActions.querySelector<HTMLButtonElement>('[data-action="saveCopy"]')!;
  const exportFormat = options.exportFormats ? document.createElement('select') : undefined;
  const exportTrigger = (analysisLibrary || plotLibrary) && exportFormat ? document.createElement('button') : undefined;
  const exportPopover = exportTrigger ? document.createElement('div') : undefined;
  const exportLabel = exportPopover ? document.createElement('span') : undefined;
  if (exportFormat) {
    exportFormat.dataset.exportFormat = '';
    const exportButton = toolbarActions.querySelector<HTMLButtonElement>('[data-action="export"]')!;
    if (exportTrigger && exportPopover && exportLabel) {
      exportTrigger.type = 'button';
      exportTrigger.dataset.exportMenu = '';
      exportPopover.id = 'analysis-export-options';
      exportPopover.dataset.exportPopover = '';
      exportPopover.popover = 'auto';
      exportPopover.setAttribute('role', 'group');
      exportTrigger.setAttribute('popovertarget', exportPopover.id);
      const field = document.createElement('label');
      exportPopover.addEventListener('toggle', () => {
        if (exportPopover.matches(':popover-open')) exportFormat.focus({ preventScroll: true });
      });
      field.append(exportLabel, exportFormat);
      exportButton.before(exportTrigger, exportPopover);
      exportPopover.append(field, exportButton);
    } else exportButton.before(exportFormat);
  }
  toolbarActions.addEventListener('focusin', event => {
    (event.target as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  file.accept = options.accept ?? file.accept;
  function renderHistoryDisplay() {
    const display = readOnlyView() ? historyDisplay : undefined;
    historyPanel.hidden = !display;
    if (!display) return;
    historyMessage.textContent = t(display.message);
    historyAction.hidden = !display.retry;
    historyAction.disabled = busy;
    historyAction.textContent = t('reload');
  }
  function actionStates() {
    const readOnly = readOnlyView();
    const exportUnavailable = Boolean(filePreview) || editor?.hasSource?.() === false;
    title.disabled = busy;
    title.readOnly = readOnly || !current || Boolean(current.sourceFile || filePreview);
    for (const button of document.querySelectorAll<HTMLButtonElement>('body > header button[data-action]')) {
      const action = button.dataset.action!;
      button.disabled = busy || (readOnly && action !== 'export') ||
        (!current && ['rename', 'save', 'saveCopy', 'export'].includes(action)) ||
        (exportUnavailable && action === 'export') ||
        (Boolean(filePreview) && ['rename', 'save', 'saveCopy', 'export'].includes(action)) ||
        (action === 'sourceView' && !editorSource) ||
        (action === 'reload' && !current && !filePreview?.source);
    }
    if (exportFormat) exportFormat.disabled = busy || !current || exportUnavailable;
    if (exportTrigger) {
      exportTrigger.hidden = !current || exportUnavailable;
      exportTrigger.disabled = busy || exportTrigger.hidden;
      if (exportTrigger.hidden && exportPopover?.matches(':popover-open')) exportPopover.hidePopover();
    }
    library.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = busy || readOnly; });
    renderHistoryDisplay();
  }
  function appendHeaderCaption(button: HTMLButtonElement, caption: string) {
    const label = document.createElement('span');
    label.className = 'analysis-header-caption';
    label.textContent = caption;
    button.append(label);
  }
  function labels() {
    readOnlyIcon.title = t('readOnly');
    readOnlyIcon.setAttribute('aria-label', t('readOnly'));
    title.setAttribute('aria-label', t('documentTitle'));
    const sourceFile = current?.sourceFile;
    const sourceReadOnly = Boolean(sourceFile && !sourceFile.writable);
    const exportUnavailable = Boolean(filePreview) || editor?.hasSource?.() === false;
    const saveCopyParent = sourceReadOnly ? toolbarSave : toolbarActions;
    if (saveCopy.parentElement !== saveCopyParent) saveCopyParent.append(saveCopy);
    if (exportFormat) {
      exportFormat.hidden = exportUnavailable;
      const previous = exportFormat.value;
      exportFormat.setAttribute('aria-label', exportTrigger ? t('analysisExportFormat') : locale === 'zh' ? '导出格式' : 'Export format');
      exportFormat.replaceChildren(...options.exportFormats!.map(format => new Option(format[locale], format.value)));
      if (previous) exportFormat.value = previous;
    }
    if (exportTrigger && exportPopover && exportLabel) {
      const caption = t('analysisExport');
      exportTrigger.title = caption;
      exportTrigger.setAttribute('aria-label', caption);
      exportTrigger.innerHTML = iconMarkup('export');
      appendHeaderCaption(exportTrigger, caption);
      exportPopover.setAttribute('aria-label', caption);
      exportLabel.textContent = t('analysisExportFormat');
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-action]')) {
      const action = button.dataset.action as keyof typeof strings.zh;
      if (action === 'sourceView') continue;
      const caption = action === 'export' && exportFormat
        ? `${locale === 'zh' ? '导出' : 'Export'} ${exportFormat.value === 'analysis' ? (locale === 'zh' ? '完整分析文档' : 'analysis document') : exportFormat.value.toUpperCase()}`
        :
        action === 'import'
          ? importLabel()
          : action === 'export' && options.spreadsheet
            ? t('exportSpreadsheet')
            : t(action);
      button.title = caption;
      button.hidden =
        (action === 'new' && !library.hidden) ||
        (action === 'save' && (sourceReadOnly || Boolean(filePreview))) ||
        (action === 'export' && exportUnavailable) ||
        (action === 'saveCopy' && (!sourceFile || Boolean(filePreview))) ||
        (action === 'rename' && (readOnlyView() || !current || Boolean(sourceFile || filePreview)));
      button.setAttribute('aria-label', caption);
      if (icons[action]) button.innerHTML = iconMarkup(action);
      else button.textContent = caption;
      if (action === 'export' && exportTrigger) appendHeaderCaption(button, caption);
    }
    const showingSource = Boolean(filePreview && editorSource);
    sourceToggle.hidden = !editorSource || readOnlyView();
    sourceToggle.title = t(showingSource ? 'backToEditor' : 'sourceView');
    sourceToggle.setAttribute('aria-label', sourceToggle.title);
    sourceToggle.toggleAttribute('data-active', showingSource);
    sourceToggle.innerHTML = iconMarkup(showingSource ? 'analysis' : 'fileCode');
    if (analysisLibrary) appendHeaderCaption(sourceToggle, sourceToggle.title);
    actionStates();
  }
  exportFormat?.addEventListener('change', labels);
  labels();
  document.addEventListener(
    'keydown',
    event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        const save = document.querySelector<HTMLButtonElement>('button[data-action="save"]');
        if (save && !save.hidden && !save.disabled) save.click();
      }
    },
    { signal: events.signal },
  );
  function notice(text: string, error = false) {
    toolbarSave.toggleAttribute('data-unsaved', dirty);
    const readOnly = readOnlyView() || Boolean(filePreview || (current?.sourceFile && !current.sourceFile.writable));
    const showReadOnlyIcon = readOnly && Boolean(text) && !error;
    const message = showReadOnlyIcon && text === t('readOnly') ? '' : text;
    if (showReadOnlyIcon) {
      status.replaceChildren(readOnlyIcon);
      if (message) status.append(` ${message}`);
    } else status.textContent = message;
    status.title = message;
    status.classList.toggle('error', error);
    status.classList.toggle('important', error || readOnly);
  }
  const errorDetail = (error: unknown) => error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  async function withFileOpenError(name: string | undefined, operation: () => Promise<void>) {
    try {
      await operation();
    } catch (error) {
      if (disposed) return;
      notice('');
      fileErrorHeading.textContent = t('fileOpenFailed');
      fileErrorDetail.textContent = [name, errorDetail(error) || t('fileReasonUnavailable')].filter(Boolean).join('\n');
      fileError.hidden = false;
    }
  }
  function fileSizeError(limit = MAX_FILE_BYTES) {
    const size = limit < 1024 * 1024 ? `${limit / 1024} KiB` : `${limit / (1024 * 1024)} MiB`;
    return new Error(locale === 'zh' ? `文件超过此入口的 ${size} 上限。` : `This file exceeds the ${size} limit for this entry point.`);
  }
  function changed() {
    if (disposed || readOnlyView() || !current || !editor) return;
    editVersion++;
    dirty = true;
    notice(t('dirty'));
    requestContext();
  }
  function requestContext() {
    clearTimeout(contextTimer);
    contextTimer = setTimeout(() => void shareContext(), 350);
  }
  title.addEventListener('input', changed);
  function rename() {
    if (!current || title.readOnly || title.disabled) return;
    const original = current;
    const originalTitle = title.value;
    const dialog = document.createElement('dialog');
    const input = document.createElement('input');
    input.value = title.value;
    input.maxLength = 120;
    input.setAttribute('aria-label', t('rename'));
    const actions = document.createElement('footer');
    for (const accepted of [false, true]) {
      const button = document.createElement('button');
      button.textContent = t(accepted ? 'confirm' : 'cancel');
      button.onclick = () => {
        if (
          accepted &&
          current === original &&
          title.value === originalTitle &&
          !title.readOnly &&
          !title.disabled
        ) {
          title.value = input.value;
          changed();
        }
        dialog.close();
        dialog.remove();
      };
      actions.append(button);
    }
    dialog.oncancel = () => dialog.remove();
    dialog.append(input, actions);
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
    input.select();
  }
  const canLeave = async () => {
    if (!filePreview) await editor?.commitEdit?.();
    if (!dirty) return true;
    const dialog = document.createElement('dialog');
    const message = document.createElement('p');
    message.textContent = t('discard');
    const actions = document.createElement('footer');
    const cancel = document.createElement('button');
    cancel.textContent = t('cancel');
    const discard = document.createElement('button');
    discard.textContent = t('discardAction');
    actions.append(cancel, discard);
    dialog.append(message, actions);
    document.body.append(dialog);
    return new Promise<boolean>(resolve => {
      const finish = (accepted: boolean) => {
        dialog.close();
        dialog.remove();
        resolve(accepted);
      };
      cancel.onclick = () => finish(false);
      discard.onclick = () => finish(true);
      dialog.oncancel = event => {
        event.preventDefault();
        finish(false);
      };
      dialog.showModal();
      cancel.focus();
    });
  };
  async function requestTool(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (disposed) throw new Error('App is closed.');
    const response = await app.callServerTool({ name, arguments: args }, { signal });
    signal?.throwIfAborted();
    if (disposed) throw new Error('App is closed.');
    if (response.isError)
      throw new ToolResultError(
        response.content
          ?.filter(item => item.type === 'text')
          .map(item => item.text)
          .join('\n') || t('error'),
      );
    return response.structuredContent as Record<string, unknown> | undefined;
  }
  async function readDocumentChunks(
    dataBytes: number,
    read: (offset: number) => Promise<z.infer<typeof historyDocumentChunkSchema>>,
  ): Promise<AppDocument['data']> {
    const bytes = new Uint8Array(historyDocumentSizeSchema.parse(dataBytes));
    for (let offset = 0; offset < bytes.length; offset += DOCUMENT_CHUNK_BYTES) {
      const part = await read(offset);
      if (part.offset !== offset) throw new Error(t('error'));
      const decoded = bytesFromBinaryString(atob(part.blob));
      if (decoded.length !== Math.min(bytes.length - offset, DOCUMENT_CHUNK_BYTES))
        throw new Error(t('error'));
      bytes.set(decoded, offset);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }
  async function readSavedVersion<Version extends Pick<AppDocument, 'id' | 'revision' | 'updatedAt'>, Document>(
    describe: () => Promise<Version | undefined>,
    read: (version: Version) => Promise<Document>,
  ): Promise<Document | undefined> {
    const first = await describe();
    if (!first) return;
    try {
      return await read(first);
    } catch (error) {
      // A concurrent save can replace the selected revision between chunks.
      // Confirm the change and start the new version at byte zero.
      const current = await describe();
      if (!current) return;
      if (current.id !== first.id ||
        (current.revision === first.revision && current.updatedAt === first.updatedAt)) throw error;
      return read(current);
    }
  }
  async function prepareDocumentData(data: unknown, signal?: AbortSignal) {
    const json = JSON.stringify(data);
    // A UTF-16 code unit needs at most three UTF-8 bytes.
    if (json.length <= DOCUMENT_CHUNK_BYTES / 3) return data;
    const bytes = new TextEncoder().encode(json);
    if (bytes.length > MAX_DOCUMENT_BYTES) throw fileSizeError();
    if (bytes.length <= DOCUMENT_CHUNK_BYTES) return data;
    const own = generation;
    let uploadId: string | undefined;
    for (let offset = 0; offset < bytes.length; offset += DOCUMENT_CHUNK_BYTES) {
      const end = Math.min(bytes.length, offset + DOCUMENT_CHUNK_BYTES);
      const result = await requestTool('stage_document_chunk', {
        uploadId, offset, size: bytes.length, blob: base64FromBytes(bytes.subarray(offset, end)),
      }, signal);
      if (readOnlyView() || generation !== own) throw new Error(t('readOnly'));
      if (typeof result?.uploadId !== 'string' || result.offset !== end ||
          (uploadId && result.uploadId !== uploadId)) throw new Error(t('error'));
      uploadId = result.uploadId;
    }
    return uploadId;
  }
  async function call(name: string, args: Record<string, unknown> = {}) {
    if (name === 'import_document' || name === 'save_document') {
      args = { ...args, data: await prepareDocumentData(args.data) };
    }
    const request = async () => await requestTool(name, args) as unknown as DocumentToolResult;
    if (name !== 'read_document') return request();
    const value = await readSavedVersion(request, async document => {
      const { dataBytes, ...reference } = document;
      if (dataBytes === undefined) return document;
      const data = await readDocumentChunks(dataBytes, async offset => {
        const part = historyDocumentChunkSchema.safeParse(
          await requestTool('read_document_chunk', { id: document.id, revision: document.revision, offset }),
        );
        if (!part.success) throw new Error(t('error'));
        return part.data;
      });
      return { ...reference, data };
    });
    if (!value) throw new Error(t('error'));
    return value;
  }
  function showHistory(display: typeof historyDisplay) {
    historyDisplay = display;
    renderHistoryDisplay();
  }
  async function restoreHistory(reference: HistoryCardReference) {
    if (!readOnlyView() || disposed) return;
    const snapshot = 'historySnapshot' in reference;
    const mode = snapshot ? 'original' : 'latest';
    if (!current && typeof reference.title === 'string') title.value = reference.title;
    const capability = app.getHostCapabilities()?.experimental?.[HISTORY_DOCUMENT_METHOD];
    if (!capability || !('version' in capability) || capability.version !== 1) {
      showHistory({ message: 'historyHostUnavailable' });
      return;
    }
    showHistory({ message: 'historyLoading' });
    const { signal } = events;
    const assertReadOnly = () => {
      signal.throwIfAborted();
      if (!readOnlyView()) throw new Error('History view changed.');
    };
    const describe = async () => {
      assertReadOnly();
      const description = await app.request(
        { method: HISTORY_DOCUMENT_METHOD, params: { mode } },
        historyDocumentDescriptionSchema,
        { signal },
      );
      assertReadOnly();
      if (description.status === 'unavailable') return;
      if (description.status !== 'available') throw new Error('Invalid saved document description.');
      const { document } = description;
      if (document.id !== reference.id || document.kind !== reference.kind ||
          (snapshot && (document.revision !== reference.revision || document.updatedAt !== reference.updatedAt ||
            document.title !== reference.title)))
        throw new Error('The saved document does not match this history card.');
      return document;
    };
    try {
      const document = await readSavedVersion(describe, async ({ dataBytes, ...metadata }) => {
        const data = await readDocumentChunks(dataBytes, async offset => {
          assertReadOnly();
          return app.request(
            { method: HISTORY_DOCUMENT_METHOD, params: { mode, revision: metadata.revision, offset } },
            historyDocumentChunkSchema,
            { signal },
          );
        });
        return { ...metadata, data };
      });
      assertReadOnly();
      if (!document) {
        showHistory({ message: snapshot ? 'historySnapshotNotFound' : 'historyNotFound' });
        return;
      }
      await load(document);
      const original = document.revision === reference.revision && document.updatedAt === reference.updatedAt;
      if (!disposed && readOnlyView()) {
        const showingLatest = !snapshot && (snapshotHistory || !original);
        showHistory(showingLatest ? { message: 'historyShowingLatest' } : undefined);
      }
    } catch {
      if (!disposed && readOnlyView())
        showHistory({ message: 'historyReadFailed', retry: reference });
    }
  }
  historyAction.addEventListener('click', () => {
    const reference = historyDisplay?.retry;
    if (reference && readOnlyView()) void run(() => restoreHistory(reference));
  }, { signal: events.signal });
  function inLibrary() {
    return libraryLoaded && !current && !editor && container.hidden && !library.hidden;
  }
  function synchronizeContext(
    value: Record<string, unknown> | null,
    unchanged: () => boolean,
    options: { automatic?: boolean; signal?: AbortSignal } = {},
  ) {
    const own = generation;
    if (!options.automatic) contextRequested = false;
    contextSequence++;
    return contextPublisher.publish(
      value === null ? null : contextText(value),
      () => !disposed && own === generation && unchanged() && (!options.automatic || !snapshotPreparation()),
      options.signal,
    );
  }
  async function shareContext() {
    if (disposed || readOnlyView() || snapshotPreparation() || !contextPublisher.supportsText()) return;
    contextRequested = true;
    if (sharingContext) return;
    sharingContext = true;
    try {
      // Coalesce background changes while a host acknowledgement is pending.
      // Explicit prepare_context uses the same channel, so a late old summary
      // cannot overwrite a prepared document or the library's cleared target.
      while (contextRequested && !disposed) {
        contextRequested = false;
        const original = current, originalEditor = editor, own = generation, version = editVersion;
        const libraryActive = inLibrary();
        const originalPreview = filePreview;
        if (!libraryActive && !originalPreview && (!original || !originalEditor)) continue;
        const sequence = contextSequence;
        const unchanged = () => !disposed && !readOnlyView() && current === original && editor === originalEditor &&
          own === generation && version === editVersion && filePreview === originalPreview &&
          (!libraryActive || inLibrary());
        const description = !originalPreview && original && originalEditor ? await originalEditor.describe().catch(() => ({})) : {};
        if (!unchanged() || sequence !== contextSequence) continue;
        const value = !originalPreview && original && originalEditor ? {
          app: label,
          ...(original.sourceFile
            ? { file: { name: original.sourceFile.name }, readOnly: original.sourceFile.writable !== true }
            : { documentId: original.id, revision: original.revision }),
          title: title.value,
          dirty,
          ...description,
        } : null;
        // Optional sharing failures must not change a successful file status.
        await synchronizeContext(value, unchanged, { automatic: true }).catch(() => undefined);
      }
    } finally { sharingContext = false; }
  }
  async function load(value: AppDocument, original?: TextFilePreview) {
    if (disposed) throw new Error('App is closed.');
    // View tools return small references. Resolve one current saved snapshot;
    // never replay the creation/open call to obtain the document data.
    if (value.data === undefined) {
      if (readOnlyView()) throw new Error(t('historyNoResult'));
      value = await call('read_document', { id: value.id });
    }
    if (value.kind !== options.kind) throw new Error('Wrong document kind.');
    value.data = validateData(options.kind, value.data, options.parseDocument);
    const own = ++generation;
    const previous = editor;
    const previousHidden = container.hidden;
    for (const child of container.children) (child as HTMLElement).inert = true;
    const stage = document.createElement('div');
    stage.className = 'editor-stage';
    stage.style.visibility = 'hidden';
    container.append(stage);
    container.hidden = false;
    let next: Editor | undefined;
    let draft: { version: number; dirty: boolean } | undefined;
    let baseline: Record<string, unknown> | undefined;
    try {
      next = await factory(
        stage,
        phase => {
          if (!next || editor !== next || disposed || readOnlyView()) return;
          // Cancel only this panel's tentative inputs. A concurrent rename or
          // successful edit owns its own version and must remain dirty.
          if (phase === 'cancel') {
            if (draft?.version === editVersion) {
              dirty = draft.dirty;
              editVersion++;
              notice(t(dirty ? 'dirty' : current?.sourceFile ? 'readOnly' : 'saved'));
              requestContext();
            }
            draft = undefined;
            return;
          }
          const previousDirty = draft?.version === editVersion ? draft.dirty : dirty;
          changed();
          draft = phase === 'draft' ? { version: editVersion, dirty: previousDirty } : undefined;
        },
        app,
        value,
        () => {
          if (editor === next) requestContext();
        },
        run,
        events.signal,
        prepareDocumentData,
        () => dispatchAction('import'),
      );
      await next.load(value, events.signal);
      // Capture the source baseline before exposing the new canvas. Toggling
      // inert on a newly displayed Univer canvas disrupts its input activation.
      if (value.sourceFile?.writable && options.spreadsheet) baseline = await next.snapshot();
      if (own !== generation || disposed) throw new Error('Editor load was cancelled.');
    } catch (error) {
      await next?.dispose().catch(() => undefined);
      stage.remove();
      for (const child of container.children) (child as HTMLElement).inert = false;
      container.hidden = previousHidden;
      throw error;
    }
    editor = next;
    await previous?.dispose().catch(() => undefined);
    if (disposed || own !== generation) {
      await next.dispose();
      return;
    }
    // Keep the already mounted stage in place. Re-inserting it would fire
    // disconnectedCallback and destroy custom-element chart renderers.
    clearFilePreview();
    for (const child of Array.from(container.children)) {
      if (child !== stage) child.remove();
    }
    stage.style.visibility = '';
    library.hidden = true;
    editorSource = original && !readOnlyView() ? { stage, preview: original } : undefined;
    current = value;
    live.clear();
    sourceBytes = undefined;
    sourceData = baseline;
    saveUncertain = false;
    dirty = false;
    title.value = value.title;
    fileError.hidden = true;
    labels();
    notice(readOnlyView() || (value.sourceFile && !value.sourceFile.writable) ? t('readOnly') : t('saved'));
    void shareContext();
  }
  function renderFilePreview(preview: TextFilePreview): RenderedFilePreview {
    const stage = document.createElement('section');
    stage.className = 'editor-stage file-preview';
    stage.dataset.filePreview = '';
    stage.dataset.previewAppearance = preview.appearance;
    const header = document.createElement('header');
    header.className = 'file-preview-header';
    const fileIcon = document.createElement('span');
    fileIcon.className = 'file-preview-icon';
    fileIcon.innerHTML = iconMarkup('fileCode');
    const heading = document.createElement('h1');
    const hint = document.createElement('div');
    hint.className = 'file-preview-notice';
    if (preview.appearance === 'source') hint.hidden = true;
    else hint.innerHTML = iconMarkup(previewIcons[preview.appearance]);
    const description = document.createElement('p');
    description.id = 'file-preview-description';
    hint.append(description);
    header.append(fileIcon, heading, hint);
    const content = document.createElement('pre');
    content.tabIndex = 0;
    content.hidden = preview.text.length === 0;
    content.setAttribute('aria-describedby', description.id);
    content.textContent = preview.text;
    stage.append(header, content);
    const rendered = {
      stage,
      localize(language: Language) {
        const copy = preview.labels[language];
        heading.textContent = copy.title;
        description.textContent = copy.description;
        content.setAttribute('aria-label', copy.title);
      },
    };
    rendered.localize(locale);
    return rendered;
  }
  function clearFilePreview() {
    const previous = filePreview;
    filePreview = undefined;
    previous?.dispose?.();
    previous?.stage.remove();
  }
  function closeSourceView() {
    if (!filePreview || !editorSource) return;
    clearFilePreview();
    editorSource.stage.hidden = false;
    contextSequence++;
  }
  async function toggleSourceView() {
    const source = editorSource;
    if (!source || !current || !editor || readOnlyView()) return;
    if (filePreview) closeSourceView();
    else {
      await editor.commitEdit?.();
      if (disposed || editorSource !== source || readOnlyView()) return;
      filePreview = renderFilePreview(source.preview);
      // Keep the editor mounted so switching views preserves the current workspace.
      source.stage.hidden = true;
      container.append(filePreview.stage);
      contextSequence++;
    }
    clearTimeout(contextTimer);
    labels();
    notice(filePreview ? t('readOnly') : t(dirty ? 'dirty' : current.sourceFile && !current.sourceFile.writable ? 'readOnly' : 'saved'));
    void shareContext();
  }
  async function showFilePreview(name: string, preview: FilePreview, origin: PreviewOrigin = {}) {
    const before = generation;
    let rendered: RenderedFilePreview;
    if ('render' in preview) {
      const stage = document.createElement('section');
      stage.className = 'editor-stage';
      stage.dataset.filePreview = '';
      rendered = { stage, ...await preview.render(stage, events.signal) };
    } else rendered = renderFilePreview(preview);
    if (disposed || before !== generation || readOnlyView()) {
      rendered.dispose?.();
      return;
    }
    const previous = editor;
    const own = ++generation;
    editor = undefined;
    current = undefined;
    clearFilePreview();
    editorSource = undefined;
    live.clear();
    clearTimeout(contextTimer);
    await previous?.dispose().catch(() => undefined);
    if (disposed || own !== generation || readOnlyView()) {
      rendered.dispose?.();
      return;
    }
    rendered.localize(locale);
    filePreview = { ...origin, ...rendered };
    container.replaceChildren(filePreview.stage);
    container.hidden = false;
    library.hidden = true;
    dirty = false;
    sourceBytes = undefined;
    sourceData = undefined;
    saveUncertain = false;
    title.value = name;
    fileError.hidden = true;
    labels();
    notice(t(origin.saved ? 'filePreviewSaved' : 'readOnly'));
    void shareContext();
  }
  function loadSourceFile(target: SourceFile) {
    return withFileOpenError(target.name, () => openSourceFile(target));
  }
  function previewWithError(preview: TextFilePreview, error: unknown): TextFilePreview {
    const reason = errorDetail(error);
    if (!reason) return preview;
    return { ...preview, labels: {
      zh: { ...preview.labels.zh, description: `${preview.labels.zh.description} ${reason}` },
      en: { ...preview.labels.en, description: `${preview.labels.en.description} ${reason}` },
    } };
  }
  async function readPreviewResource(target: SourceFile) {
    const maxFileBytes = fileByteLimit(target.name);
    const resource = await app.readServerResource({
      uri: target.resourceUri,
      _meta: { 'openai/resource': { representation: 'blob' } },
    }, { signal: events.signal }).catch(error => {
      throw new Error([t('fileReadFailed'), errorDetail(error)].filter(Boolean).join(' · '));
    });
    const content = resource.contents.find(item => item.uri === target.resourceUri);
    if (!content) throw new Error(t('fileResourceMissing'));
    let bytes: Uint8Array<ArrayBuffer>;
    if ('blob' in content && typeof content.blob === 'string' &&
        content.blob.length <= Math.ceil(maxFileBytes / 3) * 4) {
      let binary: string;
      try { binary = atob(content.blob); }
      catch { throw new Error(t('fileEncodingInvalid')); }
      if (btoa(binary) !== content.blob) throw new Error(t('fileEncodingInvalid'));
      bytes = bytesFromBinaryString(binary);
    } else if ('text' in content && typeof content.text === 'string') {
      bytes = new TextEncoder().encode(content.text);
    } else if ('blob' in content && typeof content.blob === 'string') {
      throw fileSizeError(maxFileBytes);
    } else throw new Error(t('fileContentInvalid'));
    if (bytes.byteLength > maxFileBytes) throw fileSizeError(maxFileBytes);
    const meta = content._meta?.['openai/resource'] as { writable?: boolean; etag?: string } | undefined;
    return { bytes, meta };
  }
  async function openSourceFile(target: SourceFile) {
    const own = generation;
    const extensions = (options.accept ?? '').split(',');
    if (!extensions.some(extension => target.name.toLowerCase().endsWith(extension)))
      throw new Error(`${t('supportedFormats')} ${extensions.join(' / ')}`);
    const dedicated = target.resourceUri.startsWith(FILE_RESOURCE_PREFIX);
    const maxFileBytes = fileByteLimit(target.name);
    const sourceFile: SourceFile = { name: target.name, resourceUri: target.resourceUri, writable: false };
    let bytes: Uint8Array<ArrayBuffer>;
    if (dedicated) {
      const file = openedFile(app);
      if (!file) throw new Error(t('missingReader'));
      if (file.name !== target.name || !FILE_TOKEN_PATTERN.test(target.resourceUri.slice(FILE_RESOURCE_PREFIX.length)))
        throw new Error(t('fileReferenceInvalid'));
      if (file.byteLength > maxFileBytes) throw fileSizeError(maxFileBytes);
      bytes = await readOpenedFile(app, file, events.signal, {
        reopen: t('reopenFile'), invalid: t('fileContentInvalid'), tooLarge: () => fileSizeError(maxFileBytes),
      });
      if (options.spreadsheet) {
        // The binary grant permits reading only. Check write access on the view's own URI.
        const permission = await app.readServerResource({ uri: target.resourceUri }, { signal: events.signal })
          .catch(() => undefined);
        const item = permission?.contents.find(entry => entry.uri === target.resourceUri);
        const meta = item?._meta?.['openai/resource'] as { writable?: boolean } | undefined;
        if (meta?.writable === true || target.etag) {
          const digest = await crypto.subtle.digest('SHA-256', bytes);
          sourceFile.etag = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
          if (target.etag && sourceFile.etag !== target.etag) throw new Error(t('reopenFile'));
          sourceFile.writable = meta?.writable === true;
        }
      }
    } else {
      if (!target.resourceUri.startsWith('openclaw-file://')) throw new Error(t('fileReferenceInvalid'));
      const preview = await readPreviewResource(target);
      bytes = preview.bytes;
      if (options.spreadsheet && preview.meta?.writable === true && typeof preview.meta.etag === 'string') {
        sourceFile.writable = true;
        sourceFile.etag = preview.meta.etag;
      }
    }
    if (disposed || generation !== own) throw new Error('File load was cancelled.');
    const imported = await options.importFile(new File([bytes], target.name), events.signal);
    if (disposed || generation !== own) throw new Error('File load was cancelled.');
    if ('preview' in imported) {
      await showFilePreview(target.name, imported.preview, { source: sourceFile });
      return;
    }
    const { data, fallback } = imported;
    try {
      await load({
        id: `file:${crypto.randomUUID()}`,
        kind: options.kind,
        title: target.name,
        revision: 0,
        updatedAt: '',
        data,
        sourceFile,
      }, imported.original);
    } catch (error) {
      if (!fallback || disposed) throw error;
      await showFilePreview(target.name, previewWithError(fallback, error), { source: sourceFile });
      return;
    }
    if (disposed) return;
    if (sourceFile.writable) sourceBytes = bytes;
    saveUncertain = false;
  }
  function renderLibrary() {
    const focused = document.activeElement as HTMLElement | null;
    const restoreSearch = focused?.matches('[data-document-search]');
    const selection = restoreSearch ? [(focused as HTMLInputElement).selectionStart, (focused as HTMLInputElement).selectionEnd] : undefined;
    const focusedAction = focused?.dataset.libraryAction;
    const welcome = document.createElement('section');
    welcome.className = 'library-welcome';
    const heading = document.createElement('h1');
    heading.textContent = plotLibrary ? t('plotTitle') : analysisLibrary ? t('analysisTitle') : `${label} · ${t('welcome')}`;
    const description = document.createElement('p');
    description.textContent = t(options.spreadsheet ? 'welcomeSpreadsheet' : modelLibrary ? 'welcomeModel' :
      plotLibrary ? 'welcomePlot' : 'welcomeAnalysis');
    const actions = document.createElement('div');
    actions.className = 'library-actions';
    const importButton = document.createElement('button');
    importButton.dataset.libraryAction = 'import';
    importButton.innerHTML = iconMarkup('import');
    importButton.append(importLabel());
    importButton.addEventListener('click', () => dispatchAction('import'));
    actions.append(importButton);
    const sample = options.sample;
    if (sample) {
      const sampleButton = document.createElement('button');
      sampleButton.type = 'button';
      sampleButton.dataset.libraryAction = 'sample';
      sampleButton.innerHTML = iconMarkup('analysis');
      sampleButton.append(t(plotLibrary ? 'plotSample' : 'analysisSample'));
      sampleButton.addEventListener('click', () => void run(async () => {
        if (readOnlyView() || !inLibrary()) return;
        const saved = await call('import_document', sample(locale));
        if (disposed || readOnlyView()) return;
        try {
          await load(saved);
        } catch (error) {
          if (!disposed) throw new Error([t(plotLibrary ? 'plotSampleOpenFailed' : 'analysisSampleOpenFailed'), errorDetail(error)].filter(Boolean).join(' '));
        }
      }));
      actions.append(sampleButton);
    }
    if ((modelLibrary || plotLibrary) && allowEmptyDocument) {
      const newButton = document.createElement('button');
      newButton.dataset.libraryAction = 'new';
      newButton.innerHTML = iconMarkup('new');
      newButton.append(t('new'));
      newButton.addEventListener('click', () => void run(async () => {
        await load(await call('new_document', { title: t('title') }));
      }));
      actions.prepend(newButton);
    }
    const formats = document.createElement('small');
    formats.textContent = `${t('supportedFormats')}: ${(options.accept ?? '.csv,.tsv,.json').split(',').map(value => value.replace(/^\./, '').toUpperCase()).join(' · ')}`;
    welcome.append(heading, description);
    if (!analysisLibrary) {
      const help = document.createElement('p');
      help.textContent = t('agentHelp');
      welcome.append(help);
    }
    welcome.append(actions, formats);
    const section = document.createElement('section');
    section.className = 'library-documents';
    const caption = document.createElement('h2');
    caption.textContent = t(analysisLibrary ? 'analysisRecent' : 'recentDocuments');
    const search = document.createElement('input');
    search.type = 'search';
    search.dataset.documentSearch = '';
    const searchCaption = analysisLibrary
      ? t(libraryHasMore ? 'analysisSearchLoaded' : 'analysisSearch')
      : t(libraryHasMore ? 'searchLoaded' : 'searchDocuments');
    search.setAttribute('aria-label', searchCaption);
    search.placeholder = searchCaption;
    search.value = libraryQuery;
    const grid = document.createElement('div');
    const populate = () => {
      grid.className = 'documents';
      grid.replaceChildren();
      const matches = libraryDocuments.filter(item => item.title.toLocaleLowerCase().includes(libraryQuery.toLocaleLowerCase()));
      for (const item of matches) {
        const button = document.createElement('button');
        button.className = 'document';
        button.dataset.documentId = item.id;
        const name = document.createElement('strong');
        name.textContent = item.title;
        const time = document.createElement('time');
        time.textContent = new Date(item.updatedAt).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US');
        if (analysisLibrary) {
          button.title = item.title;
          const summary = document.createElement('span');
          summary.className = 'analysis-document-summary';
          summary.append(name, time);
          button.innerHTML = `<span class="analysis-document-icon">${iconMarkup('analysis')}</span><span class="analysis-document-open">${iconMarkup('open')}</span>`;
          button.insertBefore(summary, button.lastElementChild);
        } else button.append(name, time);
        const openTool = snapshotHistory ? 'read_document' : 'open_document';
        button.addEventListener('click', () => void run(async () => load(await call(openTool, { id: item.id }))));
        grid.append(button);
      }
      if (!matches.length) {
        grid.className = 'library-empty';
        if (analysisLibrary) {
          const icon = document.createElement('span');
          icon.className = 'analysis-library-empty-icon';
          icon.innerHTML = iconMarkup(libraryDocuments.length ? 'search' : 'analysis');
          const copy = document.createElement('div');
          copy.className = 'analysis-library-empty-copy';
          const message = document.createElement('strong');
          message.textContent = t(libraryDocuments.length ? 'analysisNoMatches' : 'analysisEmpty');
          copy.append(message);
          if (libraryDocuments.length) {
            const hint = document.createElement('p');
            hint.textContent = t('analysisChangeSearch');
            copy.append(hint);
          }
          grid.append(icon, copy);
        } else grid.textContent = t(libraryDocuments.length ? 'noMatches' : 'noDocuments');
      }
      actionStates();
    };
    search.addEventListener('input', () => { libraryQuery = search.value; populate(); });
    if (analysisLibrary) {
      const toolbar = document.createElement('div');
      toolbar.className = 'analysis-library-toolbar';
      const searchField = document.createElement('label');
      searchField.className = 'analysis-library-search';
      searchField.innerHTML = iconMarkup('search');
      searchField.append(search);
      toolbar.append(caption, searchField);
      section.append(toolbar, grid);
    } else section.append(caption, search, grid);
    if (libraryHasMore) {
      const more = document.createElement('button');
      more.className = 'action';
      more.dataset.libraryAction = 'loadMore';
      more.textContent = t('loadMore');
      more.addEventListener('click', () => void run(async () => {
        const own = generation;
        const result = await call('list_documents', { offset: libraryOffset });
        if (disposed || generation !== own || current) return;
        libraryOffset += result.documents.length;
        const ids = new Set(libraryDocuments.map(item => item.id));
        libraryDocuments.push(...result.documents.filter(item => !ids.has(item.id)));
        libraryHasMore = result.hasMore === true;
        renderLibrary();
      }));
      section.append(more);
    }
    library.replaceChildren(welcome, section);
    populate();
    if (restoreSearch) { search.focus(); search.setSelectionRange(selection?.[0] ?? 0, selection?.[1] ?? 0); }
    else if (focusedAction) library.querySelector<HTMLButtonElement>(`[data-library-action="${focusedAction}"]`)?.focus();
  }
  async function showLibrary() {
    const result = await call('list_documents');
    const previous = editor;
    editor = undefined;
    editorSource = undefined;
    generation++;
    live.clear();
    await previous?.dispose().catch(() => undefined);
    if (disposed) return;
    clearFilePreview();
    container.replaceChildren();
    container.hidden = true;
    library.hidden = false;
    libraryDocuments = result.documents;
    libraryOffset = result.documents.length;
    libraryHasMore = result.hasMore === true;
    libraryLoaded = false;
    title.value = label;
    current = undefined;
    dirty = false;
    sourceBytes = undefined;
    sourceData = undefined;
    saveUncertain = false;
    clearTimeout(contextTimer);
    renderLibrary();
    fileError.hidden = true;
    notice('');
    labels();
    libraryLoaded = true;
    void shareContext();
  }
  async function exclusive<T>(operation: () => Promise<T>) {
    if (disposed) throw new Error('App is closed.');
    if (busy) throw new Error('BUSY: Wait for the current editor operation to finish.');
    busy = true;
    idle = new Promise(resolve => {
      finishIdle = resolve;
    });
    actionStates();
    try {
      return await operation();
    } finally {
      busy = false;
      finishIdle?.();
      if (!disposed) {
        actionStates();
      }
    }
  }
  async function run(operation: () => Promise<void>, lockInput = true) {
    if (busy || disposed) return;
    try {
      await exclusive(() => (lockInput ? withInputLocked(operation) : operation()));
    } catch (error) {
      if (!disposed) notice(error instanceof Error ? error.message : t('error'), true);
    }
  }
  async function saveCurrent(mode: LiveSaveMode, beforeSave?: () => Promise<void>): Promise<LiveSaveResult> {
    if (readOnlyView() || filePreview) throw new Error(t('readOnly'));
    if (!current || !editor || disposed) throw new Error('No active document.');
    const original = current, originalEditor = editor, own = generation;
    const assertActive = () => {
      if (disposed || own !== generation || current !== original || editor !== originalEditor)
        throw new Error('CONFLICT: The document changed before saving.');
    };
    const savedResult = (saved: AppDocument, status: 'saved' | 'copied'): LiveSaveResult => ({
      status, savedDocument: { id: saved.id, title: saved.title, revision: saved.revision },
    });
    notice(t('saving'));
    if (mode === 'copy') {
      const { data, version } = await withInputLocked(async () => {
        await originalEditor.commitEdit?.();
        await beforeSave?.();
        assertActive();
        const data = await originalEditor.snapshot();
        return { data, version: editVersion };
      });
      const serialized = JSON.stringify(data);
      assertActive();
      const copy = await call('import_document', {
        title: (original.sourceFile ? title.value.replace(/\.[^.]+$/, '') : title.value).slice(0, 120).trim() || t('title'),
        data,
      });
      try {
        await withInputLocked(async () => {
          assertActive();
          await originalEditor.commitEdit?.();
          assertActive();
          const latest = await originalEditor.snapshot();
          if (version !== editVersion || serialized !== JSON.stringify(latest)) {
            dirty = true;
            notice(t('copiedWithEdits'));
            return;
          }
          await load(copy);
        });
      } catch {
        if (!disposed && current === original && editor === originalEditor) {
          dirty = true;
          notice(t('copyDraftUnchecked'), true);
        }
      }
      return savedResult(copy, 'copied');
    }
    if (original.sourceFile) {
      if (saveUncertain) throw new Error(t('saveUnknown'));
      if (!original.sourceFile.writable || !original.sourceFile.etag || !sourceBytes || !sourceData || !originalEditor.serializeSource)
        throw new Error(t('readOnly'));
      const originalSource = original.sourceFile, bytes = sourceBytes, before = sourceData;
      const { serialized, savingEditVersion } = await withInputLocked(async () => {
        await originalEditor.commitEdit?.();
        await beforeSave?.();
        assertActive();
        const serialized = await originalEditor.serializeSource!({ bytes, data: before, name: originalSource.name });
        return { serialized, savingEditVersion: editVersion };
      });
      if (serialized.bytes.byteLength > MAX_FILE_BYTES) throw fileSizeError();
      const blob = base64FromBytes(serialized.bytes);
      assertActive();
      let result;
      try {
        result = await app.request({
          method: 'openai/resources/write',
          params: { uri: originalSource.resourceUri, ifMatch: originalSource.etag, blob },
        }, z.object({ outcome: z.string(), etag: z.string().optional() }));
      } catch (error) { saveUncertain = true; throw error; }
      assertActive();
      if (result.outcome === 'conflict') throw new Error(t('conflict'));
      if (result.outcome === 'not-written') throw new Error(t('saveNotWritten'));
      if (result.outcome !== 'saved' || !result.etag) {
        saveUncertain = true;
        throw new Error(t('saveUnknown'));
      }
      originalSource.etag = result.etag;
      sourceBytes = serialized.bytes;
      sourceData = structuredClone(serialized.data);
      try {
        await withInputLocked(async () => {
          await originalEditor.commitEdit?.();
          assertActive();
          dirty = editVersion !== savingEditVersion ||
            JSON.stringify(await originalEditor.snapshot()) !== JSON.stringify(serialized.data);
        });
        notice(t(dirty ? 'dirty' : 'saved'));
      } catch {
        if (!disposed && own === generation && editor === originalEditor) {
          dirty = true;
          notice(t('savedDraftUnchecked'), true);
        }
      }
      void shareContext();
      return savedResult(original, 'saved');
    }
    const { data, savingEditVersion } = await withInputLocked(async () => {
      await originalEditor.commitEdit?.();
      await beforeSave?.();
      assertActive();
      const data = await originalEditor.snapshot();
      return { data, savingEditVersion: editVersion };
    });
    assertActive();
    const saved = await call('save_document', {
      id: original.id, expectedRevision: original.revision, title: title.value.trim() || t('title'), data,
    });
    assertActive();
    current = saved;
    try {
      await withInputLocked(async () => {
        await originalEditor.commitEdit?.();
        if (disposed || own !== generation || editor !== originalEditor) return;
        dirty = editVersion !== savingEditVersion ||
          JSON.stringify(await originalEditor.snapshot()) !== JSON.stringify(data);
      });
      if (!disposed) notice(t(dirty ? 'dirty' : 'saved'));
    } catch {
      if (!disposed && own === generation && editor === originalEditor) {
        dirty = true;
        notice(t('savedDraftUnchecked'), true);
      }
    }
    void shareContext();
    return savedResult(saved, 'saved');
  }
  const live = registerLiveTools(app, {
    kind: options.kind,
    applySchema: options.applySchema,
    immutableSnapshot: options.immutableSnapshot,
    querySchema: options.querySchema,
    inspectSchema: options.inspectSchema,
    target() {
      if (disposed || readOnlyView()) return 'closed';
      if (!initialized) return 'loading';
      if (filePreview) return 'preview';
      if (current && editor && !container.hidden) return 'document';
      if (inLibrary()) return 'library';
      return 'loading';
    },
    // Prevent a new, uncommitted cell edit during asynchronous calculation or
    // context synchronization. The toolbar lock alone does not cover the canvas.
    exclusive: (operation, lockInput = true) => exclusive(() => lockInput ? withInputLocked(operation) : operation()),
    state() {
      if (disposed || readOnlyView() || filePreview || !current || !editor || container.hidden)
        throw new Error('No active document.');
      return { document: current, editor, title: title.value, dirty, generation, editVersion };
    },
    async commit() {
      clearTimeout(contextTimer);
      if (!filePreview) await editor?.commitEdit?.();
      clearTimeout(contextTimer);
    },
    changed,
    notice,
    save: saveCurrent,
    syncContext: (value, unchanged, signal) => synchronizeContext(value, unchanged, { signal }),
  });
  function dispatchAction(action: string) {
    if (readOnlyView() && action !== 'export') return;
    if (action === 'sourceView') {
      void run(toggleSourceView).then(() => {
        if (!disposed && !sourceToggle.hidden) sourceToggle.focus();
      });
      return;
    }
    if (action === 'export' && (filePreview || editor?.hasSource?.() === false)) return;
    if (action === 'rename') {
      rename();
      return;
    }
    if (action === 'import') {
      if (!busy && !disposed) file.click();
      return;
    }
    let downloaded = false;
    void run(
      async () => {
        if (action === 'new' && allowEmptyDocument && library.hidden && (await canLeave()))
          await load(await call('new_document', { title: t('title') }));
        if (action === 'library' && (await canLeave())) await showLibrary();
        if (action === 'reload' && (await canLeave())) {
          const source = current?.sourceFile ?? filePreview?.source;
          if (source) await loadSourceFile(source);
          else if (current) await load(await call('read_document', { id: current.id }), editorSource?.preview);
        }
        if (action === 'save' && current && editor) await saveCurrent('document');
        if (action === 'saveCopy' && current && editor) await saveCurrent('copy');
        if (action === 'export' && current && editor) {
          await editor.commitEdit?.();
          const output = await editor.exportFile(exportFormat?.value);
          const exportSuffix = `.${output.extension.toLowerCase()}`;
          const baseName = plotLibrary && title.value.toLowerCase().endsWith('.plotly')
            ? title.value.slice(0, -'.plotly'.length)
            : title.value.toLowerCase().endsWith(exportSuffix)
            ? title.value.slice(0, -exportSuffix.length)
            : title.value.replace(/\.(xlsx|csv|tsv|json|html|png|arrow|ndjson|txt|sculta|glb|stl)$/i, '');
          let name = baseName
            .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').trim().replace(/[. ]+$/, '');
          if (!name || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/i.test(name))
            name = label;
          const result = await app.downloadFile({
            contents: [
              {
                type: 'resource',
                resource: {
                  uri: `file:///${encodeURIComponent(name)}.${output.extension}`,
                  mimeType: output.mimeType,
                  ...('blob' in output ? { blob: output.blob } : { text: output.text }),
                },
              },
            ],
          });
          const { canceled } = (result._meta ?? {}) as { canceled?: unknown };
          if (result.isError && canceled !== true) throw new Error(t('downloadFailed'));
          downloaded = canceled !== true;
        }
      },
      action !== 'save' && action !== 'saveCopy',
    ).then(() => {
      if (action !== 'export' || disposed || !exportPopover?.matches(':popover-open')) return;
      if (!downloaded) {
        if (document.activeElement === document.body) exportFormat?.focus();
        return;
      }
      const inside = exportPopover.contains(document.activeElement) || document.activeElement === document.body;
      exportPopover.hidePopover();
      if (inside && exportTrigger && !exportTrigger.hidden && !exportTrigger.disabled) exportTrigger.focus();
    });
  }
  document.querySelector('header')!.addEventListener('click', event => {
    const action = (event.target as HTMLElement).closest<HTMLElement>('button')?.dataset.action;
    if (action) dispatchAction(action);
  });
  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected || readOnlyView()) return;
    void run(() => withFileOpenError(selected.name, async () => {
      const limit = fileByteLimit(selected.name);
      if ((options.spreadsheet || options.maxFileBytes !== undefined) && selected.size > limit)
        throw fileSizeError(limit);
      const imported = await options.importFile(selected, events.signal);
      if ('data' in imported) validateData(options.kind, imported.data, options.parseDocument);
      if (!(await canLeave()) || disposed || readOnlyView()) return;
      if ('preview' in imported) {
        await showFilePreview(selected.name, imported.preview);
        return;
      }
      let saved: AppDocument;
      try {
        const title = selected.name.replace(/\.[^.]+$/, '').trim().slice(0, 120) || t('title');
        saved = await call('import_document', {
          title, data: imported.data,
        });
      } catch (error) {
        if (!(error instanceof ToolResultError) || !imported.fallback || disposed) throw error;
        await showFilePreview(selected.name, previewWithError(imported.fallback, error));
        return;
      }
      try {
        await load(saved, imported.original);
      } catch (error) {
        if (disposed) return;
        if (!imported.fallback)
          throw new Error([t('fileSavedButOpenFailed'), errorDetail(error)].filter(Boolean).join(' '));
        await showFilePreview(selected.name, previewWithError(imported.fallback, error), { saved: true });
      }
    }));
  });
  app.ontoolresult = result => {
    if (disposed) return;
    if (result.isError) {
      notice(
        result.content
          ?.filter(item => item.type === 'text')
          .map(item => item.text)
          .join('\n') || t('error'),
        true,
      );
      return;
    }
    const value = result.structuredContent as unknown as AppDocument & {
      library?: boolean;
      file?: { name: string; resourceUri: string };
    };
    if (!value && !readOnlyView()) return;
    // Notifications arriving during save/load are serialized rather than dropped.
    incoming = incoming
      .then(async () => {
        while (busy && !disposed) await idle;
        if (disposed) return;
        await exclusive(() =>
          withInputLocked(async () => {
            if (!value) {
              if (readOnlyView()) showHistory({ message: 'historyNoResult' });
              return;
            }
            if (value.file && (current?.sourceFile ?? filePreview?.source)?.resourceUri === value.file.resourceUri) return;
            if (
              current &&
              !current.sourceFile &&
              value.id === current.id &&
              value.revision <= current.revision
            )
              return;
            if (readOnlyView()) {
              if (value.file || value.sourceFile) showHistory({ message: 'historyFile' });
              else if (value.library) showHistory({ message: 'historyLibrary' });
              else if (value.id && value.data !== undefined) {
                await load(value);
                showHistory(undefined);
              } else if (snapshotHistory && Object.hasOwn(value, 'historySnapshot')) {
                const snapshot = historySnapshotReferenceSchema.safeParse(value);
                if (snapshot.success && snapshot.data.kind === options.kind) await restoreHistory(snapshot.data);
                else showHistory({ message: 'historyNoResult' });
              } else {
                const identity = historyDocumentIdentitySchema.safeParse(value);
                if (identity.success && identity.data.kind === options.kind) {
                  const { title, revision, updatedAt } = value;
                  await restoreHistory({ ...identity.data, title, revision, updatedAt });
                } else showHistory({ message: 'historyNoResult' });
              }
              return;
            }
            if (!(await canLeave())) return;
            if (value.file) {
              await loadSourceFile(value.file);
            } else if (value.library) {
              const ctx = app.getHostContext() as Record<string, unknown> | undefined;
              const link = (ctx?.['openai/deepLink'] as { url?: string } | undefined)?.url;
              const token = link?.startsWith(FILE_DEEP_LINK_PREFIX)
                ? link.slice(FILE_DEEP_LINK_PREFIX.length)
                : '';
              if (FILE_TOKEN_PATTERN.test(token)) {
                const file = openedFile(app);
                await withFileOpenError(file?.name, async () => {
                  if (!file) throw new Error(t('missingReader'));
                  if (!options.spreadsheet) {
                    await openSourceFile({ name: file.name, resourceUri: FILE_RESOURCE_PREFIX + token });
                    return;
                  }
                  const source = (await call(OPEN_FILE_TOOL, { token })) as unknown as { file: SourceFile };
                  await openSourceFile(source.file);
                });
              } else await showLibrary();
            } else if (value.id) await load(await call('read_document', { id: value.id }));
          }),
        );
      })
      .catch(error => {
        if (!disposed) notice(String(error), true);
      });
  };
  const applyContext = () => {
    applySharedHeader(app);
    const ctx = app.getHostContext();
    const nextLocale = ctx?.locale?.startsWith('zh') ? 'zh' : 'en';
    const localeChanged = locale !== nextLocale;
    locale = nextLocale;
    document.documentElement.lang = locale;
    if (localeChanged && !fileError.hidden) fileErrorHeading.textContent = t('fileOpenFailed');
    const theme = ctx?.theme ?? 'light';
    if (document.documentElement.dataset.theme !== theme)
      document.documentElement.dataset.theme = theme;
    if (readOnlyView() && editorSource) {
      closeSourceView();
      editorSource = undefined;
      notice(t('readOnly'));
    }
    labels();
    if (localeChanged && filePreview) {
      filePreview.localize(locale);
      if (!status.classList.contains('error')) notice(t(filePreview.saved ? 'filePreviewSaved' : 'readOnly'));
    }
    if (localeChanged && libraryLoaded && !current && !library.hidden) renderLibrary();
  };
  app.onhostcontextchanged = applyContext;
  app.onteardown = async () => {
    disposed = true;
    generation++;
    contextPublisher.close();
    events.abort();
    clearTimeout(contextTimer);
    live.clear();
    document
      .querySelectorAll('dialog')
      .forEach(dialog => dialog.dispatchEvent(new Event('cancel', { cancelable: true })));
    clearFilePreview();
    editorSource = undefined;
    await editor?.dispose();
    return {};
  };
  void app
    .connect()
    .then(() => {
      if (disposed) return;
      initialized = true;
      applyContext();
      // The editor fills its viewport. Intrinsic measurement sees only the toolbar.
      return app.sendSizeChanged({ height: 600 });
    })
    .catch(error => notice(String(error), true));
}
