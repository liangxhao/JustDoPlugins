import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import { build } from 'esbuild';
import { table as createTable } from '@perspective-dev/client/node';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const output = await build({
  stdin: { contents: `export * from './shared/contracts.ts'; export * from './shared/analysis.ts'; export { base64FromBytes } from './shared/file-contracts.ts'; export * from './plugins/extensions/perspective/data-input.ts'; export * from './plugins/extensions/perspective/arrow-input.ts'; export * from './plugins/extensions/perspective/json-file.ts';`, resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { validateData, parseAnalysisInput, readJsonFile, base64FromBytes, bytesFromBase64, analysisPlugins, inspectArrowInput, MAX_ARROW_BODY_BYTES, MAX_DOCUMENT_BYTES, MAX_JSON_PREVIEW_BYTES } = await import(
  `data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text + '\n//# sourceURL=perspective-data-test-bundle.mjs').toString('base64')}`
);
const arrowFixtures = JSON.parse(await readFile('tests/fixtures/perspective-arrow.json', 'utf8'));
const graphText = JSON.stringify({
  name: 'Example graph',
  stats: { nodeCount: 2, edgeCount: 1 },
  nodes: [
    { id: '001', venue: 'Conference', year: 2025, record_type: 'paper' },
    { id: '002', venue: ['Journal', 'Workshop'], year: 2026, sections: [{ title: 'Results' }] },
  ],
  edges: [{ id: 1, source: '001', target: '002', relation: 'cites' }],
});

test('Perspective canonical typed values prevent silent integer and calendar coercion', () => {
  const data = validateData('perspective', {
    rows: [{ id: '001', count: 2147483647, date: '2024-02-29', time: '2024-03-01T08:30:00.123+08:00', blank: null }],
    schema: { count: 'integer', date: 'date', time: 'datetime', blank: 'float' },
    config: { filter: [['date', '>=', '2024-02-29']] },
  });
  assert.deepEqual(data.rows, [{ id: '001', count: 2147483647, date: Date.parse('2024-02-29T00:00:00Z'), time: Date.parse('2024-03-01T00:30:00.123Z'), blank: null }]);
  assert.equal(data.schema.blank, 'float');
  assert.equal(data.schema.id, 'string');
  assert.equal(data.config.filter[0][2], Date.parse('2024-02-29T00:00:00Z'));
  assert.deepEqual(validateData('perspective', data), data, 'canonical values round trip');
  for (const value of [2147483648, -2147483649, 1.5])
    assert.throws(() => validateData('perspective', { rows: [{ x: value }], schema: { x: 'integer' } }), /32-bit integer/);
  for (const value of ['2026-02-30', '2026-1-01', 1, -8640000000000000, 8640000000000000])
    assert.throws(() => validateData('perspective', { rows: [{ x: value }], schema: { x: 'date' } }), /declared type date/);
  for (const value of ['2026-02-30T00:00:00Z', '2026-01-01T00:00:00', '2026-01-01T24:00:00Z', '2026-01-01T00:00:60Z'])
    assert.throws(() => validateData('perspective', { rows: [{ x: value }], schema: { x: 'datetime' } }), /declared type datetime/);
  assert.equal(validateData('perspective', { rows: [{ x: 1 }] }).schema.x, 'float');
  assert.equal(validateData('perspective', { rows: [{ x: '2026-10-29' }] }).schema.x, 'string');
  for (const operand of [1.5, [1.5]])
    assert.throws(() => validateData('perspective', { rows: [{ x: 1 }], schema: { x: 'integer' }, config: { filter: [['x', Array.isArray(operand) ? 'in' : '==', operand]] } }), /32-bit integer/);
  for (const [x, operand] of [[1, '1'], ['one', 1], [true, 'true']])
    assert.throws(() => validateData('perspective', { rows: [{ x }], config: { filter: [['x', '==', operand]] } }), /declared type/);
});

test('Perspective parses local NDJSON, columns and JSON without losing string identifiers', async () => {
  const rows = [{ id: '001', count: 2 }, { id: '002', count: 3 }];
  const ndjson = await parseAnalysisInput({ format: 'ndjson', text: `\uFEFF${JSON.stringify(rows[0])}\n\n${JSON.stringify(rows[1])}`, schema: { count: 'integer' } });
  assert.deepEqual(ndjson.rows, rows);
  assert.equal(ndjson.schema.count, 'integer');
  assert.deepEqual((await parseAnalysisInput({ format: 'columns', text: JSON.stringify({ id: ['001', '002'], count: [2, 3] }) })).rows, rows);
  assert.deepEqual((await parseAnalysisInput({ format: 'json', text: JSON.stringify(rows) })).rows, rows);
  assert.deepEqual((await parseAnalysisInput({ format: 'tsv', text: 'City, State\nBoston, MA' })).rows,
    [{ 'City, State': 'Boston, MA' }]);
  assert.deepEqual((await parseAnalysisInput({ format: 'csv', text: 'Label\tCode\nNorth\t001' })).rows,
    [{ 'Label\tCode': 'North\t001' }]);
  const blob = base64FromBytes(new TextEncoder().encode(JSON.stringify(rows)));
  assert.deepEqual((await parseAnalysisInput({ format: 'json', blob })).rows, rows);
  await assert.rejects(parseAnalysisInput({ format: 'ndjson', text: '{}\n\n{' }), /line 3/);
  await assert.rejects(parseAnalysisInput({ format: 'columns', text: '{"id":[1,2],"x":[1]}' }), /equal lengths/);
  await assert.rejects(parseAnalysisInput({ format: 'ndjson', text: '[1,2]' }), /record|object/i);
  await assert.rejects(parseAnalysisInput({ format: 'json', text: '[]', blob }), /exactly one/);
  await assert.rejects(parseAnalysisInput({ format: 'json', blob: base64FromBytes(new Uint8Array([255])) }), /encoded|encoding/i);
  await assert.rejects(parseAnalysisInput({ format: 'ndjson', text: Array.from({ length: 5001 }, () => '{"x":1}').join('\n') }), /5000/);
  await assert.rejects(parseAnalysisInput({ format: 'columns', text: JSON.stringify(Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`x${index}`, [1]]))) }), /100/);
  assert.throws(() => bytesFromBase64('abcd!'), /base64/);
});

