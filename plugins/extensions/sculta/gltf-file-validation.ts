import { MAX_MODEL_MESH_BYTES } from './model';

const MAX_JSON_BYTES = 512 * 1024;
const MAX_BUFFER_BYTES = 4 * MAX_MODEL_MESH_BYTES;
const MAX_NODES = 512;
const MAX_DEPTH = 24;
const MAX_PRIMITIVES = 512;
const MAX_VERTICES = 250_000;
const MAX_DRAW_ELEMENTS = 750_000;
const MAX_VALUE = 1e12;

const componentSizes = new Map([[5120, 1], [5121, 1], [5122, 2], [5123, 2], [5125, 4], [5126, 4]]);
const dimensions = new Map([['SCALAR', 1], ['VEC2', 2], ['VEC3', 3], ['VEC4', 4]]);
const materialExtensions = {
  KHR_materials_emissive_strength: { field: 'emissiveStrength', min: 0, max: MAX_VALUE },
  KHR_materials_ior: { field: 'ior', min: 1, max: 3 },
  KHR_materials_transmission: { field: 'transmissionFactor', min: 0, max: 1 },
} as const;
const materialExtensionNames = Object.keys(materialExtensions);
type Definition = Record<string, unknown>;
type Range = { offset: number; size: number; stride?: number };
type Accessor = {
  offset: number;
  stride: number;
  interleaved: boolean;
  vertexAligned: boolean;
  count: number;
  width: number;
  component: number;
  normalized: boolean;
  boundsMatch: boolean;
};

function fail(message: string): never {
  throw new Error(message);
}

function list(value: unknown, limit: number, required = false): unknown[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.length > limit || (required && !value.length))
    fail('Invalid or oversized GLB array.');
  return value;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    fail('GLB index or size is out of range.');
  return value;
}

function number(value: unknown, min = -MAX_VALUE, max = MAX_VALUE): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    fail('GLB contains an invalid numeric value.');
  return value;
}

function vector(value: unknown, length: number, min?: number, max?: number): number[] {
  const items = list(value, length, true);
  if (items.length !== length) fail('Invalid GLB vector.');
  return items.map(item => number(item, min, max));
}

function checkExtras(value: unknown, depth = 0): void {
  if (depth > 8) fail('GLB metadata is too deeply nested.');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') { number(value); return; }
  if (typeof value === 'string' && value.length <= 4096) return;
  if (Array.isArray(value) && value.length <= 128) {
    for (const child of value) checkExtras(child, depth + 1);
    return;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const fields = Object.entries(value);
    if (fields.length <= 128) {
      for (const [key, child] of fields) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('Invalid GLB metadata key.');
        checkExtras(child, depth + 1);
      }
      return;
    }
  }
  fail('Invalid GLB metadata.');
}

function definition(value: unknown, fields: readonly string[]): Definition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Invalid GLB object.');
  const result = value as Definition;
  for (const key of Object.keys(result)) {
    if (key === 'extras') checkExtras(result[key]);
    else if (!fields.includes(key)) fail(`Unsupported GLB property: ${key.slice(0, 64)}.`);
  }
  if (result.name !== undefined && (typeof result.name !== 'string' || result.name.length > 1024))
    fail('Invalid GLB object name.');
  return result;
}

function readGlb(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.byteLength < 32 || bytes.byteLength > MAX_MODEL_MESH_BYTES)
    fail('GLB files must be at most 3 MiB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 ||
      view.getUint32(8, true) !== bytes.byteLength || view.getUint32(16, true) !== 0x4e4f534a)
    fail('Invalid GLB 2.0 header.');
  const jsonBytes = view.getUint32(12, true);
  const binHeader = 20 + jsonBytes;
  if (!jsonBytes || jsonBytes % 4 !== 0 || jsonBytes > MAX_JSON_BYTES || binHeader + 8 >= bytes.byteLength ||
      view.getUint32(binHeader + 4, true) !== 0x004e4942)
    fail('GLB must contain one JSON chunk and one embedded BIN chunk.');
  const binBytes = view.getUint32(binHeader, true);
  if (binBytes % 4 !== 0 || binHeader + 8 + binBytes !== bytes.byteLength)
    fail('Invalid GLB BIN chunk.');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, binHeader)));
  } catch {
    fail('Invalid GLB JSON chunk.');
  }
  return { json, bin: new DataView(bytes.buffer, bytes.byteOffset + binHeader + 8, binBytes) };
}

