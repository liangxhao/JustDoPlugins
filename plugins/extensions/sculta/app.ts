import './app.css';
import './script-editor.css';

import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import { isReadOnlyAppView } from '../../../shared/app-presentation';
import { DOCUMENT_CHUNK_BYTES } from '../../../shared/contracts';
import { bytesFromBinaryString } from '../../../shared/file-contracts';
import { iconMarkup, mountApp, type InteractiveFilePreview } from '../../../shared/ui';
import { HistoryPreviewError, renderHistoryArtifact } from './history-preview';
import {
  MODEL_FILE_EXTENSIONS, modelApplySchema, modelDataSchema, modelDraftSchema, modelExportFormatSchema, modelExportMimeTypes,
} from './model';
import { bindScriptEditor } from './script-editor';
import { createModelViewer, loadModelFrame, loadStlFrame, type ModelFrame, type ModelView } from './viewer';

const base64Decoder = Uint8Array as typeof Uint8Array & {
  fromBase64?(value: string): Uint8Array<ArrayBuffer>;
};
const artifactMetadata = z.object({
  extension: modelExportFormatSchema,
  mimeType: z.string(),
});
const artifactSchema = z.union([
  artifactMetadata.extend({ blob: z.string().min(4) }),
  artifactMetadata.extend({ exportId: z.uuid(), size: z.int().positive() }),
]);
const artifactChunkSchema = z.object({ offset: z.int().nonnegative(), blob: z.string().min(4) });
const strings = {
  zh: {
    preview: '3D 预览', staticTitle: '静态预览', script: '建模脚本', build: '生成预览', fit: '适应视图',
    showScript: '展开脚本', hideScript: '收起脚本',
    previewMode: '预览模式', meshMode: '交互 3D', imageMode: '静态图',
    viewDirection: '视角', single: '返回单视图', quad: '四视图', angled: '等轴方向',
    front: '正面', top: '顶部', right: '右侧', iso: '等轴测', wireframe: '线框', grid: '网格',
    zoomIn: '放大', zoomOut: '缩小', controls: '拖动旋转 · 滚轮缩放', quadControls: '点击视图名称切换到单视图',
    scriptShortcut: 'Ctrl / ⌘ + Enter', scriptReadOnly: '只读',
    keyboard: '方向键旋转，加减键缩放，Home 键适应视图',
    waiting: '正在生成…', ready: '预览已更新', outdated: '脚本已更改，重新生成以更新预览。',
    failed: '预览失败', previewError: '引擎未返回可用的模型文件。',
    staticPreview: '当前显示静态预览。',
    staticNoWebgl: '当前环境无法启动 WebGL 2，已显示静态预览。',
    staticNoMesh: '此模型的交互网格未能加载，已显示静态预览。',
    meshUnavailable: '无法加载此模型的交互网格。',
    contextLost: '3D 渲染暂时中断，正在等待 WebGL 恢复。',
    contextLostRetry: '3D 渲染暂时中断。可以等待恢复、点击「3D」重试，或切换到静态图。',
    historyWaiting: '正在恢复 3D 预览…', historyFailed: '无法恢复 3D 预览。',
    historyEmpty: '暂无可显示的历史模型。', historyExport: '历史预览支持导出建模脚本。',
    empty: '使用建模脚本生成预览。',
    supported: '请选择 .sculta、.glb 或 .stl 文件。', invalidEncoding: '脚本须使用 UTF-8 编码。',
    invalidGlb: '无法预览这个 GLB。文件须使用未压缩的自包含网格，且不带贴图。',
    invalidStl: '无法预览这个 STL。请检查文件格式和三角面坐标。',
    webglUnavailable: '当前环境无法启动 WebGL 2。',
  },
  en: {
    preview: '3D preview', staticTitle: 'Static preview', script: 'Model script', build: 'Generate preview', fit: 'Fit view',
    showScript: 'Show script', hideScript: 'Hide script',
    previewMode: 'Preview mode', meshMode: 'Interactive 3D', imageMode: 'Static image',
    viewDirection: 'View direction', single: 'Back to single view', quad: 'Four views', angled: 'Isometric angle',
    front: 'Front', top: 'Top', right: 'Right', iso: 'Isometric', wireframe: 'Wireframe', grid: 'Grid',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', controls: 'Drag to orbit · Scroll to zoom',
    quadControls: 'Select a view name to open it on its own', scriptShortcut: 'Ctrl / ⌘ + Enter', scriptReadOnly: 'Read-only',
    keyboard: 'Arrow keys orbit, plus and minus zoom, and Home fits the view',
    waiting: 'Generating…', ready: 'Preview updated', outdated: 'Script changed. Generate to update the preview.',
    failed: 'Preview failed', previewError: 'The engine did not return a usable model file.',
    staticPreview: 'Showing a static preview.',
    staticNoWebgl: 'WebGL 2 is unavailable. Showing a static preview.',
    staticNoMesh: 'The interactive mesh could not load. Showing a static preview.',
    meshUnavailable: 'Could not load the interactive mesh for this model.',
    contextLost: '3D rendering paused. Waiting for WebGL to recover.',
    contextLostRetry: '3D rendering paused. Wait for recovery, click 3D to retry, or switch to the static image.',
    historyWaiting: 'Restoring the 3D preview…', historyFailed: 'Could not restore the 3D preview.',
    historyEmpty: 'No historical model to display.', historyExport: 'History previews can export the model script.',
    empty: 'Generate a preview from the model script.',
    supported: 'Choose a .sculta, .glb, or .stl file.', invalidEncoding: 'Model scripts must use UTF-8.',
    invalidGlb: 'Unable to preview this GLB. Use a self-contained, uncompressed mesh without textures.',
    invalidStl: 'Unable to preview this STL. Check the STL format and triangle coordinates.',
    webglUnavailable: 'WebGL 2 is unavailable in this environment.',
  },
};

