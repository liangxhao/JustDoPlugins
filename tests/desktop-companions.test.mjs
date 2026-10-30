import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';

import { discoverApps } from '../scripts/apps.mjs';
import {
  buildDesktopCompanions,
  checkDesktopCompanions,
  discoverDesktopCompanions,
  legacyTypeScriptConfig,
  stageDesktopCompanion,
} from '../scripts/desktop-companions.mjs';

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-companion-tests-'));
  const put = async (file, value) => {
    const target = join(root, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  await mkdir(join(root, 'plugins/extensions'), { recursive: true });
  await put('package.json', { name: 'test-repository', type: 'module' });
  const plugin = async (name = 'example') => {
    await put(`plugins/extensions/${name}/package.json`, {
      name, version: '1.0.0', type: 'module', openclaw: { extensions: ['./index.ts'] },
      app: { main: 'main.ts', browser: 'app.ts', presentation: 'presentation.ts' },
    });
    await put(`plugins/extensions/${name}/app.plugin.json`, {
      id: name, nativePluginId: name, version: '1.0.0',
      entries: { main: 'main.mjs', browser: 'browser.mjs', presentation: 'presentation.mjs' },
    });
    for (const file of ['index.ts', 'main.ts', 'app.ts', 'presentation.ts'])
      await put(`plugins/extensions/${name}/${file}`, 'export {};');
    return (await discoverDesktopCompanions(root)).find(value => value.name === name);
  };
  try { await run({ root, put, plugin }); }
  finally {
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.match(root.split(/[\\/]/).at(-1), /^desktop-companion-tests-/);
    await rm(root, { recursive: true, force: true });
  }
}

async function installTools(put) {
  await put('node_modules/@app-plugin/build/package.json', {
    name: '@app-plugin/build', type: 'module',
    exports: { '.': './build.mjs', './typecheck': './typecheck.mjs' },
  });
  await put('node_modules/@app-plugin/build/typecheck.mjs', `
    import {readFile,writeFile} from 'node:fs/promises';
    import path from 'node:path';
    export async function typecheckAppPlugin(source,options){
      const pkg=JSON.parse(await readFile(path.join(source,'package.json'),'utf8'));
      const entries=[pkg.openclaw.extensions[0],pkg.app.main,pkg.app.browser,pkg.app.presentation];
      await writeFile(path.resolve(source,'../../../checked.json'),JSON.stringify({entries,options}));
    }
  `);
  await put('node_modules/@app-plugin/build/build.mjs', `
    import {createHash} from 'node:crypto';
    import {mkdir,readFile,writeFile} from 'node:fs/promises';
    import path from 'node:path';
    const sha=value=>createHash('sha256').update(value).digest('hex');
    export async function buildAppPlugin(source,destination){
      const manifest=JSON.parse(await readFile(path.join(source,'app.plugin.json'),'utf8'));
      const native='export default {id:'+JSON.stringify(manifest.id)+'};';
      const bytes={'main.mjs':'export const register=()=>({});','browser.mjs':'export const register=()=>{};',
        'presentation.mjs':'export const presentation={};',
        'native.binding.json':JSON.stringify({entry:'index.js',sha256:sha(native),profile:'single-file-v1'})};
      const files=Object.fromEntries(Object.entries(bytes).map(([name,value])=>[name,sha(value)]).sort(([a],[b])=>a.localeCompare(b)));
      const hash=sha(JSON.stringify({manifest,files}));
      const root=path.join(destination,manifest.id,hash);
      const packageRoot=path.join(destination,'packages',manifest.id,hash);
      const put=async(name,value)=>{const file=path.join(packageRoot,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,value);};
      for(const [name,value] of Object.entries(bytes))await put('app/'+name,value);
      await put('app/app.artifact.json',JSON.stringify({manifest,hash,files}));
      await put('index.js',native);
      await put('package.json',JSON.stringify({name:manifest.id,version:'1.0.0',type:'module',openclaw:{extensions:['./index.js']},files:['index.js','app/','openclaw.plugin.json','skills/','licenses/','LICENSE','THIRD_PARTY_NOTICES.json']}));
      await put('openclaw.plugin.json',JSON.stringify({id:manifest.id,skills:['./skills/task']}));
      await put('skills/task/SKILL.md','# Task');
      await put('licenses/dependency/LICENSE','Dependency license');
      await put('LICENSE','Package license');
      await put('THIRD_PARTY_NOTICES.json','{}');
      return {id:manifest.id,hash,root,packageRoot};
    }
  `);
}

test('no companion means no public tool dependency or additional build work', () => fixture(async ({ root, put }) => {
  await put('plugins/extensions/ordinary/package.json', {});
  const companions = await discoverDesktopCompanions(root);
  assert.deepEqual(companions, []);
  await checkDesktopCompanions(companions, root);
  assert.deepEqual(await buildDesktopCompanions(companions, root), []);
}));

test('desktop companions are discovered separately even with an app.ts browser entry', () => fixture(async ({ root, put, plugin }) => {
  await plugin('desktop');
  await put('plugins/extensions/editor/package.json', { mcpApp: { contractVersion: 1 } });
  await put('plugins/extensions/editor/app.ts', 'export {};');
  await put('plugins/extensions/editor/server.ts', 'export {};');
  assert.deepEqual((await discoverDesktopCompanions(root)).map(value => value.name), ['desktop']);
  assert.deepEqual(await discoverApps(root), ['editor']);
  await put('plugins/extensions/desktop/package.json', { app: {}, mcpApp: { contractVersion: 1 } });
  await assert.rejects(() => discoverApps(root), /cannot be combined/);
}));

test('partial or mismatched desktop declarations fail instead of silently skipping the package', () => fixture(async ({ root, put, plugin }) => {
  await put('plugins/extensions/partial/package.json', { app: { main: 'main.ts' } });
  await assert.rejects(() => discoverDesktopCompanions(root), /requires package.json.app and app.plugin.json/);
  await rm(join(root, 'plugins/extensions/partial/package.json'));
  await put('plugins/extensions/partial/app.plugin.json', { id: 'partial' });
  await assert.rejects(() => discoverDesktopCompanions(root), /requires package.json.app and app.plugin.json/);
  await put('plugins/extensions/partial/package.json', {});
  await rm(join(root, 'plugins/extensions/partial/app.plugin.json'));
  await plugin();
  await put('plugins/extensions/example/app.plugin.json', { id: 'other' });
  await assert.rejects(() => discoverDesktopCompanions(root), /identity must match/);
}));

test('legacy TypeScript excludes companion roots while the public checker sees all four entries', () => fixture(async ({ root, put, plugin }) => {
  const companion = await plugin();
  await put('shared/core.ts', 'export {};');
  const config = legacyTypeScriptConfig({ include: ['plugins/**/*.ts', 'shared/**/*.ts'], exclude: ['node_modules'] }, [companion], root);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root);
  assert.deepEqual(parsed.fileNames.map(file => file.replaceAll('\\', '/').slice(root.replaceAll('\\', '/').length + 1)), ['shared/core.ts']);
  await installTools(put);
  const sdk = join(root, 'public-sdk');
  await checkDesktopCompanions([companion], root, sdk);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'checked.json'), 'utf8')), {
    entries: ['./index.ts', 'main.ts', 'app.ts', 'presentation.ts'], options: { openclawSdkRoot: sdk },
  });
}));

