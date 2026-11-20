import perspective, { type Client } from '@perspective-dev/client';

// The browser build embeds the classic script from the pinned client package.
declare const PERSPECTIVE_ENGINE_WORKER_SOURCE: string;
const STARTUP_TIMEOUT_MS = 15000;

export async function startPerspectiveWorker(
  signal: AbortSignal,
  zh = navigator.language.startsWith('zh'),
): Promise<Client> {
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
      timer = setTimeout(() => reject(new Error(
        zh ? '本地分析引擎启动超时。' : 'The local analysis engine took too long to start.',
      )), STARTUP_TIMEOUT_MS);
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