type Message = keyof typeof strings.en;
type Format = z.infer<typeof modelExportFormatSchema>;
type ModelViewer = NonNullable<ReturnType<typeof createModelViewer>>;
type PreviewKind = 'mesh' | 'image';
type StaticFallback = 'staticNoWebgl' | 'staticNoMesh';
type Preview = { kind: PreviewKind; fallback?: StaticFallback; show(): void; discard(): void };
type PreviewImage = { url: string; element: HTMLImageElement };
type Translator = (key: Message) => string;
class ModelExportError extends Error {}
class WebglUnavailable extends Error {}

const viewportIcons = {
  view: '<path d="M1.75 8S4 4 8 4s6.25 4 6.25 4S12 12 8 12 1.75 8 1.75 8Z"/><circle cx="8" cy="8" r="1.5"/>',
  wireframe: '<path d="m8 2 5.5 3v6L8 14l-5.5-3V5L8 2Zm0 6 5.5-3M8 8 2.5 5M8 8v6M2.5 11 8 8l5.5 3"/>',
  grid: '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M2.5 6h11m-11 4h11M6 2.5v11m4-11v11"/>',
  zoomOut: '<path d="M4 8h8"/>',
  zoomIn: '<path d="M4 8h8M8 4v8"/>',
  fit: '<path d="M6 2.5H2.5V6m7.5-3.5h3.5V6M2.5 10v3.5H6m4 0h3.5V10"/><rect x="5.5" y="5.5" width="5" height="5" rx="1"/>',
  image: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><circle cx="5.5" cy="6" r="1"/><path d="m2.5 11.5 3.2-2.7 2.2 1.6 2.3-2.6 3.4 3.5"/>',
  generate: '<path d="M5.5 3v10l7.25-5-7.25-5Z"/>',
} as const;

const viewportIcon = (name: keyof typeof viewportIcons) =>
  `<svg viewBox="0 0 16 16" aria-hidden="true">${viewportIcons[name]}</svg>`;

function artifactByteLength(blob: string) {
  if (blob.length % 4 !== 0) return -1;
  const padding = blob.endsWith('==') ? 2 : blob.endsWith('=') ? 1 : 0;
  // Validate the shape without decoding a second copy of the artifact.
  const firstNonAlphabet = /[^A-Za-z0-9+/]/.exec(blob)?.index ?? blob.length;
  return firstNonAlphabet === blob.length - padding ? blob.length / 4 * 3 - padding : -1;
}

function isPreviewPng(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.byteLength < 33) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return false;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width > 0 && height > 0;
}

function discardImage({ url, element }: PreviewImage) {
  element.removeAttribute('src');
  element.remove();
  URL.revokeObjectURL(url);
}

function translate(app: App, key: Message) {
  const locale = app.getHostContext()?.locale?.startsWith('zh') ? 'zh' : 'en';
  return strings[locale][key];
}