test('Perspective JSON preview preserves analysis conversion failure reasons and the original file', async () => {
  const read = text => readJsonFile(new File([text], 'fixture.json'), new AbortController().signal);
  const normal = '[{"id":"001"}]';
  const analysis = await read(normal);
  assert.deepEqual(analysis.data.rows, [{ id: '001' }]);
  assert.equal(analysis.original.text, normal);

  for (const text of ['{"rows":[{"id":"001"}],"metadata":{"tag":"notes"}}', '[1,2,3]']) {
    const { preview } = await read(text);
    assert.equal(preview.appearance, 'source');
    assert.equal(preview.text, text);
  }

  for (const [text, reason] of [
    [JSON.stringify(Array.from({ length: 5001 }, () => ({ value: 1 }))), /5000 data rows/],
    ['{"rows":[{"value":1.5}],"schema":{"value":"integer"}}', /32-bit integer/],
    ['{"id":[1,2],"value":[1]}', /equal lengths/],
    ['[{"value":{}}]', /0 · value · Invalid input/],
  ]) {
    const { preview } = await read(text);
    assert.equal(preview.appearance, 'warning');
    assert.equal(preview.text, text);
    assert.match(preview.labels.en.description, reason);
    assert.match(preview.labels.zh.description, reason);
  }

  const large = '{"long":"' + 'x'.repeat(MAX_JSON_PREVIEW_BYTES) + '"}';
  const { preview } = await read(large);
  assert.equal(preview.appearance, 'partial');
  assert.equal(preview.text, large.slice(0, MAX_JSON_PREVIEW_BYTES));
});

