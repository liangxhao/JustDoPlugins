import { lstatSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export type AppDataKind = 'univer' | 'perspective' | 'knowledge-wiki';
type Environment = Readonly<Record<string, string | undefined>>;

function environmentValue(environment: Environment, name: string): string | undefined {
  const keys = process.platform === 'win32'
    ? Object.keys(environment).filter(key => key.toUpperCase() === name)
    : [name];
  const values = [...new Set(keys.map(key => environment[key]).filter(value => value !== undefined && value !== ''))];
  if (values.length > 1) throw new Error(`Conflicting ${name} environment.`);
  return values[0];
}

function canonicalDirectory(value: string): string {
  if (value.includes('\0') || !path.isAbsolute(value)) throw new Error('Plugin data directory must be absolute.');
  const directory = path.resolve(value);
  let existing = directory;
  for (;;) {
    try {
      const info = lstatSync(existing);
      if ((!info.isDirectory() && !info.isSymbolicLink()) || (existing === directory && info.isSymbolicLink()))
        throw new Error('Plugin data root must be a real directory.');
      // Canonicalize configured parent aliases such as a relocated HOME.
      const canonical = realpathSync.native(existing);
      if (!lstatSync(canonical).isDirectory()) throw new Error('Plugin data root must be a real directory.');
      return path.join(canonical, path.relative(existing, directory));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
}

/** All three extensions use the explicitly bound, durable MCP child environment. */
export function resolveAppDataDirectory(kind: AppDataKind, environment: Environment = process.env): string {
  const configured = environmentValue(environment, 'MCP_APP_DATA_DIR') ?? environmentValue(environment, 'PLUGIN_DATA');
  if (configured === undefined)
    throw new Error(`${kind} requires PLUGIN_DATA from the host, or an explicit absolute MCP_APP_DATA_DIR for standalone use.`);
  return canonicalDirectory(configured);
}

/** Prepare the bound root without reading, copying or deleting another library. */
export async function prepareAppDataDirectory(
  kind: AppDataKind,
  environment: Environment = process.env,
  assertCurrent: () => void = () => {},
): Promise<string> {
  assertCurrent();
  const directory = resolveAppDataDirectory(kind, environment);
  await mkdir(directory, { recursive: true });
  assertCurrent();
  if (resolveAppDataDirectory(kind, environment) !== directory || canonicalDirectory(directory) !== directory)
    throw new Error('Plugin data root changed while being prepared.');
  return directory;
}
