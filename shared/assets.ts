import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join, resolve, sep } from 'node:path';

import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';

import { listenLoopback } from './loopback';

const UI_MIME = 'text/html;profile=mcp-app';
const LOOPBACK_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; " +
  "connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; " +
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:";

export async function readVerifiedAsset(directory: string, file: string, expectedHash: string) {
  const assetPath = resolve(directory, file);
  if (isAbsolute(file) || !assetPath.startsWith(resolve(directory) + sep))
    throw new Error('Invalid application asset path.');
  const bytes = await readFile(assetPath);
  if (createHash('sha256').update(bytes).digest('hex') !== expectedHash)
    throw new Error('Application asset integrity check failed. Reinstall the complete package.');
  return bytes;
}

// WASM runs in this isolated loopback page, never by relaxing the host sandbox.
async function serveEditor(html: Uint8Array, scripts: Map<string, () => Promise<Uint8Array>>, mapWorkers: boolean) {
  const route = `/${randomBytes(24).toString('hex')}/editor`;
  const paths = new Map(Array.from(scripts, ([name, load]) => [route + '/' + name, load]));
  let origin = '';
  let policy = LOOPBACK_CSP;
  const http = createServer(async (request, response) => {
    const load = paths.get(request.url ?? '');
    if (
      !origin ||
      request.headers.host !== new URL(origin).host ||
      (request.url !== route && !load) ||
      !['GET', 'HEAD'].includes(request.method ?? '')
    ) {
      response.writeHead(404).end();
      return;
    }
    let content = html;
    if (load) {
      try {
        content = await load();
      } catch {
        response.writeHead(500).end();
        return;
      }
    }
    if (response.destroyed) return;
    response.writeHead(200, {
      'Content-Type': load ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': policy,
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  });
  origin = await listenLoopback(http);
  if (paths.size) policy = LOOPBACK_CSP.replace('script-src ', 'script-src ' + origin + route + '/ ');
  // MapLibre reads its bundled worker from a Blob, then creates a data: worker
  // in an opaque sandbox. HTTPS data requests use the browser session. Worker code stays local.
  if (mapWorkers) policy = policy.replace("connect-src 'none'", 'connect-src blob: https:')
    .replace('worker-src blob:', 'worker-src blob: data:');
  http.unref();
  const wrapper = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}
    </style></head><body><iframe title="Local editor" sandbox="allow-scripts allow-same-origin" src="${origin}${route}"></iframe><script>
    const editor=document.querySelector('iframe');
    addEventListener('message',event=>{
      if(!event.data||event.data.jsonrpc!=='2.0')return;
      if(event.source===editor.contentWindow&&(event.origin==='null'||event.origin===${JSON.stringify(origin)})){
        parent.postMessage(event.data,'*');
      }else if(event.source===parent){
        // Native MCP Apps keeps the content ancestor opaque. That sandbox flag
        // is inherited by this editor even though its URL is loopback. An opaque
        // receiver requires '*'; the exact WindowProxy above binds this relay.
        editor.contentWindow.postMessage(event.data,'*');
      }
    });
    </script></body></html>`;
  return {
    origin,
    wrapper,
    close: () => new Promise<void>(resolve => {
      http.close(() => resolve());
      http.closeAllConnections();
    }),
  };
}

/** Start the editor resource on the first UI read. Tool-only sessions need no listener. */
export async function createAppUiResource(directory: string, uri: string, browserScripts: readonly string[] = [], mapWorkers = false) {
  const integrity = JSON.parse(await readFile(join(directory, 'integrity.json'), 'utf8')) as {
    assets: Record<string, string>;
  };
  if (!Object.hasOwn(integrity.assets, 'server.cjs') || !Object.hasOwn(integrity.assets, 'app.html'))
    throw new Error('Missing application asset fingerprint.');
  const { 'app.html': htmlHash, ...serverAssets } = integrity.assets;
  const scripts = new Map<string, () => Promise<Uint8Array>>();
  for (const file of browserScripts) {
    if (!/^[a-z0-9_-]+\.js$/.test(file) || !Object.hasOwn(serverAssets, file) ||
      !/^[a-f0-9]{64}$/.test(serverAssets[file]))
      throw new Error('Missing browser script fingerprint.');
    let loading: Promise<Uint8Array> | undefined;
    scripts.set(file, () => loading ??= readVerifiedAsset(directory, file, serverAssets[file])
      .finally(() => { loading = undefined; }));
  }
  for (const [file, hash] of Object.entries(serverAssets))
    // Browser scripts are verified on every load, without tool-only startup I/O.
    if (!scripts.has(file)) await readVerifiedAsset(directory, file, hash);
  const descriptor = { uri, mimeType: UI_MIME };
  let editor: ReturnType<typeof serveEditor> | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  return {
    descriptor,
    async read(): Promise<ReadResourceResult> {
      if (closed) throw new Error('Application UI resource is closed.');
      editor ??= readVerifiedAsset(directory, 'app.html', htmlHash).then(html => {
        if (closed) throw new Error('Application UI resource is closed.');
        return serveEditor(html, scripts, mapWorkers);
      }).catch(error => {
        editor = undefined;
        throw error;
      });
      const { origin, wrapper } = await editor;
      if (closed) throw new Error('Application UI resource is closed.');
      return {
        contents: [{
          ...descriptor,
          text: wrapper,
          _meta: { ui: {
            csp: { connectDomains: [], resourceDomains: [], frameDomains: [origin] },
            prefersBorder: true,
          } },
        }],
      };
    },
    close() {
      closed = true;
      closing ??= editor?.then(resource => resource.close(), () => {});
      editor = undefined;
      return closing;
    },
  };
}