function viewportMarkup(scriptToggle = '') {
  return `
    <section class="sculta-preview">
      <header class="sculta-preview-bar">
        <h2></h2>
        <div class="sculta-camera" hidden>
          <div class="sculta-view-options">
            <label class="sculta-view-select">
              ${viewportIcon('view')}
              <select class="sculta-direction" data-control-label="viewDirection">
                <option value="" data-label="viewDirection" disabled selected></option>
                <option value="quad" data-label="quad"></option>
                <option value="single" data-label="single" hidden></option>
                <option value="angled" data-label="angled"></option>
                <option value="front" data-label="front"></option>
                <option value="top" data-label="top"></option>
                <option value="right" data-label="right"></option>
              </select>
            </label>
            <button type="button" class="sculta-wireframe" data-control-label="wireframe" aria-pressed="false">${viewportIcon('wireframe')}</button>
            <button type="button" class="sculta-grid-toggle" data-control-label="grid" aria-pressed="false">${viewportIcon('grid')}</button>
          </div>
          <div class="sculta-zoom">
            <button type="button" data-camera="zoomOut" data-control-label="zoomOut">${viewportIcon('zoomOut')}</button>
            <button type="button" data-camera="zoomIn" data-control-label="zoomIn">${viewportIcon('zoomIn')}</button>
            <button type="button" data-camera="fit" data-control-label="fit">${viewportIcon('fit')}</button>
          </div>
        </div>
        <div class="sculta-preview-actions">${scriptToggle}</div>
      </header>
      <div class="sculta-stage" role="group">
        <div class="sculta-canvas"></div>
        <div class="sculta-quad" hidden>
          <div><button type="button" data-quad-view="front" data-label="front"></button></div>
          <div><button type="button" data-quad-view="right" data-label="right"></button></div>
          <div><button type="button" data-quad-view="top" data-label="top"></button></div>
          <div><button type="button" data-quad-view="angled" data-label="iso"></button></div>
        </div>
        <p class="sculta-placeholder" role="status"></p>
      </div>
      <footer class="sculta-preview-footer" hidden>
        <p class="sculta-help" hidden></p>
      </footer>
    </section>`;
}

function localizeLabels(root: ParentNode, t: Translator) {
  for (const element of root.querySelectorAll<HTMLElement>('[data-label]'))
    element.textContent = t(element.dataset.label as Message);
  for (const control of root.querySelectorAll<HTMLElement>('[data-control-label]'))
    labelControl(control, t(control.dataset.controlLabel as Message));
}

function labelControl(control: HTMLElement, label: string) {
  control.setAttribute('aria-label', label);
  control.title = label;
}