test('Perspective analyzes large JSON files independently of the original text preview limit', async () => {
  const row = { note: 'x'.repeat(24 * 1024) };
  const rows = Array.from({ length: 100 }, () => row);
  const records = JSON.stringify(rows);
  assert.ok(Buffer.byteLength(records) > 2 * 1024 * 1024);
  const text = records.slice(0, -1).padEnd(MAX_JSON_PREVIEW_BYTES) + ']';
  const signal = new AbortController().signal;
  const result = await readJsonFile(new File([text], 'large-analysis.json'), signal);
  assert.equal(result.data.rows.length, rows.length);
  assert.deepEqual(result.data.rows.at(-1), row);
  assert.equal(result.original.appearance, 'partial');
  assert.equal(result.original.text, text.slice(0, MAX_JSON_PREVIEW_BYTES));
  assert.match(result.original.labels.en.description, /first 8 MiB/);
  assert.equal(result.fallback.text, result.original.text);

  // Simulate the file size without allocating the full oversized input.
  const oversized = {
    size: MAX_DOCUMENT_BYTES + 1,
    slice(start, end) {
      assert.deepEqual([start, end], [0, MAX_JSON_PREVIEW_BYTES]);
      return new Blob(['{"preview":']);
    },
  };
  const { preview } = await readJsonFile(oversized, signal);
  assert.equal(preview.appearance, 'partial');
  assert.equal(preview.text, '{"preview":');
  assert.match(preview.labels.en.description, /64 MiB input limit.*first 8 MiB/);
});

test('Perspective imports JSON graphs as filtered panels and preserves nested properties', async () => {
  const data = await parseAnalysisInput({ format: 'json', text: graphText });
  assert.equal(data.rows.length, 5);
  const nodes = data.rows.filter(row => row.record_type === 'node');
  assert.deepEqual(nodes.map(row => row['node.id']), ['001', '002']);
  assert.deepEqual(nodes.map(row => JSON.parse(row['node.venue'])), ['Conference', ['Journal', 'Workshop']]);
  assert.deepEqual(nodes.map(row => row['node.year']), [2025, 2026]);
  assert.equal(nodes[0]['node.record_type'], 'paper');
  assert.deepEqual(JSON.parse(nodes[1]['node.sections']), [{ title: 'Results' }]);
  assert.equal(data.rows.find(row => row.record_type === 'edge')['edge.id'], 1);
  assert.deepEqual(Object.fromEntries(data.rows.filter(row => row.record_type === 'metadata')
    .map(row => [row['metadata.key'], JSON.parse(row['metadata.value'])])), {
    name: 'Example graph',
    stats: { nodeCount: 2, edgeCount: 1 },
  });
  assert.equal(data.workspace.activePanel, 'nodes');
  assert.deepEqual(Object.fromEntries(Object.entries(data.workspace.panels)
    .map(([id, panel]) => [id, panel.filter])), {
    nodes: [['record_type', '==', 'node']],
    edges: [['record_type', '==', 'edge']],
    metadata: [['record_type', '==', 'metadata']],
  });
  assert.deepEqual(validateData('perspective', data), data);

  const config = { columns: ['edge.source'], filter: [['record_type', '==', 'edge']] };
  const configured = await parseAnalysisInput({ format: 'json', text: graphText, config });
  assert.deepEqual(configured.config, config);

  const columns = await parseAnalysisInput({ format: 'json', text: '{"nodes":["001"],"edges":["002"]}' });
  assert.deepEqual(columns.rows, [{ nodes: '001', edges: '002' }]);
});

test('Perspective recognizes a graph with an empty group and rejects a malformed record', async () => {
  const graph = await parseAnalysisInput({ format: 'json', text: '{"nodes":[],"edges":[{"source":"a"}]}' });
  assert.equal(graph.workspace.activePanel, 'edges');
  assert.deepEqual(graph.workspace.panels.nodes.columns, ['record_type']);
  await assert.rejects(parseAnalysisInput({ format: 'json', text: '{"nodes":[{"id":"a"},"b"],"edges":[]}' }),
    /Graph nodes and edges must be arrays of JSON objects/);
});

