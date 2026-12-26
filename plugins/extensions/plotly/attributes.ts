import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';

import { readVerifiedAsset } from '../../../shared/assets';
import { PLOT_TRACE_TYPES } from './figure';

type Dict = Record<string, unknown>;
export const attributeSchema = z.object({
  scope: z.enum(['layout', ...PLOT_TRACE_TYPES]),
  path: z.array(z.string().min(1).max(80)).max(16).default([]),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(60).default(30),
}).strict();

let index: Promise<Record<string, string>> | undefined;
async function loadIndex() {
  const { assets } = JSON.parse(await readFile(join(__dirname, 'integrity.json'), 'utf8'));
  const bytes = await readVerifiedAsset(__dirname, 'attributes.json', assets['attributes.json']);
  return JSON.parse(bytes.toString('utf8')) as Record<string, string>;
}

function children(node: Dict): Dict {
  if (!node.items) return node;
  return Object.values(node.items as Dict)[0] as Dict;
}

export async function describeAttributes(input: unknown) {
  const { scope, path, offset, limit } = attributeSchema.parse(input);
  const compressed = (await (index ??= loadIndex().catch(error => {
    index = undefined;
    throw error;
  })))[scope];
  let node: Dict = JSON.parse(gunzipSync(Buffer.from(compressed, 'base64'), {
    maxOutputLength: 8 * 1024 * 1024,
  }).toString('utf8'));
  for (const key of path) {
    const group = children(node);
    if (node.valType || !Object.hasOwn(group, key) || !group[key] ||
        typeof group[key] !== 'object' || Array.isArray(group[key]) || key.startsWith('_'))
      throw new Error('Unknown Plotly attribute. Query its parent for available keys.');
    node = group[key] as Dict;
  }
  const description = typeof node.description === 'string' ? node.description.slice(0, 1600) : undefined;
  const common = { scope, path, description, offset };
  if (node.valType) {
    const values = Array.isArray(node.values) ? node.values : [];
    return {
      ...common, valType: node.valType, arrayOk: node.arrayOk, min: node.min, max: node.max,
      flags: node.flags, extras: node.extras,
      default: JSON.stringify(node.dflt)?.length <= 300 ? node.dflt : undefined,
      values: values.slice(offset, offset + limit), total: values.length, hasMore: offset + limit < values.length,
    };
  }
  const keys = Object.entries(children(node))
    .filter(([key, field]) => !key.startsWith('_') && field && typeof field === 'object' && !Array.isArray(field))
    .map(([key]) => key).sort();
  return {
    ...common, array: Boolean(node.items), keys: keys.slice(offset, offset + limit),
    total: keys.length, hasMore: offset + limit < keys.length,
  };
}
