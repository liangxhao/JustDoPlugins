import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import JSZip from 'jszip';
import { renderPng } from 'sculta-3d';

const code = 'units("mm")\ntray = box(40, 30, 12)';
const edited = 'units("mm")\ntray = box(48, 30, 12)';
const invalid = 'tray = unrecognized_primitive(1)';

test('Sculta opens a saved model, validates revisions and exports from the isolated runtime', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sculta-server-test-'));
  const app = join(directory, 'app');
  const connect = async () => {
    const client = new Client({ name: 'sculta-server-test', version: '1' });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(app, 'server.cjs')],
      cwd: directory,
      env: { PLUGIN_DATA: join(directory, 'data'), npm_config_offline: 'true' },
      stderr: 'pipe',
    }));
    return client;
  };
  let client;
  try {
    await cp(resolve('plugins/extensions/sculta/dist'), app, { recursive: true });
    const notices = JSON.parse(await readFile(join(app, 'THIRD_PARTY_NOTICES.json'), 'utf8'));
    assert.equal(notices.find(pkg => pkg.name === 'sculta-3d')?.license, 'GPL-3.0-or-later');
    assert.match(await readFile(join(app, 'sculta-3d/SOURCE.md'), 'utf8'), /sources\/sculta-0\.4\.7\.tar\.gz/);
    client = await connect();
    const { tools } = await client.listTools();
    assert.equal(tools.find(tool => tool.name === 'create_model')._meta.ui.resourceUri, 'ui://sculta/app.html');
    assert.deepEqual(tools.find(tool => tool.name === 'open_document').annotations, {
      readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    assert.deepEqual(tools.find(tool => tool.name === 'export_model')._meta.ui.visibility, ['app']);
    assert.deepEqual(tools.find(tool => tool.name === 'read_model_export_chunk')._meta.ui.visibility, ['app']);
    assert.deepEqual(tools.find(tool => tool.name === 'preview_file')._meta['openai/ui'].entrypoints, [
      { type: 'file', extensions: ['.sculta', '.glb', '.stl'] },
    ]);
    const call = async (name, args, expectation) => {
      const result = await client.callTool({ name, arguments: args });
      if (expectation) {
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, expectation);
        return;
      }
      assert.equal(Boolean(result.isError), false, result.content[0]?.text);
      return result.structuredContent;
    };
    for (const name of ['model.sculta', 'assembly.glb', 'part.STL']) {
      const openedFile = { name, resourceUri: 'openclaw-file://fixture' };
      assert.deepEqual(await call('preview_file', { file: openedFile }), { file: openedFile });
    }
    await call('preview_file', { file: { name: 'model.obj', resourceUri: 'openclaw-file://fixture' } }, /expected/i);
    assert.match((await call('model_language', {})).reference, /defaults to mm/);
    assert.match((await call('model_language', { topic: 'curves' })).reference, /nurbs/i);
    await call('create_model', { title: 'Invalid model', code: invalid }, /unknown function/i);
    const created = await call('create_model', { title: 'Tray', code });
    assert.equal(created.kind, 'sculta');
    assert.equal(created.revision, 1);
    assert.equal(created.historySnapshot, 1);
    assert.deepEqual(created.data, { code });
    assert.equal((await call('list_documents', {})).documents.length, 1);
    const longCode = `${code}\n# ${'山'.repeat(10_000)}`;
    assert.ok(Buffer.byteLength(longCode) > 24 * 1024);
    const longModel = await call('create_model', { title: 'Tray with notes', code: longCode });
    assert.equal(longModel.historySnapshot, 1);
    assert.equal(longModel.data, undefined, 'The view receipt references large scripts without embedding them');

    const { id } = created;
    const inspected = await call('inspect_model', { id });
    assert.deepEqual(inspected, {
      instanceCount: 0,
      partCount: 1,
      unit: 'mm',
      parts: [{ name: 'tray', triangles: 12, size: [40, 30, 12], watertight: true }],
      warnings: [],
    });
    await call('inspect_model', { id, code }, /exactly one/i);
    await call('replace_model', { id, expectedRevision: 1, code: invalid }, /unknown function/i);
    const before = await call('read_document', { id });
    assert.equal(before.revision, 1);
    assert.deepEqual(before.data, { code });
    const updated = await call('replace_model', { id, expectedRevision: 1, code: edited });
    assert.equal(updated.id, id);
    assert.equal(updated.revision, 2);
    await call('replace_model', { id, expectedRevision: 1, code }, /conflict/i);
    await client.close();
    client = await connect();
    assert.deepEqual((await call('read_document', { id })).data, { code: edited });
    assert.deepEqual((await call('read_document', { id: longModel.id })).data, { code: longCode });
    const opened = await call('open_document', { id });
    assert.equal(opened.historySnapshot, 1);
    assert.equal(opened.revision, 2);
    assert.equal(opened.data, undefined, 'Opening an existing model requires a separately authorized read');
    const blank = await call('new_document', { title: 'Blank model' });
    assert.equal(blank.historySnapshot, 1);
    assert.equal(blank.revision, 1);

    for (const [format, mimeType] of Object.entries({ glb: 'model/gltf-binary', stl: 'model/stl', png: 'image/png' })) {
      const result = await client.callTool({ name: 'export_model', arguments: { code: edited, format } });
      assert.equal(Boolean(result.isError), false, result.content[0]?.text);
      assert.deepEqual(result.content, []);
      assert.equal(result.structuredContent.extension, format);
      assert.equal(result.structuredContent.mimeType, mimeType);
      const bytes = Buffer.from(result.structuredContent.blob, 'base64');
      if (format === 'glb') assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
      if (format === 'stl') assert.equal(bytes.readUInt32LE(80), 12);
      if (format === 'png') {
        const quad = await renderPng(edited, 512, { scene: true, strict: true, unit: 'mm', view: 'quad' });
        assert.ok(bytes.equals(quad), 'Manual PNG export keeps the four views');
      }
    }
    const isoExport = await call('export_model', { code: edited, format: 'png', view: 'iso' });
    const iso = await renderPng(edited, 512, { scene: true, strict: true, unit: 'mm', view: 'iso' });
    assert.ok(Buffer.from(isoExport.blob, 'base64').equals(iso), 'The requested preview is one isometric view');
    await call('export_model', { code: edited, format: 'glb', view: 'iso' }, /only PNG/i);
    const inchCode = 'units("in")\ntray = box(4, 2, 1)';
    const inchModel = await call('inspect_model', { code: inchCode });
    assert.equal(inchModel.unit, 'in');
    assert.deepEqual(inchModel.parts[0].size, [4, 2, 1]);
    const inchStl = await call('export_model', { code: inchCode, format: 'stl' });
    const stl = Buffer.from(inchStl.blob, 'base64');
    const x = [];
    for (let triangle = 84; triangle < stl.length; triangle += 50)
      for (let coordinate = triangle + 12; coordinate < triangle + 48; coordinate += 12)
        x.push(stl.readFloatLE(coordinate));
    assert.ok(Math.abs(Math.max(...x) - Math.min(...x) - 101.6) < 0.001);

    const inchAssembly = `${inchCode}\npeg = cyl(0.5, 3) | move(8, 0, 0)`;
    const step = await call('export_model', { code: inchAssembly, format: 'step' });
    assert.equal(step.extension, 'step');
    assert.equal(step.mimeType, 'model/step');
    const exchange = Buffer.from(step.blob, 'base64').toString('utf8');
    assert.match(exchange, /^ISO-10303-21;\n/);
    assert.match(exchange, /END-ISO-10303-21;\n$/);
    assert.match(exchange, /FILE_SCHEMA\(\('AUTOMOTIVE_DESIGN/);
    assert.match(exchange, /CONVERSION_BASED_UNIT\('INCH'/);
    assert.match(exchange, /MANIFOLD_SOLID_BREP\('tray'/);
    assert.match(exchange, /MANIFOLD_SOLID_BREP\('peg'/);
    assert.match(exchange, /CYLINDRICAL_SURFACE\('/);

    const printModel = await call('export_model', { code: inchAssembly, format: '3mf' });
    assert.equal(printModel.extension, '3mf');
    assert.equal(printModel.mimeType, 'model/3mf');
    const archive = await JSZip.loadAsync(Buffer.from(printModel.blob, 'base64'), { checkCRC32: true });
    assert.ok(archive.file('[Content_Types].xml'));
    assert.ok(archive.file('_rels/.rels'));
    const mesh = await archive.file('3D/3dmodel.model')?.async('string');
    assert.match(mesh, /<model unit="inch"/);
    assert.match(mesh, /<object[^>]+name="tray"/);
    assert.match(mesh, /<object[^>]+name="peg"/);
    assert.match(mesh, /<vertex x="-2\.000000" y="-1\.000000" z="-0\.500000"\/>/);
    assert.match(mesh, /<build><item objectid="1"\/><item objectid="2"\/><\/build>/);

    const instances = '_pin = cyl(0.25, 1)\ninst(_pin, at=[(0,0,2),(2,0,2)], name="peg")';
    assert.equal((await call('create_model', { code: instances, title: 'Two pegs' })).revision, 1);
    const instanceSummary = await call('inspect_model', { code: instances });
    assert.equal(instanceSummary.partCount, 0);
    assert.equal(instanceSummary.instanceCount, 2);
    const assembly = await call('export_model', { code: instances, format: 'glb' });
    assert.equal(Buffer.from(assembly.blob, 'base64').toString('ascii', 0, 4), 'glTF');
    await call('export_model', { code, format: 'glb', path: 'unexpected.glb' }, /unrecognized|unknown/i);

    const denseScene = Array.from({ length: 12 }, (_, index) =>
      `part${index} = sphere(10, segs=128, rings=32, at=(${index * 30},0,0))`).join('\n');
    const [denseExport, draftInspection, savedInspection] = await Promise.all([
      call('export_model', { code: denseScene, format: 'stl' }),
      call('inspect_model', { code: longCode }),
      call('inspect_model', { id: longModel.id }),
    ]);
    const denseStl = Buffer.from(denseExport.blob, 'base64');
    assert.ok(denseStl.byteLength > 3 * 1024 * 1024);
    assert.equal(denseStl.byteLength, 84 + 50 * denseStl.readUInt32LE(80));
    assert.deepEqual(draftInspection, savedInspection);

    const chunkBytes = 3 * 1024 * 1024;
    const largerScene = Array.from({ length: 28 }, (_, index) =>
      `part${index} = sphere(10, segs=128, rings=32, at=(${index * 30},0,0))`).join('\n');
    const payload = Buffer.from(JSON.stringify({ code: `${largerScene}\n# ${'x'.repeat(chunkBytes)}` }));
    let uploadId;
    for (let offset = 0; offset < payload.length; offset += chunkBytes) {
      const chunk = payload.subarray(offset, offset + chunkBytes);
      const stage = await call('stage_document_chunk', {
        ...(uploadId ? { uploadId } : {}), offset, size: payload.length, blob: chunk.toString('base64'),
      });
      uploadId = stage.uploadId;
      assert.equal(stage.offset, offset + chunk.length);
    }
    await call('export_model', { code, uploadId, format: 'stl' }, /exactly one/i);
    const { exportId, size, extension, mimeType, blob } = await call('export_model', { uploadId, format: 'stl' });
    assert.equal(extension, 'stl');
    assert.equal(mimeType, 'model/stl');
    assert.equal(blob, undefined);
    assert.ok(Math.ceil(size / 3) * 4 > 10 * 1024 * 1024, 'An inline Base64 result would exceed the MCP frame size');
    await call('export_model', { uploadId, format: 'stl' }, /expired/i);
    await call('read_model_export_chunk', { exportId: '00000000-0000-4000-8000-000000000000', offset: 0 }, /expired/i);
    await call('read_model_export_chunk', { exportId, offset: chunkBytes }, /out of order/i);
    const parts = [];
    for (let offset = 0; offset < size; offset += chunkBytes) {
      const part = await call('read_model_export_chunk', { exportId, offset });
      assert.equal(part.offset, offset);
      const bytes = Buffer.from(part.blob, 'base64');
      assert.equal(bytes.length, Math.min(chunkBytes, size - offset));
      parts.push(bytes);
    }
    const largerStl = Buffer.concat(parts);
    assert.equal(largerStl.length, size);
    assert.equal(largerStl.length, 84 + 50 * largerStl.readUInt32LE(80));
    await call('read_model_export_chunk', { exportId, offset: 0 }, /expired/i);
  } finally {
    await client?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