test('Perspective Arrow imports retain logical source types and clean native resources', async () => {
  const table = await createTable({ id: 'string', count: 'integer', date: 'date', time: 'datetime', blank: 'float' });
  let view;
  try {
    await table.update([{ id: '001', count: 7, date: Date.parse('2026-10-29T00:00:00Z'), time: 1793232000123, blank: null }]);
    view = await table.view();
    {
      const arrow = await view.to_arrow();
      const parsed = await parseAnalysisInput({ format: 'arrow', blob: base64FromBytes(new Uint8Array(arrow)) }, createTable);
      assert.deepEqual(parsed.schema, { id: 'string', count: 'integer', date: 'date', time: 'datetime', blank: 'float' });
      assert.deepEqual(parsed.rows, [{ id: '001', count: 7, date: Date.parse('2026-10-29T00:00:00Z'), time: 1793232000123, blank: null }]);
    }
    const flat = await table.view({ columns: ['id', 'count', 'time', 'blank'] });
    try {
      for (const compression of ['lz4', 'zstd']) {
        await assert.rejects(parseAnalysisInput({ format: 'arrow', blob: base64FromBytes(new Uint8Array(await view.to_arrow({ compression }))) }, createTable), /export uncompressed Arrow/);
        const parsed = await parseAnalysisInput({ format: 'arrow', blob: base64FromBytes(new Uint8Array(await flat.to_arrow({ compression }))) }, createTable);
        assert.deepEqual(parsed.rows, [{ id: '001', count: 7, time: 1793232000123, blank: null }]);
        assert.equal(parsed.schema.time, 'datetime');
      }
    } finally { await flat.delete(); }
    await assert.rejects(parseAnalysisInput({ format: 'arrow', blob: base64FromBytes(new TextEncoder().encode('invalid Arrow')) }, createTable));
    const parsed = await parseAnalysisInput({ format: 'arrow', blob: base64FromBytes(new Uint8Array(await view.to_arrow())) }, createTable);
    assert.equal(parsed.rows[0].id, '001', 'valid import remains possible after a parse error');
  } finally { try { await view?.delete(); } finally { await table.delete(); } }
});

test('Perspective accepts official stream/file, dictionary and multi-batch IPC while protecting integer precision', async () => {
  for (const format of ['stream', 'file']) {
    const dictionary = await parseAnalysisInput({ format: 'arrow', blob: arrowFixtures.dictionary[format] }, createTable);
    assert.deepEqual(dictionary.rows, [{ id: '001', value: 1 }, { id: '002', value: 2 }, { id: '003', value: 3 }]);
    const multiple = await parseAnalysisInput({ format: 'arrow', blob: arrowFixtures.multibatch[format] }, createTable);
    assert.deepEqual(multiple.rows, [1, 2, 3, 4, 5].map(x => ({ x })));
    await assert.rejects(parseAnalysisInput({ format: 'arrow', blob: arrowFixtures.safe64[format] }, createTable), /32-bit integer/);
    const safe = await parseAnalysisInput({ format: 'arrow', blob: arrowFixtures.safe64[format], schema: { x: 'float' } }, createTable);
    assert.deepEqual(safe.rows, [1, 2147483647, 2147483648, 9007199254740991].map(x => ({ x })));
    for (const fixture of ['unsafe64', 'unsigned64'])
      await assert.rejects(parseAnalysisInput({ format: 'arrow', blob: arrowFixtures[fixture][format], schema: { x: 'float' } }, createTable), /exact JSON number precision/);
  }
  for (const [unit, expected] of [['second', 1001000], ['millisecond', 1001]]) {
    const temporal = await parseAnalysisInput({ format: 'arrow', blob: arrowFixtures.temporal[unit] }, createTable);
    assert.deepEqual(temporal.rows, [{ time: expected }]);
    assert.equal(temporal.schema.time, 'datetime');
  }
  const nullDate = await parseAnalysisInput({ format: 'arrow', blob: arrowFixtures.nullDate }, createTable);
  assert.deepEqual(nullDate.rows, [{ date: null }], 'unused null slots are not treated as source values');
  assert.equal(nullDate.schema.date, 'date');
});

