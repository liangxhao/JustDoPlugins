import univerMark from '@univerjs/icons-svg/single/univer-cli-icon.svg';
import { z } from 'zod';

import {
  boundedQueryResult,
  createWorkbook,
  MAX_SPREADSHEET_BYTES,
  matrixSchema,
  titleSchema,
} from '../../../shared/contracts';
import { appIcons, frameSvgIcon } from '../../../shared/icons';
import { documentDataSchema, startServer } from '../../../shared/server';
import {
  cellEditsSchema,
  readRangeSchema,
} from '../../../shared/spreadsheet';
import { workspaceFileCache } from './file-cache';
import { createSpreadsheetOperationValidator } from './operation-validator';
import { spreadsheetInspectSchema, spreadsheetOperationSchema } from './operation-contracts';

const files = workspaceFileCache();
const operations = createSpreadsheetOperationValidator(__dirname);

function admitWorkbookInput(data: Record<string, unknown>) {
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_SPREADSHEET_BYTES)
    throw new Error(`Document exceeds ${MAX_SPREADSHEET_BYTES / 1024 / 1024} MiB. Split it into smaller documents.`);
  return data;
}

startServer(
  'univer',
  'Univer',
  () => ({ workbook: createWorkbook('Sheet', [], []) }),
  [
    ...files.tools,
    {
      name: 'preview_file',
      description:
        'Preview the XLSX, CSV or TSV file selected in the workspace using the host-issued resource for this view.',
      schema: z.object({
        file: z.object({
          name: z.string().min(1).max(255),
          resourceUri: z.string().startsWith('openclaw-file://').max(256),
        }),
      }),
      view: true,
      readOnly: true,
      fileExtensions: ['.xlsx', '.csv', '.tsv'],
      run: input => ({ file: input.file }),
    },
    {
      name: 'create_spreadsheet',
      description:
        'Create and open an editable workbook from column headers and rows for a budget, schedule or inventory. Strings are stored as text. Use update_cells to enter formulas.',
      schema: z.object({
        title: titleSchema,
        columns: z.array(z.string().max(120)).max(100).default([]),
        rows: matrixSchema,
      }),
      view: true,
      includeViewDocument: true,
      run: (input, store, { signal }) =>
        store.create(
          String(input.title),
          {
            workbook: createWorkbook(
              String(input.title),
              input.columns as string[],
              input.rows as z.infer<typeof matrixSchema>,
            ),
          },
          signal,
        ),
    },
    {
      name: 'read_range',
      description:
        'Read values and formulas in a range of a saved workbook using zero-based indices. Read unsaved changes with spreadsheet_query when the host exposes it for the current editor and conversation.',
      schema: readRangeSchema.extend({ id: z.string().uuid() }),
      readOnly: true,
      run: async (input, store, { signal }) => {
        const document = store.get(String(input.id));
        const inspected = await operations.readRange(document.data, readRangeSchema.parse(
          Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'id'))), signal);
        return boundedQueryResult({
          id: document.id,
          revision: document.revision,
          ...inspected,
        });
      },
    },
    {
      name: 'edit_spreadsheet',
      description:
        'Apply one cell, formatting, layout, sort or filter operation to a saved workbook at its current revision. Returns the saved document reference and new revision. Use zero-based indices and inclusive range endpoints.',
      schema: z.object({ operation: spreadsheetOperationSchema }),
      updateSavedDocument: async (input, currentData, { signal }) => {
        const { workbook } = await operations.preview(currentData, input.operation, signal);
        return { workbook };
      },
    },
    {
      name: 'preview_spreadsheet_edit',
      description: 'Validate one proposed edit against the supplied workbook before applying it in the editor.',
      schema: z.object({ data: documentDataSchema, operation: spreadsheetOperationSchema }),
      appOnly: true,
      readOnly: true,
      run: async (input, _store, { signal, consumeDocumentData }) => {
        const workbook = consumeDocumentData(input.data) as Record<string, unknown>;
        await operations.preflight(admitWorkbookInput(workbook), input.operation, signal);
        return { validated: true };
      },
    },
    {
      name: 'inspect_spreadsheet',
      description: 'Inspect supported operations, worksheet metadata, resource summaries, or range values and styles. Supply either a saved document ID or the workbook data to inspect.',
      schema: spreadsheetInspectSchema.extend({ id: z.string().uuid().optional(), data: z.record(z.string(), z.unknown()).optional() }),
      readOnly: true,
      run: (input, store, { signal }) => {
        const { id, data, ...options } = input;
        if ((id === undefined) === (data === undefined)) throw new Error('Provide exactly one of id or data.');
        return operations.inspect(id === undefined ? admitWorkbookInput(data as Record<string, unknown>) : store.get(String(id)).data,
          spreadsheetInspectSchema.parse(options), signal);
      },
    },
    {
      name: 'update_cells',
      description:
        'Update values or formulas in a saved worksheet. Returns the saved document reference and new revision. Read the current revision and sheet ID first. Use zero-based indices and begin formulas with =.',
      schema: z.object({
        sheetId: z.string().min(1),
        cells: cellEditsSchema,
      }),
      updateSavedDocument: async (input, currentData, { signal }) => {
        const { workbook } = await operations.preview(currentData,
          { type: 'cells', sheetId: input.sheetId, cells: input.cells }, signal);
        return { workbook };
      },
    },
  ],
  {
    icons: appIcons(frameSvgIcon(univerMark, '#f3f2ff'), frameSvgIcon(univerMark, '#e4e2ff')),
    close: operations.close,
    instructions: [
      'Create and open a workbook from user-supplied headers and rows with create_spreadsheet.',
      'Read saved data with read_document or read_range. Use the current revision to edit a saved workbook.',
      'Saved edits return a document reference and revision. Use open_document when the user asks to open the saved workbook.',
      'Standalone XLSX files are produced through the editor’s Export action.',
      'Write back to a workspace source file through the user-approved Save action in the editor. Verify the current state after an uncertain edit or save before making further changes.',
    ].join(' '),
  },
);