function readViews(value: unknown, bufferSize: number): Range[] {
  let total = 0;
  return list(value, 1024, true).map(item => {
    const range = definition(item, ['name', 'buffer', 'byteLength', 'byteOffset', 'byteStride', 'target']);
    integer(range.buffer, 0, 0);
    const offset = integer(range.byteOffset ?? 0, 0, bufferSize);
    const size = integer(range.byteLength, 1, bufferSize - offset);
    const stride = range.byteStride === undefined ? undefined : integer(range.byteStride, 4, 252);
    if (stride !== undefined && stride % 4) fail('Misaligned GLB buffer view.');
    if (range.target !== undefined && range.target !== 34962 && range.target !== 34963)
      fail('Invalid GLB buffer target.');
    total += size;
    if (total > MAX_BUFFER_BYTES) fail('GLB buffer views exceed the preview budget.');
    return { offset, size, stride };
  });
}

function readAccessors(value: unknown, views: Range[], bin: DataView): Accessor[] {
  let total = 0;
  return list(value, 1024, true).map(item => {
    const entry = definition(item, ['name', 'bufferView', 'byteOffset', 'componentType', 'normalized', 'count', 'type', 'min', 'max']);
    const view = views[integer(entry.bufferView, 0, views.length - 1)];
    const component = integer(entry.componentType, 5120, 5126);
    const size = componentSizes.get(component);
    const width = typeof entry.type === 'string' ? dimensions.get(entry.type) : undefined;
    if (size === undefined || width === undefined) fail('Unsupported GLB accessor layout.');
    const count = integer(entry.count, 1, MAX_DRAW_ELEMENTS);
    const offset = integer(entry.byteOffset ?? 0, 0, view.size);
    const stride = view.stride ?? width * size;
    const interleaved = stride !== width * size;
    const sliceOffset = interleaved ? offset - offset % stride : offset;
    const base = view.offset + offset;
    if (offset % size || base % size || (interleaved && offset % stride + width * size > stride) ||
        sliceOffset + count * stride > view.size)
      fail('GLB accessor is misaligned or out of bounds.');
    if (entry.normalized !== undefined && (typeof entry.normalized !== 'boolean' ||
        (entry.normalized && (component === 5125 || component === 5126))))
      fail('Invalid GLB accessor normalization.');
    const min = entry.min === undefined ? undefined : vector(entry.min, width);
    const max = entry.max === undefined ? undefined : vector(entry.max, width);
    total += count * stride;
    if (total > MAX_BUFFER_BYTES) fail('GLB accessors exceed the preview budget.');
    let boundsMatch = false;
    if (component === 5126) {
      const lowest = new Array<number>(width).fill(Infinity);
      const highest = new Array<number>(width).fill(-Infinity);
      for (let index = 0; index < count; index++)
        for (let field = 0; field < width; field++) {
          const value = number(bin.getFloat32(base + index * stride + field * 4, true));
          lowest[field] = Math.min(lowest[field], value);
          highest[field] = Math.max(highest[field], value);
        }
      // Interpret JSON bounds at the same float32 precision as their stored coordinates.
      boundsMatch = min !== undefined && max !== undefined && min.every((bound, field) =>
        Math.fround(bound) === lowest[field] && Math.fround(max[field]) === highest[field]);
    }
    return {
      offset: base, stride, interleaved, vertexAligned: offset % 4 === 0 && stride % 4 === 0,
      count, width, component, normalized: entry.normalized === true, boundsMatch,
    };
  });
}

function checkExtensions(value: unknown, label: string): Set<string> {
  const names = new Set<string>();
  for (const name of list(value, materialExtensionNames.length)) {
    if (typeof name !== 'string' || !Object.hasOwn(materialExtensions, name) || names.has(name))
      fail(`Unsupported or repeated GLB ${label} entry.`);
    names.add(name);
  }
  return names;
}

