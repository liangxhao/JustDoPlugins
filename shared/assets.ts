import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isAbsolute, join, resolve, sep } from 'node:path';

import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';

import { listenLoopback } from './loopback';

const UI_MIME = 'text/html;profile=mcp-app';
const INLINE_MAX_BYTES = 2 * 1024 * 1024;
const COMMON_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
const INLINE_CSP = `${COMMON_CSP}; script-src 'unsafe-inline'; worker-src 'none'`;
const LOOPBACK_CSP = `${COMMON_CSP}; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:`;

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
    html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{border:0;width:100%;display:block}
    iframe{height:560px}@media(min-height:650px){iframe{height:100vh}}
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

/** A single MCP resource contract for bundled inline pages and WASM editors. */
export async function createAppUiResource(
  directory: string,
  uri: string,
  mode: 'inline' | 'loopback' = 'loopback',
) {
  const html = readVerifiedAppHtml(directory);
  const editor = mode === 'loopback' ? await serveEditor(html) : undefined;
  let text = editor?.wrapper;
  if (mode === 'inline') {
    // Apply the app's existing restrictive policy before any bundled assets,
    // in addition to the policy imposed by the host's native proxy.
    const source = new TextDecoder('utf-8', { fatal: true }).decode(html);
    const head = '<head><meta charset="utf-8">';
    if (!source.startsWith(`<!doctype html><html>${head}`))
      throw new Error('Invalid inline application HTML.');
    text = source.replace(head, `${head}<meta http-equiv="Content-Security-Policy" content="${INLINE_CSP}">`);
    if (Buffer.byteLength(text) > INLINE_MAX_BYTES)
      throw new Error('Inline application HTML exceeds the MCP App limit.');
  }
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
            csp: { connectDomains: [], resourceDomains: [], frameDomains: editor ? [editor.origin] : [] },
            prefersBorder: true,
          } },
        }],
      };
    },
    close() {
      text = undefined;
      return closed ??= editor?.close() ?? Promise.resolve();
    },
  };
}
