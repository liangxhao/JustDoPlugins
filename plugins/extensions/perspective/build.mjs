import assert from 'node:assert/strict';
import { copyFile, readFile } from 'node:fs/promises';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { build } from 'esbuild';

/** Keep the browser workers and registered renderers compatible with the offline sandbox. */
export function browserPlugins() {
  return [{ name: 'offline-perspective-browser', setup(builder) {
    builder.onLoad({ filter: /[\\/]perspective[\\/]engine-worker\.ts$/ }, async args => {
      const require = createRequire(import.meta.url);
      const client = dirname(require.resolve('@perspective-dev/client/package.json'));
      const worker = await build({
        absWorkingDir: builder.initialOptions.absWorkingDir,
        entryPoints: [join(client, 'src/ts/perspective-server.worker.ts')],
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        target: 'chrome132',
        minify: true,
        metafile: true,
      });
      // The normal entry already carries the client's license. Reject any new
      // source dependency hidden from the main bundle's license inventory.
      for (const input of Object.keys(worker.metafile.inputs))
        assert.ok(relative(client, resolve(builder.initialOptions.absWorkingDir, input)).startsWith(`src${sep}`), `Unexpected engine worker dependency: ${input}`);
      assert.ok(Object.values(worker.metafile.outputs).every(file => file.imports.length === 0), 'The engine worker must be self-contained.');
      const contents = await readFile(args.path, 'utf8');
      const source = 'declare const PERSPECTIVE_ENGINE_WORKER_SOURCE: string;';
      assert.equal(contents.split(source).length, 2, 'Engine worker source declaration changed.');
      return {
        contents: contents.replace(source, () => `const PERSPECTIVE_ENGINE_WORKER_SOURCE = ${JSON.stringify(worker.outputFiles[0].text)};`),
        loader: 'ts',
        resolveDir: dirname(args.path),
      };
    });
    builder.onLoad({ filter: /[\\/]viewer-charts[\\/]dist[\\/]esm[\\/]perspective-viewer-charts\.js$/ }, async args => {
      const contents = await readFile(args.path, 'utf8');
      const auto = /([\w$]+)\(\);export\{/g;
      const workerSource = /new Blob\(\[([\w$]+)\],\{type:"application\/javascript"\}\)/g;
      const footer = /export\{[\w$]+ as WorkerRenderer,[\w$]+ as bootstrapInProcess\};\\n(?=')/g;
      const workerStart = /let ([\w$]+)=await [\w$]+\(\),([\w$]+)=new Worker\(\1,\{type:"module",name:"viewer-charts"\}\);/g;
      const sources = [...contents.matchAll(workerSource)];
      const footers = [...contents.matchAll(footer)];
      assert.equal([...contents.matchAll(auto)].length, 1, 'Upstream chart auto-registration changed.');
      assert.equal(sources.length, 1, 'Upstream chart worker source changed.');
      assert.equal(footers.length, 1, 'Upstream chart worker exports changed.');
      assert.equal([...contents.matchAll(workerStart)].length, 1, 'Upstream chart worker start changed.');
      const names = ['X Bar','Y Bar','Y Line','Y Scatter','Y Area','X/Y Scatter','X/Y Line','Density','Treemap','Sunburst','Heatmap','Candlestick','OHLC'];
      const program = sources[0][1];
      const exportLength = footers[0][0].length - 1; // The escaped newline is one character in the Blob.
      return {
        contents: contents
          .replace(auto, (_match, register) => `${register}(${names.map(name => JSON.stringify(name)).join(',')});export{`)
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
  const client = dirname(clientPackage);
  const server = dirname(require.resolve('@perspective-dev/server/package.json'));
  for (const name of ['client', 'server', 'viewer', 'viewer-datagrid', 'viewer-charts'])
    assert.equal(
      JSON.parse(await readFile(require.resolve(`@perspective-dev/${name}/package.json`), 'utf8'))
        .version,
      '5.6.0',
      `Unsupported style/engine version: ${name}`,
    );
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
          builder.onLoad(
            { filter: /[\\/]viewer-charts[\\/]src[\\/]ts[\\/]plugin[\\/]plugin\.ts$/ },
            async args => ({
              contents:
                'const HTMLElement=class {}; const CSSStyleSheet=class { replaceSync() {} };\n' +
                (await readFile(args.path, 'utf8')),
              resolveDir: dirname(args.path),
              loader: 'ts',
            }),
          );
          builder.onLoad(
            {
              filter:
                /[\\/]viewer-datagrid[\\/]src[\\/]ts[\\/]plugin[\\/]plugin_config_schema\.ts$/,
            },
            async args => ({
              contents:
                'const window={getComputedStyle:()=>({getPropertyValue:()=>""})};\n' +
                (await readFile(args.path, 'utf8')),
              resolveDir: dirname(args.path),
              loader: 'ts',
            }),
          );
          builder.onResolve({ filter: /renderer\.worker\.js$/ }, args => {
            assert.ok(
              args.importer
                .replaceAll('\\', '/')
                .endsWith('/viewer-charts/src/ts/transport/renderer-transport.ts'),
            );
            return { path: 'unused-renderer-worker', namespace: 'schema-only' };
          });
          builder.onLoad({ filter: /.*/, namespace: 'schema-only' }, () => ({
            contents:
              'export default () => { throw new Error("Style validation cannot create a renderer."); };',
            loader: 'js',
          }));
          builder.onLoad({ filter: /perspective\.node\.js$/ }, async args => {
            let contents = await readFile(args.path, 'utf8');
            for (const [from, to] of [
              [
                'path.join(__dirname, "../../dist/wasm/perspective-js.wasm")',
                'path.join(__dirname, "perspective-js.wasm")',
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
    [join(server, 'dist/wasm/perspective-server.wasm'), 'perspective-server.wasm'],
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
      ...Object.keys(engine.metafile.inputs).filter(file => !file.startsWith('schema-only:')),
      ...wasm.map(([file]) => file),
    ],
  };
}
