import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { z } from 'zod';

import { modelExportFormatSchema, modelExportMimeTypes } from './model';

type Format = z.infer<typeof modelExportFormatSchema>;

const MAX_EXPORT_BYTES = 3 * 1024 * 1024;
const ENGINE_TIMEOUT_MS = 10_000;
const MAX_CONCURRENT_RUNS = 2;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STEP_HEADER = Buffer.from('ISO-10303-21;\n');
const STEP_FOOTER = Buffer.from('END-ISO-10303-21;\n');
const ZIP_HEADER = 0x04034b50;
const ZIP_END = 0x06054b50;
const ZIP_END_BYTES = 22;
const millimeters = { m: 1000, cm: 10, mm: 1, um: 0.001, in: 25.4, ft: 304.8 };
const unitSchema = z.enum(['m', 'cm', 'mm', 'um', 'in', 'ft']);
const validExports = {
  glb: bytes => bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'glTF' &&
    bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length,
  stl: bytes => bytes.length > 84 && 84 + bytes.readUInt32LE(80) * 50 === bytes.length,
  png: bytes => bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE),
  step: bytes => bytes.subarray(0, STEP_HEADER.length).equals(STEP_HEADER) &&
    bytes.subarray(-STEP_FOOTER.length).equals(STEP_FOOTER),
  // The bundled 3MF writer emits a ZIP without an archive comment.
  '3mf': bytes => bytes.length >= 30 + ZIP_END_BYTES && bytes.readUInt32LE(0) === ZIP_HEADER &&
    bytes.readUInt32LE(bytes.length - ZIP_END_BYTES) === ZIP_END,
} satisfies Record<Format, (bytes: Buffer) => boolean>;

const observationSchema = z.object({
  ok: z.boolean(),
  boolean_approximate: z.boolean().optional(),
  error: z.string().optional(),
  text: z.string().optional(),
  warnings: z.array(z.string()).optional(),
  parts: z.record(z.string(), z.object({
    tris: z.number().int().nonnegative(),
    size: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
    watertight: z.boolean(),
  })).optional(),
});

function observation(stdout: string) {
  try {
    const result = observationSchema.safeParse(JSON.parse(stdout));
    if (result.success) return result.data;
  } catch {
    // The CLI may exit before writing a complete JSON observation.
  }
}

function engineMessage(text: string, directory?: string) {
  return (directory ? text.replaceAll(directory, '[temporary export]') : text)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 400);
}

function permissionPath(path: string) {
  if (path.includes('*')) throw new Error('Sculta cannot run from a path containing a wildcard.');
  return path;
}

function observationFacts(text: string | undefined) {
  // Sculta v0.4.7 omits the unit suffix only for metre scenes and emits it on the status line.
  const header = /^OK \[\d+(?:\.\d+)?ms\] parts=\d+(?: insts=(\d+))?(?: unit=([a-z]+))?$/
    .exec(text?.split('\n', 1)[0] ?? '');
  if (!header) throw new Error('Sculta did not confirm the model geometry and unit.');
  const instanceCount = z.int().nonnegative().parse(Number(header[1] ?? 0));
  return { instanceCount, unit: unitSchema.parse(header[2] ?? 'm') };
}

function scaleStlToMillimeters(bytes: Buffer, unit: z.infer<typeof unitSchema>) {
  const scale = millimeters[unit];
  // A binary STL triangle stores its normal first, then nine vertex coordinates.
  for (let triangle = 84; triangle < bytes.length; triangle += 50) {
    for (let coordinate = triangle + 12; coordinate < triangle + 48; coordinate += 4) {
      const value = Math.fround(bytes.readFloatLE(coordinate) * scale);
      if (!Number.isFinite(value)) throw new Error('A model coordinate exceeds the STL numeric range.');
      bytes.writeFloatLE(value, coordinate);
    }
  }
}

