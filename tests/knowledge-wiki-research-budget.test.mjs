import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { assertFreshAppBuild } from '../scripts/apps.mjs';
import { seedKnowledge } from './knowledge-wiki-fixture.mjs';

const bytes = text => Buffer.byteLength(text, 'utf8');
const jsonBytes = value => bytes(JSON.stringify(value));
const searchedTerms = ['Method details', 'Finding details'];

function fixturePaper(method, change) {
  return [
    `Method details: The ${method} study evaluated a fixed simulated corpus in three paired trials under identical conditions. Timing was recorded in milliseconds before analysis.`,
    'This background section documents the corpus and the synthetic collection process. '.repeat(8),
    `Finding details: Median processing time decreased by ${change} percent on the simulated corpus. The paper reports measurements only under its stated conditions.`,
  ].join('\n\n');
}

function normalizedGraph(graph) {
  const nodeKeys = new Map(graph.nodes.map(node => [node.id, node.key]));
  const reference = ({ source, anchorId, quote, locator }) => ({ source, anchorId, quote, locator });
  return {
    nodes: graph.nodes.map(({ key, title, kind, claims }) => ({
      key, title, kind, claims: claims.map(claim => ({ text: claim.text, evidence: claim.evidence.map(reference) })),
    })),
    relations: graph.relations.map(({ from, to, kind, text, evidence }) => ({
      from: nodeKeys.get(from), to: nodeKeys.get(to), kind, text, evidence: evidence.map(reference),
    })),
  };
}

