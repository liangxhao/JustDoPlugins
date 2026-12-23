import './app.css';
import './script-editor.css';

import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import { isReadOnlyAppView } from '../../../shared/app-presentation';
import { bytesFromBinaryString } from '../../../shared/file-contracts';
import { mountApp, type InteractiveFilePreview } from '../../../shared/ui';
import { HistoryPreviewError, renderHistoryArtifact } from './history-preview';
import {
  MAX_MODEL_CODE_BYTES, MAX_MODEL_MESH_BYTES, MODEL_FILE_EXTENSIONS, modelApplySchema, modelDataSchema,
  modelDraftSchema, modelExportFormatSchema, modelExportMimeTypes,
} from './model';
import { bindScriptEditor } from './script-editor';
import { createModelViewer, loadModelFrame, loadStlFrame, type ModelFrame, type ModelView } from './viewer';

const maxMeshBase64 = MAX_MODEL_MESH_BYTES / 3 * 4;
const maxPngPreviewEdge = 1024;
const base64Decoder = Uint8Array as typeof Uint8Array & {
  fromBase64?(value: string): Uint8Array<ArrayBuffer>;
};
const artifactSchema = z.object({
  blob: z.string().min(4).max(maxMeshBase64),
  extension: modelExportFormatSchema,
  mimeType: z.string(),
});
const strings = {
  zh: {
    preview: '3D 预览', script: '建模脚本', build: '生成预览', fit: '适应视图',
    showScript: '展开脚本', hideScript: '收起脚本',
    viewDirection: '视角', single: '返回单视图', quad: '四视图', angled: '等轴方向',
    front: '正面', top: '顶部', right: '右侧', iso: '等轴测', wireframe: '线框', grid: '网格',
    zoomIn: '放大', zoomOut: '缩小', controls: '拖动旋转 · 滚轮缩放', quadControls: '点击视图名称切换到单视图',
    scriptShortcut: 'Ctrl / ⌘ + Enter', scriptReadOnly: '只读',
    keyboard: '方向键旋转，加减键缩放，Home 键适应视图',
    waiting: '正在生成…', ready: '预览已更新', outdated: '脚本已更改，重新生成以更新预览。',
    failed: '预览失败', previewError: '引擎未返回可用的模型文件。',
    staticPreview: '当前显示静态预览。',
    historyWaiting: '正在恢复 3D 预览…', historyFailed: '无法恢复 3D 预览。',
    historyEmpty: '暂无可显示的历史模型。', historyExport: '历史预览支持导出建模脚本。',
    empty: '使用建模脚本生成预览。', size: '建模脚本不能超过 24 KiB。',
    supported: '请选择 .sculta、.glb 或 .stl 文件。', invalidEncoding: '脚本须使用 UTF-8 编码。',
    meshSize: 'GLB 和 STL 预览文件不能超过 3 MiB。',
    invalidGlb: '无法预览这个 GLB。文件须使用未压缩的自包含网格，且不带贴图。',
    invalidStl: '无法预览这个 STL。请检查文件格式和三角面坐标。',
    webglUnavailable: '此文件预览需要 WebGL 2。',
  },
  en: {
    preview: '3D preview', script: 'Model script', build: 'Generate preview', fit: 'Fit view',
    showScript: 'Show script', hideScript: 'Hide script',
    viewDirection: 'View direction', single: 'Back to single view', quad: 'Four views', angled: 'Isometric angle',
    front: 'Front', top: 'Top', right: 'Right', iso: 'Isometric', wireframe: 'Wireframe', grid: 'Grid',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', controls: 'Drag to orbit · Scroll to zoom',
    quadControls: 'Select a view name to open it on its own', scriptShortcut: 'Ctrl / ⌘ + Enter', scriptReadOnly: 'Read-only',
    keyboard: 'Arrow keys orbit, plus and minus zoom, and Home fits the view',
    waiting: 'Generating…', ready: 'Preview updated', outdated: 'Script changed. Generate to update the preview.',
    failed: 'Preview failed', previewError: 'The engine did not return a usable model file.',
    staticPreview: 'Showing a static preview.',
    historyWaiting: 'Restoring the 3D preview…', historyFailed: 'Could not restore the 3D preview.',
    historyEmpty: 'No historical model to display.', historyExport: 'History previews can export the model script.',
    empty: 'Generate a preview from the model script.', size: 'Model scripts are limited to 24 KiB.',
    supported: 'Choose a .sculta, .glb, or .stl file.', invalidEncoding: 'Model scripts must use UTF-8.',
    meshSize: 'GLB and STL preview files are limited to 3 MiB.',
    invalidGlb: 'Unable to preview this GLB. Use a self-contained, uncompressed mesh without textures.',
    invalidStl: 'Unable to preview this STL. Check the STL format and triangle coordinates.',
    webglUnavailable: 'This file preview needs WebGL 2.',
  },
};

