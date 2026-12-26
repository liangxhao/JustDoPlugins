import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import { registerAppContextPreparation } from './app-context';
import { type AppDocument, type Kind, boundedQueryResult } from './contracts';
import {
  createLiveEditorProfile,
  type LiveEditorTarget,
  PREPARE_DOCUMENT_TOOL,
} from './live-editor-contract';

export interface LiveEditor {
  snapshot(): Promise<Record<string, unknown>>;
  describe(snapshot?: Record<string, unknown>): Promise<Record<string, unknown>>;
  apply(patch: Record<string, unknown>, unchanged: () => boolean): Promise<void>;
  query?(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  inspect?(input: Record<string, unknown>): Promise<Record<string, unknown>>;
}
export interface LiveState {
  document: AppDocument;
  editor: LiveEditor;
  title: string;
  dirty: boolean;
  generation: number;
  editVersion: number;
}
export type LiveSaveMode = 'document' | 'copy';
export interface LiveSaveResult {
  status: 'saved' | 'copied';
  savedDocument: { id: string; title: string; revision: number };
}

export const liveEditorPrefixes = {
  univer: 'spreadsheet',
  perspective: 'analysis',
  sculta: 'model',
  plotly: 'plot',
} as const satisfies Record<Kind, string>;

const queryDescriptions = {
  univer: 'Read cell values and formulas from a range in the current workbook, including unsaved edits. Select the sheet and a row and column window.',
  perspective: 'Read a row and column window from the current analysis result with its active filters, groups and aggregations. Choose a panel or use the active panel.',
  sculta: 'Read the full current Sculta-Pipe script, including unsaved edits. Use its contentStamp when replacing the script with model_apply.',
  plotly: 'Read a page of the current Plotly figure, including unsaved edits. Choose a path such as ["data",0,"x"] and use offset and limit for large arrays. Compare documentId, generation, revision and editVersion across pages.',
} satisfies Record<Kind, string>;

/** Size-bounded, valid JSON; data previews can never expand the model context without limit. */
export function contextText(value: Record<string, unknown>) {
  const text = JSON.stringify(value, (_key, item) =>
    typeof item === 'string' && item.length > 240 ? item.slice(0, 240) + '…' : item,
  );
  if (new TextEncoder().encode(text).byteLength <= 16000) return text;
  const { preview, selection, rows, config, ...identity } = value;
  const reduced = JSON.stringify({ ...identity, previewOmitted: true });
  if (new TextEncoder().encode(reduced).byteLength <= 16000) return reduced;
  const {
    kind,
    documentId,
    title,
    revision,
    dirty,
    contentStamp,
    file,
    sourceReadOnly,
    rowCount,
    activeSheetId,
    activePanelId,
  } = value;
  return JSON.stringify({
    kind,
    documentId,
    title,
    revision,
    dirty,
    contentStamp,
    file,
    sourceReadOnly,
    rowCount,
    activeSheetId,
    activePanelId,
    previewOmitted: true,
  });
}

function contextUpdate(value: Record<string, unknown> | null) {
  return { content: value === null ? [] : [{ type: 'text' as const, text: contextText(value) }] };
}

/** Standard App tools. The authenticated host selects the admitted AppBridge instance. */
export function registerLiveTools(
  app: App,
  options: {
    kind: Kind;
    immutableSnapshot?: (data: unknown) => boolean;
    applySchema: z.ZodObject;
    querySchema?: z.ZodObject;
    inspectSchema?: z.ZodObject;
    target(): LiveEditorTarget;
    state(): LiveState;
    exclusive<T>(operation: () => Promise<T>, lockInput?: boolean): Promise<T>;
    commit(): Promise<void>;
    changed(): void;
    notice(text: string, error?: boolean): void;
    save?(mode: LiveSaveMode, beforeSave: () => Promise<void>): Promise<LiveSaveResult>;
    syncContext?(value: Record<string, unknown> | null, unchanged: () => boolean, signal?: AbortSignal): Promise<void>;
  },
) {
  const prefix = liveEditorPrefixes[options.kind];
  const profile = createLiveEditorProfile(prefix, {
    query: Boolean(options.querySchema), inspect: Boolean(options.inspectSchema), save: Boolean(options.save),
  });
  let stamp: { token: string; generation: number; editVersion: number; title: string; data: string | object } | undefined;
  const operations = new Set<string>();
  const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const same = (state: LiveState) => {
    try {
      const now = options.state();
      return (
        now.generation === state.generation &&
        now.document === state.document &&
        now.editor === state.editor &&
        now.editVersion === state.editVersion
      );
    } catch {
      return false;
    }
  };
  // Only use identity for snapshots certified as deeply immutable by their owner.
  const contentOf = (data: Record<string, unknown>) =>
    options.immutableSnapshot?.(data) ? data : JSON.stringify(data);
  const result = (value: Record<string, unknown>) => ({ content: [], structuredContent: value });
  async function syncContext(value: Record<string, unknown> | null, unchanged: () => boolean, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!unchanged())
      throw new Error('CONFLICT: The editor changed before context synchronization. Prepare again.');
    if (options.syncContext) await options.syncContext(value, unchanged, signal);
    else await app.updateModelContext(contextUpdate(value));
    signal?.throwIfAborted();
    if (!unchanged())
      throw new Error('CONFLICT: The editor changed during context synchronization. Prepare again.');
  }
  async function snapshot() {
    await options.commit();
    const state = options.state();
    const data = await state.editor.snapshot();
    const description = await state.editor.describe(data);
    if (!same(state)) throw new Error('CONFLICT: The editor changed while reading. Read again.');
    const content = contentOf(data);
    // Repeated reads and send preparations of the same editor state share one stamp.
    if (!stamp || stamp.generation !== state.generation || stamp.editVersion !== state.editVersion ||
        stamp.title !== state.title || stamp.data !== content) {
      stamp = {
        token: crypto.randomUUID(),
        generation: state.generation,
        editVersion: state.editVersion,
        title: state.title,
        data: content,
      };
    }
    const value = JSON.parse(
      contextText({
        kind: `${options.kind}.snapshot.v1`,
        documentId: state.document.id,
        title: state.title,
        revision: state.document.revision,
        dirty: state.dirty,
        contentStamp: stamp.token,
        ...(state.document.sourceFile
          ? {
              file: { name: state.document.sourceFile.name },
              sourceReadOnly: state.document.sourceFile.writable !== true,
            }
          : {}),
        ...description,
      }),
    ) as Record<string, unknown>;
    return { value, state };
  }
  function tool(
    name: string,
    description: string,
    schema: z.ZodObject,
    handler: (input: Record<string, unknown>) => Promise<ReturnType<typeof result>>,
    write = false,
    lockInput = true,
  ) {
    app.registerTool(
      name,
      {
        description,
        inputSchema: schema,
        annotations: { ...annotations, readOnlyHint: !write },
      },
      async input => {
        try {
          return await options.exclusive(() => handler(input), lockInput);
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: error instanceof Error ? error.message : 'Editor operation failed.',
              },
            ],
          };
        }
      },
    );
  }
  tool(
    `${prefix}_snapshot`,
    'Finish the active input and read the current editor’s unsaved state. Returns the document ID, a content stamp and a limited preview to use before a change or save.',
    z.object({}).strict(),
    async () => result((await snapshot()).value),
  );
  tool(
    PREPARE_DOCUMENT_TOOL,
    'Finish the active input and return a limited snapshot for the host to use. The library and source-text previews return no-target. Saving and publishing context are separate actions.',
    z.object({}).strict(),
    async () => {
      const target = options.target();
      if (target === 'library' || target === 'preview')
        return result({ prepared: true, status: 'no-target', snapshot: null });
      if (target !== 'document') throw new Error('The current document is not ready.');
      const { value, state } = await snapshot();
      if (options.target() !== 'document' || !same(state))
        throw new Error('CONFLICT: The document changed during preparation. Prepare again.');
      return result({ prepared: true, status: 'ready', snapshot: value });
    },
  );
  registerAppContextPreparation(
    app,
    'Finish the active input, share a summary of the current document with the host, and wait for acknowledgement. In the library or a source-text preview, clear the previous document context.',
    signal => options.exclusive(async () => {
      signal?.throwIfAborted();
      if (!app.getHostCapabilities()?.updateModelContext?.text)
        throw new Error('The host does not support text context updates.');
      const target = options.target();
      if (target === 'library' || target === 'preview') {
        await syncContext(null, () => options.target() === target, signal);
        return { prepared: true, status: 'no-target', snapshot: null };
      }
      if (target !== 'document') throw new Error('The current document is not ready.');
      const { value, state } = await snapshot();
      await syncContext(value, () => options.target() === 'document' && same(state), signal);
      return {
        prepared: true,
        documentId: value.documentId,
        contentStamp: value.contentStamp,
      };
    }, true),
  );
  const operationFields = {
    operationId: z.string().min(1).max(128),
    documentId: z.string().min(1).max(128),
    baseContentStamp: z.string().uuid(),
  };
  async function reserveOperation(
    input: { operationId: string; documentId: string; baseContentStamp: string },
    state: LiveState,
  ) {
    const base = stamp;
    if (input.documentId !== state.document.id || !base || base.token !== input.baseContentStamp || base.generation !== state.generation)
      throw new Error('CONFLICT: Document or editor instance changed. Read a fresh snapshot.');
    if (operations.has(input.operationId))
      throw new Error('Repeated operation. Read the current editor; do not replay.');
    const data = await state.editor.snapshot();
    if (!same(state) || base.editVersion !== state.editVersion || base.title !== state.title || base.data !== contentOf(data))
      throw new Error('CONFLICT: The document has local edits. Read a fresh snapshot.');
    // Reserve before mutation or persistence. A lost response never authorizes replay.
    operations.add(input.operationId);
  }
  const apply = z
    .object({
      ...operationFields,
      patch: options.applySchema,
    })
    .strict();
  tool(
    `${prefix}_apply`,
    'Apply a change to the current editor using its document ID, a fresh content stamp and a unique operation ID. Returns the updated editor snapshot. Save separately to keep the change.',
    apply,
    async raw => {
      const input = apply.parse(raw);
      await options.commit();
      const state = options.state();
      await reserveOperation(input, state);
      try {
        await state.editor.apply(input.patch, () => same(state));
        options.changed();
        const { value: current } = await snapshot();
        return result({ operationId: input.operationId, status: 'applied', snapshot: current });
      } catch (error) {
        options.notice(
          '修改未确认，请检查当前内容；不要重复应用 / Update unconfirmed; check the editor before continuing.',
          true,
        );
        throw error;
      }
    },
    true,
  );
  if (options.save) {
    const save = z
      .object({ ...operationFields, mode: z.enum(['document', 'copy']).default('document') })
      .strict();
    tool(
      `${prefix}_save`,
      'Save the current editor at a fresh content stamp with a unique operation ID. Use mode=copy for a source file or to create a separate library entry. The result identifies the saved revision. Later edits remain unsaved. Verify the current state if the result is uncertain.',
      save,
      async raw => {
        const input = save.parse(raw);
        const source = input.mode === 'document' ? options.state().document.sourceFile : undefined;
        if (source)
          throw new Error(
            source.writable
              ? 'Source files require mode=copy to save a local document. Use the existing file save action for approved source-file writing.'
              : 'Source files require mode=copy to save a local document.',
          );
        let reserved = false;
        const saved = await options.save!(input.mode, async () => {
          if (reserved) throw new Error('This save has already been dispatched. Do not replay.');
          const state = options.state();
          if (input.mode === 'document' && state.document.sourceFile)
            throw new Error('Source files require mode=copy to save a local document.');
          await reserveOperation(input, state);
          reserved = true;
        });
        if (!reserved) throw new Error('Saving did not validate the current content stamp.');
        // Whitelist metadata: source credentials and the full saved content are
        // never copied into the live tool result.
        const value = {
          operationId: input.operationId,
          status: saved.status,
          savedDocument: {
            id: saved.savedDocument.id,
            title: saved.savedDocument.title,
            revision: saved.savedDocument.revision,
          },
        };
        stamp = undefined;
        try {
          return result({ ...value, snapshot: (await snapshot()).value });
        } catch {
          // Persistence already succeeded. A later read/close conflict must
          // not turn that acknowledgement into an apparent write failure.
          return result({ ...value, snapshotUnavailable: true });
        }
      },
      true,
      false,
    );
  }
  if (options.querySchema)
    tool(
      `${prefix}_query`,
      queryDescriptions[options.kind],
      options.querySchema,
      async input => {
        const current = options.kind === 'sculta' ? await snapshot() : undefined;
        if (!current) await options.commit();
        const state = current?.state ?? options.state();
        if (!state.editor.query) throw new Error('Query unavailable.');
        const value = await state.editor.query(input);
        if (!same(state)) throw new Error('CONFLICT: Editor changed during query.');
        return result(
          boundedQueryResult({
            documentId: state.document.id,
            revision: state.document.revision,
            dirty: state.dirty,
            ...value,
            ...(options.kind === 'plotly' ? { generation: state.generation, editVersion: state.editVersion } : {}),
            ...(current ? { contentStamp: current.value.contentStamp } : {}),
          }),
        );
      },
    );
  if (options.inspectSchema)
    tool(
      `${prefix}_inspect`,
      options.kind === 'univer'
        ? 'Inspect the current workbook, including unsaved edits. Choose sheet details, resources, operation support or the values and resolved styles in a range.'
        : 'Inspect the current analysis, including unsaved edits. Choose workspace layout, source records, selection, available visualizations or style controls.',
      options.inspectSchema,
      async input => {
        await options.commit();
        const state = options.state();
        if (!state.editor.inspect) throw new Error('Inspection unavailable.');
        const value = await state.editor.inspect(input);
        if (!same(state)) throw new Error('CONFLICT: Editor changed during inspection.');
        return result(boundedQueryResult({ documentId: state.document.id, ...value }));
      },
    );
  return {
    profile,
    clear() {
      stamp = undefined;
      operations.clear();
    },
  };
}
