import { z } from 'zod';

export const MAX_MODEL_CODE_BYTES = 24 * 1024;
export const MAX_MODEL_MESH_BYTES = 3 * 1024 * 1024;
export const MODEL_FILE_EXTENSIONS = ['.sculta', '.glb', '.stl'] as const;
export const DEFAULT_MODEL_CODE = 'model = box(40, 30, 12) | cut(cyl(5, 24))';

const draftCodeSchema = z.string().max(MAX_MODEL_CODE_BYTES).refine(
  code => !code.includes('\0') && new TextEncoder().encode(code).byteLength <= MAX_MODEL_CODE_BYTES,
  'Sculta-Pipe scripts must be at most 24 KiB and contain no NUL characters.',
);
export const modelCodeSchema = draftCodeSchema.refine(code => code.trim().length > 0, 'Enter a Sculta-Pipe script.');
export const modelDraftSchema = z.strictObject({ code: draftCodeSchema });
export const modelDataSchema = z.strictObject({ code: modelCodeSchema });
export const modelApplySchema = modelDataSchema;
export const modelExportFormatSchema = z.enum(['glb', 'stl', 'step', '3mf', 'png']);
export const modelExportMimeTypes = {
  glb: 'model/gltf-binary',
  stl: 'model/stl',
  step: 'model/step',
  '3mf': 'model/3mf',
  png: 'image/png',
} as const satisfies Record<z.infer<typeof modelExportFormatSchema>, string>;