type Message = keyof typeof strings.en;
type Format = z.infer<typeof modelExportFormatSchema>;
type ModelViewer = NonNullable<ReturnType<typeof createModelViewer>>;
type Preview = { kind: 'mesh' | 'image'; show(): void; discard(): void };
type PreviewImage = { url: string; element: HTMLImageElement };
type Translator = (key: Message) => string;
class ModelExportError extends Error {}

function isArtifactBase64(blob: string) {
  if (blob.length % 4 !== 0) return false;
  const padding = blob.endsWith('==') ? 2 : blob.endsWith('=') ? 1 : 0;
  // Validate the shape without decoding a second copy of the artifact.
  const firstNonAlphabet = /[^A-Za-z0-9+/]/.exec(blob)?.index ?? blob.length;
  return firstNonAlphabet === blob.length - padding;
}

function isBoundedPreviewPng(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.byteLength < 33) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return false;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width > 0 && width <= maxPngPreviewEdge && height > 0 && height <= maxPngPreviewEdge;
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
        <h2 data-label="preview"></h2>
        <div class="sculta-camera" hidden>
          <div class="sculta-view-options">
            <select class="sculta-direction">
              <option value="" data-label="viewDirection" disabled selected></option>
              <option value="quad" data-label="quad"></option>
              <option value="single" data-label="single" hidden></option>
              <option value="angled" data-label="angled"></option>
              <option value="front" data-label="front"></option>
              <option value="top" data-label="top"></option>
              <option value="right" data-label="right"></option>
            </select>
            <button type="button" class="sculta-wireframe" data-label="wireframe" aria-pressed="false"></button>
            <button type="button" class="sculta-grid-toggle" data-label="grid" aria-pressed="false"></button>
          </div>
          <div class="sculta-zoom">
            <button type="button" data-camera="zoomOut">−</button>
            <button type="button" data-camera="zoomIn">+</button>
            <button type="button" class="sculta-fit" data-camera="fit"></button>
          </div>
        </div>
        ${scriptToggle}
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
}

