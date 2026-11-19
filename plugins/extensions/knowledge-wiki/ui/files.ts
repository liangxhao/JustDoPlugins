// A picker import encodes the whole file in one MCP request. Keep Base64 and
// the request envelope below the host's 25 MiB transport limit.
export const IMPORT_MAX_BYTES = 16 * 1024 * 1024;

/** Read only the File explicitly selected through this App's input. */
export async function selectedFileBytes(file: File): Promise<string> {
  if (file.size > IMPORT_MAX_BYTES) throw new Error('FILE_TOO_LARGE');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > IMPORT_MAX_BYTES) throw new Error('FILE_TOO_LARGE');
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return btoa(binary);
}
