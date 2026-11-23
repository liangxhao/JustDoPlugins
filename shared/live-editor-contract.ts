/** Optional presentation contract. It never proves native identity or grants access. */
export const LIVE_EDITOR_CAPABILITY = 'workspace/live-editor';
export const LIVE_EDITOR_VERSION = 1;
export const PREPARE_DOCUMENT_TOOL = 'prepare_document';

export type LiveEditorTarget = 'document' | 'library' | 'preview' | 'loading' | 'closed';
export type LiveEditorRole = 'prepare' | 'snapshot' | 'query' | 'inspect' | 'apply' | 'save';
export interface LiveEditorProfile {
  version: typeof LIVE_EDITOR_VERSION;
  tools: Readonly<{
    prepare: string;
    snapshot: string;
    apply: string;
    query?: string;
    inspect?: string;
    save?: string;
  }>;
  dependencies: Readonly<Partial<Record<LiveEditorRole, readonly 'native-tools'[]>>>;
}
export type DocumentPreparation =
  | { prepared: true; status: 'ready'; snapshot: Record<string, unknown> }
  | { prepared: true; status: 'no-target'; snapshot: null };

/** Describe only tools actually registered by the shared live editor helper. */
export function createLiveEditorProfile(
  prefix: string,
  optional: { query?: boolean; inspect?: boolean; save?: boolean } = {},
): Readonly<LiveEditorProfile> {
  const tools = {
    prepare: PREPARE_DOCUMENT_TOOL,
    snapshot: `${prefix}_snapshot`,
    apply: `${prefix}_apply`,
    ...(optional.query ? { query: `${prefix}_query` } : {}),
    ...(optional.inspect ? { inspect: `${prefix}_inspect` } : {}),
    ...(optional.save ? { save: `${prefix}_save` } : {}),
  };
  const local = Object.freeze([]);
  const nativeTools = Object.freeze(['native-tools'] as const);
  return Object.freeze({
    version: LIVE_EDITOR_VERSION,
    tools: Object.freeze(tools),
    dependencies: Object.freeze({
      prepare: local,
      snapshot: local,
      apply: nativeTools,
      ...(optional.query ? { query: local } : {}),
      ...(optional.inspect ? { inspect: nativeTools } : {}),
      ...(optional.save ? { save: nativeTools } : {}),
    }),
  });
}

/** Only an explicit matching host negotiation suppresses automatic context sharing. */
export function acceptsSnapshotPreparation(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === 2 &&
    Object.hasOwn(item, 'version') && Object.hasOwn(item, 'preparation') &&
    item.version === LIVE_EDITOR_VERSION && item.preparation === 'snapshot';
}
