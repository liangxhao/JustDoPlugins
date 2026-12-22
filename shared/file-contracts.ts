// Optional host/plugin file-opening convention. Native views still own all App operations.
export const FILE_OPEN_METHOD_PREFIX = 'mcp-app-files.open.';
export const FILE_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
export const FILE_RESOURCE_PREFIX = 'app-file://';
export const FILE_DEEP_LINK_PREFIX = '/workspace-file/';
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const WORKSPACE_FILE_WRITE_CHUNK_BYTES = 3 * 1024 * 1024;
export const STAGE_FILE_TOOL = 'stage_workspace_file';
export const OPEN_FILE_TOOL = 'open_workspace_file';
export const FILE_RESOURCE_METHOD_PREFIX = 'mcp-app-files.resource.';
export const AUTHORIZE_FILE_SAVE_TOOL = 'authorize_workspace_file_save';

export function base64FromBytes(bytes: Uint8Array): string {
  const chunks: string[] = [];
  // A multiple of three keeps padding confined to the final chunk.
  const chunkSize = 24 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkSize)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  return chunks.join('');
}

export function bytesFromBinaryString(binary: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
