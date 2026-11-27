import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { assertFreshAppBuild } from '../scripts/apps.mjs';
import { listenLoopback } from './loopback-host.mjs';

export async function openKnowledgeFixture(options = {}) {
  const packaged = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR;
  if (!packaged) await assertFreshAppBuild('knowledge-wiki');
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-wiki-ui-'));
  const dataDirectory = join(directory, 'library');
  const client = new Client({ name: 'Knowledge browser fixture', version: '1' });
  let activeClient = client;
  const alternateClients = [];
  let browser, context, server;
  let dropTool;
  let dropBeforeExecution = false;
  let held;
  const pendingReleases = new Set();
  const close = async () => {
    for (const release of pendingReleases) release();
    await context?.close();
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    for (const alternate of alternateClients) await alternate.close();
    await client.close();
    assert.equal(resolve(directory, '..'), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const working = join(directory, 'working'), cache = join(directory, 'npm-cache');
    await Promise.all([mkdir(working), mkdir(cache)]);
    const packageRoot = packaged ? resolve(packaged) : resolve('plugins/extensions/knowledge-wiki/dist');
    const runtime = existsSync(join(packageRoot, 'server.cjs')) ? packageRoot : join(packageRoot, 'dist');
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(runtime, 'server.cjs')], cwd: working,
      env: { ...process.env, MCP_APP_DATA_DIR: dataDirectory, NPM_CONFIG_CACHE: cache }, stderr: 'pipe',
    }));
    const resources = await client.listResources();
    const resource = resources.resources.find(item => item.mimeType === 'text/html;profile=mcp-app');
    assert.ok(resource);
    const result = await client.readResource({ uri: resource.uri });
    const wrapper = result.contents.find(item => typeof item.text === 'string').text;
    const host = (await build({ entryPoints: ['tests/knowledge-wiki-ui-host.ts'], bundle: true, write: false, format: 'esm', platform: 'browser' })).outputFiles[0].text;
    server = createServer(async (req, res) => {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      if (path === '/host.js') {
        res.setHeader('Content-Type', 'application/javascript'); res.end(host);
      } else if (path === '/wrapper') {
        res.setHeader('Content-Type', 'text/html'); res.end(wrapper);
      } else if ((path === '/tool' || path === '/resource') && req.method === 'POST') {
        try {
          let body = '';
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 48 * 1024 * 1024) throw new Error('Fixture input limit.');
          }
          const params = JSON.parse(body);
          if (path === '/tool' && dropTool === params.name && dropBeforeExecution) {
            dropTool = undefined; res.writeHead(502).end(); return;
          }
          const result = path === '/resource' ? await activeClient.readResource(params) : await activeClient.callTool(params);
          if (path === '/tool' && held && held.name === params.name && held.id === (params.arguments?.id ?? params.arguments?.sourceVersionId)) {
            const current = held; held = undefined; current.captured(); await current.promise;
          }
          if (path === '/tool' && dropTool === params.name) { dropTool = undefined; res.writeHead(502).end(); return; }
          res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result));
        } catch { res.writeHead(500).end(); }
      } else if (path === '/') {
        res.setHeader('Content-Type', 'text/html');
        res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{height:100%;margin:0}iframe{border:0;width:100%;height:100%}</style><iframe></iframe><script type="module" src="/host.js"></script>');
      } else res.writeHead(404).end();
    });
    await listenLoopback(server);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    context = await browser.newContext({ viewport: { width: 440, height: 720 }, ...(options.touch ? { hasTouch: true } : {}) });
    const errors = [], requests = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
      requests.push(url.origin); return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const hostOptions = new URLSearchParams();
    if (options.message) hostOptions.set('message', '1');
    if (options.reflectContext) hostOptions.set('reflectContext', '1');
    if (options.preview) hostOptions.set('preview', '1');
    if (options.managedFile) hostOptions.set('managedFile', '1');
    const appFrame = async () => {
      await page.waitForFunction(() => globalThis.initialized, undefined, { timeout: 45000 });
      let frame = page.frames().find(frame => frame.url().includes('/app.html'));
      if (!frame) {
        for (const candidate of page.frames()) if (await candidate.locator('[data-app-content]').count()) frame = candidate;
      }
      assert.ok(frame, 'App content must initialize through the real resource relay.');
      return frame;
    };
    await page.goto(`http://127.0.0.1:${server.address().port}/?${hostOptions}`);
    const frame = await appFrame();
    return { page, frame, client, context, errors, requests, close, dataDirectory, reopen: async () => {
      await page.reload();
      return appFrame();
    }, activatePrimary: () => { activeClient = client; }, alternateLibrary: async () => {
      const alternative = new Client({ name: 'Alternative synthetic library', version: '1' });
      const alternativeDirectory = join(directory, `alternate-${alternateClients.length}`); await mkdir(alternativeDirectory);
      await alternative.connect(new StdioClientTransport({ command: process.execPath, args: [join(runtime, 'server.cjs')], cwd: alternativeDirectory, env: { ...process.env, MCP_APP_DATA_DIR: join(alternativeDirectory, 'library'), NPM_CONFIG_CACHE: cache }, stderr: 'pipe' }));
      alternateClients.push(alternative);
      return { client: alternative, activate: () => { activeClient = alternative; } };
    }, dropNextResponse: (name, options = {}) => { dropTool = name; dropBeforeExecution = Boolean(options.beforeExecution); }, holdNextResponse: (name, id) => {
      let captured, release;
      const capturedPromise = new Promise(resolve => { captured = resolve; });
      const promise = new Promise(resolve => { release = resolve; });
      pendingReleases.add(release);
      held = { name, id, captured, promise, release };
      return { captured: capturedPromise, release };
    } };
  } catch (error) { await close(); throw error; }
}
