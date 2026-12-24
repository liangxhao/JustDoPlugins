import { z } from 'zod';

export const MODEL_FILE_EXTENSIONS = ['.sculta', '.glb', '.stl'] as const;
export const DEFAULT_MODEL_CODE = 'model = box(40, 30, 12) | cut(cyl(5, 24))';

const draftCodeSchema = z.string().refine(code => !code.includes('\0'), 'Sculta-Pipe scripts must not contain NUL characters.');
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