test('a companion needs explicitly installed exports, without installing or borrowing a tool', () => fixture(async ({ root, plugin }) => {
  const companion = await plugin();
  await assert.rejects(() => checkDesktopCompanions([companion], root), /installed public @app-plugin\/build\/typecheck export.*no package is downloaded/);
  await assert.rejects(() => buildDesktopCompanions([companion], root), /installed public @app-plugin\/build export/);
}));

test('a workspace companion uses its own installed tool export when dependencies are nested', () => fixture(async ({ root, put, plugin }) => {
  const companion = await plugin();
  await put('node_modules/@app-plugin/build/package.json', { name: '@app-plugin/build', type: 'module', exports: { './typecheck': './wrong.mjs' } });
  await put('node_modules/@app-plugin/build/wrong.mjs', "throw new Error('The root tool must not override the declared package tool');");
  await put('plugins/extensions/example/node_modules/@app-plugin/build/package.json', { name: '@app-plugin/build', type: 'module', exports: { './typecheck': './check.mjs' } });
  await put('plugins/extensions/example/node_modules/@app-plugin/build/check.mjs', 'export async function typecheckAppPlugin() {}');
  await checkDesktopCompanions([companion], root);
  await rm(join(root, 'node_modules/@app-plugin/build/package.json'));
  await checkDesktopCompanions([companion], root);
}));

