import { z } from 'zod';
import { type AppDocument, idSchema, titleSchema } from '../../../shared/contracts';
import { appIcons } from '../../../shared/icons';
import { startServer } from '../../../shared/server';
import darkIcon from './icons/dark.svg';
import { browserScripts } from './resources';
import { attributeSchema, describeAttributes } from './attributes';
import lightIcon from './icons/light.svg';
import {
  applyPlotPatch, figureSchema, PLOT_FILE_EXTENSIONS, PLOT_TRACE_TYPES,
  plotPatchSchema, plotQuerySchema, queryFigure, validateFigure,
} from './figure';

// Never use a cached page as the authority for a patch or save. A revision
// check on the same store precedes every read, including concurrent writers.
let lastRead: AppDocument | undefined;
let expiry: NodeJS.Timeout | undefined;
function clearRead() {
  clearTimeout(expiry);
  lastRead = undefined;
}

void startServer('plotly', 'Plotly', () => ({ data: [] }), [
  {
    name: 'create_plot',
    description: 'Save and open a Plotly.js figure with title, native data traces, optional layout, frames and safe interaction config. Discover types with list_plot_types and fields with describe_plot_attributes. Include all data directly and label axes with units. Use error_y or filled scatter bands for uncertainty. Use scattergeo or choropleth for offline maps. Optional HTTPS raster tiles in layout.map.layers require the user to connect in the editor.',
    schema: figureSchema.extend({ title: titleSchema }),
    view: true,
    includeViewDocument: true,
    run: ({ title, ...figure }, store, { signal }) => store.create(String(title), figure, signal, true),
  },
  {
    name: 'list_plot_types',
    description: 'List available offline Plotly.js trace types for scientific and engineering figures.',
    schema: z.object({}),
    readOnly: true,
    run: () => ({ types: PLOT_TRACE_TYPES }),
  },
  {
    name: 'describe_plot_attributes',
    description: 'Browse the bundled native Plotly.js reference. Use scope layout or a trace type, then drill into path such as ["error_y","type"] for options, defaults and allowed values. Omit array indices. Offline restrictions still apply.',
    schema: attributeSchema,
    readOnly: true,
    run: describeAttributes,
  },
  {
    name: 'read_plot',
    description: 'Read a saved figure by path, e.g. ["data",0,"error_y","array"]. Page over arrays, object fields or Unicode characters. Use keys for large objects and decoded for typed arrays (row-major, NaN and infinities as strings). Check revision across pages. Use plot_query for an open draft.',
    schema: plotQuerySchema.extend({ id: idSchema }),
    readOnly: true,
    run: ({ id, ...query }, store) => {
      const reference = store.readForApp(String(id), 1);
      if (!('dataBytes' in reference)) throw new Error('Invalid plot metadata.');
      const hit = lastRead?.id === id && lastRead?.revision === reference.revision &&
        lastRead?.updatedAt === reference.updatedAt;
      const document = hit && lastRead ? lastRead : store.get(String(id));
      clearRead();
      if (document.revision === reference.revision && Number(reference.dataBytes) <= 8 * 1024 * 1024) {
        lastRead = document;
        expiry = setTimeout(clearRead, 30000).unref();
      }
      return { id, revision: document.revision, ...queryFigure(document.data, query) };
    },
  },
  {
    name: 'update_plot',
    description: 'Save an ordered batch of changes to an existing library figure at expectedRevision. Set a field under an existing parent, set [] to replace the figure, remove an existing field or item, or append an array of items. For an authorized live editor use plot_apply instead.',
    schema: z.object({ patch: plotPatchSchema }),
    updateSavedDocument: ({ patch }, current) => applyPlotPatch(current, patch),
  },
  {
    name: 'preview_file',
    description: 'Open an authorized Plotly JSON, CSV or TSV file. Save a library copy to retain edits.',
    schema: z.object({
      file: z.object({
        name: z.string().min(1).max(255).refine(
          name => PLOT_FILE_EXTENSIONS.some(extension => name.toLowerCase().endsWith(extension)),
          'Expected a .plotly, .json, .csv or .tsv file.',
        ),
        resourceUri: z.string().startsWith('openclaw-file://').max(256),
      }).strict(),
    }),
    view: true,
    readOnly: true,
    fileExtensions: [...PLOT_FILE_EXTENSIONS],
    run: input => ({ file: input.file }),
  },
], {
  icons: appIcons(lightIcon, darkIcon),
  browserScripts,
  parseDocument: validateFigure,
  close: clearRead,
  instructions: [
    'Use create_plot for a new self-contained Plotly.js figure. Use open_document to open a saved figure.',
    'For saved figures use read_plot for bounded data and update_plot for revision-checked changes.',
    'For a live draft use plot_snapshot, plot_query, plot_apply and plot_save. Never retry an uncertain write without checking its result.',
  ].join(' '),
}).catch(() => {
  console.error('[plotly] Failed to start the local MCP service.');
  process.exitCode = 1;
});
