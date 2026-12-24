import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import { DOCUMENT_CHUNK_BYTES, idSchema, titleSchema } from '../../../shared/contracts';
import { appIcons } from '../../../shared/icons';
import { startServer } from '../../../shared/server';
import { createModelEngine } from './engine';
import { ModelExportTransfers } from './export-transfer';
import lightIcon from './icons/light.svg';
import darkIcon from './icons/dark.svg';
import { DEFAULT_MODEL_CODE, MODEL_FILE_EXTENSIONS, modelCodeSchema, modelDataSchema, modelExportFormatSchema } from './model';

const engine = createModelEngine(__dirname);
const exportTransfers = new ModelExportTransfers();
const inspectInputSchema = z.object({ code: modelCodeSchema.optional(), id: idSchema.optional() });
const languageTopicSchema = z.enum(['overview', 'deform', 'curves', 'uv', 'remesh', 'scene']);
const exportInputSchema = z.object({
  code: modelCodeSchema.optional(),
  uploadId: idSchema.optional(),
  format: modelExportFormatSchema,
  view: z.literal('iso').optional(),
}).refine(
  input => (input.code === undefined) !== (input.uploadId === undefined),
  { message: 'Provide exactly one of code or uploadId.' },
).refine(
  input => input.view === undefined || input.format === 'png',
  { message: 'Only PNG exports support a preview view.', path: ['view'] },
);

void startServer('sculta', 'Sculta', () => ({ code: DEFAULT_MODEL_CODE }), [
  {
    name: 'create_model',
    description: 'Evaluate and save a complete Sculta-Pipe script and open the 3D editor. Use model_language for syntax. Assign geometry to named parts, e.g. body = box(4, 2, 1). Coordinates default to millimetres and the script can set an explicit unit using units(). The script must be self-contained.',
    schema: modelDataSchema.extend({ title: titleSchema }),
    view: true,
    includeViewDocument: true,
    run: (input, store, { signal }) => store.create(String(input.title), { code: input.code }, signal, true),
  },
  {
    name: 'model_language',
    description: 'Read the Sculta-Pipe modeling language reference from the bundled engine. Omit the topic for common primitives, transforms, and booleans.',
    schema: z.object({ topic: languageTopicSchema.default('overview') }),
    readOnly: true,
    run: async (input, _store, { signal }) => {
      const topic = languageTopicSchema.parse(input.topic);
      const reference = JSON.parse(await readFile(join(__dirname, 'model-language.json'), { encoding: 'utf8', signal }));
      return { topic, reference: z.string().min(1).max(8192).parse(reference[topic]) };
    },
  },
  {
    name: 'replace_model',
    description: 'Replace a saved model script in its entirety. Read the current document and use its latest revision first. Use the active editor tools for changes to an unsaved draft.',
    schema: modelDataSchema,
    updateSavedDocument: input => ({ code: input.code }),
  },
  {
    name: 'inspect_model',
    description: 'Check a draft script or a saved model and return its active unit, instance count and a bounded summary of part dimensions, triangle counts and watertightness. Supply exactly one of code or id. This does not modify the library.',
    schema: inspectInputSchema,
    readOnly: true,
    run: (input, store, { signal }) => {
      const { id, code } = inspectInputSchema.parse(input);
      if (id !== undefined && code === undefined)
        return engine.inspect(modelDataSchema.parse(store.get(id).data).code, signal);
      if (code !== undefined && id === undefined) return engine.inspect(code, signal);
      throw new Error('Provide exactly one of id or code.');
    },
  },
  {
    name: 'export_model',
    description: 'Return a GLB scene, binary STL mesh in millimetres, STEP CAD model, 3MF print model, or PNG preview. A PNG defaults to four views; set view to iso for an isometric preview. STEP and 3MF preserve the script unit. Supply code or a completed document upload. A large export returns an export ID and byte size for read_model_export_chunk.',
    schema: exportInputSchema,
    appOnly: true,
    structuredOnly: true,
    readOnly: true,
    run: async (input, _store, { consumeDocumentData, signal }) => {
      const { code, uploadId, format, view } = exportInputSchema.parse(input);
      const script = code ?? modelDataSchema.parse(consumeDocumentData(uploadId)).code;
      const artifact = await engine.export(script, format, signal, view);
      signal.throwIfAborted();
      return exportTransfers.prepare(artifact);
    },
  },
  {
    name: 'read_model_export_chunk',
    description: 'Read the next Base64 chunk of a large model export. Start at byte offset zero and advance by the decoded length. Each export ID expires when read in full.',
    schema: z.object({ exportId: idSchema, offset: z.number().int().nonnegative().multipleOf(DOCUMENT_CHUNK_BYTES) }),
    appOnly: true,
    structuredOnly: true,
    readOnly: true,
    run: input => exportTransfers.read(String(input.exportId), Number(input.offset)),
  },
  {
    name: 'preview_file',
    description: 'Open a host-authorized .sculta script or preview a GLB or STL mesh. Save a script copy to keep it in the model library.',
    schema: z.object({ file: z.object({
      name: z.string().min(1).max(255).refine(
        name => MODEL_FILE_EXTENSIONS.some(extension => name.toLowerCase().endsWith(extension)),
        'Expected a .sculta, .glb, or .stl file.',
      ),
      resourceUri: z.string().startsWith('openclaw-file://').max(256),
    }).strict() }),
    view: true,
    readOnly: true,
    fileExtensions: [...MODEL_FILE_EXTENSIONS],
    run: input => ({ file: input.file }),
  },
], {
  icons: appIcons(lightIcon, darkIcon),
  instructions: [
    'Use a plain self-contained Sculta-Pipe script. Assign visible parts to names and put intermediate geometry in names starting with an underscore.',
    'Use model_language for DSL syntax and topic-specific reference. Measurements are in millimetres unless the script explicitly chooses another unit.',
    'Use create_model for a new model and inspect_model to check geometry, dimensions, and watertightness.',
    'Use open_document to reopen a saved model. Read the latest saved revision before using replace_model.',
    'If a write result is uncertain, read the current state before attempting another change.',
  ].join(' '),
  validateDocument: (data, signal) => engine.validate(modelDataSchema.parse(data).code, signal),
  close: () => {
    exportTransfers.close();
    engine.close();
  },
}).catch(error => {
  console.error('[sculta] Failed to start the local MCP service.', error instanceof Error ? error.message : '');
  process.exitCode = 1;
});
