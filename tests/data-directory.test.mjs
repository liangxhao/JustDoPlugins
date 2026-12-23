import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const compiled = await build({ entryPoints: ['shared/data-directory.ts'], bundle: true,
  platform: 'node', format: 'esm', write: false });
const { prepareAppDataDirectory, resolveAppDataDirectory } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const appDataKinds = ['univer', 'perspective', 'sculta'];

test('all extension manifests declare the same managed directory interface', async () => {
  for (const kind of appDataKinds) {
    const manifest = JSON.parse(await readFile(`plugins/extensions/${kind}/openclaw.plugin.json`, 'utf8'));
    assert.equal(manifest.mcpServers[kind].env.PLUGIN_DATA, '${PLUGIN_DATA}');
    const data = manifest.configSchema.properties.dataDirectory;
    assert.equal(data.type, 'string');
    const absolute = new RegExp(data.pattern);
    for (const value of ['/managed/library', 'C:/managed/library', 'C:\\managed\\library', '\\\\server\\share\\library']) assert.ok(absolute.test(value), value);
    assert.ok(!absolute.test('relative/library'));
    assert.ok(!manifest.configSchema.required?.includes('dataDirectory'));
  }
});

test('the managed directory takes precedence over standalone test settings', () => {
  for (const kind of appDataKinds) {
    const managed = resolve('synthetic-managed', kind), custom = resolve('synthetic-custom', kind);
    assert.equal(resolveAppDataDirectory(kind, { PLUGIN_DATA: managed }), managed);
    assert.equal(resolveAppDataDirectory(kind, { PLUGIN_DATA: managed, MCP_APP_DATA_DIR: custom }), managed);
    assert.equal(resolveAppDataDirectory(kind, { MCP_APP_DATA_DIR: custom }), custom);
    assert.throws(() => resolveAppDataDirectory(kind, {}), /requires PLUGIN_DATA/);
    assert.throws(() => resolveAppDataDirectory(kind, { PLUGIN_DATA: '' }), /requires PLUGIN_DATA/);
    assert.throws(() => resolveAppDataDirectory(kind, { PLUGIN_DATA: 'relative/path' }), /absolute/);
    assert.throws(() => resolveAppDataDirectory(kind, { PLUGIN_DATA: 'relative/path', MCP_APP_DATA_DIR: custom }), /absolute/);
    assert.equal(resolveAppDataDirectory(kind, { PLUGIN_DATA: managed, MCP_APP_DATA_DIR: 'relative/path' }), managed);
    assert.throws(() => resolveAppDataDirectory(kind, { PLUGIN_DATA: managed + '\0' }), /absolute/);
    if (process.platform === 'win32') assert.throws(() => resolveAppDataDirectory(kind, { PLUGIN_DATA: managed, plugin_data: custom }), /Conflicting/);
  }
});

test('preparation creates only the bound root and preserves its existing files', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'plugin-data-test-'));
  try {
    for (const kind of appDataKinds) {
      const directory = join(temporary, kind), environment = { PLUGIN_DATA: directory };
      const prepared = await Promise.all(Array.from({ length: 4 }, () => prepareAppDataDirectory(kind, environment)));
      assert.ok(prepared.every(value => value === directory));
      assert.deepEqual(await readdir(directory), []);
      await writeFile(join(directory, 'existing.sqlite'), 'Preserved user data');
      assert.equal(await prepareAppDataDirectory(kind, environment), directory);
      assert.equal(await readFile(join(directory, 'existing.sqlite'), 'utf8'), 'Preserved user data');
      assert.deepEqual(await readdir(directory), ['existing.sqlite']);
    }
    const environment = { PLUGIN_DATA: join(temporary, 'cancelled') };
    await assert.rejects(prepareAppDataDirectory('univer', environment, () => { throw new Error('stale invocation'); }), /stale/);
    assert.ok(!(await readdir(temporary)).includes('cancelled'));
  } finally {
    assert.equal(dirname(resolve(temporary)), resolve(tmpdir()));
    assert.ok(basename(temporary).startsWith('plugin-data-test-'));
    await rm(temporary, { recursive: true, force: true });
  }
});

test('preparation canonicalizes parent aliases and rejects a linked or non-directory root', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'plugin-data-root-test-'));
  try {
    const elsewhere = join(temporary, 'elsewhere'), linked = join(temporary, 'linked');
    await mkdir(elsewhere); await symlink(elsewhere, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(prepareAppDataDirectory('univer', { PLUGIN_DATA: linked }), /real directory/);
    assert.equal(await prepareAppDataDirectory('univer', { PLUGIN_DATA: join(linked, 'library') }), join(elsewhere, 'library'));
    const file = join(temporary, 'file'); await writeFile(file, 'not a directory');
    await assert.rejects(prepareAppDataDirectory('univer', { PLUGIN_DATA: file }), /real directory/);
  } finally {
    assert.equal(dirname(resolve(temporary)), resolve(tmpdir()));
    assert.ok(basename(temporary).startsWith('plugin-data-root-test-'));
    await rm(temporary, { recursive: true, force: true });
  }
});
