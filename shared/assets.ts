import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isAbsolute, join, resolve, sep } from 'node:path';

import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';

import { listenLoopback } from './loopback';

const UI_MIME = 'text/html;profile=mcp-app';
const LOOPBACK_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; " +
  "connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; " +
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:";

function readVerifiedAppHtml(directory: string) {
  const html = readFileSync(join(directory, 'app.html'));
  const integrity = JSON.parse(readFileSync(join(directory, 'integrity.json'), 'utf8')) as {
    assets: Record<string, string>;
  };
  for (const file of ['server.cjs', 'app.html'])
    if (!Object.hasOwn(integrity.assets, file))
      throw new Error('Missing application asset fingerprint.');
  for (const file of Object.keys(integrity.assets)) {
    if (isAbsolute(file) || !resolve(directory, file).startsWith(resolve(directory) + sep))
      throw new Error('Invalid application asset path.');
    const hash = createHash('sha256')
      .update(file === 'app.html' ? html : readFileSync(join(directory, file)))
      .digest('hex');
    if (hash !== integrity.assets[file])
      throw new Error('Application asset integrity check failed. Reinstall the complete package.');
  }
  return html;
}

// WASM runs in this isolated loopback page, never by relaxing the host sandbox.
async function serveEditor(html: Uint8Array) {
  const route = `/${randomBytes(24).toString('hex')}/editor`;
  let origin = '';
  const http = createServer((request, response) => {
    if (
      !origin ||
      request.headers.host !== new URL(origin).host ||
      request.url !== route ||
      !['GET', 'HEAD'].includes(request.method ?? '')
    ) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': LOOPBACK_CSP,
    });
    response.end(request.method === 'HEAD' ? undefined : html);
  });
  origin = await listenLoopback(http);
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

/** Serve the verified editor through a loopback-backed MCP resource. */
export async function createAppUiResource(directory: string, uri: string) {
  const editor = await serveEditor(readVerifiedAppHtml(directory));
  let text: string | undefined = editor.wrapper;
  let closed: Promise<void> | undefined;
  const descriptor = { uri, mimeType: UI_MIME };
  return {
    descriptor,
    read(): ReadResourceResult {
      if (text === undefined) throw new Error('Application UI resource is closed.');
      return {
        contents: [{
          ...descriptor,
          text,
          _meta: { ui: {
            csp: { connectDomains: [], resourceDomains: [], frameDomains: [editor.origin] },
            prefersBorder: true,
          } },
        }],
      };
    },
    close() {
      text = undefined;
      return closed ??= editor.close();
    },
  };
}