function bindViewport(container: HTMLElement, t: Translator, signal: AbortSignal) {
  const preview = container.querySelector<HTMLElement>('.sculta-preview')!;
  const heading = preview.querySelector('h2')!;
  const stage = preview.querySelector<HTMLElement>('.sculta-stage')!;
  const canSwitchMode = Boolean(preview.querySelector('.sculta-preview-modes'));
  const canvas = preview.querySelector<HTMLElement>('.sculta-canvas')!;
  const tools = preview.querySelector<HTMLElement>('.sculta-camera')!;
  const orientation = preview.querySelector<HTMLSelectElement>('.sculta-direction')!;
  const viewSelect = preview.querySelector<HTMLElement>('.sculta-view-select')!;
  const returnToSingle = orientation.querySelector<HTMLOptionElement>('[value="single"]')!;
  const quad = preview.querySelector<HTMLElement>('.sculta-quad')!;
  const wireframeToggle = preview.querySelector<HTMLButtonElement>('.sculta-wireframe')!;
  const gridToggle = preview.querySelector<HTMLButtonElement>('.sculta-grid-toggle')!;
  const footer = preview.querySelector<HTMLElement>('.sculta-preview-footer')!;
  const help = preview.querySelector<HTMLElement>('.sculta-help')!;
  const placeholder = preview.querySelector<HTMLElement>('.sculta-placeholder')!;
  const cameraButtons = tools.querySelectorAll<HTMLButtonElement>('[data-camera]');
  let viewer: ModelViewer | undefined;
  let parkedDirection: ReturnType<ModelViewer['direction']> | undefined;
  let mode: PreviewKind | undefined;
  let placeholderKey: Message = 'empty';
  let footerHasStatus = false;
  let interactive = false;
  let fourViews = false;
  let wireframe = false;

  function updateViewControls() {
    const showQuad = interactive && fourViews;
    stage.dataset.layout = showQuad ? 'quad' : 'single';
    viewSelect.toggleAttribute('data-active', showQuad);
    quad.hidden = !showQuad;
    returnToSingle.hidden = !showQuad;
    const menuValue = showQuad ? 'quad' : '';
    if (orientation.value !== menuValue) orientation.value = menuValue;
    for (const button of cameraButtons) button.disabled = showQuad && button.dataset.camera !== 'fit';
    stage.tabIndex = interactive && !showQuad ? 0 : -1;
    stage.setAttribute('aria-label', showQuad ? t('quad') : interactive ? `${t('preview')}. ${t('keyboard')}` : heading.textContent);
    help.textContent = t(showQuad ? 'quadControls' : 'controls');
  }

  function updateStage() {
    const lost = mode === 'mesh' && !viewer?.available();
    interactive = mode === 'mesh' && !lost;
    tools.hidden = help.hidden = !interactive;
    footer.hidden = !interactive && !footerHasStatus;
    updateViewControls();
    stage.dataset.preview = mode ?? 'empty';
    stage.toggleAttribute('data-context-lost', lost);
    placeholder.hidden = Boolean(mode) && !lost;
    placeholder.setAttribute('aria-hidden', String(footerHasStatus && !lost));
    placeholder.textContent = t(lost ? canSwitchMode ? 'contextLostRetry' : 'contextLost' : placeholderKey);
    placeholder.toggleAttribute('data-pending', !lost && (placeholderKey === 'waiting' || placeholderKey === 'historyWaiting'));
  }

  function selectView(direction: ModelView | 'single') {
    if (!interactive || !viewer) return;
    if (direction === 'single') viewer.exitQuad();
    else viewer.setView(direction);
    fourViews = direction === 'quad';
    updateViewControls();
  }

  function releaseViewer() {
    if (!viewer) return;
    const released = viewer;
    viewer = undefined;
    parkedDirection = released.direction();
    released.dispose();
  }

  orientation.addEventListener('change', () => {
    const direction = orientation.value as ModelView | 'single' | '';
    if (direction) selectView(direction);
  }, { signal });
  for (const button of quad.querySelectorAll<HTMLButtonElement>('[data-quad-view]')) {
    button.addEventListener('click', () => {
      selectView(button.dataset.quadView as ModelView);
      stage.focus({ preventScroll: true });
    }, { signal });
  }
  wireframeToggle.addEventListener('click', () => {
    wireframe = !wireframe;
    viewer?.setWireframe(wireframe);
    wireframeToggle.setAttribute('aria-pressed', String(wireframe));
  }, { signal });
  gridToggle.addEventListener('click', () => {
    const grid = stage.toggleAttribute('data-grid');
    gridToggle.setAttribute('aria-pressed', String(grid));
  }, { signal });
  for (const button of cameraButtons) {
    button.addEventListener('click', () => {
      if (button.dataset.camera === 'fit') viewer?.fit();
      else viewer?.zoom(button.dataset.camera === 'zoomIn' ? 0.8 : 1.25);
    }, { signal });
  }
  stage.addEventListener('keydown', event => {
    if (event.target !== stage || !interactive || fourViews || !viewer) return;
    const step = Math.PI / 16;
    if (event.key === 'ArrowLeft') viewer.orbit(-step, 0);
    else if (event.key === 'ArrowRight') viewer.orbit(step, 0);
    else if (event.key === 'ArrowUp') viewer.orbit(0, -step);
    else if (event.key === 'ArrowDown') viewer.orbit(0, step);
    else if (event.key === '+' || event.key === '=') viewer.zoom(0.8);
    else if (event.key === '-') viewer.zoom(1.25);
    else if (event.key === 'Home') viewer.fit();
    else return;
    event.preventDefault();
  }, { signal });

  return {
    stage, canvas, footer,
    get viewer() { return viewer; },
    releaseViewer,
    prepareViewer() {
      const current = viewer;
      if (current?.available()) {
        return { show: (frame: ModelFrame) => current.show(frame), discard() {} };
      }
      let next: ModelViewer | undefined;
      try {
        next = createModelViewer(canvas, current?.direction() ?? parkedDirection, updateStage);
        if (!next?.available()) {
          next?.dispose();
          return undefined;
        }
        if (fourViews) next.setView('quad');
        if (wireframe) next.setWireframe(true);
      } catch {
        next?.dispose();
        return undefined;
      }
      const prepared = next;
      return {
        show(frame: ModelFrame) {
          prepared.show(frame);
          releaseViewer();
          viewer = prepared;
        },
        discard() { prepared.dispose(); },
      };
    },
    update(nextMode?: PreviewKind, nextPlaceholder: Message = 'empty', nextFooterStatus = false) {
      mode = nextMode;
      placeholderKey = nextPlaceholder;
      footerHasStatus = nextFooterStatus;
      localizeLabels(preview, t);
      heading.textContent = t(mode === 'image' ? 'staticTitle' : 'preview');
      updateStage();
    },
  };
}

