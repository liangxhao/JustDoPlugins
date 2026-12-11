import { readFile } from 'node:fs/promises';
import * as viewer from '@perspective-dev/viewer/dist/wasm/perspective-viewer.js';
import { extract } from 'pro_self_extracting_wasm';
import { create_plugin_utils } from '@perspective-dev/viewer/src/ts/plugin_utils/index.ts';

const archive = await readFile(new URL('perspective-viewer.wasm', import.meta.url));
const buffer = archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength);
await viewer.default({ module_or_path: await extract(buffer) });

export const nodeStyleUtilities = create_plugin_utils(viewer);
