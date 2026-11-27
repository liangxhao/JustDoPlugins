import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, rmdir, link, symlink, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';

const sdkDirectory = process.env.OPENCLAW_SDK_ROOT || resolve('node_modules/openclaw/dist/plugin-sdk');
assert.ok(existsSync(join(sdkDirectory, 'file-access-runtime.js')), 'Set OPENCLAW_SDK_ROOT to a matching public SDK runtime for the real file-boundary probe.');
const fileSdk = await import(pathToFileURL(join(sdkDirectory, 'file-access-runtime.js')).href);
const repoBundle = await build({ entryPoints: ['plugins/extensions/knowledge-wiki/repository.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { KnowledgeRepository } = await import('data:text/javascript;base64,' + Buffer.from(repoBundle.outputFiles[0].text).toString('base64'));
const built = await build({
  entryPoints: ['plugins/extensions/knowledge-wiki/native-import.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{ name: 'native-sdk-fixture', setup(builder) {
    builder.onResolve({ filter: /^openclaw\/plugin-sdk\// }, args => ({ path: args.path, namespace: 'sdk' }));
    builder.onLoad({ filter: /.*/, namespace: 'sdk' }, () => ({ contents: `
      export const root=(...args)=>globalThis.nativeImportSdk.root(...args);
      export const readRegularFileSync=(...args)=>globalThis.nativeImportSdk.readRegularFileSync(...args);
      export const assertNoSymlinkParentsSync=(...args)=>globalThis.nativeImportSdk.assertNoSymlinkParentsSync(...args);
      export const getSessionEntry=(...args)=>globalThis.nativeImportSdk.getSessionEntry(...args);
      export const getAgentWorkspaceAccess=(...args)=>globalThis.nativeImportSdk.getAgentWorkspaceAccess(...args);
      export const loadAgentHarnessMcpConfig=(...args)=>globalThis.nativeImportSdk.loadAgentHarnessMcpConfig(...args);
    ` }));
    builder.onResolve({ filter: /^\.\/repository$/ }, args => args.importer.endsWith('native-import.ts') ? { path: 'repository-fixture', namespace: 'repository' } : undefined);
    builder.onLoad({ filter: /.*/, namespace: 'repository' }, () => ({ contents: `export class KnowledgeRepository { constructor(...args) { return new globalThis.nativeImportSdk.Repository(...args); } }` }));
  } }],
});
const { registerKnowledgeDownloadImport, registerKnowledgeSourceFile, KNOWLEDGE_DOWNLOAD_TOOL } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));

async function fixture() {
  const temporary = await mkdtemp(join(tmpdir(), 'knowledge-native-import-'));
  const workspace = join(temporary, 'workspace'), data = join(temporary, 'library'), pluginRoot = resolve('plugins/extensions/knowledge-wiki');
  await mkdir(join(workspace, 'downloads'), { recursive: true });
  await writeFile(join(workspace, 'downloads', 'paper.pdf'), '%PDF-synthetic knowledge source\n');
  const calls = { imports: 0, reads: 0, guards: 0, bindings: 0 };
  const hooks = {};
  const pluginConfig = { dataDirectory: data };
  const state = {
    live: true, remote: false,
    config: { plugins: { entries: { 'knowledge-wiki-app': { enabled: true, config: {} } } }, tools: {}, agents: {}, mcp: {} },
    entry: { sessionId: randomUUID(), lifecycleRevision: 'incarnation-1', spawnedCwd: workspace, sessionRoot: workspace, permissionMode: 'full', sandboxMode: 'off', toolOverrides: {} },
    loaded: { pluginIdsByServer: { 'knowledge-wiki': 'knowledge-wiki-app' }, requesterScopedServerNames: [], config: { mcpServers: { 'knowledge-wiki': { transport: 'stdio', command: 'node', cwd: pluginRoot, args: [join(pluginRoot, 'dist', 'server.cjs')], env: { MCP_APP_DATA_DIR: data } } } } },
  };
  class ObservedRepository extends KnowledgeRepository {
    importBytes(input, bytes, guard) {
      calls.imports++;
      const result = super.importBytes(input, bytes, () => { calls.guards++; hooks.commitGuard?.(calls.guards); guard?.(); });
      if (hooks.unknownWrite) throw new Error('synthetic lost receipt after commit');
      return result;
    }
  }
  globalThis.nativeImportSdk = {
    Repository: ObservedRepository,
    root: async (...args) => {
      const boundary = await fileSdk.root(...args);
      return {
        read: async (...readArgs) => { calls.reads++; const value = await boundary.read(...readArgs); await hooks.afterRead?.(); return value; },
        create: (file, bytes, options) => boundary.create(file, bytes, { ...options, assertBeforeMutation() { hooks.beforeStage?.(); options.assertBeforeMutation(); } }),
      };
    },
    readRegularFileSync: (...args) => fileSdk.readRegularFileSync(...args),
    assertNoSymlinkParentsSync: (...args) => fileSdk.assertNoSymlinkParentsSync(...args),
    getSessionEntry: () => structuredClone(state.entry),
    getAgentWorkspaceAccess: () => state.remote ? {} : undefined,
    loadAgentHarnessMcpConfig: async () => { calls.bindings++; await hooks.binding?.(calls.bindings); return structuredClone(state.loaded); },
  };
  const context = {
    agentId: 'main', sessionKey: 'agent:main:synthetic', sessionId: state.entry.sessionId, workspaceDir: workspace,
    sandboxed: false, fsPolicy: { workspaceOnly: true, root: workspace }, getRuntimeConfig: () => state.config,
    assertInvocationCurrent: () => { if (!state.live) throw new Error('stale invocation'); },
  };
  let descriptor, registration;
  const registrationConfig = {};
  const api = { id: 'knowledge-wiki-app', rootDir: pluginRoot, pluginConfig: registrationConfig, runtime: { config: { current: () => state.config } }, registerTool(value, options) { descriptor = value; registration = options; } };
  registerKnowledgeDownloadImport(api);
  state.config.plugins.entries['knowledge-wiki-app'].config = pluginConfig;
  assert.equal(descriptor.contextVersion, 2); assert.equal(registration.name, KNOWLEDGE_DOWNLOAD_TOOL);
  const tool = descriptor.create(context);
  registerKnowledgeSourceFile(api);
  const sourceFile = descriptor.create(context);
  return { temporary, workspace, data, pluginConfig, registrationConfig, state, calls, hooks, context, tool,
    stage: (input, signal) => sourceFile.execute('synthetic-stage-call', input, signal),
    run: (input = {}, signal) => tool.execute('synthetic-tool-call', { operationId: randomUUID(), path: 'downloads/paper.pdf', ...input }, signal),
    inspect: () => new KnowledgeRepository(data), close: () => rm(temporary, { recursive: true, force: true }),
  };
}

test('native knowledge source file honors read-only, live authority and linked workspace paths', async () => {
  const f = await fixture();
  try {
    const archived = await f.run();
    assert.equal(archived.details.ok, true, JSON.stringify(archived));
    const request = { libraryId: archived.details.library.id, sourceVersionId: archived.details.data.id, expectedExtractionId: null };
    const folder = join(f.workspace, 'knowledge-wiki-extraction');
    const filename = `${request.sourceVersionId}.pdf`;
    f.state.entry.permissionMode = 'read-only';
    assert.equal((await f.stage(request)).details.state, 'rejected');
    assert.equal(existsSync(folder), false);
    f.state.entry.permissionMode = 'full';
    f.hooks.beforeStage = () => { f.state.entry.permissionMode = 'read-only'; };
    assert.equal((await f.stage(request)).details.ok, false);
    assert.equal(existsSync(join(folder, filename)), false);
    delete f.hooks.beforeStage;
    f.state.entry.permissionMode = 'full';
    const outside = join(f.temporary, 'outside');
    await mkdir(outside);
    if (existsSync(folder)) await rmdir(folder);
    await symlink(outside, folder, 'junction');
    assert.equal((await f.stage(request)).details.ok, false);
    assert.equal(existsSync(join(outside, filename)), false);
  } finally { await f.close(); }
});

test('native knowledge import: real public SDK reads authorized bytes and shares the exact library without model blobs', async () => {
  const f = await fixture();
  try {
    const input = { operationId: randomUUID(), title: '领域论文', mimeType: 'application/pdf', url: 'https://example.org/paper' };
    const response = await f.run(input);
    assert.equal(response.details.ok, true); assert.equal(response.details.data.mimeType, 'application/pdf');
    assert.equal(response.details.data.name, 'paper.pdf'); assert.ok(Buffer.byteLength(JSON.stringify(response)) < 8192);
    assert.ok(!JSON.stringify(response).includes('JVBER')); assert.ok(!JSON.stringify(response).includes(f.workspace));
    assert.ok(!('base64' in f.tool.parameters.properties)); assert.ok(!('sessionKey' in f.tool.parameters.properties));
    const repo = f.inspect();
    try {
      assert.equal(repo.library().id, response.details.library.id);
      assert.equal(repo.readOriginal(response.details.data.id).bytes.toString(), '%PDF-synthetic knowledge source\n');
      assert.equal(repo.changes({ operationId: input.operationId, afterSequence: 0, limit: 20 }).operation.found, true);
    } finally { repo.close(); }
    assert.equal(f.calls.imports, 1);
  } finally { await f.close(); }
});

test('native knowledge import binds requested library and refuses credentials in source URLs', async () => {
  const f = await fixture();
  try {
    const repo = f.inspect();
    const { id: libraryId } = repo.library();
    repo.close();
    const rejectedOperation = randomUUID();
    const wrongLibrary = await f.run({ libraryId: randomUUID(), operationId: rejectedOperation });
    assert.equal(wrongLibrary.details.error.code, 'CONFLICT');
    assert.equal(wrongLibrary.details.state, 'rejected');

    const credentialUrl = await f.run({ libraryId, url: 'https://synthetic-user:synthetic-password@example.invalid/paper' });
    assert.equal(credentialUrl.details.error.code, 'INVALID_INPUT');
    assert.ok(!JSON.stringify(credentialUrl).includes('synthetic-password'));
    const archived = await f.run({ libraryId, url: 'https://example.invalid/paper' });
    assert.equal(archived.details.library.id, libraryId);
    const check = f.inspect();
    try {
      assert.equal(check.overview().totals.sources, 1);
      assert.equal(check.changes({ operationId: rejectedOperation, afterSequence: 0, limit: 20 }).operation.found, false);
    } finally { check.close(); }
  } finally { await f.close(); }
});

test('native knowledge import: a concurrent extraction cannot be replaced by an older prepared run', async () => {
  const f = await fixture();
  try {
    const archived = (await f.run()).details;
    const libraryId = archived.library.id;
    const sourceVersionId = archived.data.id;
    const original = f.inspect(), concurrent = f.inspect();
    try {
      const run = { libraryId, sourceVersionId, operationId: randomUUID(), action: 'run' };
      const preparation = original.prepareExtraction(run);
      assert.equal(preparation.source.extraction, undefined);
      const newer = concurrent.extract({
        libraryId, sourceVersionId, operationId: randomUUID(), action: 'attach', expectedExtractionId: null,
        extraction: { method: 'synthetic', methodVersion: '1', status: 'partial', blocks: [{ id: 't1', text: 'A newer evidence block.', locator: { kind: 'text', startLine: 1, endLine: 1 } }] },
      });
      assert.throws(() => original.extract(run, undefined, { expectedExtractionId: null, sourceHash: preparation.source.sha256 }), { code: 'CONFLICT' });
      assert.throws(() => original.extract({ ...run, expectedExtractionId: null }, undefined, { sourceHash: preparation.source.sha256 }), { code: 'CONFLICT' });
      assert.equal(original.source(sourceVersionId).extraction.id, newer.extraction.id);
      assert.equal(original.changes({ operationId: run.operationId, afterSequence: 0, limit: 20 }).operation.found, false);
    } finally { original.close(); concurrent.close(); }
  } finally { await f.close(); }
});

test('native knowledge import uses matching SDK and MCP directories without treating MCP ownership as authority', async () => {
  const f = await fixture();
  try {
    const server = f.state.loaded.config.mcpServers['knowledge-wiki'];
    server.env = { PLUGIN_DATA: f.data };
    delete f.state.loaded.pluginIdsByServer['knowledge-wiki'];
    assert.equal(f.registrationConfig.dataDirectory, undefined, 'The API registration snapshot predates the live host projection');
    const response = await f.run();
    assert.equal(response.details.ok, true);
    assert.equal(f.registrationConfig.dataDirectory, undefined, 'Live SDK config works without changing registration or restarting');
    const repo = f.inspect();
    try { assert.equal(repo.readOriginal(response.details.data.id).bytes.toString(), '%PDF-synthetic knowledge source\n'); }
    finally { repo.close(); }
    server.env = {};
    const rejected = await f.run();
    assert.equal(rejected.details.ok, false);
    assert.equal(f.calls.imports, 1, 'Missing child data binding never falls back to a parent environment or default directory');
  } finally { await f.close(); }
});

test('native knowledge import deduplicates exact archived folders and keeps logical-source folders on update', async () => {
  const f = await fixture();
  try {
    assert.ok(f.tool.parameters.properties.deduplicate);
    assert.ok(f.tool.parameters.properties.folder);
    const input = { operationId: randomUUID(), title: '原件首次归档', mimeType: 'application/pdf', deduplicate: true, folder: ['研究', '论文'] };
    const first = await f.run(input);
    assert.equal(first.details.ok, true);
    assert.deepEqual(first.details.data.folder, input.folder);
    assert.deepEqual((await f.run(input)).details, first.details, 'The same operation retains its original receipt');
    const duplicateOperation = randomUUID();
    const duplicate = await f.run({ ...input, operationId: duplicateOperation, title: '不会覆盖首次标题', url: 'https://example.org/capture' });
    assert.equal(duplicate.details.ok, true);
    assert.deepEqual(duplicate.details.data, first.details.data, 'Deduplication returns the actual archived version and original capture metadata');

    const otherFolder = await f.run({ ...input, operationId: randomUUID(), folder: ['另一项目'] });
    assert.equal(otherFolder.details.ok, true);
    assert.notEqual(otherFolder.details.data.sourceId, first.details.data.sourceId);
    assert.equal(otherFolder.details.data.sha256, first.details.data.sha256);
    assert.deepEqual(otherFolder.details.data.folder, ['另一项目']);

    const beforeReads = f.calls.reads, beforeImports = f.calls.imports;
    const refused = await f.run({ sourceId: first.details.data.sourceId, folder: input.folder });
    assert.equal(refused.details.ok, false);
    assert.equal(refused.details.state, 'rejected');
    assert.equal(f.calls.reads, beforeReads, 'Invalid update metadata is rejected before reading the workspace');
    assert.equal(f.calls.imports, beforeImports);

    await writeFile(join(f.workspace, 'downloads', 'paper.pdf'), '%PDF-updated synthetic source\n');
    const updated = await f.run({ sourceId: first.details.data.sourceId, deduplicate: true, mimeType: 'application/pdf' });
    assert.equal(updated.details.ok, true);
    assert.equal(updated.details.data.sourceId, first.details.data.sourceId);
    assert.equal(updated.details.data.revision, 2);
    assert.deepEqual(updated.details.data.folder, input.folder);
    const repo = f.inspect();
    try {
      assert.equal(repo.overview().totals.sources, 3);
      const receipt = repo.changes({ operationId: duplicateOperation, afterSequence: 0, limit: 20 }).operation;
      assert.equal(receipt.found, true);
      assert.equal(receipt.result.id, first.details.data.id);
      assert.equal(repo.readOriginal(updated.details.data.id).bytes.toString(), '%PDF-updated synthetic source\n');
    } finally { repo.close(); }
  } finally { await f.close(); }
});

test('native knowledge import: stale invocation, reset, policy and remote placement cannot commit', async () => {
  for (const scenario of ['stale', 'reset', 'policy', 'remote', 'sandbox', 'missing-policy', 'input-policy']) {
    const f = await fixture();
    try {
      if (scenario === 'stale') f.state.live = false;
      if (scenario === 'reset') f.hooks.afterRead = () => { f.state.entry.sessionId = randomUUID(); };
      if (scenario === 'policy') f.hooks.afterRead = () => { f.state.config.tools = { deny: [KNOWLEDGE_DOWNLOAD_TOOL] }; };
      if (scenario === 'remote') f.state.remote = true;
      if (scenario === 'sandbox') f.context.sandboxed = true;
      if (scenario === 'missing-policy') delete f.context.fsPolicy;
      if (scenario === 'input-policy') f.context.assertInputCommitAllowed = () => { throw new Error('upload revoked'); };
      const response = await f.run();
      assert.equal(response.details.ok, false, scenario); assert.equal(response.details.state, 'rejected', scenario); assert.equal(f.calls.imports, 0, scenario);
      assert.equal(existsSync(join(f.data, 'knowledge.sqlite')), false, scenario);
    } finally { await f.close(); }
  }
});

test('native knowledge import: relative locator never supplies session or filesystem authority', async () => {
  const f = await fixture();
  try {
    for (const value of ['../outside.pdf', '/outside.pdf', 'C:\\outside.pdf', '\\\\server\\share.pdf', 'openclaw-file://forged', 'downloads/../paper.pdf', 'downloads//paper.pdf', 'downloads/./paper.pdf']) {
      assert.equal((await f.run({ path: value })).details.ok, false, value);
    }
    assert.equal((await f.run({ sessionId: 'forged' })).details.ok, false);
    assert.equal(f.calls.reads, 0); assert.equal(f.calls.imports, 0);
  } finally { await f.close(); }
});

test('native knowledge import: actual SDK refuses symlink and hardlink sources and caps bytes', async () => {
  const f = await fixture();
  try {
    const target = join(f.workspace, 'downloads', 'paper.pdf');
    await link(target, join(f.workspace, 'downloads', 'hard.pdf'));
    assert.equal((await f.run({ path: 'downloads/hard.pdf' })).details.ok, false);
    await rm(join(f.workspace, 'downloads', 'hard.pdf'));
    await mkdir(join(f.temporary, 'outside')); await writeFile(join(f.temporary, 'outside', 'secret.pdf'), 'outside');
    await symlink(join(f.temporary, 'outside'), join(f.workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal((await f.run({ path: 'linked/secret.pdf' })).details.ok, false);
    await writeFile(join(f.workspace, 'downloads', 'large.bin'), Buffer.alloc(32 * 1024 * 1024 + 1));
    assert.equal((await f.run({ path: 'downloads/large.bin' })).details.ok, false);
    assert.equal(f.calls.imports, 0);
  } finally { await f.close(); }
});

test('native knowledge import: cancellation, in-flight changes and final guard revocation roll back', async () => {
  for (const scenario of ['cancel', 'bytes', 'replace', 'permission-at-commit']) {
    const f = await fixture();
    try {
      const abort = new AbortController();
      if (scenario === 'cancel') f.hooks.afterRead = () => abort.abort();
      if (scenario === 'bytes') f.hooks.afterRead = () => writeFile(join(f.workspace, 'downloads', 'paper.pdf'), 'changed');
      if (scenario === 'replace') f.hooks.afterRead = async () => { const file = join(f.workspace, 'downloads', 'paper.pdf'); await rename(file, file + '.old'); await writeFile(file, '%PDF-synthetic knowledge source\n'); };
      if (scenario === 'permission-at-commit') f.hooks.commitGuard = number => { if (number === 3) f.state.live = false; };
      const operationId = randomUUID(), response = await f.run({ operationId }, abort.signal);
      assert.equal(response.details.ok, false, scenario);
      if (existsSync(join(f.data, 'knowledge.sqlite'))) {
        const repo = f.inspect(); try { assert.equal(repo.overview().totals.sources, 0, scenario); assert.equal(repo.changes({ operationId, afterSequence: 0, limit: 20 }).operation.found, false, scenario); } finally { repo.close(); }
      }
    } finally { await f.close(); }
  }
});

test('native knowledge import: missing SDK directories, executable overrides and inconsistent bindings fail before storage', async () => {
  for (const scenario of ['no-native-data', 'native-relative-data', 'native-other-data', 'command', 'url', 'headers', 'disabled', 'relative-data', 'home-env', 'conflicting-override', 'changed-binding', 'changed-native-binding']) {
    const f = await fixture();
    try {
      const server = f.state.loaded.config.mcpServers['knowledge-wiki'];
      if (scenario === 'no-native-data') delete f.pluginConfig.dataDirectory;
      if (scenario === 'native-relative-data') f.pluginConfig.dataDirectory = 'relative-native-library';
      if (scenario === 'native-other-data') f.pluginConfig.dataDirectory = join(f.temporary, 'other-native-library');
      if (scenario === 'command') server.command = 'other-node';
      if (scenario === 'url') server.url = 'https://example.org/mcp';
      if (scenario === 'headers') server.headers = {};
      if (scenario === 'disabled') server.enabled = false;
      if (scenario === 'relative-data') server.env.MCP_APP_DATA_DIR = 'relative-library';
      if (scenario === 'home-env') server.env.HOME = join(f.temporary, 'other-home');
      if (scenario === 'conflicting-override') server.env = { PLUGIN_DATA: f.data, MCP_APP_DATA_DIR: join(f.temporary, 'different-explicit-library') };
      if (scenario === 'changed-binding') f.hooks.binding = number => { if (number === 2) server.env.MCP_APP_DATA_DIR = join(f.temporary, 'other-library'); };
      if (scenario === 'changed-native-binding') f.hooks.afterRead = () => { f.pluginConfig.dataDirectory = join(f.temporary, 'new-native-library'); };
      const response = await f.run();
      assert.equal(response.details.ok, false, scenario);
      if (scenario === 'no-native-data') assert.match(response.details.error.message, /host.*dataDirectory/);
      assert.equal(f.calls.imports, 0, scenario); assert.equal(existsSync(join(f.data, 'knowledge.sqlite')), false, scenario);
    } finally { await f.close(); }
  }
});

test('native knowledge import: unconfirmed writes are not replayed and leave an operation receipt', async () => {
  const f = await fixture();
  try {
    f.hooks.unknownWrite = true;
    const operationId = randomUUID(), response = await f.run({ operationId });
    assert.equal(response.details.state, 'unknown'); assert.equal(response.details.operationId, operationId); assert.equal(f.calls.imports, 1);
    const repo = f.inspect(); try { assert.equal(repo.changes({ operationId, afterSequence: 0, limit: 20 }).operation.found, true); assert.equal(repo.overview().totals.sources, 1); } finally { repo.close(); }
  } finally { await f.close(); }
});

test('native knowledge import: a 32-MiB original stays outside the model response and known operations remain idempotent', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.workspace, 'downloads', 'large.bin'), Buffer.alloc(32 * 1024 * 1024, 17));
    const input = { operationId: randomUUID(), path: 'downloads/large.bin' };
    const first = await f.run(input), repeated = await f.run(input);
    assert.equal(first.details.ok, true); assert.equal(first.details.data.byteLength, 32 * 1024 * 1024);
    assert.deepEqual(repeated.details, first.details); assert.ok(Buffer.byteLength(JSON.stringify(first)) < 8192);
    const repo = f.inspect(); try { assert.equal(repo.overview().totals.sources, 1); } finally { repo.close(); }
  } finally { await f.close(); }
});
