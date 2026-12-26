import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import { tileImageType } from './embedded-image';
import { publicUrl } from './tiles';

const browserGet = 'ui/browser-get';
const maxBytes = 8 * 1024 * 1024;
type Payload = { bytes: Uint8Array<ArrayBuffer>; contentType: string };
export type Resources = {
  download(url: string, limit: number, signal: AbortSignal): Promise<Blob>;
  plotly: typeof fetch;
};
const routes = new WeakMap<App, Resources>();
// Ask once per origin before handing URLs to MapLibre. A denial leaves the
// live graph untouched and cannot turn into a wave of tile errors.
export async function authorizeTiles(app: App, templates: string[], signal: AbortSignal) {
  if (!usesBrowserProxy(app)) return;
  if (!supported(app)) throw new TypeError('Unsupported browser proxy version.');
  for (const url of new Set(templates.map(template => new URL(template).origin))) {
    signal.throwIfAborted();
    await app.request(
      { method: browserGet, params: { url, authorizeOnly: true } },
      z.object({ authorized: z.literal(true) }), { signal, timeout: 80000 },
    );
  }
}

const response = z.object({
  contentType: z.string().max(256),
  bytes: z.instanceof(Uint8Array).refine(value => value.byteLength <= maxBytes && value.buffer instanceof ArrayBuffer),
});

export function usesBrowserProxy(app: App) {
  return app.getHostCapabilities()?.experimental?.[browserGet] !== undefined;
}

// One App per sandbox. Bound outstanding RPCs even when several maps load together.
// Workers and embedded assets stay on the original, local browser path.
export function resourceFetch(app: App): Resources {
  let route = routes.get(app);
  if (!route) {
    route = createRoute(app);
    routes.set(app, route);
  }
  return route;
}

function supported(app: App) {
  return z.object({ version: z.literal(1) }).safeParse(app.getHostCapabilities()?.experimental?.[browserGet]).success;
}

async function browserDownload(url: string, signal: AbortSignal, limit: number): Promise<Payload> {
  const result = await fetch(url, {
    mode: 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
  });
  if (!result.ok || !result.body || Number(result.headers.get('content-length')) > limit) {
    void result.body?.cancel().catch(() => {});
    throw new TypeError('Invalid browser response.');
  }
  const reader = result.body.getReader();
  let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const next = size + value.byteLength;
      if (next > limit) throw new TypeError('Resource too large.');
      if (!size) bytes = value;
      else {
        if (next > bytes.length) {
          const grown = new Uint8Array(Math.min(limit, Math.max(next, bytes.length * 2)));
          grown.set(bytes);
          bytes = grown;
        }
        bytes.set(value, size);
      }
      size = next;
    }
  } finally { void reader.cancel().catch(() => {}); }
  return { bytes: bytes.subarray(0, size), contentType: result.headers.get('content-type') ?? '' };
}

function createRoute(app: App): Resources {
  const dedicated = usesBrowserProxy(app);
  const enabled = supported(app);
  let active = 0;
  const queue = new Set<() => void>();
  function release() {
    active--;
    queue.values().next().value?.();
  }
  function acquire(signal: AbortSignal) {
    if (active < 6) { active++; return; }
    if (queue.size >= 128) throw new Error('Too many pending resource requests.');
    return new Promise<void>((resolve, reject) => {
      function abort() {
        queue.delete(next);
        reject(signal.reason);
      }
      function next() {
        queue.delete(next);
        signal.removeEventListener('abort', abort);
        active++;
        resolve();
      }
      queue.add(next);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  async function read(url: string, limit: number, signal: AbortSignal): Promise<Payload> {
    if ((dedicated && !enabled) || !publicUrl(url))
      throw new TypeError('Unsupported browser resource request.');
    signal.throwIfAborted();
    await acquire(signal);
    try {
      signal.throwIfAborted();
      if (!dedicated) return await browserDownload(url, signal, limit);
      const { bytes, contentType } = await app.request(
        { method: browserGet, params: { url } }, response, { signal, timeout: 80000 },
      );
      signal.throwIfAborted();
      if (bytes.byteLength > limit) throw new TypeError('Resource too large.');
      return { bytes: bytes as Uint8Array<ArrayBuffer>, contentType };
    } finally { release(); }
  }
  return {
    async download(url, limit, signal) {
      const { bytes, contentType } = await read(url, Math.min(limit, maxBytes), signal);
      return new Blob([bytes], { type: contentType.split(';')[0] });
    },
    async plotly(input, init) {
      const request = new Request(input, init);
      if (/^(?:data|blob):/.test(request.url)) return fetch(request);
      if (request.method !== 'GET') throw new TypeError('Unsupported map request.');
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20000)]);
      const { bytes } = await read(request.url, maxBytes, signal);
      signal.throwIfAborted();
      return new Response(bytes, { headers: { 'Content-Type': tileImageType(bytes) } });
    },
  };
}