function checkMaterials(value: unknown, extensionsUsed: ReadonlySet<string>): number {
  const materials = list(value, 256);
  for (const item of materials) {
    const material = definition(item, ['name', 'pbrMetallicRoughness', 'emissiveFactor', 'alphaMode', 'alphaCutoff', 'doubleSided', 'extensions']);
    if (material.pbrMetallicRoughness !== undefined) {
      const pbr = definition(material.pbrMetallicRoughness, ['baseColorFactor', 'metallicFactor', 'roughnessFactor']);
      if (pbr.baseColorFactor !== undefined) vector(pbr.baseColorFactor, 4, 0, 1);
      if (pbr.metallicFactor !== undefined) number(pbr.metallicFactor, 0, 1);
      if (pbr.roughnessFactor !== undefined) number(pbr.roughnessFactor, 0, 1);
    }
    if (material.emissiveFactor !== undefined) vector(material.emissiveFactor, 3, 0, 1);
    if (material.alphaCutoff !== undefined) number(material.alphaCutoff, 0, 1);
    if (material.alphaMode !== undefined && (typeof material.alphaMode !== 'string' ||
        !['OPAQUE', 'MASK', 'BLEND'].includes(material.alphaMode)))
      fail('Invalid GLB material alpha mode.');
    if (material.doubleSided !== undefined && typeof material.doubleSided !== 'boolean')
      fail('Invalid GLB material sidedness.');
    if (material.extensions !== undefined) {
      const extensions = definition(material.extensions, materialExtensionNames);
      for (const [name, value] of Object.entries(extensions)) {
        if (!extensionsUsed.has(name)) fail('Undeclared GLB material extension.');
        const { field, min, max } = materialExtensions[name as keyof typeof materialExtensions];
        const scalar = definition(value, [field]);
        if (Object.keys(scalar).length !== 1) fail('Expected a scalar-only GLB material extension.');
        number(scalar[field], min, max);
      }
    }
  }
  return materials.length;
}

function meshCounts(value: unknown, accessors: Accessor[], materialCount: number, bin: DataView) {
  const attributes = ['POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0'];
  const maxIndices = new Map<number, number>();
  let primitiveCount = 0;
  let vertexCount = 0;
  let elementCount = 0;
  return list(value, 256, true).map(item => {
    const mesh = definition(item, ['name', 'primitives']);
    const primitives = list(mesh.primitives, 128, true);
    let vertices = 0;
    let elements = 0;
    for (const raw of primitives) {
      const primitive = definition(raw, ['attributes', 'indices', 'material', 'mode']);
      if (primitive.mode !== undefined && primitive.mode !== 4) fail('GLB preview supports triangle meshes.');
      if (primitive.material !== undefined) integer(primitive.material, 0, materialCount - 1);
      const attrs = definition(primitive.attributes, attributes);
      if (attrs.extras !== undefined) fail('Invalid GLB vertex attribute.');
      const position = accessors[integer(attrs.POSITION, 0, accessors.length - 1)];
      if (!position.boundsMatch) fail('GLB POSITION bounds must match its vertices.');
      for (const attr of attributes) {
        if (attrs[attr] === undefined) continue;
        const accessor = accessors[integer(attrs[attr], 0, accessors.length - 1)];
        const width = attr.startsWith('TEXCOORD') ? 2 : attr === 'TANGENT' ? 4 : 3;
        const canNormalize = attr === 'COLOR_0' || attr.startsWith('TEXCOORD');
        if (!accessor.vertexAligned || (accessor.width !== width && !(attr === 'COLOR_0' && accessor.width === 4)) ||
            accessor.count !== position.count || (accessor.component !== 5126 &&
              !(canNormalize && accessor.normalized && [5121, 5123].includes(accessor.component))))
          fail('Invalid GLB vertex attribute.');
      }
      let count = position.count;
      if (primitive.indices !== undefined) {
        const index = integer(primitive.indices, 0, accessors.length - 1);
        const accessor = accessors[index];
        if (accessor.width !== 1 || accessor.normalized || accessor.interleaved || ![5121, 5123, 5125].includes(accessor.component))
          fail('Invalid GLB triangle indices.');
        if (!maxIndices.has(index)) {
          let largest = 0;
          for (let i = 0; i < accessor.count; i++) {
            const offset = accessor.offset + i * accessor.stride;
            const vertex = accessor.component === 5125 ? bin.getUint32(offset, true)
              : accessor.component === 5123 ? bin.getUint16(offset, true) : bin.getUint8(offset);
            largest = Math.max(largest, vertex);
          }
          maxIndices.set(index, largest);
        }
        if (maxIndices.get(index)! >= position.count) fail('GLB triangle index is out of bounds.');
        count = accessor.count;
      }
      if (count % 3) fail('Incomplete GLB triangle.');
      vertices += position.count;
      elements += count;
    }
    primitiveCount += primitives.length;
    vertexCount += vertices;
    elementCount += elements;
    if (primitiveCount > MAX_PRIMITIVES || vertexCount > MAX_VERTICES || elementCount > MAX_DRAW_ELEMENTS)
      fail('GLB mesh geometry exceeds the preview budget.');
    return { draws: primitives.length, vertices, elements };
  });
}