/** One independent CLI invocation per script, with no inherited session, environment or work directory. */
export function createModelEngine(directory: string) {
  const shutdown = new AbortController();
  let running = 0;

  async function evaluate(code: string, format?: Format, requestSignal?: AbortSignal, view?: 'iso') {
    const signal = requestSignal ? AbortSignal.any([shutdown.signal, requestSignal]) : shutdown.signal;
    signal.throwIfAborted();
    if (running >= MAX_CONCURRENT_RUNS) throw new Error('BUSY: Sculta is already processing two operations.');
    running += 1;
    let temp: string | undefined;
    try {
      const engineDirectory = permissionPath(await realpath(join(directory, 'sculta-3d')));
      if (format) temp = await mkdtemp(join(permissionPath(await realpath(tmpdir())), 'sculta-export-'));
      signal.throwIfAborted();

      const file = temp && format ? join(temp, `model.${format}`) : undefined;
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = execFile(process.execPath, [
          '--permission',
          `--allow-fs-read=${engineDirectory}`,
          ...(file ? [`--allow-fs-write=${file}`] : []),
          join(engineDirectory, 'bin', 'sculta.mjs'),
          'eval', '--strict', '--json', '--scene', '--unit', 'mm',
          ...(file ? ['--out', `model.${format}`] : []),
          ...(format === 'png' ? ['--size', '512'] : []),
          ...(format === 'png' && view === 'iso' ? ['--view', 'iso'] : []),
          '-',
        ], {
          cwd: temp ?? engineDirectory,
          env: {
            ...(process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
            ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          },
          windowsHide: true,
          timeout: ENGINE_TIMEOUT_MS,
          killSignal: 'SIGKILL',
          maxBuffer: 256 * 1024,
          signal,
        }, (error, output) => {
          if (signal.aborted) {
            // execFile can report an AbortError before the process and its file handles close.
            if (error?.code === 'ABORT_ERR') child.once('close', () => reject(signal.reason));
            else reject(signal.reason);
          } else if (!error) resolve(output);
          else if (typeof error.code === 'number') {
            const result = observation(output);
            const message = result?.ok === false ? result.error ?? result.text : undefined;
            reject(new Error(message ? engineMessage(message, temp) : 'Sculta could not evaluate or export the modeling script.'));
          } else {
            reject(new Error(error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
              ? 'Sculta exceeded its time or diagnostic output limit.'
              : 'The bundled Sculta engine could not complete this operation.'));
          }
        });
        // A parse/start failure can close the pipe before Node finishes writing the input.
        child.stdin?.on('error', () => {});
        child.stdin?.end(code, 'utf8');
      });
      signal.throwIfAborted();
      const result = observation(stdout);
      if (!result?.ok || result.boolean_approximate)
        throw new Error('Sculta did not confirm valid geometry for this script.');
      const { instanceCount, unit } = observationFacts(result.text);
      const parts = Object.entries(result.parts ?? {});
      if (parts.length === 0 && instanceCount === 0)
        throw new Error('The script did not create any model parts or instances.');

      let bytes: Buffer | undefined;
      if (file && format) {
        const { size } = await stat(file);
        if (size > MAX_EXPORT_BYTES) throw new Error('Model export exceeds 3 MiB. Simplify the scene and try again.');
        bytes = await readFile(file, { signal });
        if (bytes.length !== size || !validExports[format](bytes))
          throw new Error('Sculta did not produce a valid export.');
        if (format === 'stl') scaleStlToMillimeters(bytes, unit);
      }
      signal.throwIfAborted();
      return { bytes, instanceCount, parts, unit, warnings: result.warnings ?? [] };
    } finally {
      try {
        if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 2 });
      } finally {
        running -= 1;
      }
    }
  }

  return {
    async validate(code: string, signal?: AbortSignal) {
      await evaluate(code, undefined, signal);
    },
    async inspect(code: string, signal?: AbortSignal) {
      const { instanceCount, parts, unit, warnings } = await evaluate(code, undefined, signal);
      return {
        instanceCount,
        partCount: parts.length,
        unit,
        parts: parts.slice(0, 32).map(([name, part]) => ({
          name: engineMessage(name).slice(0, 120),
          triangles: part.tris,
          size: part.size,
          watertight: part.watertight,
        })),
        warnings: warnings.slice(0, 8).map(warning => engineMessage(warning)),
      };
    },
    async export(code: string, format: Format, signal?: AbortSignal, view?: 'iso') {
      const { bytes } = await evaluate(code, format, signal, view);
      if (!bytes) throw new Error('Sculta export is unavailable.');
      return { blob: bytes.toString('base64'), extension: format, mimeType: modelExportMimeTypes[format] };
    },
    close() {
      shutdown.abort(new Error('Sculta is closed.'));
    },
  };
}
