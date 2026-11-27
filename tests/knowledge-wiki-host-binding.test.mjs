import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, writeFile, rm, symlink, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { assertFreshAppBuild } from '../scripts/apps.mjs';
import { knowledgeSources } from './knowledge-wiki-fixture.mjs';
const sdkRoot = process.env.OPENCLAW_SDK_ROOT || resolve('node_modules/openclaw/dist/plugin-sdk');
const runtime = resolve(sdkRoot, '../..');
const sdkVersion = JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8')).version;
assert.equal(typeof sdkVersion, 'string');
async function probe(temp) {
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase() === 'MCP_APP_DATA_DIR' || key.toUpperCase().startsWith('OPENCLAW_'))
      delete process.env[key];
  }
  process.env.OPENCLAW_STATE_DIR = join(temp, 'state');
  process.env.OPENCLAW_CONFIG_PATH = join(temp, 'config.json');
  process.env.OPENCLAW_AGENT_DIR = join(temp, 'agent');
  process.env.HOME = temp;
  process.env.USERPROFILE = temp;
  let client;
  try {
    const workspace = join(temp, 'workspace'), pluginRoot = join(temp, 'extension');
    await mkdir(workspace);
    await mkdir(pluginRoot);
    await mkdir(join(temp, 'node_modules'));
    await symlink(runtime, join(temp, 'node_modules', 'openclaw'), 'junction');
    const packageRoot = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR || resolve('plugins/extensions/knowledge-wiki');
    for (const item of ['dist', 'package.json', 'openclaw.plugin.json'])
      await cp(resolve(packageRoot, item), join(pluginRoot, item), { recursive: true });
    const dataDirectory = join(temp, 'state', 'plugin-data', 'knowledge-wiki-app');
    const pluginConfig = { dataDirectory };
    // Public configuration supplied by a host data SDK; no runtime patch or
    // implicit HOME inheritance is involved in either side of this binding.
    const cfg = { plugins: { enabled: true, allow: ['knowledge-wiki-app'], load: { paths: [pluginRoot] }, entries: { 'knowledge-wiki-app': { enabled: true, config: pluginConfig } } }, agents: { defaults: { workspace } }, mcp: { servers: {
      'knowledge-wiki': { transport: 'stdio', command: 'node', args: [join(pluginRoot, 'dist', 'server.cjs')], cwd: pluginRoot, env: { PLUGIN_DATA: dataDirectory } },
    } } };
    await writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
    const paper = knowledgeSources().find(source => source.mimeType === 'application/pdf');
    assert.ok(paper?.bytes);
    await mkdir(join(workspace, 'downloads'));
    await writeFile(join(workspace, 'downloads', paper.name), paper.bytes);
    const sdk = name => import(pathToFileURL(join(runtime, 'dist', 'plugin-sdk', name + '.js')).href);
    const session = await sdk('session-store-runtime');
    const sessionKey = 'agent:main:binding-probe', sessionId = randomUUID();
    await session.upsertSessionEntry({ agentId: 'main', sessionKey, entry: { sessionId, updatedAt: Date.now(), spawnedCwd: workspace, sessionRoot: workspace, permissionMode: 'full', sandboxMode: 'off' } });
    assert.equal(session.getSessionEntry({ agentId: 'main', sessionKey, readConsistency: 'latest' }).sessionId, sessionId);
    const { loadAgentHarnessMcpConfig } = await sdk('agent-harness-runtime');
    const loaded = await loadAgentHarnessMcpConfig({ workspaceDir: workspace, cfg });
    assert.equal(loaded.pluginIdsByServer['knowledge-wiki'], undefined, 'Configured MCP does not gain native extension authority');
    assert.equal(loaded.config.mcpServers['knowledge-wiki'].env.PLUGIN_DATA, pluginConfig.dataDirectory);
    const require = createRequire(import.meta.url);
    const entry = require(join(pluginRoot, 'dist', 'extension.cjs')).default;
    const descriptors = new Map();
    entry.register({ id: 'knowledge-wiki-app', rootDir: pluginRoot, pluginConfig: {}, runtime: { config: { current: () => cfg } }, registerTool(value, { name }) { descriptors.set(name, value); } });
    const descriptor = descriptors.get('knowledge_import_download');
    assert.equal(descriptor.contextVersion, 2);
    let guards = 0;
    const context = { agentId: 'main', sessionKey, sessionId, workspaceDir: workspace, sandboxed: false, fsPolicy: { workspaceOnly: true, root: workspace }, getRuntimeConfig: () => cfg, assertInvocationCurrent() { guards++; } };
    const tool = descriptor.create(context);
    const sourceFile = descriptors.get('knowledge_source_file').create(context);
    const folder = ['Papers', 'Synthetic'];
    const paperInput = { path: `downloads/${paper.name}`, mimeType: 'application/pdf', folder, deduplicate: true };
    const imported = await tool.execute('synthetic-paper-import', { ...paperInput, operationId: randomUUID(), title: 'Synthetic traceability paper' });
    assert.equal(imported.details.ok, true, JSON.stringify(imported));
    assert.equal(imported.details.data.sha256, createHash('sha256').update(paper.bytes).digest('hex'));
    assert.equal(imported.details.data.name, paper.name);
    assert.deepEqual(imported.details.data.folder, folder);
    const repeated = await tool.execute('synthetic-paper-import-again', { ...paperInput, operationId: randomUUID(), title: 'A repeat import must not overwrite the first title' });
    assert.equal(repeated.details.ok, true, JSON.stringify(repeated));
    assert.deepEqual(repeated.details.data, imported.details.data, 'Native exact-folder deduplication retains the original identity and first metadata.');
    const server = loaded.config.mcpServers['knowledge-wiki'];
    client = new Client({ name: 'binding-probe', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: server.args, cwd: server.cwd, env: { ...getDefaultEnvironment(), ...server.env }, stderr: 'pipe' }));
    const discovered = (await client.listTools()).tools;
    const modelNames = discovered.filter(item => (item._meta?.ui?.visibility ?? ['model', 'app']).includes('model')).map(item => item.name);
    for (const name of ['knowledge_bibliography', 'organization_batch', 'research_start', 'research_evidence', 'research_draft', 'research_publish'])
      assert.ok(modelNames.includes(name));
    assert.equal(modelNames.length, 23);
    assert.equal(new Set([...modelNames, tool.name, sourceFile.name]).size, 25);
    assert.equal(tool.name, 'knowledge_import_download');
    for (const alias of ['knowledge_groups', 'organization_queue', 'knowledge_history', 'knowledge_links', 'research_graph_read']) assert.ok(!modelNames.includes(alias));
    const call = async (name, args) => { const result = await client.callTool({ name, arguments: args }); assert.ok(!result.isError, name + ': ' + JSON.stringify(result)); return result.structuredContent; };
    const source = await call('knowledge_read', { kind: 'source', id: imported.details.data.id });
    assert.equal(source.library.id, imported.details.library.id);
    assert.equal((await call('knowledge_read', { kind: 'library' })).data.totals.sources, 1);
    const original = await client.readResource({ uri: `${source.data.source.resourceUri}?part=0` });
    assert.deepEqual(Buffer.from(original.contents.find(item => typeof item.blob === 'string').blob, 'base64'), Buffer.from(paper.bytes));
    await call('source_extract', { operationId: randomUUID(), sourceVersionId: source.data.source.id, action: 'run' });
    const detail = await call('knowledge_read', { kind: 'source', id: imported.details.data.id });
    assert.equal(detail.data.extraction.status, 'complete');
    assert.equal(detail.data.extraction.provenance, 'extracted');
    assert.equal(detail.data.extraction.sourceVersionId, source.data.source.id);
    assert.ok(detail.data.blocks.length && detail.data.blocks.every(block => block.locator.kind === 'pdf' && block.locator.page === 1));
    const anchor = detail.data.anchors[0];
    assert.ok(anchor); assert.equal(anchor.sourceVersionId, source.data.source.id);
    assert.equal(anchor.extractionId, detail.data.extraction.id); assert.equal(anchor.locator.kind, 'pdf'); assert.equal(anchor.locator.page, 1);
    assert.match(anchor.quote, /Synthetic citation evidence/);
    assert.equal(anchor.quoteHash, createHash('sha256').update(anchor.quote).digest('hex'));

    const unrelated = await call('source_import', { operationId: randomUUID(), title: 'Unrelated queued source', name: 'unrelated.txt', mimeType: 'text/plain', text: 'Unrelated synthetic evidence must remain ready for its own organization batch.' });
    await call('source_extract', { operationId: randomUUID(), sourceVersionId: unrelated.data.id, action: 'run' });
    const queue = await call('knowledge_list', { mode: 'organization_queue' });
    assert.equal(queue.data.ready, 2);
    const selectedRefs = [{ sourceVersionId: source.data.source.id, extractionId: detail.data.extraction.id }];
    const batch = await call('organization_batch', { action: 'prepare', operationId: randomUUID(), sourceRefs: selectedRefs, rulesText: 'Organize only this selected synthetic PDF and retain its physical-page evidence.' });
    assert.deepEqual(batch.data.sourceRefs, selectedRefs, 'Explicit preparation never claims another ready source.');
    const pages = [
      { id: randomUUID(), expectedRevision: 0, title: 'Synthetic paper overview', markdown: `## Saved paper evidence\n\n${anchor.quote}`, category: 'overview', tags: ['synthetic'], citationIds: [anchor.id] },
      { id: randomUUID(), expectedRevision: 0, title: 'Synthetic provenance topic', markdown: `## Source provenance\n\nThe exact PDF page contains: ${anchor.quote}`, category: 'concept', tags: ['synthetic'], citationIds: [anchor.id] },
    ];
    const relations = [{ from: pages[0].id, to: pages[1].id, kind: 'related', anchorIds: [anchor.id] }];
    const staged = await call('wiki_commit', { operationId: randomUUID(), baseRevision: batch.data.baseRevision, organization: { batchId: batch.data.id, manifestHash: batch.data.manifestHash, coveredRefs: selectedRefs }, payload: { pages, relations } });
    const savedCandidate = await call('knowledge_read', { kind: 'candidate', id: staged.data.id });
    assert.equal(savedCandidate.data.status, 'pending');
    assert.equal(savedCandidate.data.contentHash, staged.data.contentHash);
    assert.deepEqual(savedCandidate.data.payload, { pages, relations });
    const beforeApply = await call('knowledge_read', { kind: 'library' });
    assert.equal(beforeApply.data.totals.pages, 0); assert.equal(beforeApply.library.revision, batch.data.baseRevision);
    assert.ok(beforeApply.data.candidates.some(candidate => candidate.id === savedCandidate.data.id));

    // This caller supplies the explicit apply action; the test does not run a
    // model, provide a UI approval, or claim that a Skill grants authorization.
    const operationId = randomUUID();
    const applied = await call('wiki_apply', { operationId, candidateId: savedCandidate.data.id, contentHash: savedCandidate.data.contentHash, baseRevision: savedCandidate.data.baseRevision });
    assert.equal(applied.data.revision, 1);
    assert.equal(applied.data.candidateId, savedCandidate.data.id);
    assert.equal(applied.data.pages.length, 2);
    assert.deepEqual(applied.data.pages.map(page => page.id).sort(), pages.map(page => page.id).sort());
    const operation = (await call('knowledge_changes', { operationId })).data.operation;
    assert.equal(operation.id, operationId); assert.equal(operation.found, true); assert.deepEqual(operation.result, applied.data);
    for (const ref of applied.data.pages) {
      const saved = await call('knowledge_read', { kind: 'page', id: ref.id, revision: ref.revision });
      const requested = pages.find(page => page.id === ref.id);
      assert.equal(saved.data.page.markdown, requested.markdown); assert.equal(saved.data.page.category, requested.category);
      assert.deepEqual(saved.data.page.citationIds, [anchor.id]);
      assert.ok(saved.data.anchors.some(item => item.id === anchor.id && item.sourceVersionId === source.data.source.id));
      assert.ok(saved.data.sources.some(item => item.id === source.data.source.id));
      assert.ok(!saved.data.sources.some(item => item.id === unrelated.data.id));
    }
    const history = await call('knowledge_read', { kind: 'page_history', id: pages[0].id });
    assert.equal(history.type, 'history'); assert.equal(history.data.items[0].revision, 1);
    const categories = await call('knowledge_list', { mode: 'groups', kind: 'page', groupBy: 'category' });
    assert.equal(categories.type, 'groups');
    assert.deepEqual(categories.data.items.map(item => [item.key, item.count]).sort(), [['concept', 1], ['overview', 1]]);
    const links = (await call('knowledge_graph', { mode: 'links', pageId: pages[0].id, direction: 'both' })).data.items;
    assert.ok(links.some(link => link.from.id === pages[0].id && link.to.id === pages[1].id && link.kind === 'related' && link.anchorIds.includes(anchor.id)));
    const graph = (await call('knowledge_graph', { limit: 80 })).data;
    assert.ok(graph.edges.some(edge => edge.from === pages[0].id && edge.to === pages[1].id && edge.kind === 'related' && edge.anchorIds.includes(anchor.id)));
    for (const page of pages) assert.ok(graph.edges.some(edge => edge.from === page.id && edge.to === source.data.source.id && edge.kind === 'reference' && edge.anchorIds.includes(anchor.id)));
    assert.ok(!graph.edges.some(edge => edge.to === unrelated.data.id));
    assert.equal((await call('knowledge_read', { kind: 'candidate', id: savedCandidate.data.id })).data.status, 'committed');
    assert.equal((await call('organization_batch', { action: 'read', id: batch.data.id })).data.status, 'applied');
    const remaining = (await call('knowledge_list', { mode: 'organization_queue' })).data;
    assert.equal(remaining.ready, 1); assert.equal(remaining.activeBatch, undefined);
    assert.deepEqual(remaining.items.map(item => item.source.id), [unrelated.data.id]);
    assert.equal(remaining.items[0].state, 'ready');

    const opaque = Buffer.from([0x81, 0x82, 0x83, 0x84]);
    const uploaded = await call('source_import', { operationId: randomUUID(), title: 'Synthetic opaque scan', name: 'scan.opaque', mimeType: 'application/octet-stream', base64: opaque.toString('base64') });
    const initial = await call('source_extract', { operationId: randomUUID(), sourceVersionId: uploaded.data.id, action: 'run', expectedExtractionId: null });
    assert.equal(initial.data.extraction.status, 'unsupported');
    const request = { libraryId: uploaded.library.id, sourceVersionId: uploaded.data.id, expectedExtractionId: initial.data.extraction.id };
    const stage = (overrides = {}) => sourceFile.execute('synthetic-archived-file', { ...request, ...overrides });
    assert.equal((await stage({ libraryId: randomUUID() })).details.error.code, 'CONFLICT');
    const stagedFile = await stage();
    assert.equal(stagedFile.details.ok, true, JSON.stringify(stagedFile));
    const relative = stagedFile.details.data.path;
    assert.match(relative, /^knowledge-wiki-extraction\/[a-f0-9-]+\.opaque$/);
    const processingPath = join(workspace, relative);
    assert.deepEqual(await readFile(processingPath), opaque);
    assert.deepEqual((await stage()).details, stagedFile.details, 'A matching existing working file is reused.');
    await writeFile(processingPath, 'edited working file');
    assert.equal((await stage()).details.error.code, 'CONFLICT');
    assert.equal(await readFile(processingPath, 'utf8'), 'edited working file');
    const extraction = { method: 'synthetic-authorized-parser', methodVersion: '1', status: 'partial', blocks: [{ id: 'b1', text: 'Synthetic extracted evidence', locator: { kind: 'unlocated', description: 'Synthetic parser has no source positions' } }] };
    const attach = { sourceVersionId: request.sourceVersionId, expectedExtractionId: request.expectedExtractionId, action: 'attach', extraction };
    const savedExtraction = await call('source_extract', { operationId: randomUUID(), ...attach });
    assert.equal(savedExtraction.data.extraction.provenance, 'reported');
    const late = await client.callTool({ name: 'source_extract', arguments: { operationId: randomUUID(), ...attach } });
    assert.equal(late.structuredContent.error.code, 'CONFLICT');
    const historical = await call('knowledge_read', { kind: 'source', id: request.sourceVersionId, extractionId: request.expectedExtractionId });
    assert.equal(historical.data.extraction.status, 'unsupported');
    const unchanged = await client.readResource({ uri: uploaded.data.resourceUri });
    assert.deepEqual(Buffer.from(unchanged.contents[0].blob, 'base64'), opaque);
    console.log(JSON.stringify({ ok: true, publicSdk: sdkVersion, entryContextVersion: descriptor.contextVersion, actualSessionStore: true, actualFileBoundary: true, sameLibrary: true, realPdfExtraction: true, explicitSourceSelection: true, savedCandidateReadBeforeApply: true, relationshipPersisted: true, correctQueueCoverage: true, operationReceiptVerified: true, organizationApplied: true, finalRevision: applied.data.revision, authorityGuardCalls: guards, modelExecuted: false, scope: 'Explicit synthetic caller actions using real public SDK session/config/file boundaries, the packaged native extension and final dist stdio; no Gateway or model execution.' }));
  }
  finally {
    await client?.close();
  }
}
if (process.argv[2] === '--binding-child') {
  await probe(process.argv[3]);
}
else {
  test('knowledge host binding: public SDK downloads import and packaged stdio build an evidence-linked synthetic paper library', { timeout: 60000 }, async () => {
    if (!process.env.KNOWLEDGE_WIKI_PACKAGE_DIR) await assertFreshAppBuild('knowledge-wiki');
    const temp = await mkdtemp(join(tmpdir(), 'wiki-sdk-binding-test-'));
    try {
      const output = await new Promise((accept, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--binding-child', temp], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '', timedOut = false;
        const watchdog = setTimeout(() => { timedOut = true; child.kill(); }, 45000);
        child.stdout.on('data', part => stdout += part);
        child.stderr.on('data', part => stderr += part);
        child.on('error', error => { clearTimeout(watchdog); reject(error); });
        child.on('close', code => { clearTimeout(watchdog); if (timedOut)
          reject(new Error('Public SDK binding probe timed out.'));
        else if (code === 0)
          accept(stdout);
        else
          reject(new Error(stderr + '\n' + stdout)); });
      });
      const receipt = JSON.parse(output.trim());
      assert.equal(receipt.ok, true);
      assert.equal(receipt.sameLibrary, true);
      assert.equal(receipt.organizationApplied, true);
      for (const flag of ['realPdfExtraction', 'explicitSourceSelection', 'savedCandidateReadBeforeApply', 'relationshipPersisted', 'correctQueueCoverage', 'operationReceiptVerified']) assert.equal(receipt[flag], true, flag);
      assert.equal(receipt.modelExecuted, false);
    }
    finally {
      const target = resolve(temp), parent = resolve(tmpdir());
      assert.equal(dirname(target), parent);
      assert.ok(basename(target).startsWith('wiki-sdk-binding-test-'));
      await rm(target, { recursive: true, force: true });
    }
  });
}
