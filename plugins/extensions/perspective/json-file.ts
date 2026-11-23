import { MAX_DOCUMENT_BYTES } from '../../../shared/contracts';
import type { ImportedFile, TextFilePreview } from '../../../shared/ui';
import { parseAnalysisInput } from './data-input';

const descriptions = {
  source: ['可选择并复制文本。', 'Select the text to copy it.'],
  syntax: ['JSON 格式不完整或有语法问题。', 'Incomplete or invalid JSON.'],
  empty: ['文件为空。', 'The file is empty.'],
  encoding: ['部分字节无法按文本解码。', 'Some bytes could not be decoded.'],
  truncated: ['预览显示开头 2 MiB。', 'Showing the first 2 MiB.'],
  analysis: ['无法载入分析视图。', 'Could not load the analysis view.'],
};

const appearances = {
  source: 'source', syntax: 'warning', empty: 'empty', encoding: 'warning', truncated: 'partial', analysis: 'warning',
} as const;

function preview(text: string, reason: keyof typeof descriptions): TextFilePreview {
  const [zh, en] = descriptions[reason];
  return { text, appearance: appearances[reason], labels: { zh: { title: 'JSON 原文', description: zh }, en: { title: 'JSON source', description: en } } };
}

export async function readJsonFile(file: File, signal: AbortSignal): Promise<ImportedFile> {
  const truncated = file.size > MAX_DOCUMENT_BYTES;
  const bytes = new Uint8Array(await file.slice(0, MAX_DOCUMENT_BYTES).arrayBuffer());
  signal.throwIfAborted();
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  if (truncated) {
    const text = new TextDecoder(encoding).decode(bytes, { stream: true });
    return { preview: preview(text, 'truncated') };
  }
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return { preview: preview(new TextDecoder(encoding).decode(bytes), 'encoding') };
  }
  if (!text) return { preview: preview(text, 'empty') };
  try {
    const data = await parseAnalysisInput({ format: 'json', text });
    if ((data.rows as unknown[]).length || Object.keys(data.schema as object).length) {
      const config = data.config as { settings?: boolean };
      if (!data.workspace && config.settings === undefined) data.config = { ...config, settings: false };
      return { data, original: preview(text, 'source'), fallback: preview(text, 'analysis') };
    }
  } catch (error) {
    if (error instanceof SyntaxError) return { preview: preview(text, 'syntax') };
  }
  return { preview: preview(text, 'source') };
}