function meshFilePreview(bytes: Uint8Array<ArrayBuffer>, isGlb: boolean): InteractiveFilePreview {
  let sourceBytes: Uint8Array<ArrayBuffer> | undefined = bytes;
  return {
    async render(stage, signal) {
      const data = sourceBytes;
      sourceBytes = undefined;
      const controller = new AbortController();
      const lifetime = AbortSignal.any([signal, controller.signal]);
      let language = document.documentElement.lang.startsWith('zh') ? 'zh' as const : 'en' as const;
      const t: Translator = key => strings[language][key];
      stage.classList.add('sculta-mesh-preview');
      stage.innerHTML = viewportMarkup();
      const viewport = bindViewport(stage, t, lifetime);
      const dispose = () => {
        controller.abort();
        viewport.releaseViewer();
      };
      try {
        lifetime.throwIfAborted();
        let frame: ModelFrame;
        try {
          if (!data) throw new Error('File preview has already been consumed.');
          frame = isGlb ? await loadModelFrame(data) : loadStlFrame(data);
        } catch {
          throw new Error(t(isGlb ? 'invalidGlb' : 'invalidStl'));
        }
        if (lifetime.aborted) {
          frame.dispose();
          lifetime.throwIfAborted();
        }
        const prepared = viewport.prepareViewer();
        if (!prepared) {
          frame.dispose();
          throw new Error(t('webglUnavailable'));
        }
        try { prepared.show(frame); } catch (error) {
          prepared.discard();
          frame.dispose();
          throw error;
        }
        return {
          localize(next) {
            language = next;
            viewport.update('mesh');
          },
          dispose,
        };
      } catch (error) {
        dispose();
        throw error;
      }
    },
  };
}

async function exportArtifact(
  app: App, code: string, format: Format, signal: AbortSignal,
  prepareDocumentData: (data: unknown, signal?: AbortSignal) => Promise<unknown>, iso = false,
) {
  const invalid = () => new Error(translate(app, 'previewError'));
  const call = async (name: string, args: Record<string, unknown>) => {
    signal.throwIfAborted();
    const response = await app.callServerTool({ name, arguments: args }, { signal });
    signal.throwIfAborted();
    if (response.isError) {
      const detail = response.content.find(item => item.type === 'text');
      if (detail?.text) throw new ModelExportError(detail.text);
      throw invalid();
    }
    return response.structuredContent;
  };
  const data = await prepareDocumentData({ code }, signal);
  const result = artifactSchema.safeParse(await call('export_model', {
    ...(typeof data === 'string' ? { uploadId: data } : { code }),
    format, ...(iso ? { view: 'iso' } : {}),
  }));
  if (!result.success || result.data.extension !== format || result.data.mimeType !== modelExportMimeTypes[format])
    throw invalid();
  if ('blob' in result.data) {
    if (artifactByteLength(result.data.blob) <= 0) throw invalid();
    return result.data;
  }
  const { exportId, size, extension, mimeType } = result.data;
  const chunks: string[] = [];
  for (let offset = 0; offset < size; offset += DOCUMENT_CHUNK_BYTES) {
    const part = artifactChunkSchema.safeParse(await call('read_model_export_chunk', { exportId, offset }));
    if (!part.success || part.data.offset !== offset ||
        artifactByteLength(part.data.blob) !== Math.min(DOCUMENT_CHUNK_BYTES, size - offset)) throw invalid();
    chunks.push(part.data.blob);
  }
  return { extension, mimeType, blob: chunks.join('') };
}

