import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';
import { chromium } from 'playwright';

import { assertFreshAppBuild } from '../scripts/apps.mjs';
import { listenLoopback } from './loopback-host.mjs';

function addExternalGlbBuffer(bytes) {
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const manifest = JSON.parse(bytes.toString('utf8', 20, jsonEnd));
  manifest.buffers[0].uri = 'https://example.invalid/external.bin';
  const encoded = Buffer.from(JSON.stringify(manifest));
  const padded = Buffer.alloc(Math.ceil(encoded.length / 4) * 4, 0x20);
  encoded.copy(padded);
  const file = Buffer.concat([bytes.subarray(0, 20), padded, bytes.subarray(jsonEnd)]);
  file.writeUInt32LE(file.length, 8);
  file.writeUInt32LE(padded.length, 12);
  return file;
}

test('Sculta renders and updates a model through the App bridge', { timeout: 90000 }, async () => {
  await assertFreshAppBuild('sculta');
  const host = (await build({
    entryPoints: ['tests/host.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
  })).outputFiles[0].text;
  const directory = await mkdtemp(join(tmpdir(), 'sculta-ui-'));
  const client = new Client({ name: 'Sculta browser fixture', version: '1' });
  const delayedCode = 'delayed = box(3, 7, 9)';
  const fileChunkBytes = 1024 * 1024;
  const delayedGlbStarted = Promise.withResolvers();
  const finishDelayedGlb = Promise.withResolvers();
  let browser, server;
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve('plugins/extensions/sculta/dist/server.cjs')],
      env: { PLUGIN_DATA: directory },
      stderr: 'pipe',
    }));
    const code = 'body = box(4, 2, 1)';
    const initial = await client.callTool({ name: 'create_model', arguments: { code, title: 'Test model' } });
    assert.ok(!initial.isError, JSON.stringify(initial));
    const library = await client.callTool({ name: 'open_editor', arguments: {} });
    const resource = await client.readResource({ uri: 'ui://sculta/app.html' });
    const wrapper = resource.contents[0].text;
    const errors = [];
    const pngFallbackCode = 'body = box(8, 2, 3)';
    const fallbackAttempts = [];
    let rejectFallbackGlb = true;
    let invalidPng = true;
    let readOnlyContext = false;
    let savedHistory;
    let theme = 'light';
    const historyReads = [];
    let openedFile;
    const chunksRead = [];
    server = createServer(async (request, response) => {
      try {
        if (request.url === '/') {
          response.setHeader('Content-Type', 'text/html');
          const sandbox = readOnlyContext ? 'allow-scripts' : 'allow-scripts allow-same-origin';
          response.end(`<style>html,body,iframe{height:100%;width:100%;border:0;margin:0}</style><iframe sandbox="${sandbox}"></iframe><script type="module" src="/host.js"></script>`);
        } else if (request.url === '/host.js') {
          response.setHeader('Content-Type', 'application/javascript');
          response.end(host);
        } else if (request.url === '/wrapper') {
          response.setHeader('Content-Type', 'text/html');
          response.end(wrapper);
        } else if (request.url === '/context' || request.url === '/initial') {
          response.setHeader('Content-Type', 'application/json');
          const fileContext = openedFile ? {
            'openai/deepLink': { url: '/workspace-file/' + 'a'.repeat(64) },
            openedFile: { name: openedFile.name, byteLength: openedFile.bytes.length, maxChunkBytes: fileChunkBytes },
          } : {};
          response.end(JSON.stringify(request.url === '/context'
            ? { locale: 'en', theme, 'ui/view-read-only': readOnlyContext, historyDocuments: Boolean(savedHistory), ...fileContext }
            : openedFile ? library : savedHistory?.initial ?? initial));
        } else if (request.url === '/history-document' && savedHistory) {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const params = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          historyReads.push(params);
          assert.equal(params.mode, savedHistory.mode);
          response.setHeader('Content-Type', 'application/json');
          if (params.offset === undefined) {
            response.end(JSON.stringify(savedHistory.document
              ? { status: 'available', document: savedHistory.document }
              : { status: 'unavailable' }));
          } else {
            const { offset, revision } = params;
            assert.equal(revision, savedHistory.document.revision);
            const blob = savedHistory.bytes.subarray(offset, offset + 3 * 1024 * 1024).toString('base64');
            response.end(JSON.stringify({ offset, blob }));
          }
        } else if (request.url === '/opened-file-chunk' && openedFile) {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const { offset, length } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          assert.ok(Number.isInteger(offset) && offset >= 0);
          assert.ok(Number.isInteger(length) && length > 0 && length <= fileChunkBytes);
          assert.ok(offset + length <= openedFile.bytes.length);
          chunksRead.push({ offset, length });
          response.setHeader('Content-Type', 'application/octet-stream');
          response.end(openedFile.bytes.subarray(offset, offset + length));
        } else if (request.url === '/tool') {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (input.name === 'export_model' && input.arguments?.code === delayedCode && input.arguments.format === 'glb') {
            delayedGlbStarted.resolve();
            await finishDelayedGlb.promise;
          }
          const fallback = input.name === 'export_model' && input.arguments?.code === pngFallbackCode;
          if (fallback) fallbackAttempts.push(input.arguments.format);
          const result = fallback && input.arguments.format === 'glb' && rejectFallbackGlb
            ? { isError: true, content: [{ type: 'text', text: 'The engine could not export a GLB.' }] }
            : await client.callTool(input);
          if (fallback && input.arguments.format === 'png' && invalidPng) {
            const bytes = Buffer.from(result.structuredContent.blob, 'base64');
            bytes.writeUInt32BE(0, 16);
            result.structuredContent.blob = bytes.toString('base64');
          }
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify(result));
        } else response.writeHead(404).end();
      } catch (error) {
        errors.push(String(error));
        response.writeHead(500).end();
      }
    });
    await listenLoopback(server);
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
    const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || ['blob:', 'data:'].includes(url.protocol)) {
        await route.continue();
      } else {
        errors.push(`Unexpected public request: ${url.origin}`);
        await route.abort();
      }
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const view = page.frameLocator('iframe').frameLocator('iframe');
    const mesh = view.locator('[data-preview="mesh"] canvas');
    await mesh.waitFor();
    const saveButton = view.getByRole('button', { name: 'Save', exact: true });
    const saveIndicator = () => saveButton.evaluate(button => getComputedStyle(button, '::after').content);
    const saveBackground = () => saveButton.evaluate(button => getComputedStyle(button).backgroundColor);
    assert.equal(await saveIndicator(), 'none');
    const restingBackground = await saveBackground();
    await saveButton.hover();
    assert.notEqual(await saveBackground(), restingBackground, 'Hovering highlights the save icon');
    await page.mouse.move(1, 100);
    assert.equal(await view.locator('#status [data-read-only-indicator]').count(), 0);
    const mode3d = view.getByRole('button', { name: 'Interactive 3D' });
    const modeImage = view.getByRole('button', { name: 'Static image' });
    assert.equal(await mode3d.getAttribute('aria-pressed'), 'true');
    assert.equal(await view.locator('.sculta-stage').getAttribute('data-layout'), 'single');
    const frameImage = async (canvas = mesh) => {
      await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return canvas.screenshot();
    };
    const pixelDifference = (first, second) => page.evaluate(async encoded => {
      async function pixels(value) {
        const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const { width, height } = image;
        const context = new OffscreenCanvas(width, height).getContext('2d');
        context.drawImage(image, 0, 0);
        image.close();
        return { width, height, data: context.getImageData(0, 0, width, height).data };
      }
      const [a, b] = await Promise.all(encoded.map(pixels));
      if (a.width !== b.width || a.height !== b.height) return 1;
      let changed = 0;
      for (let offset = 0; offset < a.data.length; offset += 4) {
        if (Math.max(
          Math.abs(a.data[offset] - b.data[offset]),
          Math.abs(a.data[offset + 1] - b.data[offset + 1]),
          Math.abs(a.data[offset + 2] - b.data[offset + 2]),
        ) > 16) changed++;
      }
      return changed / (a.width * a.height);
    }, [first.toString('base64'), second.toString('base64')]);
    const assertFrameRestored = async (baseline, message, tolerance = 0.02) => {
      let difference;
      for (let frame = 0; frame < 3; frame++) {
        difference = await pixelDifference(baseline, await frameImage());
        if (difference < tolerance) return;
      }
      assert.fail(`${message} (${difference} changed-pixel ratio)`);
    };
    const beforeOrbit = await frameImage();
    await view.locator('[data-preview="mesh"]').press('ArrowRight');
    assert.equal((await frameImage()).equals(beforeOrbit), false, 'Orbit changes the rendered frame');

    const editor = view.getByRole('textbox', { name: 'Model script' });
    const collapsedToggle = view.getByRole('button', { name: 'Show script' });
    assert.equal(await collapsedToggle.getAttribute('aria-expanded'), 'false');
    for (const [name, control] of [
      ['Show script', collapsedToggle], ['Static image', modeImage],
      ['Grid', view.getByRole('button', { name: 'Grid', exact: true })],
      ['Wireframe', view.getByRole('button', { name: 'Wireframe' })],
      ['Fit view', view.getByRole('button', { name: 'Fit view' })],
    ]) {
      assert.equal(await control.getAttribute('title'), name);
      assert.equal(await control.locator('svg').getAttribute('aria-hidden'), 'true');
      assert.equal((await control.innerText()).trim(), '', `${name} is an icon control`);
    }
    assert.equal(await view.locator('.sculta-source').count(), 1);
    assert.equal(await view.locator('.sculta-source').isVisible(), false);
    const mirror = view.locator('.sculta-script-highlight');
    const lineNumbers = view.locator('.sculta-script-gutter [data-line]');
    assert.equal(await mirror.textContent(), '', 'The closed editor does not build a syntax mirror');
    assert.equal(await lineNumbers.count(), 0);
    const collapsedBounds = await mesh.boundingBox();
    await collapsedToggle.press('Enter');
    await editor.waitFor({ state: 'visible' });
    assert.equal(await view.getByRole('button', { name: 'Hide script' }).getAttribute('title'), 'Hide script');
    assert.equal(await view.getByRole('button', { name: 'Generate preview' }).locator('svg').count(), 1);
    assert.ok((await mesh.boundingBox()).width < collapsedBounds.width, 'The default view gives the model the full width');
    assert.equal(await mirror.getAttribute('aria-hidden'), 'true');
    assert.equal(await mirror.textContent(), code);
    assert.equal(await mirror.locator('[data-token="identifier"]').count(), 0);
    assert.equal(await mirror.locator('[data-token="function"]').textContent(), 'box');
    assert.deepEqual(await mirror.locator('[data-token="number"]').allTextContents(), ['4', '2', '1']);
    const lightFunctionColor = await mirror.locator('[data-token="function"]').evaluate(element => getComputedStyle(element).color);
    const appTool = (name, args = {}) =>
      page.evaluate(params => globalThis.bridge.callTool(params), { name, arguments: args });
    const beforeViewControls = await page.evaluate(() => globalThis.nativeToolAttempts);
    const directions = view.getByRole('combobox', { name: 'View direction' });
    assert.equal(await directions.getAttribute('title'), 'View direction');
    await directions.press('ArrowDown');
    await view.locator('.sculta-stage[data-layout="quad"]').waitFor();
    await directions.selectOption('single');
    await directions.selectOption('front');
    const front = await frameImage();
    await directions.selectOption('top');
    const top = await frameImage();
    assert.equal(top.equals(front), false, 'The top view renders the model from a different direction');
    assert.equal(await directions.inputValue(), '', 'The selector is a command menu for an orbitable view');
    const wireframe = view.getByRole('button', { name: 'Wireframe' });
    await wireframe.press('Space');
    assert.equal(await wireframe.getAttribute('aria-pressed'), 'true');
    const wireframeDifference = await pixelDifference(top, await frameImage());
    assert.ok(wireframeDifference > 0.04, 'Wireframe changes the rendered surface');
    await wireframe.press('Space');
    assert.equal(await wireframe.getAttribute('aria-pressed'), 'false');
    await assertFrameRestored(top, 'Disabling wireframe restores the shaded view', Math.min(0.02, wireframeDifference / 3));

    const grid = view.getByRole('button', { name: 'Grid', exact: true });
    await grid.press('Space');
    assert.equal(await grid.getAttribute('aria-pressed'), 'true');
    await view.locator('.sculta-stage[data-grid]').waitFor();
    assert.ok(await pixelDifference(top, await frameImage()) > 0.004, 'The optional visual grid changes the backdrop');
    await grid.press('Space');

    const zoomIn = view.getByRole('button', { name: 'Zoom in', exact: true });
    await zoomIn.click();
    const parked = await frameImage();
    await directions.selectOption('quad');
    const quad = view.locator('.sculta-stage[data-layout="quad"]');
    await quad.waitFor();
    assert.equal(await quad.locator('[data-quad-view]').count(), 4);
    assert.equal(await zoomIn.isDisabled(), true);
    await quad.evaluate(element => { element.style.background = '#ff00bf'; });
    const quadFrame = await frameImage();
    await quad.evaluate(element => { element.style.removeProperty('background'); });
    const coverage = await page.evaluate(async encoded => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const { width, height } = image;
      const context = new OffscreenCanvas(width, height).getContext('2d');
      context.drawImage(image, 0, 0);
      image.close();
      const { data } = context.getImageData(0, 0, width, height);
      const panes = [];
      for (const top of [0, Math.floor(height / 2)]) for (const left of [0, Math.floor(width / 2)]) {
        let geometry = 0;
        for (let y = top + Math.floor(height / 10); y < top + height / 2 - 5; y++) {
          for (let x = left + 5; x < left + width / 2 - 5; x++) {
            const offset = (y * width + x) * 4;
            if (Math.abs(data[offset] - 255) + data[offset + 1] + Math.abs(data[offset + 2] - 191) > 55)
              geometry++;
          }
        }
        panes.push(geometry / (width * height / 4));
      }
      return panes;
    }, quadFrame.toString('base64'));
    assert.ok(coverage.every(fraction => fraction > 0.025), `Each pane renders geometry (${coverage})`);
    await directions.selectOption('single');
    await quad.waitFor({ state: 'hidden' });
    assert.equal(await zoomIn.isEnabled(), true);
    await assertFrameRestored(parked, 'Leaving four views preserves the parked single view and zoom');
    await directions.selectOption('quad');
    await quad.getByRole('button', { name: 'Right', exact: true }).press('Enter');
    assert.equal(await directions.inputValue(), '');
    assert.equal(await view.locator('.sculta-stage').evaluate(element => element === document.activeElement), true);
    assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), beforeViewControls);

    await mesh.evaluate(canvas => { canvas.dataset.scultaBrowserProbe = 'same-canvas'; });
    for (const { width, reducedMotion, grows } of [
      { width: 1200, reducedMotion: 'no-preference', grows: 'width' },
      { width: 360, reducedMotion: 'reduce', grows: 'height' },
    ]) {
      await page.setViewportSize({ width, height: 700 });
      await page.emulateMedia({ reducedMotion });
      assert.ok(await mode3d.isVisible() && await modeImage.isVisible());
      assert.ok(await view.locator('.sculta-preview-bar').evaluate(bar => bar.scrollWidth <= bar.clientWidth));
      const draft = `${code}\n${`# ${reducedMotion} 中文 <script> ${'indent '.repeat(30)}\n`.repeat(32)}`;
      await editor.fill(draft);
      assert.equal(await mirror.textContent(), draft);
      assert.equal(await mirror.locator('[data-token="comment"]').count(), 32);
      assert.equal(await mirror.locator('script').count(), 0);
      const activeLine = view.locator('.sculta-script-gutter [data-line="2"][data-active]');
      await editor.press('Control+Home');
      await editor.press('ArrowDown');
      await activeLine.waitFor({ state: 'visible' });
      await editor.evaluate(input => { input.setSelectionRange(1, 7, 'backward'); });
      const beforeQuery = (await appTool('model_query')).structuredContent;
      const beforeCollapse = await frameImage();
      const openingBounds = await mesh.boundingBox();
      const callsBeforeCollapse = await page.evaluate(() => globalThis.nativeToolAttempts);
      const beforeScroll = await editor.evaluate(input => {
        input.scrollTop = input.scrollHeight;
        input.scrollLeft = input.scrollWidth;
        return [input.scrollLeft, input.scrollTop];
      });
      await view.getByRole('button', { name: 'Hide script' }).press('Enter');
      const showScript = view.getByRole('button', { name: 'Show script' });
      assert.equal(await showScript.getAttribute('aria-expanded'), 'false');
      await editor.waitFor({ state: 'hidden' });
      await mirror.locator('[data-token]').first().waitFor({ state: 'detached' });
      assert.equal(await mirror.textContent(), '', 'Collapsing frees the highlighted text nodes');
      assert.equal(await lineNumbers.count(), 0, 'Collapsing frees the line number nodes');
      assert.ok((await mesh.boundingBox())[grows] > openingBounds[grows]);
      assert.match(await view.locator('.sculta-preview-footer .sculta-status').innerText(), /Script changed/);
      assert.equal(await mesh.getAttribute('data-sculta-browser-probe'), 'same-canvas');
      assert.equal((await appTool('model_query')).structuredContent.contentStamp, beforeQuery.contentStamp);
      await showScript.press('Space');
      assert.equal(await view.getByRole('button', { name: 'Hide script' }).getAttribute('aria-expanded'), 'true');
      assert.equal(await editor.inputValue(), draft);
      await mirror.locator('[data-token="comment"]').first().waitFor({ state: 'attached' });
      assert.equal(await mirror.textContent(), draft);
      assert.deepEqual(await editor.evaluate(input => [input.selectionStart, input.selectionEnd, input.selectionDirection]),
        [1, 7, 'backward']);
      assert.deepEqual(await editor.evaluate(input => [input.scrollLeft, input.scrollTop]), beforeScroll);
      await assertFrameRestored(beforeCollapse, 'The expanded canvas keeps the same camera angle');
      assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), callsBeforeCollapse);
    }
    await page.setViewportSize({ width: 1200, height: 700 });

    await editor.evaluate(input => { input.scrollTop = input.scrollHeight; input.scrollLeft = input.scrollWidth; });
    const editorScroll = await editor.evaluate(input => [input.scrollLeft, input.scrollTop]);
    assert.ok(editorScroll.every(offset => offset > 0));
    await mirror.evaluate(async (element, expected) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        if (element.scrollLeft === expected[0] && element.scrollTop === expected[1]) return;
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      throw new Error('The highlighted text did not follow the editor scroll');
    }, editorScroll);

    const failedCode = 'broken = not_a_sculta_function(1)';
    await editor.fill(failedCode);
    await view.getByRole('button', { name: 'Generate preview' }).click();
    await view.locator('.sculta-status[data-error]').waitFor();
    assert.equal(await editor.inputValue(), failedCode, 'A failed build preserves the draft');
    assert.ok(await mesh.isVisible(), 'A failed build preserves the last successful model');

    await editor.fill('');
    const emptyDraft = await appTool('model_query');
    assert.ok(!emptyDraft.isError, JSON.stringify(emptyDraft));
    assert.equal(emptyDraft.structuredContent.code, '');
    const scriptComments = '# Keep the current scripted model dimensions.\n'.repeat(600);
    const longCode = `${code}\n${scriptComments}`;
    assert.ok(Buffer.byteLength(longCode) > 24 * 1024);
    await editor.fill(longCode);
    const snapshot = (await appTool('model_snapshot')).structuredContent;
    assert.equal(snapshot.documentId, initial.structuredContent.id);
    assert.equal(snapshot.scriptTruncated, true);
    assert.match(snapshot.scriptReader, /model_query/);
    const query = await appTool('model_query');
    assert.ok(!query.isError, JSON.stringify(query));
    assert.equal(query.structuredContent.documentId, snapshot.documentId);
    assert.equal(query.structuredContent.contentStamp, snapshot.contentStamp);
    assert.equal(query.structuredContent.code, longCode);
    const nextCode = `body = box(6, 3, 2)\n${scriptComments}`;
    const applied = await appTool('model_apply', {
      documentId: snapshot.documentId,
      baseContentStamp: query.structuredContent.contentStamp,
      operationId: crypto.randomUUID(),
      patch: { code: nextCode },
    });
    assert.ok(!applied.isError, JSON.stringify(applied));
    assert.equal(await editor.inputValue(), nextCode);
    assert.equal(await mirror.textContent(), nextCode, 'Model changes refresh the displayed highlighting');
    await view.locator('.sculta-status').filter({ hasText: 'Preview updated' }).waitFor();
    assert.notEqual(await saveIndicator(), 'none', 'Unsaved changes display the indicator');
    await saveButton.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await saveButton.evaluate(button => button.matches(':focus-visible')), true);
    await page.keyboard.press('Enter');
    await view.locator('#status').filter({ hasText: /^Saved$/ }).waitFor();
    assert.equal(await saveIndicator(), 'none', 'Saving clears the indicator');
    const { structuredContent: saved } = await client.callTool({
      name: 'read_document', arguments: { id: snapshot.documentId },
    });
    assert.equal(saved.data.code, nextCode);
    assert.equal(saved.revision, initial.structuredContent.revision + 1);

    await view.locator('[data-export-format]').selectOption('glb');
    await view.locator('button[data-action="export"]').click();
    const download = await page.waitForFunction(() => globalThis.download).then(handle => handle.jsonValue());
    const artifact = download.contents[0].resource;
    assert.equal(artifact.uri, 'file:///Test%20model.glb');
    assert.equal(artifact.mimeType, 'model/gltf-binary');
    assert.equal(Buffer.from(artifact.blob, 'base64').subarray(0, 4).toString('ascii'), 'glTF');
    await view.getByRole('textbox', { name: 'Document title' }).fill('Test model.step');
    await view.locator('[data-export-format]').selectOption('step');
    await view.locator('button[data-action="export"]').click();
    const step = await page.waitForFunction(() => {
      const resource = globalThis.download?.contents?.[0]?.resource;
      return resource?.uri === 'file:///Test%20model.step' && resource;
    }).then(handle => handle.jsonValue());
    assert.equal(step.mimeType, 'model/step');
    assert.match(Buffer.from(step.blob, 'base64').toString('utf8'), /^ISO-10303-21;/);

    const assembly = Array.from({ length: 28 }, (_, index) =>
      `body${index} = sphere(10, segs=128, rings=32, at=(${index * 30},0,0))`).join('\n');
    await editor.fill(assembly);
    await view.locator('[data-export-format]').selectOption('stl');
    await view.locator('button[data-action="export"]').click();
    const stlFile = await page.waitForFunction(() => {
      const resource = globalThis.download?.contents?.[0]?.resource;
      return resource?.uri.endsWith('.stl') && resource;
    }).then(handle => handle.jsonValue());
    const stl = Buffer.from(stlFile.blob, 'base64');
    assert.ok(stlFile.blob.length > 10 * 1024 * 1024);
    assert.ok(stl.byteLength > 3 * 1024 * 1024);
    assert.equal(stl.byteLength, 84 + 50 * stl.readUInt32LE(80));

    await editor.fill(pngFallbackCode);
    await mesh.evaluate(canvas => {
      const win = canvas.ownerDocument.defaultView;
      const decode = win.HTMLImageElement.prototype.decode;
      win.scultaDecodeCalls = 0;
      win.HTMLImageElement.prototype.decode = function (...args) {
        win.scultaDecodeCalls++;
        return decode.apply(this, args);
      };
    });
    await editor.press('Control+Enter');
    await view.locator('.sculta-status[data-error]').waitFor();
    assert.equal(await mesh.evaluate(canvas => canvas.ownerDocument.defaultView.scultaDecodeCalls), 0,
      'Rejects invalid PNG dimensions before decoding and keeps the current mesh');
    invalidPng = false;
    await editor.press('Control+Enter');
    const png = view.locator('[data-preview="image"] img');
    await png.waitFor();
    assert.ok(await png.evaluate(element => element.naturalWidth > 0));
    assert.equal(await view.locator('.sculta-stage canvas').count(), 0, 'Static previews release the WebGL canvas');
    assert.equal(await directions.isVisible(), false, 'Static image fallback hides the live view controls');
    await view.getByRole('button', { name: 'Hide script' }).click();
    assert.ok(await png.isVisible());
    assert.match(await view.locator('.sculta-preview-footer .sculta-status').innerText(), /static preview/);
    assert.deepEqual(fallbackAttempts, ['glb', 'png', 'glb', 'png']);

    assert.equal(await modeImage.getAttribute('aria-pressed'), 'true');
    await mode3d.click();
    await view.locator('.sculta-status[data-error]').waitFor();
    assert.ok(await png.isVisible(), 'A failed 3D retry keeps the current image');
    assert.deepEqual(fallbackAttempts, ['glb', 'png', 'glb', 'png', 'glb']);
    rejectFallbackGlb = false;
    await mode3d.press('Space');
    await mesh.waitFor();
    await png.waitFor({ state: 'detached' });
    assert.equal(await directions.isVisible(), true, 'Retrying the unchanged model restores the 3D controls');
    assert.equal(await mode3d.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(fallbackAttempts, ['glb', 'png', 'glb', 'png', 'glb', 'glb']);

    await modeImage.click();
    await png.waitFor();
    await mesh.waitFor({ state: 'detached' });
    assert.equal(await modeImage.getAttribute('aria-pressed'), 'true');
    await mode3d.click();
    await mesh.waitFor();
    await png.waitFor({ state: 'detached' });

    await view.getByRole('button', { name: 'Show script' }).click();
    assert.equal(await editor.inputValue(), pngFallbackCode);
    const lantern = [
      'base = cyl(25, 4, segs=64) | mat("base", color=(0.7,0.1,0.04))',
      'lens = cyl(12, 16) | move(0,0,34) | mat("glass", color=(0.43,0.67,1.0), transmission=0.85, ior=1.46)',
      'bulb = sphere(5) | move(0,0,32) | mat("light", emissive=(1,0.8,0.1), emissive_strength=3)',
    ].join('\n');
    await editor.fill(lantern);
    await editor.press('Control+Enter');
    await view.locator('.sculta-status[data-ready]').waitFor();
    assert.ok(await mesh.isVisible(), 'Sculta glass and emissive materials retain the interactive model');
    const lanternFrame = await frameImage();
    await view.locator('.sculta-stage').press('ArrowRight');
    assert.equal((await frameImage()).equals(lanternFrame), false, 'The glass model can orbit');

    const beforeContextLoss = await frameImage();
    const callsBeforeLoss = await page.evaluate(() => globalThis.nativeToolAttempts);
    const stage = view.locator('.sculta-stage');
    await mesh.evaluate(canvas => {
      const extension = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      canvas.restoreTestContext = () => extension.restoreContext();
      canvas.dataset.restoreProbe = 'same-view';
      extension.loseContext();
    });
    const outage = stage.getByRole('status').filter({ hasText: '3D rendering paused' });
    await outage.waitFor();
    assert.equal(await directions.isVisible(), false);
    assert.equal(await view.locator('.sculta-status[data-ready]').isVisible(), false);
    assert.ok(await mode3d.isEnabled() && await modeImage.isEnabled());
    await editor.fill(delayedCode);
    await editor.press('Control+Enter');
    await delayedGlbStarted.promise;
    await editor.evaluate((input, original) => {
      input.value = original;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, lantern);
    finishDelayedGlb.resolve();
    await view.locator('[data-preview-mode="mesh"]:enabled').waitFor();
    assert.equal(await mesh.count(), 1);
    assert.equal(await mesh.getAttribute('data-restore-probe'), 'same-view', 'A stale export leaves the recoverable canvas intact');
    assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), callsBeforeLoss + 1);
    await page.setViewportSize({ width: 1100, height: 690 });
    assert.ok(await outage.isVisible());
    await page.setViewportSize({ width: 1200, height: 700 });
    await mesh.evaluate(canvas => canvas.restoreTestContext());
    await outage.waitFor({ state: 'hidden' });
    assert.equal(await mesh.getAttribute('data-restore-probe'), 'same-view');
    assert.ok(await directions.isVisible());
    await assertFrameRestored(beforeContextLoss, 'WebGL recovery redraws the model from the original camera');
    assert.equal(await page.evaluate(() => globalThis.nativeToolAttempts), callsBeforeLoss + 1);

    await page.evaluate(() => globalThis.bridge.teardownResource({}));
    await mesh.waitFor({ state: 'detached' });
    await page.close();

    readOnlyContext = true;
    theme = 'dark';
    async function assertHistoryAuthorities(page) {
      assert.deepEqual(await page.evaluate(() => [globalThis.nativeToolAttempts, globalThis.modelContextAttempts]), [0, 0]);
    }
    const history = await context.newPage();
    history.on('pageerror', error => errors.push(error.message));
    await history.goto(`http://127.0.0.1:${server.address().port}`);
    const historyView = history.frameLocator('iframe').frameLocator('iframe');
    const historicalScript = historyView.getByRole('textbox', { name: 'Model script' });
    const openHistoricalScript = historyView.getByRole('button', { name: 'Show script' });
    assert.equal(await openHistoricalScript.getAttribute('aria-expanded'), 'false');
    assert.equal(await historyView.locator('.sculta-source').isVisible(), false);
    await openHistoricalScript.press('Space');
    assert.equal(await historicalScript.inputValue(), code);
    assert.equal(await historicalScript.isEditable(), false);
    const historyFunctionColor = await historyView.locator('.sculta-script-highlight [data-token="function"]')
      .evaluate(element => getComputedStyle(element).color);
    assert.notEqual(historyFunctionColor, lightFunctionColor, 'Read-only source uses the dark highlighting palette');
    assert.equal(await historyView.getByRole('button', { name: 'Save', exact: true }).isEnabled(), false);
    assert.equal(await historyView.getByRole('button', { name: 'Generate preview' }).isVisible(), false);
    const historyMesh = historyView.locator('[data-preview="mesh"] canvas');
    await historyMesh.waitFor();
    const readOnlyStatus = historyView.locator('#status');
    const lock = readOnlyStatus.getByRole('img', { name: 'Read-only' });
    await lock.waitFor();
    assert.equal(await readOnlyStatus.textContent(), '');
    assert.equal(await lock.getAttribute('title'), 'Read-only');
    await history.evaluate(() => globalThis.bridge.setHostContext({ locale: 'zh-CN' }));
    await readOnlyStatus.getByRole('img', { name: '只读预览' }).waitFor();
    await history.evaluate(() => globalThis.bridge.setHostContext({ locale: 'en' }));
    await lock.waitFor();
    const beforeHistoryOrbit = await frameImage(historyMesh);
    await historyView.locator('[data-preview="mesh"]').press('ArrowRight');
    assert.ok(!(await frameImage(historyMesh)).equals(beforeHistoryOrbit), 'The restored model can be orbited');
    await historyView.getByRole('button', { name: 'Hide script' }).click();
    await historicalScript.waitFor({ state: 'hidden' });
    await historyView.getByRole('button', { name: 'Show script' }).click();
    assert.equal(await historicalScript.inputValue(), code);
    await assertHistoryAuthorities(history);
    await history.evaluate(() => globalThis.bridge.teardownResource({}));
    await historyMesh.waitFor({ state: 'detached' });
    await history.close();
    theme = 'light';

    const historyComments = '# 保留已保存的模型脚本\n'.repeat(800);
    const originalCode = `plate = box(2, 3, 4)\n${historyComments}`;
    assert.ok(Buffer.byteLength(originalCode) > 24 * 1024);
    const largeSnapshot = await client.callTool({
      name: 'create_model', arguments: { code: originalCode, title: 'Archived model' },
    });
    assert.ok(!largeSnapshot.isError, JSON.stringify(largeSnapshot));
    assert.equal(largeSnapshot.structuredContent.data, undefined, 'A large history result only has a document reference');
    assert.equal(largeSnapshot.structuredContent.historySnapshot, 1);
    const { id, revision: initialRevision } = largeSnapshot.structuredContent;
    const latestCode = `units("in")\nbeam = box(9, 2, 1)\n${historyComments}`;
    const replacement = await client.callTool({
      name: 'replace_model', arguments: { id, expectedRevision: initialRevision, code: latestCode },
    });
    assert.ok(!replacement.isError, JSON.stringify(replacement));
    const latest = await client.callTool({ name: 'read_document', arguments: { id } });
    assert.ok(!latest.isError, JSON.stringify(latest));
    const { data, ...historyDocument } = latest.structuredContent;
    assert.equal(data.code, latestCode);
    const archivedBytes = Buffer.from(JSON.stringify({ code: originalCode }));
    const { historySnapshot: _, ...legacyReference } = largeSnapshot.structuredContent;
    savedHistory = {
      initial: largeSnapshot,
      mode: 'original',
      document: { ...legacyReference, dataBytes: archivedBytes.length },
      bytes: archivedBytes,
    };
    const exactHistory = await context.newPage();
    exactHistory.on('pageerror', error => errors.push(error.message));
    await exactHistory.goto(`http://127.0.0.1:${server.address().port}`);
    const exactHistoryView = exactHistory.frameLocator('iframe').frameLocator('iframe');
    await exactHistoryView.locator('[data-preview="mesh"] canvas').waitFor();
    assert.equal(await exactHistoryView.locator('.sculta-source').isVisible(), false);
    await exactHistoryView.getByRole('button', { name: 'Show script' }).click();
    const exactScript = exactHistoryView.getByRole('textbox', { name: 'Model script' });
    assert.equal(await exactScript.inputValue(), originalCode);
    assert.equal(await exactScript.isEditable(), false);
    assert.equal(await exactHistoryView.locator('.history-result').isVisible(), false);
    assert.deepEqual(historyReads.splice(0), [{ mode: 'original' }, { mode: 'original', revision: initialRevision, offset: 0 }]);
    await assertHistoryAuthorities(exactHistory);
    await exactHistory.evaluate(() => globalThis.bridge.teardownResource({}));
    await exactScript.waitFor({ state: 'detached' });

    savedHistory = { initial: largeSnapshot, mode: 'original' };
    await exactHistory.reload();
    await exactHistoryView.locator('.history-result p').filter({ hasText: /original saved version for this card could not be found/i }).waitFor();
    assert.equal(await exactHistoryView.locator('textarea').count(), 0);
    assert.deepEqual(historyReads.splice(0), [{ mode: 'original' }]);
    await assertHistoryAuthorities(exactHistory);
    await exactHistory.close();

    const historyBytes = Buffer.from(JSON.stringify(data));
    savedHistory = {
      initial: { ...largeSnapshot, structuredContent: legacyReference },
      mode: 'latest',
      document: { ...historyDocument, dataBytes: historyBytes.length },
      bytes: historyBytes,
    };
    const latestHistory = await context.newPage();
    latestHistory.on('pageerror', error => errors.push(error.message));
    await latestHistory.goto(`http://127.0.0.1:${server.address().port}`);
    const latestHistoryView = latestHistory.frameLocator('iframe').frameLocator('iframe');
    await latestHistoryView.getByRole('button', { name: 'Show script' }).click();
    const latestHistoryScript = latestHistoryView.getByRole('textbox', { name: 'Model script' });
    assert.equal(await latestHistoryScript.inputValue(), latestCode);
    assert.equal(await latestHistoryScript.isEditable(), false);
    await latestHistoryView.locator('.history-result p').filter({ hasText: /current saved version/i }).waitFor();
    const latestHistoryMesh = latestHistoryView.locator('[data-preview="mesh"] canvas');
    await latestHistoryMesh.waitFor();
    assert.deepEqual(historyReads, [{ mode: 'latest' }, { mode: 'latest', revision: historyDocument.revision, offset: 0 }]);
    await assertHistoryAuthorities(latestHistory);
    await latestHistory.evaluate(() => globalThis.bridge.teardownResource({}));
    await latestHistoryMesh.waitFor({ state: 'detached' });
    await latestHistory.close();
    savedHistory = undefined;

    const staticHistory = await context.newPage();
    staticHistory.on('pageerror', error => errors.push(error.message));
    await staticHistory.addInitScript(() => {
      window.scultaWebglDisabled = true;
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return type === 'webgl2' && window.scultaWebglDisabled ? null : getContext.call(this, type, ...args);
      };
    });
    await staticHistory.goto(`http://127.0.0.1:${server.address().port}`);
    const staticHistoryView = staticHistory.frameLocator('iframe').frameLocator('iframe');
    const staticPreview = staticHistoryView.locator('[data-preview="image"] img');
    await staticPreview.waitFor();
    assert.ok(await staticPreview.evaluate(element => element.naturalWidth > 0));
    assert.match(await staticHistoryView.locator('.sculta-status').innerText(), /WebGL 2 is unavailable/);
    const restore3d = staticHistoryView.getByRole('button', { name: 'Interactive 3D' });
    await restore3d.click();
    await staticHistoryView.locator('.sculta-status[data-error]').waitFor();
    assert.ok(await staticPreview.isVisible());
    await staticHistoryView.getByRole('button', { name: 'Show script' }).click();
    assert.equal(await staticHistoryView.getByRole('textbox', { name: 'Model script' }).inputValue(), code);
    await staticPreview.evaluate(image => { image.ownerDocument.defaultView.scultaWebglDisabled = false; });
    await restore3d.click();
    const recoveredMesh = staticHistoryView.locator('[data-preview="mesh"] canvas');
    await recoveredMesh.waitFor();
    await staticPreview.waitFor({ state: 'detached' });
    await assertHistoryAuthorities(staticHistory);
    await staticHistory.evaluate(() => globalThis.bridge.teardownResource({}));
    await recoveredMesh.waitFor({ state: 'detached' });
    await staticHistory.close();

    const abandonedHistory = await context.newPage();
    abandonedHistory.on('pageerror', error => errors.push(error.message));
    await abandonedHistory.addInitScript(() => {
      const RealWorker = window.Worker;
      const activity = globalThis.historyWorkerActivity = { started: 0, terminated: 0 };
      window.Worker = class extends RealWorker {
        constructor(...args) {
          super(...args);
          activity.started++;
        }
        postMessage() {} // Hold the preview request until the App is torn down.
        terminate() {
          activity.terminated++;
          super.terminate();
        }
      };
    });
    await abandonedHistory.goto(`http://127.0.0.1:${server.address().port}`);
    const abandonedView = abandonedHistory.frameLocator('iframe').frameLocator('iframe');
    const restoring = abandonedView.locator('.sculta-placeholder').filter({ hasText: /restoring the 3d preview/i });
    await restoring.waitFor();
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await abandonedHistory.emulateMedia({ reducedMotion });
      const running = await restoring.evaluate(async element => {
        const animation = element.getAnimations({ subtree: true }).find(item => item.animationName === 'sculta-preview-spin');
        if (!animation) return false;
        await animation.ready;
        const start = animation.currentTime;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return animation.currentTime > start;
      });
      assert.ok(running, `Restoring preview animates with ${reducedMotion}`);
    }
    await abandonedView.getByRole('button', { name: 'Show script' }).click();
    const unblockedScript = abandonedView.getByRole('textbox', { name: 'Model script' });
    assert.ok(await unblockedScript.isVisible(), 'The script appears before the history worker completes');
    assert.equal(await unblockedScript.inputValue(), code);
    await abandonedHistory.evaluate(() => globalThis.bridge.teardownResource({}));
    await unblockedScript.waitFor({ state: 'detached' });
    assert.deepEqual(await abandonedView.locator('html').evaluate(() => globalThis.historyWorkerActivity),
      { started: 1, terminated: 1 });
    await assertHistoryAuthorities(abandonedHistory);
    await abandonedHistory.close();
    readOnlyContext = false;

    const glb = Buffer.from(artifact.blob, 'base64');
    const ascii = Buffer.from('solid triangle\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 3 0 0\nvertex 0 4 0\nendloop\nendfacet\nendsolid triangle\n');
    const filePage = await context.newPage();
    filePage.on('pageerror', error => errors.push(error.message));
    const fileView = filePage.frameLocator('iframe').frameLocator('iframe');
    async function openWorkspaceFile(name, bytes) {
      chunksRead.length = 0;
      openedFile = { name, bytes };
      await filePage.goto(`http://127.0.0.1:${server.address().port}`);
    }
    for (const [name, bytes] of [['local.glb', glb], ['local.stl', stl], ['triangle.stl', ascii]]) {
      await openWorkspaceFile(name, bytes);
      const fileMesh = fileView.locator('[data-file-preview] [data-preview="mesh"] canvas');
      await fileMesh.waitFor();
      assert.ok((await fileMesh.boundingBox()).height > 200);
      const camera = fileView.getByRole('combobox', { name: 'View direction' });
      await camera.selectOption('top');
      assert.equal(await filePage.evaluate(() => globalThis.nativeToolAttempts), 0);
      assert.equal(await fileView.locator('button[data-action="save"]').isVisible(), false);
      assert.equal(await fileView.locator('textarea').count(), 0);
      assert.equal(chunksRead.reduce((total, chunk) => total + chunk.length, 0), bytes.length);
      await filePage.evaluate(() => globalThis.bridge.teardownResource({}));
      await fileMesh.waitFor({ state: 'detached' });
    }
    await openWorkspaceFile('untrusted.glb', addExternalGlbBuffer(glb));
    await fileView.locator('.file-open-error').filter({ hasText: 'Unable to preview this GLB' }).waitFor();
    assert.equal(await fileView.locator('[data-file-preview] canvas').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    finishDelayedGlb.resolve();
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