test('Perspective rejects malformed, truncated and allocation-heavy Arrow before calling the engine', async () => {
  let allocations = 0;
  const forbidden = async () => { allocations++; throw new Error('engine must not be called'); };
  const rejectBeforeEngine = async (bytes, pattern = /Invalid Arrow input/) => {
    await assert.rejects(parseAnalysisInput({ format: 'arrow', blob: base64FromBytes(bytes) }, forbidden), pattern);
    assert.equal(allocations, 0);
  };
  const stream = bytesFromBase64(arrowFixtures.safe64.stream);
  for (const length of [1, 4, 8, 16, 64, stream.length - 9])
    await rejectBeforeEngine(stream.slice(0, length));
  const corruptRoot = stream.slice();
  new DataView(corruptRoot.buffer).setUint32(8, 0xfffffff0, true);
  await rejectBeforeEngine(corruptRoot);
  const file = bytesFromBase64(arrowFixtures.dictionary.file);
  await rejectBeforeEngine(file.slice(0, -1));
  const corruptFooter = file.slice();
  new DataView(corruptFooter.buffer).setUint32(corruptFooter.length - 10, 0xffffffff, true);
  await rejectBeforeEngine(corruptFooter);
  const expandedDictionary = new Uint8Array(gunzipSync(Buffer.from(arrowFixtures.dictionaryExpansionGzip, 'base64')));
  assert.ok(inspectArrowInput(expandedDictionary).expandedBytes > 16 * 1024 * 1024,
    'the same dictionary now fits within the larger preflight expansion budget');
  for (const unit of ['microsecond', 'nanosecond'])
    await rejectBeforeEngine(bytesFromBase64(arrowFixtures.temporal[unit]), /sub-millisecond/);
  for (const fixture of ['decimal', 'nested'])
    await rejectBeforeEngine(bytesFromBase64(arrowFixtures[fixture]), /only scalar/);
  for (const [name, fixture] of Object.entries(arrowFixtures.temporalUnsafe))
    await rejectBeforeEngine(bytesFromBase64(fixture), name.startsWith('wrappedDate') ? /UTC midnight/ : /epoch range/);

  const table = await createTable({ x: 'integer', y: 'integer' });
  let view;
  try {
    await table.update({ x: new Array(100000).fill(1) });
    view = await table.view();
    const bomb = new Uint8Array(await view.to_arrow({ compression: 'zstd' }));
    assert.ok(bomb.length < 1024, 'tiny physical input must not bypass the row capacity');
    await rejectBeforeEngine(bomb, /5000 rows/);
    await table.replace({ x: new Array(1000).fill(1), y: new Array(1000).fill(2) });
    for (const [codec, magic] of [['lz4', [4, 34, 77, 24]], ['zstd', [40, 181, 47, 253]]]) {
      const bytes = new Uint8Array(await view.to_arrow({ compression: codec }));
      assert.equal(inspectArrowInput(bytes).rows, 1000);
      const frames = [...bytes.keys()].filter(offset => magic.every((value, index) => bytes[offset + index] === value));
      assert.equal(frames.length, 2, 'both codec frames found after their declared expansion sizes');
      const [frame, secondFrame] = frames;
      const oversized = bytes.slice();
      new DataView(oversized.buffer).setBigInt64(frame - 8, BigInt(MAX_ARROW_BODY_BYTES + 1), true);
      await rejectBeforeEngine(oversized, /expanded array buffer exceeds 256 MiB/);
      const combined = bytes.slice();
      const combinedSizes = new DataView(combined.buffer);
      combinedSizes.setBigInt64(frame - 8, BigInt(MAX_ARROW_BODY_BYTES / 2), true);
      combinedSizes.setBigInt64(secondFrame - 8, BigInt(MAX_ARROW_BODY_BYTES / 2 + 1), true);
      await rejectBeforeEngine(combined, /combined expanded array buffers exceed 256 MiB/);
      const negative = bytes.slice();
      new DataView(negative.buffer).setBigInt64(frame - 8, -2n, true);
      await rejectBeforeEngine(negative, /capacity/);
    }
  } finally { try { await view?.delete(); } finally { await table.delete(); } }
});

test('Perspective workspace owns the config mirror and rejects external bindings', () => {
  const data = validateData('perspective', { rows: [{ a: 1 }], config: { columns: ['missing'] },
    workspace: { panels: { first: { columns: ['a'] }, second: { plugin: 'Y Bar', columns: ['a'] } }, activePanel: 'second' } });
  assert.equal(data.config.plugin, 'Y Bar');
  assert.equal(data.workspace.activePanel, 'second');
  assert.equal(analysisPlugins.length, 15);
  assert.ok(!analysisPlugins.some(name => name.startsWith('Map ')));
  assert.throws(() => validateData('perspective', { rows: [{ a: 1 }], workspace: { panels: { first: { table: 'remote' } } } }), /Unrecognized/);
  assert.throws(() => validateData('perspective', { rows: [{ a: 1 }], workspace: { panels: { first: { plugin: 'Map Scatter' } } } }));
  assert.throws(() => validateData('perspective', { rows: [{ a: 1 }], config: { filter_op: 'or' } }), /AND filters only/);
});