mountApp('Sculta', async (container, changed, app, _initialDocument, _requestContext, runAction, signal, prepareDocumentData) => {
  const t = (key: Message) => translate(app, key);
  const events = new AbortController();
  const lifetime = AbortSignal.any([signal, events.signal]);
  const id = 'model-script-' + crypto.randomUUID();
  container.classList.add('sculta-editor');
  container.setAttribute('data-script-collapsed', '');
  container.innerHTML = `
    ${viewportMarkup(`
      <div class="sculta-preview-modes" role="group">
        <button type="button" data-preview-mode="mesh">3D</button>
        <button type="button" data-preview-mode="image">${viewportIcon('image')}</button>
      </div>
      <button type="button" class="sculta-script-toggle" aria-expanded="false" aria-controls="${id}-panel">${iconMarkup('fileCode')}</button>`)}
    <section class="sculta-source" id="${id}-panel" aria-labelledby="${id}-label" hidden>
      <header class="sculta-source-bar">
        <label id="${id}-label" for="${id}" data-label="script"></label>
        <button type="button" class="sculta-generate" data-control-label="build">${viewportIcon('generate')}</button>
      </header>
      <div class="sculta-script-editor">
        <pre class="sculta-script-highlight" aria-hidden="true"></pre>
        <textarea id="${id}" rows="8" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
      </div>
      <footer class="sculta-source-footer">
        <span>Sculta-Pipe</span>
        <kbd data-label="scriptShortcut"></kbd>
        <span class="sculta-source-readonly" data-label="scriptReadOnly" hidden></span>
      </footer>
    </section>
  `;
  const input = container.querySelector('textarea')!;
  const scriptToggle = container.querySelector<HTMLButtonElement>('.sculta-script-toggle')!;
  const scriptPanel = container.querySelector<HTMLElement>('.sculta-source')!;
  const viewport = bindViewport(container, t, lifetime);
  const modeControls = container.querySelector<HTMLElement>('.sculta-preview-modes')!;
  const modeButtons = modeControls.querySelectorAll<HTMLButtonElement>('button');
  const status = document.createElement('p');
  status.className = 'sculta-status';
  status.setAttribute('role', 'status');
  viewport.footer.append(status);
  const refreshHighlight = bindScriptEditor(input, lifetime);
  const generate = container.querySelector<HTMLButtonElement>('.sculta-generate')!;
  const shortcut = scriptPanel.querySelector('kbd')!;
  const scriptReadOnly = scriptPanel.querySelector<HTMLElement>('.sculta-source-readonly')!;
  let image: PreviewImage | undefined;
  let previewCode: string | undefined;
  let mode: PreviewKind | undefined;
  let preferredMode: PreviewKind = 'mesh';
  let staticFallback: StaticFallback | undefined;
  let displayStatus: { key: Message; detail?: string } | undefined;
  let pendingPreview: { controller: AbortController; readOnly: boolean } | undefined;
  let scriptCollapsed = true;

  function updateModeControls() {
    modeControls.setAttribute('aria-label', t('previewMode'));
    const hasModel = previewCode !== undefined || Boolean(input.value.trim());
    for (const button of modeButtons) {
      const label = t(button.dataset.previewMode === 'mesh' ? 'meshMode' : 'imageMode');
      labelControl(button, label);
      button.setAttribute('aria-pressed', String(button.dataset.previewMode === mode));
      button.disabled = Boolean(pendingPreview) || !hasModel;
    }
  }

  function updateContext() {
    const readOnly = isReadOnlyAppView(app);
    if (pendingPreview && pendingPreview.readOnly !== readOnly) {
      pendingPreview.controller.abort();
      if (displayStatus?.key === 'waiting' || displayStatus?.key === 'historyWaiting')
        displayStatus = undefined;
    }
    input.readOnly = readOnly;
    generate.hidden = readOnly;
    shortcut.hidden = readOnly;
    scriptReadOnly.hidden = !readOnly;
    localizeLabels(scriptPanel, t);
    labelControl(scriptToggle, t(scriptCollapsed ? 'showScript' : 'hideScript'));
    scriptToggle.setAttribute('aria-expanded', String(!scriptCollapsed));
    const placeholder = displayStatus?.key ?? (readOnly ? 'historyEmpty' : 'empty');
    const showStatus = Boolean(displayStatus && (mode || displayStatus.key !== placeholder || displayStatus.detail));
    status.hidden = !showStatus;
    viewport.update(mode, placeholder, showStatus);
    updateModeControls();
    if (image) image.element.alt = t('staticTitle');
    status.textContent = displayStatus
      ? [t(displayStatus.key), displayStatus.detail].filter(Boolean).join(' · ') : '';
    status.toggleAttribute('data-error', displayStatus?.key === 'failed' || displayStatus?.key === 'historyFailed');
    status.toggleAttribute('data-pending', displayStatus?.key === 'waiting' || displayStatus?.key === 'historyWaiting');
    status.toggleAttribute('data-ready', displayStatus?.key === 'ready');
  }

  function notice(key: Message, detail?: string) {
    displayStatus = { key, detail };
    updateContext();
  }

  function releaseImage() {
    if (!image) return;
    discardImage(image);
    image = undefined;
  }

  function noticePreview() {
    notice(previewCode !== input.value ? 'outdated' : mode === 'image' ? staticFallback ?? 'staticPreview' : 'ready');
  }

  async function preparePreview(
    code: string, requestSignal: AbortSignal, readOnly: boolean, requested: PreviewKind, allowFallback: boolean,
    assertCurrent: () => void,
  ): Promise<Preview> {
    async function readArtifact(format: 'glb' | 'png') {
      assertCurrent();
      if (readOnly) return renderHistoryArtifact(code, format, requestSignal);
      const output = await exportArtifact(app, code, format, requestSignal, prepareDocumentData, format === 'png');
      return base64Decoder.fromBase64?.(output.blob) ?? bytesFromBinaryString(atob(output.blob));
    }
    let glbFailure: unknown;
    if (requested === 'mesh') {
      try {
        if (typeof WebGL2RenderingContext === 'undefined') throw new WebglUnavailable(t('webglUnavailable'));
        const bytes = await readArtifact('glb');
        assertCurrent();
        const frame = await loadModelFrame(bytes);
        try { assertCurrent(); } catch (error) {
          frame.dispose();
          throw error;
        }
        const target = viewport.prepareViewer();
        if (!target) {
          frame.dispose();
          throw new WebglUnavailable(t('webglUnavailable'));
        }
        return {
          kind: 'mesh',
          show() {
            const wasHidden = viewport.canvas.hidden;
            viewport.canvas.hidden = false;
            try { target.show(frame); } catch (error) {
              viewport.canvas.hidden = wasHidden;
              throw error;
            }
            releaseImage();
          },
          discard() {
            target.discard();
            frame.dispose();
          },
        };
      } catch (error) {
        assertCurrent();
        if (readOnly && error instanceof HistoryPreviewError && error.kind !== 'export') throw error;
        if (!allowFallback) {
          if (error instanceof WebglUnavailable || error instanceof ModelExportError) throw error;
          throw new Error(t('meshUnavailable'), { cause: error });
        }
        glbFailure = error;
      }
    }
    try {
      const bytes = await readArtifact('png');
      assertCurrent();
      if (!isPreviewPng(bytes)) throw new Error(t('previewError'));
      const url = URL.createObjectURL(new Blob([bytes], { type: modelExportMimeTypes.png }));
      const element = document.createElement('img');
      element.src = url;
      const nextImage = { url, element };
      const abort = () => discardImage(nextImage);
      requestSignal.addEventListener('abort', abort, { once: true });
      try {
        await element.decode();
        assertCurrent();
      } catch (error) {
        if (!requestSignal.aborted) discardImage(nextImage);
        throw error;
      } finally {
        requestSignal.removeEventListener('abort', abort);
      }
      return {
        kind: 'image',
        fallback: glbFailure === undefined ? undefined : glbFailure instanceof WebglUnavailable
          ? 'staticNoWebgl' : 'staticNoMesh',
        show() {
          releaseImage();
          viewport.releaseViewer();
          viewport.canvas.hidden = true;
          image = nextImage;
          viewport.stage.append(element);
        },
        discard: () => discardImage(nextImage),
      };
    } catch (error) {
      assertCurrent();
      if (glbFailure instanceof ModelExportError) throw glbFailure;
      if (error instanceof ModelExportError) throw error;
      throw glbFailure ?? error;
    }
  }

  async function updatePreview(
    code: string,
    accept: () => boolean,
    signal = lifetime,
    commit?: () => void,
    selectedMode?: PreviewKind,
  ) {
    const readOnly = isReadOnlyAppView(app);
    if (readOnly && commit) throw new Error(t('outdated'));
    const controller = new AbortController();
    const requestSignal = AbortSignal.any([signal, controller.signal]);
    const previous = pendingPreview;
    const operation = { controller, readOnly };
    const requested = selectedMode ?? preferredMode;
    const current = () => pendingPreview === operation && isReadOnlyAppView(app) === readOnly && accept();
    const assertCurrent = () => {
      requestSignal.throwIfAborted();
      if (!current()) throw new Error(t('outdated'));
    };
    signal.throwIfAborted();
    pendingPreview = operation;
    previous?.controller.abort();
    try {
      assertCurrent();
      if (previewCode === code && mode === requested && (mode === 'image' || viewport.viewer?.available())) {
        if (selectedMode === 'image') staticFallback = undefined;
        preferredMode = requested;
        commit?.();
        noticePreview();
        return;
      }
      notice(readOnly ? 'historyWaiting' : 'waiting');
      const next = await preparePreview(code, requestSignal, readOnly, requested, selectedMode === undefined, assertCurrent);
      if (requestSignal.aborted || !current()) {
        next.discard();
        requestSignal.throwIfAborted();
        throw new Error(t('outdated'));
      }
      try { next.show(); } catch (error) {
        next.discard();
        throw error;
      }
      mode = next.kind;
      staticFallback = next.fallback;
      previewCode = code;
      preferredMode = requested;
      commit?.();
      noticePreview();
    } catch (error) {
      if (!requestSignal.aborted && current()) {
        const detail = error instanceof Error ? error.message : t('previewError');
        if (readOnly) notice('historyFailed', selectedMode && detail ? detail : undefined);
        else notice('failed', detail);
      }
      throw error;
    } finally {
      if (pendingPreview === operation) {
        pendingPreview = undefined;
        if (mode !== 'mesh') viewport.releaseViewer();
        if (!lifetime.aborted) updateModeControls();
      }
    }
  }

  input.addEventListener('input', () => {
    changed();
    noticePreview();
  }, { signal: lifetime });
  for (const button of modeButtons) {
    button.addEventListener('click', () => void runAction(async () => {
      const selectedMode = button.dataset.previewMode as PreviewKind;
      const displayed = previewCode;
      const code = displayed ?? modelDataSchema.parse({ code: input.value }).code;
      await updatePreview(code, () => displayed === previewCode && (displayed !== undefined || code === input.value),
        lifetime, undefined, selectedMode).catch(() => undefined);
    }), { signal: lifetime });
  }
  function generatePreview() {
    void runAction(async () => {
      if (isReadOnlyAppView(app)) return;
      const code = input.value;
      try {
        modelDataSchema.parse({ code });
      } catch (error) {
        notice('failed', error instanceof Error ? error.message : t('previewError'));
        return;
      }
      await updatePreview(code, () => input.value === code).catch(() => undefined);
    });
  }
  generate.addEventListener('click', generatePreview, { signal: lifetime });
  input.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter' || event.isComposing || input.readOnly) return;
    event.preventDefault();
    if (!event.repeat) generatePreview();
  }, { signal: lifetime });
  scriptToggle.addEventListener('click', () => {
    scriptCollapsed = !scriptCollapsed;
    scriptPanel.hidden = scriptCollapsed;
    container.toggleAttribute('data-script-collapsed', scriptCollapsed);
    if (!scriptCollapsed) refreshHighlight();
    updateContext();
  }, { signal: lifetime });
  app.addEventListener('hostcontextchanged', updateContext);
  updateContext();

  return {
    async load(document, loadingSignal) {
      const { code } = modelDataSchema.parse(document.data);
      input.value = code;
      refreshHighlight();
      const requestSignal = AbortSignal.any([loadingSignal, lifetime]);
      if (isReadOnlyAppView(app)) {
        // Keep the recovered script accessible while its local preview is generated.
        void updatePreview(code, () => input.value === code, requestSignal).catch(() => undefined);
        return;
      }
      // The script remains available if preview initialization fails.
      await updatePreview(code, () => input.value === code, requestSignal)
        .catch(() => requestSignal.throwIfAborted());
    },
    async snapshot() { return modelDraftSchema.parse({ code: input.value }); },
    async describe() {
      const code = input.value;
      const encoder = new TextEncoder();
      const scriptChunks: string[] = [];
      let consumed = 0;
      let remaining = 8000;
      while (consumed < code.length) {
        let end = consumed;
        for (let count = 0; count < 110 && end < code.length; count++) {
          end += code.codePointAt(end)! > 0xffff ? 2 : 1;
        }
        const chunk = code.slice(consumed, end);
        remaining -= encoder.encode(JSON.stringify(chunk)).length + 1;
        if (remaining < 0) break;
        scriptChunks.push(chunk);
        consumed = end;
      }
      const scriptTruncated = consumed < code.length;
      return {
        language: 'Sculta-Pipe',
        scriptChunks,
        scriptTruncated,
        ...(scriptTruncated
          ? { scriptReader: 'Use model_query to read the full script before replacing it.' }
          : {}),
        currentPreview: previewCode === code,
      };
    },
    async query() { return modelDraftSchema.parse({ code: input.value }); },
    async apply(patch, unchanged) {
      const { code } = modelApplySchema.parse(patch);
      await updatePreview(code, unchanged, lifetime, () => {
        input.value = code;
        refreshHighlight();
      });
    },
    async exportFile(format = 'sculta') {
      const code = input.value;
      if (format === 'sculta') return { text: code, extension: 'sculta', mimeType: 'text/plain' };
      if (isReadOnlyAppView(app)) throw new Error(t('historyExport'));
      return exportArtifact(app, modelDataSchema.parse({ code }).code, modelExportFormatSchema.parse(format), lifetime,
        prepareDocumentData);
    },
    async dispose() {
      events.abort();
      app.removeEventListener('hostcontextchanged', updateContext);
      releaseImage();
      viewport.releaseViewer();
      container.replaceChildren();
    },
  };
}, {
  kind: 'sculta',
  accept: MODEL_FILE_EXTENSIONS.join(','),
  applySchema: modelApplySchema,
  querySchema: z.strictObject({}),
  async importFile(file, signal) {
    const name = file.name.toLowerCase();
    const extension = MODEL_FILE_EXTENSIONS.find(item => name.endsWith(item));
    if (!extension)
      throw new Error(`${strings.zh.supported} ${strings.en.supported}`);
    const buffer = await file.arrayBuffer();
    signal.throwIfAborted();
    if (extension !== '.sculta') return { preview: meshFilePreview(new Uint8Array(buffer), extension === '.glb') };
    let code: string;
    try { code = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { throw new Error(`${strings.zh.invalidEncoding} ${strings.en.invalidEncoding}`); }
    return { data: modelDataSchema.parse({ code }) };
  },
  exportFormats: [
    { value: 'sculta', zh: '建模脚本', en: 'Model script' },
    { value: 'glb', zh: 'GLB 模型', en: 'GLB model' },
    { value: 'step', zh: 'STEP 模型', en: 'STEP model' },
    { value: '3mf', zh: '3MF 模型', en: '3MF model' },
    { value: 'stl', zh: 'STL 模型', en: 'STL model' },
    { value: 'png', zh: 'PNG 预览', en: 'PNG preview' },
  ],
});
