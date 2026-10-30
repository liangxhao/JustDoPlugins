import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const digest = value => createHash('sha256').update(value).digest('hex');
const inside = (root, file) => {
  const path = relative(root, file);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
};
const object = value => value && typeof value === 'object' && !Array.isArray(value);
async function optionalJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** Desktop companions are a separate protocol from MCP Apps. No build tool is loaded here. */
export async function discoverDesktopCompanions(root = repositoryRoot) {
  root = resolve(root);
  const result = [];
  for (const entry of await readdir(join(root, 'plugins/extensions'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const source = join(root, 'plugins/extensions', entry.name);
    const pkg = await optionalJson(join(source, 'package.json'));
    const manifest = await optionalJson(join(source, 'app.plugin.json'));
    if (pkg?.app === undefined && manifest === undefined) continue;
    assert.ok(object(pkg?.app) && object(manifest), `${entry.name}: desktop companion requires package.json.app and app.plugin.json`);
    assert.ok(pkg.mcpApp === undefined, `${entry.name}: desktop companion and MCP App registrations cannot be combined`);
    assert.match(entry.name, /^[a-z][a-z0-9-]*$/, 'Invalid desktop companion directory name');
    assert.equal(manifest.id, entry.name, `${entry.name}: desktop companion identity must match its directory`);
    result.push({ name: entry.name, source, pkg, manifest });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

/** Exclude whole companion graphs before TypeScript expands the legacy root include. */
export function legacyTypeScriptConfig(config, companions, root = repositoryRoot) {
  return {
    ...config,
    exclude: [
      ...(config.exclude ?? []),
      ...companions.map(plugin => relative(root, plugin.source).replaceAll('\\', '/') + '/**'),
    ],
  };
}

async function installedTool(root, specifier, name) {
  let location;
  try { location = createRequire(join(root, 'package.json')).resolve(specifier); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' && error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    throw new Error(`Desktop companions require the installed public ${specifier} export. Prepare compatible @app-plugin/build and SDK packages explicitly; no package is downloaded automatically.`, { cause: error });
  }
  const module = await import(pathToFileURL(location).href);
  assert.equal(typeof module[name], 'function', `Installed ${specifier} must export ${name}`);
  return module[name];
}

export async function checkDesktopCompanions(companions, root = repositoryRoot, sdkRoot) {
  if (!companions.length) return;
  for (const plugin of companions) {
    assert.equal(dirname(plugin.source), join(resolve(root), 'plugins/extensions'));
    const check = await installedTool(plugin.source, '@app-plugin/build/typecheck', 'typecheckAppPlugin');
    await check(plugin.source, { ...(sdkRoot ? { openclawSdkRoot: sdkRoot } : {}) });
  }
}

const ignoredSources = new Set(['node_modules', '.git', 'dist', 'build', 'test-results', '.agent-tasks']);
async function fileHashes(directory, ignored = new Set()) {
  const files = {};
  let bytes = 0;
  async function visit(path) {
    for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ignored.has(entry.name)) continue;
      const file = join(path, entry.name);
      const info = await lstat(file);
      assert.ok(!info.isSymbolicLink(), 'Companion inputs and packages cannot contain links');
      if (info.isDirectory()) await visit(file);
      else {
        assert.ok(info.isFile(), 'Companion inputs must be regular files');
        bytes += info.size;
        assert.ok(bytes <= 256 * 1024 * 1024 && Object.keys(files).length < 10000, 'Companion inventory exceeds build limits');
        files[relative(directory, file).replaceAll('\\', '/')] = digest(await readFile(file));
      }
    }
  }
  await visit(directory);
  return files;
}
async function sourceFingerprint(plugin, root) {
  const files = await fileHashes(plugin.source, ignoredSources);
  for (const name of ['package.json', 'package-lock.json']) {
    try { files['repository:' + name] = digest(await readFile(join(root, name))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return digest(JSON.stringify(files));
}
const outputRoot = root => join(root, 'dist/desktop-companions');
const receiptFile = (plugin, root) => join(outputRoot(root), 'receipts', plugin.name + '.json');

async function validatePackage(packageRoot, plugin, hash) {
  const pkg = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.openclaw?.extensions, ['./index.js'], 'Keep the complete built native package and its original entry');
  const artifact = JSON.parse(await readFile(join(packageRoot, 'app/app.artifact.json'), 'utf8'));
  assert.equal(artifact.manifest?.id, plugin.name, 'Built companion identity mismatch');
  assert.equal(artifact.hash, hash, 'Built companion hash mismatch');
  assert.equal(digest(JSON.stringify({ manifest: artifact.manifest, files: artifact.files })), hash, 'Built companion manifest integrity mismatch');
  assert.ok(object(artifact.files) && Object.keys(artifact.files).length > 0, 'Built companion file inventory is missing');
  for (const [name, expected] of Object.entries(artifact.files)) {
    const file = resolve(packageRoot, 'app', name);
    assert.ok(!isAbsolute(name) && inside(join(packageRoot, 'app'), file), 'Invalid built companion file path');
    assert.equal(digest(await readFile(file)), expected, 'Built companion asset integrity mismatch: ' + name);
  }
  const binding = JSON.parse(await readFile(join(packageRoot, 'app/native.binding.json'), 'utf8'));
  assert.equal(binding.entry, 'index.js', 'Native binding entry cannot be renamed');
  assert.equal(binding.sha256, digest(await readFile(join(packageRoot, 'index.js'))), 'Native binding integrity mismatch');
}

export async function buildDesktopCompanions(companions, root = repositoryRoot) {
  if (!companions.length) return [];
  root = resolve(root);
  const results = [];
  for (const plugin of companions) {
    assert.equal(dirname(plugin.source), join(root, 'plugins/extensions'));
    const build = await installedTool(plugin.source, '@app-plugin/build', 'buildAppPlugin');
    const sourceHash = await sourceFingerprint(plugin, root);
    const result = await build(plugin.source, outputRoot(root));
    assert.equal(result.id, plugin.name, 'Unexpected built companion identity');
    assert.match(result.hash, /^[a-f0-9]{64}$/, 'Invalid built companion hash');
    const packageRoot = join(outputRoot(root), 'packages', plugin.name, result.hash);
    assert.equal(resolve(result.packageRoot), packageRoot, 'Build package must stay in the declared output');
    assert.equal(sourceHash, await sourceFingerprint(plugin, root), 'Companion sources changed during the build');
    const packageFiles = await fileHashes(packageRoot);
    await validatePackage(packageRoot, plugin, result.hash);
    await mkdir(dirname(receiptFile(plugin, root)), { recursive: true });
    await writeFile(receiptFile(plugin, root), JSON.stringify({ version: 1, id: plugin.name, hash: result.hash, sourceHash, packageFiles }, null, 2) + '\n');
    results.push(result);
  }
  return results;
}

/** Copy the complete immutable package; never reconstruct or rename its native binding. */
export async function stageDesktopCompanion(plugin, root = repositoryRoot) {
  root = resolve(root);
  const receipt = await optionalJson(receiptFile(plugin, root));
  assert.ok(receipt?.version === 1 && receipt.id === plugin.name && /^[a-f0-9]{64}$/.test(receipt.hash), `${plugin.name}: build the desktop companion before packaging`);
  assert.equal(receipt.sourceHash, await sourceFingerprint(plugin, root), `${plugin.name}: companion sources changed; run npm run build before packaging`);
  const packageRoot = join(outputRoot(root), 'packages', plugin.name, receipt.hash);
  assert.deepEqual(await fileHashes(packageRoot), receipt.packageFiles, 'Built desktop package integrity mismatch');
  await validatePackage(packageRoot, plugin, receipt.hash);
  const extensions = join(root, 'dist/plugins/extensions');
  const target = join(extensions, plugin.name);
  assert.equal(dirname(target), extensions);
  await mkdir(extensions, { recursive: true });
  await rm(target, { recursive: true, force: true });
  await cp(packageRoot, target, { recursive: true });
  assert.deepEqual(await fileHashes(target), receipt.packageFiles, 'Staged desktop package integrity mismatch');
  return { target, files: Object.keys(receipt.packageFiles), hash: receipt.hash };
}
