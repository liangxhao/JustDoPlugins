import assert from 'node:assert/strict';
import { copyFile, readFile } from 'node:fs/promises';
import { builtinModules, createRequire } from 'node:module';
import { dirname, extname, join, posix, relative, resolve, sep } from 'node:path';
import { Script } from 'node:vm';
import { build } from 'esbuild';
import { analysisPlugins } from '../../../shared/analysis.ts';

const perspectiveVersion = '5.12.0';
const schemaSource = 'perspective-schema-source';

/** Keep the browser workers and registered renderers compatible with the offline sandbox. */
export function browserPlugins() {
  return [{ name: 'offline-perspective-browser', setup(builder) {
    builder.onLoad({ filter: /[\\/]perspective[\\/]engine-worker\.ts$/ }, async args => {
      const require = createRequire(import.meta.url);
      const client = dirname(require.resolve('@perspective-dev/client/package.json'));
      // The client publishes a self-contained classic script in its prebuilt distribution.
      const workerPath = join(client, 'dist/cdn/perspective-server.worker.js');
      const worker = (await readFile(workerPath, 'utf8')).replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]+\s*$/, '');
      assert.doesNotMatch(worker, /\b(?:import|importScripts|fetch|WebSocket|XMLHttpRequest)\s*\(/, 'The engine worker must be self-contained.');
      new Script(worker, { filename: workerPath });
      const contents = await readFile(args.path, 'utf8');
      const source = 'declare const PERSPECTIVE_ENGINE_WORKER_SOURCE: string;';
      assert.equal(contents.split(source).length, 2, 'Engine worker source declaration changed.');
      return {
        contents: contents.replace(source, () => `const PERSPECTIVE_ENGINE_WORKER_SOURCE = ${JSON.stringify(worker)};`),
        loader: 'ts',
        resolveDir: dirname(args.path),
        watchFiles: [workerPath],
      };
    });
    builder.onLoad({ filter: /[\\/]viewer-charts[\\/]dist[\\/]esm[\\/]perspective-viewer-charts\.js$/ }, async args => {
      const contents = await readFile(args.path, 'utf8');
      const auto = /^([\w$]+)\(\);(?=\r?\nexport \{)/gm;
      const workerSource = /new Blob\(\[([\w$]+)\], \{\s*type: "application\/javascript"\s*\}\)/g;
      const footer = /export\{[\w$]+ as WorkerRenderer\};\\n(?=')/g;
      const workerStart = /let ([\w$]+) = await [\w$]+\(\), ([\w$]+) = new Worker\(\1, \{ type: "module", name: "viewer-charts" \}\);/g;
      const sources = [...contents.matchAll(workerSource)];
      const footers = [...contents.matchAll(footer)];
      assert.equal([...contents.matchAll(auto)].length, 1, 'Upstream chart auto-registration changed.');
      assert.equal(sources.length, 1, 'Upstream chart worker source changed.');
      assert.equal(footers.length, 1, 'Upstream chart worker exports changed.');
      assert.equal([...contents.matchAll(workerStart)].length, 1, 'Upstream chart worker start changed.');
      const names = analysisPlugins.filter(name => name !== 'Datagrid');
      const program = sources[0][1];
      const exportLength = footers[0][0].length - 1; // The escaped newline is one character in the Blob.
      return {
        contents: contents
          .replace(auto, (_match, register) => `${register}(${names.map(name => JSON.stringify(name)).join(',')});`)
          // Preserve the original module source for the upstream in-process
          // path. Only the actual Worker creation uses a classic copy.
          .replace(workerStart, (_match, url, worker) => `let ${url}=URL.createObjectURL(new Blob([${program}.slice(0,-${exportLength})],{type:"application/javascript"})),${worker};try{${worker}=new Worker(${url},{type:"classic",name:"viewer-charts"})}finally{URL.revokeObjectURL(${url})}`),
        loader: 'js',
        resolveDir: dirname(args.path),
      };
    });
  } }];
}

/** Relocate the pinned public Node distribution's WASM assets for offline use. */
export async function buildAdditionalAssets(root, output) {
  const require = createRequire(import.meta.url);
  const clientPackage = require.resolve('@perspective-dev/client/package.json');
  const viewerPackage = require.resolve('@perspective-dev/viewer/package.json');
  const layoutPackage = createRequire(viewerPackage).resolve('regular-layout/package.json');
  const client = dirname(clientPackage);
  const server = dirname(require.resolve('@perspective-dev/server/package.json'));
  for (const name of ['client', 'server', 'viewer', 'viewer-datagrid', 'viewer-charts'])
    assert.equal(
      JSON.parse(await readFile(require.resolve(`@perspective-dev/${name}/package.json`), 'utf8'))
        .version,
      perspectiveVersion,
      `Unsupported style/engine version: ${name}`,
    );
  // The published packages include their original schema modules in source maps.
  const sources = new Map();
  const sourceMaps = [];
  const schemaPackages = new Map();
  for (const name of ['viewer', 'viewer-charts', 'viewer-datagrid']) {
    const directory = dirname(require.resolve(`@perspective-dev/${name}/package.json`));
    const bundle = name === 'viewer' ? 'perspective-viewer' : `perspective-${name}`;
    const file = join(directory, `dist/esm/${bundle}.js.map`);
    const map = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(map.sources.length, map.sourcesContent.length, `Incomplete upstream schema sources: ${name}`);
    schemaPackages.set(name, directory);
    sourceMaps.push(relative(root, file));
    for (const [index, source] of map.sources.entries()) {
      const path = resolve(dirname(file), source);
      if (path.startsWith(join(directory, 'src') + sep)) {
        const id = `@perspective-dev/${name}/${relative(directory, path).replaceAll('\\', '/')}`;
        sources.set(id, { path, contents: map.sourcesContent[index] });
      }
    }
  }
  const extract = join(dirname(require.resolve('pro_self_extracting_wasm')), 'extract.mjs');
  const engine = await build({
    absWorkingDir: root,
    entryPoints: ['plugins/extensions/perspective/validation-worker.ts'],
    outfile: join(output, 'validation-worker.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    loader: { '.css': 'text' },
    banner: {
      js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);",
    },
    // Validation only extracts packaged WASM. The compressor's Node entry has
    // an unrelated runtime.wasm side effect and is not needed at runtime.
    alias: { pro_self_extracting_wasm: extract },
    define: {
      'process.env.WS_NO_BUFFER_UTIL': '"1"',
      'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
    },
    plugins: [
      {
        name: 'relocate-public-perspective-wasm',
        setup(builder) {
          // These public modules only compute style schemas. Lexical stubs keep
          // their unused DOM/renderer definitions out of Node without changing
          // global feature detection used by the real WASM query engine.
          builder.onResolve({ filter: /^@perspective-dev\/viewer(-charts|-datagrid)?\/src\// }, args => ({
            path: args.path,
            namespace: schemaSource,
          }));
          builder.onResolve({ filter: /^perspective-node-style-utils$/, namespace: schemaSource }, () => ({
            path: join(root, 'plugins/extensions/perspective/node-style-utils.mjs'),
          }));
          builder.onResolve({ filter: /^@perspective-dev\/viewer\/select-detail$/, namespace: schemaSource }, args => ({
            path: require.resolve(args.path),
          }));
          builder.onResolve({ filter: /renderer\.worker\.ts$/, namespace: schemaSource }, args => {
            assert.ok(
              args.importer
                .replaceAll('\\', '/')
                .endsWith('/viewer-charts/src/ts/transport/renderer-transport.ts'),
            );
            return { path: 'unused-renderer-worker', namespace: 'schema-only' };
          });
          builder.onResolve({ filter: /^\.\.\/model\/index\.ts$/, namespace: schemaSource }, args => {
            assert.ok(args.importer.replaceAll('\\', '/').endsWith('/viewer-datagrid/src/ts/plugin/restore.ts'));
            return { path: 'unused-datagrid-model', namespace: 'schema-only' };
          });
          builder.onResolve({ filter: /^\.{1,2}\//, namespace: schemaSource }, args => ({
            path: posix.join(posix.dirname(args.importer), args.path),
            namespace: schemaSource,
          }));
          builder.onLoad({ filter: /.*/, namespace: schemaSource }, args => {
            const source = sources.get(args.path);
            assert.ok(typeof source?.contents === 'string', `Missing published Perspective schema source: ${args.path}`);
            let { contents } = source;
            const path = args.path;
            if (path.endsWith('/viewer-charts/src/ts/plugin/plugin.ts'))
              contents = 'const HTMLElement=class {}; const CSSStyleSheet=class { replaceSync() {} };\n' + contents;
            if (path.endsWith('/viewer-datagrid/src/ts/plugin/plugin_config_schema.ts'))
              contents = 'const window={getComputedStyle:()=>({getPropertyValue:()=>""})};\n' + contents;
            if (/\/viewer-(?:charts|datagrid)\/src\/ts\/plugin_utils\.ts$/.test(path))
              contents = 'import {nodeStyleUtilities} from "perspective-node-style-utils";\n' +
                'const customElements={get:()=>({plugin_utils:nodeStyleUtilities})};\n' + contents;
            const extensions = { '.css': 'text', '.json': 'json', '.ts': 'ts' };
            const loader = extensions[extname(args.path)];
            assert.ok(loader, `Unexpected Perspective schema file: ${args.path}`);
            return { contents, loader, resolveDir: dirname(source.path) };
          });
          builder.onLoad({ filter: /^unused-datagrid-model$/, namespace: 'schema-only' }, () => ({
            contents: 'export const PRIVATE_PLUGIN_SYMBOL = Symbol();',
            loader: 'js',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'schema-only' }, () => ({
            contents:
              'export default () => { throw new Error("Style validation cannot create a renderer."); };',
            loader: 'js',
          }));
          builder.onLoad({
            filter: /[\\/]viewer[\\/]dist[\\/]wasm[\\/]snippets[\\/]perspective-viewer-[a-f0-9]+[\\/]inline[12]\.js$/,
          }, async args => {
            const contents = await readFile(args.path, 'utf8');
            const observer = /^export const (ResizeObserver|IntersectionObserver) = window\.\1\s*$/.exec(contents)?.[1];
            assert.ok(observer, 'Upstream viewer observer binding changed.');
            return {
              contents: `export class ${observer} { constructor() { throw new Error("Style validation cannot observe a DOM."); } }`,
              loader: 'js',
            };
          });
          builder.onLoad({ filter: /perspective\.node\.js$/ }, async args => {
            let contents = await readFile(args.path, 'utf8');
            for (const [from, to] of [
              [
                'path.join(__dirname, "../../dist/wasm/perspective-js.wasm")',
                'path.join(__dirname, "perspective-js.wasm")',
              ],
              [
                'path.join(__dirname, "../../dist/wasm/perspective-migrate.wasm")',
                'path.join(__dirname, "perspective-migrate.wasm")',
              ],
              ['if (host_supports_memory64()) {', 'if (false) {'],
              [
                'resolve("@perspective-dev/server/dist/wasm/perspective-server.wasm")',
                'path.join(__dirname, "perspective-server.wasm")',
              ],
            ]) {
              assert.equal(contents.split(from).length, 2, `Upstream WASM layout changed: ${from}`);
              contents = contents.replace(from, to);
            }
            return { contents, loader: 'js', resolveDir: dirname(args.path) };
          });
        },
      },
    ],
    metafile: true,
  });
  const wasm = [
    [join(client, 'dist/wasm/perspective-js.wasm'), 'perspective-js.wasm'],
    [join(client, 'dist/wasm/perspective-migrate.wasm'), 'perspective-migrate.wasm'],
    [join(server, 'dist/wasm/perspective-server.wasm'), 'perspective-server.wasm'],
    [join(schemaPackages.get('viewer'), 'dist/wasm/perspective-viewer.wasm'), 'perspective-viewer.wasm'],
  ];
  for (const [from, to] of wasm) await copyFile(from, join(output, to));
  for (const artifact of Object.values(engine.metafile.outputs))
    for (const imported of artifact.imports)
      assert.ok(
        !imported.external || builtinModules.includes(imported.path.replace(/^node:/, '')),
        `Unexpected runtime dependency: ${imported.path}`,
      );
  return {
    assets: ['validation-worker.mjs', ...wasm.map(([, file]) => file)],
    inputs: [
      ...Object.keys(engine.metafile.inputs).filter(file =>
        !file.startsWith('schema-only:') && !file.startsWith(`${schemaSource}:`)),
      ...sourceMaps,
      // The published viewer ESM already bundles regular-layout.
      layoutPackage,
      ...wasm.map(([file]) => file),
    ],
  };
}