function bindViewport(container: HTMLElement, t: Translator, signal: AbortSignal) {
  const preview = container.querySelector<HTMLElement>('.sculta-preview')!;
  const stage = preview.querySelector<HTMLElement>('.sculta-stage')!;
  const canvas = preview.querySelector<HTMLElement>('.sculta-canvas')!;
  const tools = preview.querySelector<HTMLElement>('.sculta-camera')!;
  const orientation = preview.querySelector<HTMLSelectElement>('.sculta-direction')!;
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
  let interactive = false;
  let fourViews = false;
  let wireframe = false;

  function updateViewControls() {
    const showQuad = interactive && fourViews;
    stage.dataset.layout = showQuad ? 'quad' : 'single';
    quad.hidden = !showQuad;
    returnToSingle.hidden = !showQuad;
    const menuValue = showQuad ? 'quad' : '';
    if (orientation.value !== menuValue) orientation.value = menuValue;
    for (const button of cameraButtons) button.disabled = showQuad && button.dataset.camera !== 'fit';
    stage.tabIndex = interactive && !showQuad ? 0 : -1;
    stage.setAttribute('aria-label', showQuad ? t('quad') : interactive ? `${t('preview')}. ${t('keyboard')}` : t('preview'));
    help.textContent = t(showQuad ? 'quadControls' : 'controls');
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
    ensureViewer() {
      if (viewer?.available()) return viewer;
      releaseViewer();
      try {
        viewer = createModelViewer(canvas, parkedDirection);
        if (fourViews) viewer?.setView('quad');
        if (wireframe) viewer?.setWireframe(true);
      } catch {
        releaseViewer();
        // The runtime may not support WebGL 2.
      }
      return viewer?.available() ? viewer : undefined;
    },
    update(mode?: Preview['kind'], placeholderKey: Message = 'empty', footerHasStatus = false) {
      localizeLabels(preview, t);
      for (const button of cameraButtons) {
        const key = button.dataset.camera as 'zoomIn' | 'zoomOut' | 'fit';
        button.setAttribute('aria-label', t(key));
        button.title = t(key);
        if (key === 'fit') button.textContent = t(key);
      }
      orientation.setAttribute('aria-label', t('viewDirection'));
      interactive = mode === 'mesh';
      tools.hidden = help.hidden = !interactive;
      footer.hidden = !interactive && !footerHasStatus;
      updateViewControls();
      stage.dataset.preview = mode ?? 'empty';
      placeholder.hidden = Boolean(mode);
      placeholder.setAttribute('aria-hidden', String(footerHasStatus));
      placeholder.textContent = t(placeholderKey);
      placeholder.toggleAttribute('data-pending', placeholderKey === 'waiting' || placeholderKey === 'historyWaiting');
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
        const viewer = viewport.ensureViewer();
        if (!viewer) {
          frame.dispose();
          throw new Error(t('webglUnavailable'));
        }
        viewer.show(frame);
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

async function exportArtifact(app: App, code: string, format: Format, signal: AbortSignal) {
  const response = await app.callServerTool({
    name: 'export_model',
    arguments: { code, format },
  }, { signal });
  signal.throwIfAborted();
  if (response.isError) {
    const detail = response.content.find(item => item.type === 'text');
    if (detail?.text) throw new ModelExportError(detail.text);
    throw new Error(translate(app, 'previewError'));
  }
  const result = artifactSchema.safeParse(response.structuredContent);
  if (!result.success || result.data.extension !== format || result.data.mimeType !== modelExportMimeTypes[format] ||
      !isArtifactBase64(result.data.blob))
    throw new Error(translate(app, 'previewError'));
  return result.data;
}

mountApp('Sculta', async (container, changed, app, _initialDocument, _requestContext, runAction, signal) => {
  const t = (key: Message) => translate(app, key);
  const events = new AbortController();
  const lifetime = AbortSignal.any([signal, events.signal]);
  const id = 'model-script-' + crypto.randomUUID();
  container.classList.add('sculta-editor');
  container.setAttribute('data-script-collapsed', '');
  container.innerHTML = `
    ${viewportMarkup(`<button type="button" class="sculta-script-toggle" aria-expanded="false" aria-controls="${id}-panel"><span></span></button>`)}
    <section class="sculta-source" id="${id}-panel" aria-labelledby="${id}-label" hidden>
      <header class="sculta-source-bar">
        <label id="${id}-label" for="${id}" data-label="script"></label>
        <button type="button" class="sculta-generate" data-label="build"></button>
      </header>
      <div class="sculta-script-editor">
        <pre class="sculta-script-highlight" aria-hidden="true"></pre>
        <textarea id="${id}" rows="8" wrap="off" maxlength="${MAX_MODEL_CODE_BYTES}" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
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
  const scriptToggleLabel = scriptToggle.querySelector('span')!;
  const scriptPanel = container.querySelector<HTMLElement>('.sculta-source')!;
  const viewport = bindViewport(container, t, lifetime);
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
  let mode: Preview['kind'] | undefined;
  let displayStatus: { key: Message; detail?: string } | undefined;
  let pendingPreview: { controller: AbortController; readOnly: boolean } | undefined;
  let scriptCollapsed = true;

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
    scriptToggleLabel.textContent = t(scriptCollapsed ? 'showScript' : 'hideScript');
    scriptToggle.setAttribute('aria-expanded', String(!scriptCollapsed));
    const placeholder = displayStatus?.key ?? (readOnly ? 'historyEmpty' : 'empty');
    const showStatus = Boolean(displayStatus && (mode || displayStatus.key !== placeholder || displayStatus.detail));
    status.hidden = !showStatus;
    viewport.update(mode, placeholder, showStatus);
    if (image) image.element.alt = t('preview');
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

  async function preparePreview(code: string, requestSignal: AbortSignal, readOnly: boolean): Promise<Preview> {
    async function readArtifact(format: 'glb' | 'png') {
      requestSignal.throwIfAborted();
      if (isReadOnlyAppView(app) !== readOnly) throw new Error(t('outdated'));
      if (readOnly) return renderHistoryArtifact(code, format, requestSignal);
      const output = await exportArtifact(app, code, format, requestSignal);
      return base64Decoder.fromBase64?.(output.blob) ?? bytesFromBinaryString(atob(output.blob));
    }
    requestSignal.throwIfAborted();
    if (viewport.viewer && !viewport.viewer.available()) viewport.releaseViewer();
    let glbFailure: unknown;
    if (typeof WebGL2RenderingContext !== 'undefined') {
      try {
        const bytes = await readArtifact('glb');
        requestSignal.throwIfAborted();
        const frame = await loadModelFrame(bytes);
        if (requestSignal.aborted) {
          frame.dispose();
          requestSignal.throwIfAborted();
        }
        const target = viewport.ensureViewer();
        if (!target) {
          frame.dispose();
          throw new Error(t('webglUnavailable'));
        }
        return {
          kind: 'mesh',
          show() {
            if (!target.available()) throw new Error(t('webglUnavailable'));
            viewport.canvas.hidden = false;
            target.show(frame);
            releaseImage();
          },
          discard: frame.dispose,
        };
      } catch (error) {
        requestSignal.throwIfAborted();
        if (readOnly && error instanceof HistoryPreviewError && error.kind !== 'export') throw error;
        glbFailure = error;
      }
    }
    try {
      const bytes = await readArtifact('png');
      requestSignal.throwIfAborted();
      if (!isBoundedPreviewPng(bytes)) throw new Error(t('previewError'));
      const url = URL.createObjectURL(new Blob([bytes], { type: modelExportMimeTypes.png }));
      const element = document.createElement('img');
      element.src = url;
      const nextImage = { url, element };
      const abort = () => discardImage(nextImage);
      requestSignal.addEventListener('abort', abort, { once: true });
      try {
        await element.decode();
        requestSignal.throwIfAborted();
      } catch (error) {
        if (!requestSignal.aborted) discardImage(nextImage);
        throw error;
      } finally {
        requestSignal.removeEventListener('abort', abort);
      }
      return {
        kind: 'image',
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
      requestSignal.throwIfAborted();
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
  ) {
    const readOnly = isReadOnlyAppView(app);
    if (readOnly && commit) throw new Error(t('outdated'));
    const controller = new AbortController();
    const requestSignal = AbortSignal.any([signal, controller.signal]);
    const previous = pendingPreview;
    const operation = { controller, readOnly };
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
      if (previewCode === code && (mode === 'image' || viewport.viewer?.available())) {
        commit?.();
        notice(mode === 'image' ? 'staticPreview' : 'ready');
        return;
      }
      notice(readOnly ? 'historyWaiting' : 'waiting');
      const next = await preparePreview(code, requestSignal, readOnly);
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
      previewCode = code;
      commit?.();
      notice(mode === 'mesh' ? 'ready' : 'staticPreview');
    } catch (error) {
      if (!requestSignal.aborted && current()) {
        if (readOnly) notice('historyFailed');
        else notice('failed', error instanceof Error ? error.message : t('previewError'));
      }
      throw error;
    } finally {
      if (pendingPreview === operation) {
        pendingPreview = undefined;
        if (mode !== 'mesh') viewport.releaseViewer();
      }
    }
  }

  input.addEventListener('input', () => {
    changed();
    if (previewCode !== input.value) notice('outdated');
    else notice(mode === 'image' ? 'staticPreview' : 'ready');
  }, { signal: lifetime });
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
      return exportArtifact(app, modelDataSchema.parse({ code }).code, modelExportFormatSchema.parse(format), lifetime);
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
  maxFileBytes: name => name.toLowerCase().endsWith('.sculta') ? MAX_MODEL_CODE_BYTES : MAX_MODEL_MESH_BYTES,
  applySchema: modelApplySchema,
  querySchema: z.strictObject({}),
  async importFile(file, signal) {
    const name = file.name.toLowerCase();
    const extension = MODEL_FILE_EXTENSIONS.find(item => name.endsWith(item));
    if (!extension)
      throw new Error(`${strings.zh.supported} ${strings.en.supported}`);
    if (extension === '.sculta' && file.size > MAX_MODEL_CODE_BYTES)
      throw new Error(`${strings.zh.size} ${strings.en.size}`);
    if (extension !== '.sculta' && file.size > MAX_MODEL_MESH_BYTES)
      throw new Error(`${strings.zh.meshSize} ${strings.en.meshSize}`);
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