test('build and packaging preserve the complete package, exact native binding and artifact hash', () => fixture(async ({ root, put, plugin }) => {
  const companion = await plugin();
  await installTools(put);
  const [built] = await buildDesktopCompanions([companion], root);
  const staged = await stageDesktopCompanion(companion, root);
  assert.equal(staged.hash, built.hash);
  for (const file of ['index.js', 'package.json', 'openclaw.plugin.json', 'app/main.mjs', 'app/browser.mjs', 'app/presentation.mjs', 'app/native.binding.json', 'app/app.artifact.json', 'skills/task/SKILL.md', 'licenses/dependency/LICENSE', 'LICENSE', 'THIRD_PARTY_NOTICES.json']) {
    assert.ok(staged.files.includes(file), file);
    assert.deepEqual(await readFile(join(staged.target, file)), await readFile(join(built.packageRoot, file)));
  }
  const binding = JSON.parse(await readFile(join(staged.target, 'app/native.binding.json'), 'utf8'));
  assert.equal(binding.sha256, createHash('sha256').update(await readFile(join(staged.target, 'index.js'))).digest('hex'));
  assert.equal(JSON.parse(await readFile(join(staged.target, 'app/app.artifact.json'), 'utf8')).hash, built.hash);
  await put('plugins/extensions/example/main.ts', 'export const changed=true;');
  await assert.rejects(() => stageDesktopCompanion(companion, root), /sources changed/);
}));

test('modified package metadata or native bytes cannot reuse a successful build receipt', () => fixture(async ({ root, put, plugin }) => {
  const companion = await plugin();
  await installTools(put);
  const [built] = await buildDesktopCompanions([companion], root);
  const native = await readFile(join(built.packageRoot, 'index.js'));
  await writeFile(join(built.packageRoot, 'index.js'), 'changed native entry');
  await assert.rejects(() => stageDesktopCompanion(companion, root), /package integrity mismatch/);
  await writeFile(join(built.packageRoot, 'index.js'), native);
  await writeFile(join(built.packageRoot, 'openclaw.plugin.json'), '{}');
  await assert.rejects(() => stageDesktopCompanion(companion, root), /package integrity mismatch/);
}));

test('the packaging entry point creates a complete offline archive for a discovered companion', () => fixture(async ({ root, put, plugin }) => {
  const companion = await plugin();
  await installTools(put);
  await buildDesktopCompanions([companion], root);
  await mkdir(join(root, 'scripts'));
  for (const file of ['apps.mjs', 'desktop-companions.mjs', 'pack.mjs'])
    await copyFile(fileURLToPath(new URL('../scripts/' + file, import.meta.url)), join(root, 'scripts', file));
  const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const result = await promisify(execFile)(process.execPath, ['scripts/pack.mjs'], {
    cwd: root,
    env: { ...process.env, npm_execpath: npmCli, npm_config_offline: 'true' },
    windowsHide: true,
  });
  assert.match(result.stdout, /example: desktop import directory/);
  const archive = join(root, 'dist/archives/extensions/example-1.0.0.tgz');
  const hash = createHash('sha256').update(await readFile(archive)).digest('hex');
  assert.equal(await readFile(join(root, 'dist/archives/extensions/SHA256SUMS'), 'utf8'), `${hash}  example-1.0.0.tgz\n`);
}));
