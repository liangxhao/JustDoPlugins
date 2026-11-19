import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { knowledgeCall, seedKnowledge } from './knowledge-wiki-fixture.mjs';
import { assertFreshAppBuild } from '../scripts/apps.mjs';

test('knowledge workflow: twenty mixed originals and eight cited themes survive a standalone restart', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'knowledge-flow-'));
  let client;
  try {
    const suppliedPackage = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR;
    if (!suppliedPackage) await assertFreshAppBuild('knowledge-wiki');
    await cp(suppliedPackage ? resolve(suppliedPackage, 'dist') : resolve('plugins/extensions/knowledge-wiki/dist'), join(directory, 'package'), { recursive: true });
    await mkdir(join(directory, 'empty-cache'));
    const networkLog = join(directory, 'network-attempts.txt');
    const guardFile = join(directory, 'offline-guard.cjs');
    await writeFile(guardFile, `
const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns');
const dgram = require('node:dgram');
const deny = () => { fs.appendFileSync(process.env.KNOWLEDGE_NETWORK_LOG, 'blocked network attempt\\n'); throw new Error('Offline acceptance prohibits public network access.'); };
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const first = normalized[0];
  const host = typeof first === 'object' ? (first.host || first.hostname || '127.0.0.1') : typeof normalized[1] === 'string' ? normalized[1] : '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return deny();
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (host, ...args) { if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return deny(); return lookup.call(this, host, ...args); };
for (const key of ['resolve','resolve4','resolve6','resolveAny','resolveCname','resolveMx','resolveTxt','reverse']) dns[key] = deny;
dgram.createSocket = deny;
const fetch = globalThis.fetch;
globalThis.fetch = function (input, init) { const url = new URL(typeof input === 'string' ? input : input.url || input); if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return deny(); return fetch(input, init); };
`);
    const connect = async () => {
      const current = new Client({ name: 'Knowledge acceptance', version: '1' });
      await current.connect(new StdioClientTransport({ command: process.execPath, args: ['--require', guardFile, join(directory, 'package/server.cjs')], cwd: directory, env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'data'), NPM_CONFIG_CACHE: join(directory, 'empty-cache'), KNOWLEDGE_NETWORK_LOG: networkLog }, stderr: 'pipe' }));
      return current;
    };
    client = await connect();
    const seeded = await seedKnowledge(client);
    const overview = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    assert.equal(overview.data.totals.sources, 20);
    assert.equal(overview.data.totals.pages, 8);
    assert.equal(overview.data.graph.nodes.length, 28);
    assert.ok(overview.data.graph.edges.some(edge => edge.kind === 'reference'));
    assert.ok(overview.data.graph.edges.some(edge => edge.kind === 'contradicts'));
    for (const query of ['知识', '记忆', '引用定位']) {
      const result = await knowledgeCall(client, 'knowledge_search', { query });
      assert.ok(result.data.hits.length, query);
    }
    const { data: pack } = await knowledgeCall(client, 'evidence_pack', { action: 'create', operationId: randomUUID(), pageRefs: seeded.pages.slice(0, 2).map(page => ({ id: page.id, revision: page.revision })) });
    const savedLibraryId = overview.library.id;
    await client.close();
    client = await connect();
    const restored = await knowledgeCall(client, 'knowledge_read', { kind: 'library' });
    assert.equal(restored.library.id, savedLibraryId);
    assert.equal(restored.data.totals.pages, 8);
    const exported = await knowledgeCall(client, 'knowledge_export', { format: 'json', packId: pack.id });
    const data = JSON.parse(exported.data.text);
    assert.equal(data.pages.length, 2);
    assert.equal(data.pack.manifestHash, pack.manifestHash);
    assert.ok(data.anchors.length >= 2);
    const view = await knowledgeCall(client, 'knowledge_view', { target: { kind: 'query', query: '引用定位' } });
    assert.equal(view.initialTarget.kind, 'query');
    assert.equal(view.library.revision, restored.library.revision);
    const networkAttempts = await readFile(networkLog, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    assert.equal(networkAttempts, '', 'The standalone MCP process must not attempt public network access.');
    const notices = JSON.parse(await readFile(join(directory, 'package/THIRD_PARTY_NOTICES.json'), 'utf8'));
    for (const dependency of ['fflate', 'fast-xml-parser', 'pdfjs-dist']) {
      const notice = notices.find(item => item.name === dependency);
      assert.ok(notice?.notices.length, `${dependency} attribution must accompany the standalone parsers`);
      for (const file of notice.notices) assert.ok((await readFile(join(directory, 'package/licenses', file))).length);
    }
  } finally {
    await client?.close();
    assert.equal(resolve(directory, '..'), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});