test('knowledge MCP: scoped passage references reduce measured research context while retaining exact evidence', { timeout: 90000 }, async t => {
  const installed = process.env.KNOWLEDGE_WIKI_PACKAGE_DIR;
  if (!installed) await assertFreshAppBuild('knowledge-wiki');
  const temporaryRoot = await realpath(tmpdir());
  const directory = await mkdtemp(join(temporaryRoot, 'knowledge-research-budget-'));
  const bundle = join(directory, 'bundle');
  const client = new Client({ name: 'knowledge-research-budget', version: '1' });
  const traces = new Map();

  const call = async (name, args, trace) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.structuredContent?.ok, true, JSON.stringify(result.structuredContent));
    if (trace) {
      const entries = traces.get(trace) ?? [];
      entries.push({
        argumentBytes: jsonBytes(args),
        textBytes: result.content.reduce((total, block) => total + (block.type === 'text' ? bytes(block.text) : 0), 0),
        resultBytes: jsonBytes(result),
      });
      traces.set(trace, entries);
    }
    return result.structuredContent.data;
  };
  const summary = trace => traces.get(trace).reduce(
    (total, entry) => ({
      calls: total.calls + 1,
      argumentBytes: total.argumentBytes + entry.argumentBytes,
      textBytes: total.textBytes + entry.textBytes,
      resultBytes: total.resultBytes + entry.resultBytes,
    }),
    { calls: 0, argumentBytes: 0, textBytes: 0, resultBytes: 0 },
  );

  try {
    await cp(installed ? resolve(installed, 'dist') : resolve('plugins/extensions/knowledge-wiki/dist'), bundle, { recursive: true });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(bundle, 'server.cjs')],
      cwd: directory,
      env: { ...process.env, MCP_APP_DATA_DIR: join(directory, 'data') },
      stderr: 'pipe',
    }));

    await seedKnowledge(client);
    const sourceIds = [];
    for (const [method, change] of [['Indexed', 20], ['Cached', 35]]) {
      const imported = await call('source_import', {
        operationId: randomUUID(), name: `${method}.txt`, title: `${method} study`, mimeType: 'text/plain',
        text: fixturePaper(method, change),
      });
      const result = await call('source_extract', { operationId: randomUUID(), sourceVersionId: imported.id });
      assert.equal(result.extraction.status, 'complete');
      sourceIds.push(imported.id);
    }

    const previous = await call('research_start', { sourceIds, operationId: randomUUID() }, 'windows');
    const legacyEvidence = [];
    for (const query of searchedTerms) {
      const result = await call('research_evidence', { id: previous.id, query }, 'windows');
      legacyEvidence.push(...result.evidence);
    }
    const operationId = randomUUID();
    const current = await call('research_start', { sourceIds, operationId }, 'passages');
    const compactEvidence = await call('research_evidence', {
      id: current.id, mode: 'passages', terms: searchedTerms,
    }, 'passages');
    assert.deepEqual(compactEvidence.missingSources, []);
    assert.equal(compactEvidence.passages.length, 4);
    for (const passage of compactEvidence.passages) {
      assert.ok(legacyEvidence.some(item =>
        item.source === passage.source && item.block === passage.block && item.text.includes(passage.text)),
      'Both evidence routes return the excerpt at the same source and block.');
    }

    const nodes = compactEvidence.passages.map(passage => {
      const kind = passage.matchedTerms.includes(searchedTerms[0]) ? 'method' : 'finding';
      return { key: `${kind}_${passage.source}`, kind, title: `Study ${passage.source} ${kind}`, passage };
    });
    const save = async (scope, trace, cite) => {
      const relation = kind => ({
        key: `compare_${kind}`, kind: 'compares', from: `${kind}_1`, to: `${kind}_2`,
        text: `The papers report comparable ${kind} details and study only their specified corpus.`,
        evidence: nodes.filter(node => node.kind === kind).map(node => cite(node.passage)),
      });
      return call('research_draft', {
        action: 'save', id: scope.id, version: scope.version, operationId: randomUUID(),
        nodes: nodes.map(({ passage, ...node }) => ({
          ...node, claims: [{ text: passage.text, evidence: [cite(passage)] }],
        })),
        relations: ['method', 'finding'].map(relation),
      }, trace);
    };
    const quotedDraft = await save(previous, 'windows', passage => ({ ref: `${passage.source}:${passage.block}`, quote: passage.text }));
    const citedDraft = await save(current, 'passages', passage => passage.ref);
    const quotedGraph = await call('research_graph_read', { id: previous.id, version: quotedDraft.version });
    const citedGraph = await call('research_graph_read', { id: current.id, version: citedDraft.version });
    assert.deepEqual(normalizedGraph(citedGraph), normalizedGraph(quotedGraph));

    const unmatched = await call('research_evidence', { id: current.id, mode: 'passages', terms: ['Indexed study'] });
    assert.deepEqual(unmatched.missingSources, [2]);
    assert.ok(unmatched.passages.every(item => item.source === 1));
    const longQuery = fixturePaper('Indexed', 20).slice(0, 100);
    const longMatch = await call('research_evidence', { id: current.id, mode: 'passages', query: longQuery });
    assert.ok(longMatch.passages.some(item => item.matchedTerms.includes(longQuery)));
    const first = nodes[0];
    const item = await call('research_draft', { action: 'read', id: current.id, detail: { kind: 'node', key: first.key } });
    assert.deepEqual(item.detail.value.claims[0].evidence, [first.passage.ref]);
    const rejected = await client.callTool({ name: 'research_draft', arguments: {
      action: 'save', id: previous.id, version: quotedDraft.version, operationId: randomUUID(),
      nodes: [{ key: first.key, kind: first.kind, title: first.title, claims: [{ text: first.passage.text, evidence: [first.passage.ref] }] }],
    } });
    assert.equal(rejected.isError, true);
    assert.equal(rejected.structuredContent.state, 'rejected');
    assert.equal(rejected.structuredContent.error.code, 'INVALID_INPUT');

    const standard = await call('knowledge_changes', { operationId }, 'changes');
    const receiptOnly = await call('knowledge_changes', { operationId, limit: 0 }, 'receipt');
    assert.deepEqual(receiptOnly.operation, standard.operation);
    assert.deepEqual(receiptOnly.changes, []);

    const windowTrace = summary('windows');
    const passageTrace = summary('passages');
    assert.ok(passageTrace.calls < windowTrace.calls);
    assert.ok(passageTrace.argumentBytes < windowTrace.argumentBytes);
    assert.ok(passageTrace.textBytes < windowTrace.textBytes);
    assert.ok(passageTrace.resultBytes < windowTrace.resultBytes);
    assert.ok(summary('receipt').textBytes < summary('changes').textBytes);

    const { tools } = await client.listTools();
    const modelVisible = tools.filter(tool => !tool._meta?.ui?.visibility || tool._meta.ui.visibility.includes('model'));
    const skill = await readFile('plugins/extensions/knowledge-wiki/skills/knowledge-maintenance/SKILL.md', 'utf8');
    t.diagnostic(JSON.stringify({
      units: 'UTF-8 bytes. Result bytes are the serialized MCP result, excluding transport framing. Model token usage is not measured.',
      skillBytes: bytes(skill),
      visibleMcpDefinitionBytes: jsonBytes(modelVisible.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))),
      windows: windowTrace, passages: passageTrace,
      defaultChanges: summary('changes'), receiptOnly: summary('receipt'),
    }));
  } finally {
    await client.close();
    const checked = await realpath(directory);
    assert.equal(dirname(checked), temporaryRoot);
    assert.ok(basename(checked).startsWith('knowledge-research-budget-'));
    await rm(checked, { recursive: true, force: true });
  }
});
