import { z } from 'zod';

import {
  boundedQueryResult,
  MAX_DOCUMENT_BYTES,
  rowsSchema,
  titleSchema,
  validateData,
} from '../../../shared/contracts';
import { documentDataSchema, startServer } from '../../../shared/server';
import {
  analysisConfigSchema,
  analysisSchema,
  analysisTypesSchema,
  analysisInspectSchema,
  queryWindowSchema,
} from '../../../shared/analysis';
import { createAnalysisValidator } from './validator';
import { analysisInputSchema } from './data-input';
import {
  analysisWorkspaceSchema,
  analysisWorkspacePatchSchema,
  patchAnalysisConfig,
  patchAnalysisWorkspace,
  type AnalysisData,
} from './workspace';

const validator = createAnalysisValidator(__dirname);

startServer(
  'perspective',
  'Perspective',
  undefined,
  [
    {
      name: 'preview_file',
      description:
        'Open a host-authorized CSV, TSV, JSON, NDJSON or Arrow file for read-only analysis or JSON source preview. Use Save a copy to keep the analysis in the document library.',
      schema: z.object({
        file: z
          .object({
            name: z
              .string()
              .min(1)
              .max(255)
              .regex(/\.(csv|tsv|json|ndjson|jsonl|arrow|feather)$/i),
            resourceUri: z.string().startsWith('openclaw-file://').max(256),
          })
          .strict(),
      }),
      view: true,
      readOnly: true,
      fileExtensions: ['.csv', '.tsv', '.json', '.ndjson', '.jsonl', '.arrow', '.feather'],
      run: input => ({ file: input.file }),
    },
    {
      name: 'analyze_data',
      description:
        'Create an interactive analysis from a nonempty array of records with consistent types per column. Supply a title and optional column types or initial views. Returns a saved document reference for opening the analysis. Use up to 5000 rows and 100 columns.',
      schema: z.object({
        title: titleSchema,
        rows: rowsSchema.min(1),
        schema: analysisTypesSchema.optional(),
        config: analysisConfigSchema.default({}),
        workspace: analysisWorkspaceSchema.optional(),
      }),
      view: true,
      includeViewDocument: true,
      run: (input, store, { signal }) =>
        store.create(
          String(input.title),
          { rows: input.rows, schema: input.schema, config: input.config,
            ...(input.workspace !== undefined ? { workspace: input.workspace } : {}) },
          signal,
        ),
    },
    {
      name: 'import_analysis',
      description:
        `Import a CSV, TSV, NDJSON, JSON or Arrow IPC payload. Supply a title, the format and either text or a base64 blob. Use a blob for Arrow. JSON supports records, column arrays, graphs and analysis documents. Returns a saved analysis reference. Input and normalized documents each have a ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB limit, with up to 5000 rows and 100 columns.`,
      schema: analysisInputSchema.extend({ title: titleSchema }),
      view: true,
      run: async (input, store, { signal }) => {
        const { title, ...source } = input;
        const data = await validator.decode(analysisInputSchema.parse(source), signal);
        signal.throwIfAborted();
        return store.create(String(title), data, signal);
      },
    },
    {
      name: 'list_visualizations',
      description:
        'Choose a table or chart by listing available views. The result includes the category, ordered column roles, initial selection count, and grouping and splitting roles for each view.',
      schema: z.object({}),
      readOnly: true,
      run: (_input, _store, { signal }) => validator.visualizations(signal),
    },
    {
      name: 'inspect_analysis',
      description:
        'Preflight all panels and inspect available style controls or reference material for expressions, windows and configuration. Provide a saved id or a draft data object. Optionally select a panel, chart or column. Returns reference details without saving.',
      schema: analysisInspectSchema.extend({
        id: z.string().uuid().optional(),
        data: documentDataSchema.optional(),
      }),
      readOnly: true,
      run: (input, store, { signal, consumeDocumentData }) => {
        const { id, data, ...options } = input;
        if ((id === undefined) === (data === undefined))
          throw new Error('Provide exactly one of id or data.');
        const source = id === undefined ? validateData('perspective', consumeDocumentData(data)) : store.get(String(id)).data;
        return validator.inspect(source, analysisInspectSchema.parse(options), signal);
      },
    },
    {
      name: 'query_analysis',
      description:
        'Query a saved analysis by id and optionally select a panel. Returns the rows produced by that panel’s filters, grouping, pivots and calculations, with totals and pagination flags. Request up to 100 rows and 20 columns within 256 KiB.',
      schema: queryWindowSchema.extend({ id: z.string().uuid() }),
      readOnly: true,
      run: async (input, store, { signal }) => {
        const { id, ...options } = input;
        const doc = store.get(String(id));
        const result = await validator.query(doc.data, queryWindowSchema.parse(options), signal);
        return boundedQueryResult({ id: doc.id, revision: doc.revision, ...result });
      },
    },
    {
      name: 'replace_data',
      description:
        'Replace the source records of a saved analysis. Supply the document id, its latest revision and the new records. Keep the saved views or supply an updated view configuration if the columns change. Returns the updated document reference.',
      schema: z.object({
        id: z.string().uuid(),
        expectedRevision: z.number().int().positive(),
        rows: rowsSchema.min(1),
        schema: analysisTypesSchema.optional(),
        config: analysisConfigSchema.optional(),
        panelId: z.string().min(1).max(128).optional(),
        workspace: analysisWorkspaceSchema.optional(),
      }),
      view: true,
      run: (input, store, { signal }) => {
        const document = store.get(String(input.id));
        const previous = document.data.schema as Record<string, string> | undefined;
        const columns = new Set(
          (input.rows as Record<string, unknown>[]).flatMap(row => Object.keys(row)),
        );
        const schema =
          input.schema ??
          Object.fromEntries(Object.entries(previous ?? {}).filter(([name]) => columns.has(name)));
        let data: Record<string, unknown> = {
          ...document.data,
          rows: input.rows,
          schema,
          ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
        };
        if (input.config !== undefined) data = patchAnalysisConfig(data as unknown as AnalysisData,
          analysisConfigSchema.parse(input.config), input.panelId as string | undefined) as unknown as Record<string, unknown>;
        else if (input.panelId !== undefined)
          throw new Error('panelId requires a configuration patch.');
        return store.save(
          document.id,
          Number(input.expectedRevision),
          document.title,
          data,
          signal,
        );
      },
    },
    {
      name: 'read_analysis',
      description:
        'Read saved source records and column types by document id. Set an offset and page size, or omit configuration with includeConfig=false to fit larger pages. Use query_analysis for the saved panel’s calculated results or AppBridge analysis_query for the current view.',
      schema: z.object({
        id: z.string().uuid(),
        offset: z.number().int().min(0).max(5000).default(0),
        limit: z.number().int().min(1).max(100).default(25),
        includeConfig: z.boolean().default(true),
      }),
      readOnly: true,
      run: (input, store) => {
        const doc = store.get(String(input.id));
        const rows = doc.data.rows as z.infer<typeof rowsSchema>;
        const offset = Number(input.offset);
        return boundedQueryResult(
          {
            id: doc.id,
            title: doc.title,
            revision: doc.revision,
            rowCount: rows.length,
            schema: analysisSchema(rows, doc.data.schema),
            ...(input.includeConfig ? { config: doc.data.config,
              ...(doc.data.workspace ? { workspace: doc.data.workspace } : {}) } : { configOmitted: true }),
            offset,
            rows: rows.slice(offset, offset + Number(input.limit)),
            hasMore: offset + Number(input.limit) < rows.length,
          },
          'Request fewer rows, or set includeConfig=false when the configuration is large.',
        );
      },
    },
    {
      name: 'configure_analysis',
      description:
        'Change grouping, filters, calculations, chart or other settings for one saved panel. Supply the document id, its latest revision and the configuration patch. Omit panelId to use the active panel. Arrays replace settings and omitted keys stay unchanged. Returns the updated document reference.',
      schema: z.object({
        id: z.string().uuid(),
        expectedRevision: z.number().int().positive(),
        config: analysisConfigSchema,
        panelId: z.string().min(1).max(128).optional(),
      }),
      view: true,
      run: (input, store, { signal }) => {
        const doc = store.get(String(input.id));
        return store.save(
          doc.id,
          Number(input.expectedRevision),
          doc.title,
          patchAnalysisConfig(doc.data as unknown as AnalysisData,
            analysisConfigSchema.parse(input.config), input.panelId as string | undefined),
          signal,
        );
      },
    },
    {
      name: 'configure_workspace',
      description:
        'Update the layout, linked views, active panel or shared settings of a saved workspace. Supply its id, latest revision and workspace patch. A supplied panels map replaces the full set of up to 8 panels. Use panel ids in layout and masters. Returns the updated document reference.',
      schema: z.object({
        id: z.string().uuid(),
        expectedRevision: z.number().int().positive(),
        workspace: analysisWorkspacePatchSchema,
      }),
      view: true,
      run: (input, store, { signal }) => {
        const doc = store.get(String(input.id));
        return store.save(doc.id, Number(input.expectedRevision), doc.title,
          patchAnalysisWorkspace(doc.data as unknown as AnalysisData,
            analysisWorkspacePatchSchema.parse(input.workspace)), signal);
      },
    },
    {
      name: 'append_data',
      description:
        'Add source records to a saved analysis using its document id and latest revision. Keeps the saved views and column types. Returns the updated document reference. The full analysis can contain up to 5000 rows and 100 columns.',
      schema: z.object({
        id: z.string().uuid(),
        expectedRevision: z.number().int().positive(),
        rows: rowsSchema.min(1),
      }),
      view: true,
      run: (input, store, { signal }) => {
        const doc = store.get(String(input.id));
        return store.save(
          doc.id,
          Number(input.expectedRevision),
          doc.title,
          {
            ...doc.data,
            rows: [...(doc.data.rows as unknown[]), ...(input.rows as unknown[])],
          },
          signal,
        );
      },
    },
  ],
  {
    instructions: 'Start from the user’s records with analyze_data or from supplied file contents with import_analysis. Use query_analysis to verify calculated results from a saved panel. For the current editor, discover the AppBridge tools on the authorized instance, then read its snapshot and query the relevant panel. Get the latest revision before changing a saved document. Keep authorized source files read-only and save an analysis copy to retain edits. If the outcome of a write is unknown, check the current state before attempting another change.',
    validateDocument: validator.validate,
    close: validator.close,
  },
);
