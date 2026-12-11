import perspective, { type Client } from '@perspective-dev/client';
import migrateWasm from '@perspective-dev/client/dist/wasm/perspective-migrate.wasm';
import serverWasm from '@perspective-dev/server/dist/wasm/perspective-server.wasm';
import '@perspective-dev/viewer';
import viewerWasm from '@perspective-dev/viewer/dist/wasm/perspective-viewer.wasm';

// The browser build embeds the classic script from the pinned client package.
declare const PERSPECTIVE_ENGINE_WORKER_SOURCE: string;
const STARTUP_TIMEOUT_MS = 15000;
const bytes = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer;
let engineReady: ReturnType<typeof perspective.init> | undefined;

const startupTimeout = (zh: boolean) => new Error(
  zh ? '本地分析引擎启动超时。' : 'The local analysis engine took too long to start.',
);

export async function initializePerspective(signal: AbortSignal, zh: boolean) {
  signal.throwIfAborted();
  const pending = engineReady ??= perspective.init({
    server: bytes(serverWasm),
    viewer: bytes(viewerWasm),
    migrate: bytes(migrateWasm),
  });
  const listeners = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stop = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { signal: listeners.signal });
      timer = setTimeout(() => reject(startupTimeout(zh)), STARTUP_TIMEOUT_MS);
    });
    await Promise.race([pending, stop]);
    signal.throwIfAborted();
  } finally {
    listeners.abort();
    clearTimeout(timer);
  }
}

export async function startPerspectiveWorker(
  signal: AbortSignal,
  zh = navigator.language.startsWith('zh'),
): Promise<Client> {
  await initializePerspective(signal, zh);
  signal.throwIfAborted();
  const listeners = new AbortController();
  const source = new Blob([PERSPECTIVE_ENGINE_WORKER_SOURCE], { type: 'text/javascript' });
  const url = URL.createObjectURL(source);
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A sandboxed app inherits its ancestor's opaque origin. Chromium can
    // start a classic Worker from its local blob:null URL in that context.
    const engine = new Worker(url, { type: 'classic', name: 'perspective-server' });
    worker = engine;
    const failure = new Promise<never>((_, reject) => {
      const startupFailed = () => reject(new Error(
        zh ? '无法启动本地分析引擎。' : 'Could not start the local analysis engine.',
      ));
      const options = { signal: listeners.signal };
      engine.addEventListener('error', startupFailed, options);
      engine.addEventListener('messageerror', startupFailed, options);
      signal.addEventListener('abort', () => reject(signal.reason), options);
      timer = setTimeout(() => reject(startupTimeout(zh)), STARTUP_TIMEOUT_MS);
    });
    const client = await Promise.race([perspective.worker(Promise.resolve(engine)), failure]);
    signal.throwIfAborted();
    return client;
  } catch (error) {
    worker?.terminate();
    throw error;
  } finally {
    listeners.abort();
    clearTimeout(timer);
    URL.revokeObjectURL(url);
  }
}