test('Perspective packaged service imports, inspects, queries and updates all local panels', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'perspective-data-service-'));
  let client;
  try {
    await cp(resolve('plugins/extensions/perspective/dist'), join(directory, 'package'), { recursive: true });
    client = new Client({ name: 'Perspective data regression', version: '1' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [join(directory, 'package/server.cjs')], env: { PLUGIN_DATA: join(directory, 'data') }, stderr: 'pipe' });
    await client.connect(transport);
    const call = async (name, input) => {
      const result = await client.callTool({ name, arguments: input });
      assert.ok(!result.isError, JSON.stringify(result));
      return result.structuredContent;
    };
    const fail = async (name, input, pattern) => {
      const result = await client.callTool({ name, arguments: input });
      assert.equal(result.isError, true, JSON.stringify(result));
      assert.match(JSON.stringify(result), pattern);
    };
    const rows = [{ id: '001', group: 'A', count: 2, day: '2026-10-29' }, { id: '002', group: 'A', count: 3, day: '2026-10-30' }, { id: '003', group: 'B', count: 4, day: '2026-10-30' }];
    const workspace = { panels: { raw: { columns: ['id', 'day', 'count'] }, summary: { plugin: 'Y Bar', group_by: ['group'], columns: ['count'], aggregates: { count: 'sum' } } }, activePanel: 'summary' };
    const created = await call('import_analysis', { title: 'Typed local data', format: 'ndjson', text: rows.map(row => JSON.stringify(row)).join('\n'), schema: { count: 'integer', day: 'date' }, workspace });
    const document = await call('read_document', { id: created.id });
    assert.equal(document.data.rows[0].id, '001');
    assert.equal(document.data.rows[0].day, Date.parse('2026-10-29T00:00:00Z'));
    assert.equal(document.data.schema.count, 'integer');
    const queried = await call('query_analysis', { id: document.id, panelId: 'summary' });
    assert.equal(queried.totalRows, 3);
    assert.equal(queried.rows[0].count, 9);
    const raw = await call('query_analysis', { id: document.id, panelId: 'raw', limit: 1, columnLimit: 1 });
    assert.equal(raw.rows[0].id, '001');
    assert.equal(raw.hasMoreRows, true);
    assert.equal(raw.hasMoreColumns, true);
    const catalog = await call('list_visualizations', {});
    assert.equal(catalog.visualizations.length, 15);
    assert.deepEqual(catalog.visualizations.find(item => item.name === 'X/Y Scatter').columns.roles.slice(0, 2), ['X Axis', 'Y Axis']);
    const box = catalog.visualizations.find(item => item.name === 'Box');
    assert.deepEqual(box.columns.roles, ['Median', 'Q1', 'Q3', 'Low', 'High', 'Tooltip']);
    assert.deepEqual(box.columns.defaultAggregates, ['median', 'q1', 'q3', 'min', 'max', null]);
    const inspected = await call('inspect_analysis', { id: document.id, panelId: 'summary', column: 'count', section: 'all', limit: 2 });
    assert.equal(inspected.sourceSchema.count, 'integer');
    assert.ok(inspected.styles.pluginSchema.fields.length);
    assert.ok(inspected.styles.columnSchema.fields.length);
    assert.ok(inspected.reference.windows.schema.WindowSpec);
    await fail('inspect_analysis', { id: document.id, data: document.data }, /exactly one/);
    await fail('inspect_analysis', { data: { ...document.data, workspace: { ...workspace, panels: { ...workspace.panels, hidden: { expressions: { broken: 'unknown_function(1)' }, columns: ['broken'] } } } } }, /expression|function/i);
    await fail('inspect_analysis', { data: { rows: [{ x: 1 }], schema: { x: 'integer' }, config: { expressions: { alias: '"x"' }, filter: [['alias', '==', 1.5]] } } }, /32-bit integer/);
    await fail('inspect_analysis', { data: { rows: [{ x: 1 }], workspace: { panels: {}, global_filters: [['x', 'invalid-operator', 1]] } } }, /filter|operator/i);
    const formatData = columns_config => ({
      rows: [{ currency: 1234.56, unit: 5, rounded: 1234.56, instant: 0 }],
      schema: { currency: 'float', unit: 'integer', rounded: 'float', instant: 'datetime' },
      config: { columns_config },
    });
    await call('inspect_analysis', { data: formatData({
      currency: { number_format: { style: 'currency' } },
      unit: { number_format: { style: 'unit' } },
      rounded: { number_format: { roundingIncrement: 5, minimumFractionDigits: 1 } },
      instant: { date_format: { hour: '2-digit', second: '2-digit', fractionalSecondDigits: 3, timeZone: 'Asia/Shanghai' } },
    }) });
    await fail('inspect_analysis', { data: formatData({
      currency: { number_format: { useGrouping: 'false' } },
    }) }, /UseGrouping/i);
    await fail('inspect_analysis', { data: formatData({
      instant: { date_format: { dateStyle: 'short', hour: 'numeric' } },
    }) }, /dateStyle.*cannot be combined/);
    await fail('inspect_analysis', { data: formatData({
      instant: { date_format: { dateStyle: 'short', timeZone: 'Invalid/Time_Zone' } },
    }) }, /time zone/i);
    await fail('configure_analysis', { id: document.id, expectedRevision: document.revision, panelId: 'missing', config: {} }, /Unknown analysis panel/);
    const replaced = await call('replace_data', { id: document.id, expectedRevision: document.revision, rows: [{ replacement: 7 }], workspace: { panels: { only: { columns: ['replacement'] } }, activePanel: 'only' } });
    const { data: replacedData, ...replacedReference } = await call('read_document', { id: document.id });
    assert.deepEqual(replaced, replacedReference);
    assert.deepEqual(replacedData.config.columns, ['replacement']);
    const patched = await call('replace_data', { id: document.id, expectedRevision: replaced.revision, rows: [{ next: 8 }], panelId: 'only', config: { columns: ['next'] } });
    assert.deepEqual((await call('read_document', { id: document.id })).data.workspace.panels.only.columns, ['next']);
    const configured = await call('configure_workspace', { id: document.id, expectedRevision: patched.revision, workspace: { panels: {}, activePanel: null, masters: [], layout: null } });
    await fail('configure_analysis', {
      id: document.id, expectedRevision: patched.revision, panelId: 'only', config: { columns: ['next'] },
    }, /CONFLICT: Document changed/);
    const { data: configuredData, ...configuredReference } = await call('read_document', { id: document.id });
    assert.deepEqual(configured, configuredReference);
    assert.deepEqual(configuredData.config, {});
    await fail('query_analysis', { id: document.id }, /Create a panel/);
    await call('inspect_analysis', { id: document.id });
    assert.equal((await call('list_documents', {})).documents.length, 1, 'inspection never persists documents');
    const graph = await call('import_analysis', { title: 'Example graph', format: 'json', text: graphText });
    const graphNodes = await call('query_analysis', { id: graph.id });
    assert.equal(graphNodes.panelId, 'nodes');
    assert.equal(graphNodes.totalRows, 2);
    assert.deepEqual(graphNodes.rows.map(row => row['node.id']), ['001', '002']);
    const graphEdges = await call('query_analysis', { id: graph.id, panelId: 'edges' });
    assert.equal(graphEdges.totalRows, 1);
    assert.equal(graphEdges.rows[0]['edge.source'], '001');
    assert.equal(graphEdges.rows[0]['edge.target'], '002');
    const graphMetadata = await call('query_analysis', { id: graph.id, panelId: 'metadata' });
    assert.equal(graphMetadata.totalRows, 2);
    assert.deepEqual(JSON.parse(graphMetadata.rows.find(row => row['metadata.key'] === 'stats')['metadata.value']),
      { nodeCount: 2, edgeCount: 1 });
    const wideCell = 'x'.repeat(24 * 1024);
    const largeCsv = ['note', ...Array(100).fill(wideCell)].join('\n');
    assert.ok(Buffer.byteLength(largeCsv) > 2 * 1024 * 1024);
    const csv = await call('import_analysis', { title: 'Large CSV', format: 'csv', text: largeCsv });
    const csvDocument = await call('read_document', { id: csv.id });
    assert.equal(csvDocument.data.rows.length, 100);
    assert.equal(csvDocument.data.rows.at(-1).note, wideCell);
    const large = await call('analyze_data', { title: 'Bounded actual query', rows: Array.from({ length: 12 }, (_, index) => ({ index, text: 'x'.repeat(32768) })) });
    await fail('query_analysis', { id: large.id, limit: 12 }, /256 KiB/);
    assert.equal((await call('query_analysis', { id: large.id, limit: 1 })).rows.length, 1,
      'the worker restarts after a result limit failure');
  } finally { await client?.close(); await rm(directory, { recursive: true, force: true }); }
});
