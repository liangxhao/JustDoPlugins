// SPDX-License-Identifier: GPL-3.0-or-later
import { ScultaEngine } from 'sculta-3d/edge';
import wasm from 'sculta-history-wasm';

const MAX_INPUT_BYTES = 24 * 1024;
const MAX_OUTPUT_BYTES = 3 * 1024 * 1024;
const encoder = new TextEncoder();

function report(kind, error) {
  const message = (error instanceof Error ? error.message : 'The history preview could not be generated.')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 400);
  self.postMessage({ type: 'error', kind, message });
}

async function render(data) {
  const { code, format } = data ?? {};
  if (typeof code !== 'string' || !code.trim() || code.includes('\0') || code.length > MAX_INPUT_BYTES ||
      encoder.encode(code).byteLength > MAX_INPUT_BYTES || (format !== 'glb' && format !== 'png')) {
    report('evaluation', new Error('Invalid history preview request.'));
    return;
  }

  let session;
  let operation = 'runtime';
  try {
    const { instance } = await WebAssembly.instantiate(wasm, {});
    session = new ScultaEngine(instance).createSession();
    operation = 'evaluation';
    const result = session.eval(code, { strict: true, unit: 'mm' });
    if (result.ok !== true || result.boolean_approximate !== false)
      throw new Error('Sculta did not confirm valid geometry for the saved script.');
    const header = typeof result.text === 'string' ? result.text.split('\n', 1)[0] : '';
    if (!Object.keys(result.parts ?? {}).length && !/ parts=\d+ insts=[1-9]\d*(?: |$)/.test(header))
      throw new Error('The saved script did not create any model parts or instances.');

    operation = 'export';
    const preview = format === 'glb' ? session.exportSceneBytes('glb') : session.exportScenePngBytes(512, 'iso');
    if (!preview.byteLength || preview.byteLength > MAX_OUTPUT_BYTES)
      throw new Error('The history preview exceeds 3 MiB or contains no geometry.');
    // Sculta's JS API normally returns its own exact copy of the WASM result.
    const bytes = preview.byteOffset === 0 && preview.byteLength === preview.buffer.byteLength
      ? preview.buffer : preview.slice().buffer;
    self.postMessage({ type: 'result', format, bytes }, [bytes]);
  } catch (error) {
    report(error instanceof WebAssembly.RuntimeError ? 'runtime' : operation, error);
  } finally {
    session?.free();
  }
}

self.addEventListener('message', ({ data }) => { void render(data).finally(() => self.close()); }, { once: true });