function checkScene(json: Definition, meshes: ReturnType<typeof meshCounts>) {
  const rawNodes = list(json.nodes, MAX_NODES, true);
  const nodes = rawNodes.map(item => {
    const node = definition(item, ['name', 'children', 'mesh', 'matrix', 'rotation', 'scale', 'translation']);
    if (node.matrix !== undefined) {
      const matrix = vector(node.matrix, 16);
      if ([3, 7, 11].some(i => matrix[i] !== 0) || matrix[15] !== 1 ||
          node.rotation !== undefined || node.scale !== undefined || node.translation !== undefined)
        fail('Invalid GLB node transform.');
    }
    if (node.rotation !== undefined) vector(node.rotation, 4, -1.001, 1.001);
    if (node.scale !== undefined) vector(node.scale, 3);
    if (node.translation !== undefined) vector(node.translation, 3);
    return {
      children: list(node.children, MAX_NODES).map(index => integer(index, 0, rawNodes.length - 1)),
      mesh: node.mesh === undefined ? undefined : meshes[integer(node.mesh, 0, meshes.length - 1)],
    };
  });
  const scenes = list(json.scenes, 8, true);
  integer(json.scene ?? 0, 0, scenes.length - 1);
  const childNodes = new Set<number>();
  for (const { children } of nodes) {
    for (const child of children) {
      if (childNodes.has(child)) fail('GLB scene hierarchy repeats a child node.');
      childNodes.add(child);
    }
  }
  const reachable = new Set<number>();
  let visits = 0;
  let draws = 0;
  let vertices = 0;
  let elements = 0;
  for (const item of scenes) {
    const scene = definition(item, ['name', 'nodes']);
    const roots = list(scene.nodes, MAX_NODES).map(index => integer(index, 0, nodes.length - 1));
    if (roots.some(root => childNodes.has(root))) fail('GLB scene hierarchy lists a child node as a root.');
    // Three.js clones a root reused across scenes. Check each hierarchy and count all of its placements.
    const visited = new Set<number>();
    const pending = roots.map(index => ({ index, depth: 1 }));
    for (let current = 0; current < pending.length; current++) {
      const { index, depth } = pending[current];
      if (depth > MAX_DEPTH || visited.has(index)) fail('GLB scene contains a cyclic, repeated, or oversized node hierarchy.');
      visited.add(index);
      reachable.add(index);
      if (++visits > MAX_NODES) fail('GLB scenes exceed the aggregate node budget.');
      const { mesh, children } = nodes[index];
      if (mesh) {
        draws += mesh.draws;
        vertices += mesh.vertices;
        elements += mesh.elements;
        if (draws > MAX_PRIMITIVES || vertices > MAX_VERTICES || elements > MAX_DRAW_ELEMENTS)
          fail('GLB mesh instances exceed the preview budget.');
      }
      for (const child of children) pending.push({ index: child, depth: depth + 1 });
      if (pending.length > MAX_NODES) fail('GLB scene exceeds the node budget.');
    }
  }
  if (!draws || reachable.size !== nodes.length) fail('GLB must contain reachable scene geometry.');
}

/** Verify the supported static subset before passing an external GLB to the renderer. */
export function validateGlbPreview(bytes: Uint8Array<ArrayBuffer>): void {
  const { json: input, bin } = readGlb(bytes);
  const json = definition(input, [
    'asset', 'scene', 'scenes', 'nodes', 'meshes', 'materials', 'accessors', 'bufferViews', 'buffers',
    'extensionsUsed', 'extensionsRequired',
  ]);
  const asset = definition(json.asset, ['version', 'minVersion', 'generator', 'copyright']);
  if (asset.version !== '2.0' || (asset.minVersion !== undefined && asset.minVersion !== '2.0'))
    fail('GLB preview requires glTF 2.0.');
  const extensionsUsed = checkExtensions(json.extensionsUsed, 'extensionsUsed');
  for (const name of checkExtensions(json.extensionsRequired, 'extensionsRequired')) {
    if (!extensionsUsed.has(name)) fail('Required GLB extensions must be declared in extensionsUsed.');
  }
  const buffers = list(json.buffers, 1, true);
  const buffer = definition(buffers[0], ['name', 'byteLength']);
  const size = integer(buffer.byteLength, 1, bin.byteLength);
  if (bin.byteLength - size > 3) fail('GLB buffer does not match its BIN chunk.');
  const views = readViews(json.bufferViews, size);
  const accessors = readAccessors(json.accessors, views, bin);
  const materials = checkMaterials(json.materials, extensionsUsed);
  checkScene(json, meshCounts(json.meshes, accessors, materials, bin));
}
