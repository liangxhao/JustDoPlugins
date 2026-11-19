type SourceFormat = 'pdf' | 'docx' | 'odt' | 'epub' | 'pptx' | 'xlsx' | 'csv' | 'tsv' | 'json' | 'html' | 'text';

const formatsByExtension: ReadonlyMap<string, SourceFormat> = new Map([
  ['pdf', 'pdf'], ['docx', 'docx'], ['odt', 'odt'], ['epub', 'epub'], ['pptx', 'pptx'], ['xlsx', 'xlsx'], ['csv', 'csv'], ['tsv', 'tsv'],
  ['json', 'json'], ['html', 'html'], ['htm', 'html'],
  ...['txt', 'text', 'md', 'markdown', 'org', 'rst', 'log'].map(ext => [ext, 'text'] as const),
]);
const formatsByMime: ReadonlyMap<string, SourceFormat> = new Map([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.oasis.opendocument.text', 'odt'], ['application/epub+zip', 'epub'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['text/csv', 'csv'], ['application/csv', 'csv'], ['text/tab-separated-values', 'tsv'],
  ['application/json', 'json'], ['text/html', 'html'], ['application/xhtml+xml', 'html'],
  ...['text/plain', 'text/markdown', 'text/x-org', 'text/x-rst'].map(mime => [mime, 'text'] as const),
]);

export function sourceFormat(input: { bytes?: Uint8Array; name: string; mimeType: string }): SourceFormat | undefined {
  const mime = input.mimeType.split(';', 1)[0].trim().toLowerCase();
  const ext = /\.([^.]+)$/.exec(input.name)?.[1].toLowerCase() ?? '';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  const byExtension = formatsByExtension.get(ext);
  if (byExtension && byExtension !== 'text' && byExtension !== 'html' && byExtension !== 'json') return byExtension;
  const byMime = formatsByMime.get(mime);
  if (byExtension === 'json' || byMime === 'json' || mime.endsWith('+json')) return 'json';
  if (byExtension === 'html' || byMime === 'html') return 'html';
  if (byMime ?? byExtension) return byMime ?? byExtension;
  if (mime === 'application/octet-stream' && input.bytes && new TextDecoder().decode(input.bytes.subarray(0, 1024)).includes('%PDF-')) return 'pdf';
  return undefined;
}
