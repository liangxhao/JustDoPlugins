import { MAX_COLUMNS, MAX_ROWS, type Scalar } from '../../../shared/contracts';
import type { AnalysisConfig, AnalysisWorkspace } from './workspace';

const RECORD_TYPE = 'record_type';
const METADATA_KEY = 'metadata.key';
const METADATA_VALUE = 'metadata.value';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jsonCell(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === 'number' && !Number.isFinite(item))
      throw new Error('Graph JSON contains a number outside the supported range.');
    return item;
  });
}

/** A single source table keeps all graph records available to the analysis workspace. */
export function graphAnalysisInput(value: unknown, defaultWorkspace: boolean) {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) return;
  const { nodes, edges, ...metadata } = value;
  const entries = Object.entries(metadata);
  const hasGraphRecords = nodes.some(isRecord) || edges.some(isRecord);
  const describesEmptyGraph = !nodes.length && !edges.length && entries.some(([, item]) => !Array.isArray(item));
  if (!hasGraphRecords && !describesEmptyGraph) return;
  if (!nodes.every(isRecord) || !edges.every(isRecord))
    throw new Error('Graph nodes and edges must be arrays of JSON objects.');
  if (nodes.length + edges.length + entries.length > MAX_ROWS)
    throw new Error('Graph input exceeds 5000 rows including metadata.');

  const rows: Record<string, Scalar>[] = [];
  const panels: Record<string, AnalysisConfig> = {};
  function addPanel(id: string, kind: string, columns: string[]) {
    panels[id] = {
      title: id,
      plugin: 'Datagrid',
      columns: columns.length ? columns : [RECORD_TYPE],
      filter: [[RECORD_TYPE, '==', kind]],
    };
  }

  let columnCount = entries.length ? 3 : 1;
  const groups = [
    { id: 'nodes', kind: 'node', records: nodes },
    { id: 'edges', kind: 'edge', records: edges },
  ];
  for (const { id, kind, records } of groups) {
    const types = new Map<string, string | null>();
    for (const record of records) {
      for (const [field, item] of Object.entries(record)) {
        if (!types.has(field)) {
          types.set(field, null);
          if (++columnCount > MAX_COLUMNS) throw new Error('Graph input exceeds 100 columns.');
        }
        if (item === null) continue;
        const previous = types.get(field);
        const type = typeof item;
        types.set(field, type === 'object' || (previous !== null && previous !== type) ? 'json' : type);
      }
    }
    for (const record of records) {
      rows.push({
        [RECORD_TYPE]: kind,
        ...Object.fromEntries(Object.entries(record).map(([field, item]) => [
          `${kind}.${field}`,
          item !== null && types.get(field) === 'json' ? jsonCell(item) : item as Scalar,
        ])),
      });
    }
    addPanel(id, kind, [...types.keys()].map(field => `${kind}.${field}`));
  }
  if (entries.length) {
    for (const [key, item] of entries)
      rows.push({ [RECORD_TYPE]: 'metadata', [METADATA_KEY]: key, [METADATA_VALUE]: jsonCell(item) });
    addPanel('metadata', 'metadata', [METADATA_KEY, METADATA_VALUE]);
  }
  if (!defaultWorkspace) return { rows };
  const tabs = Object.keys(panels);
  const activePanel = nodes.length ? 'nodes' : edges.length ? 'edges' : 'metadata';
  const workspace: AnalysisWorkspace = {
    panels,
    activePanel,
    layout: { type: 'tab-layout', tabs, selected: tabs.indexOf(activePanel) },
    settings: false,
  };
  return { rows, workspace };
}
