import { ZodError } from 'zod';
import { MAX_DOCUMENT_BYTES } from '../../../shared/contracts';
import type { ImportedFile, TextFilePreview } from '../../../shared/ui';
import { NonTabularJson, parseAnalysisInput } from './data-input';

export const MAX_JSON_PREVIEW_BYTES = 8 * 1024 * 1024;
const previewMiB = MAX_JSON_PREVIEW_BYTES / (1024 * 1024);
const inputMiB = MAX_DOCUMENT_BYTES / (1024 * 1024);
const truncation = [`预览显示开头 ${previewMiB} MiB。`, `Showing the first ${previewMiB} MiB.`];
const descriptions = {
  source: ['可选择并复制文本。', 'Select the text to copy it.'],
  syntax: ['JSON 格式不完整或有语法问题。', 'Incomplete or invalid JSON.'],
  empty: ['文件为空。', 'The file is empty.'],
  encoding: ['部分字节无法按文本解码。', 'Some bytes could not be decoded.'],
  inputLimit: [`文件超过 ${inputMiB} MiB 输入上限。`, `File exceeds the ${inputMiB} MiB input limit.`],
  data: ['无法转换为分析数据。', 'Could not convert to analysis data.'],
  analysis: ['无法载入分析视图。', 'Could not load the analysis view.'],
};

const appearances = {
  source: 'source', syntax: 'warning', empty: 'empty', encoding: 'warning', inputLimit: 'partial', data: 'warning', analysis: 'warning',
} as const;

function preview(text: string, reason: keyof typeof descriptions, partial: boolean, detail?: string): TextFilePreview {
  const [zh, en] = descriptions[reason];
  const notice = (message: string, truncationNotice: string) =>
    [reason !== 'source' || !partial ? message : undefined, detail, partial ? truncationNotice : undefined].filter(Boolean).join(' ');
  return {
    text,
    appearance: reason === 'source' && partial ? 'partial' : appearances[reason],
    labels: {
      zh: { title: 'JSON 原文', description: notice(zh, truncation[0]) },
      en: { title: 'JSON source', description: notice(en, truncation[1]) },
    },
  };
}

export async function readJsonFile(file: File, signal: AbortSignal): Promise<ImportedFile> {
  const inputTooLarge = file.size > MAX_DOCUMENT_BYTES;
  const source = inputTooLarge ? file.slice(0, MAX_JSON_PREVIEW_BYTES) : file;
  const bytes = new Uint8Array(await source.arrayBuffer());
  signal.throwIfAborted();
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const partial = file.size > MAX_JSON_PREVIEW_BYTES;
  const prefix = partial
    ? new TextDecoder(encoding).decode(bytes.subarray(0, MAX_JSON_PREVIEW_BYTES), { stream: true })
    : undefined;
  const show = (text: string, reason: keyof typeof descriptions, detail?: string) =>
    preview(prefix ?? text, reason, partial, detail);
  if (inputTooLarge) return { preview: show('', 'inputLimit') };
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return { preview: show(prefix ?? new TextDecoder(encoding).decode(bytes), 'encoding') };
  }
  if (!text) return { preview: show(text, 'empty') };
  try {
    const data = await parseAnalysisInput({ format: 'json', text });
    if ((data.rows as unknown[]).length || Object.keys(data.schema as object).length) {
      const config = data.config as { settings?: boolean };
      if (!data.workspace && config.settings === undefined) data.config = { ...config, settings: false };
      return { data, original: show(text, 'source'), fallback: show(text, 'analysis') };
    }
  } catch (error) {
    if (error instanceof SyntaxError) return { preview: show(text, 'syntax') };
    if (error instanceof NonTabularJson) return { preview: show(text, 'source') };
    const issue = error instanceof ZodError ? error.issues[0] : undefined;
    const detail = issue
      ? [...issue.path, issue.message].join(' · ')
      : error instanceof Error ? error.message : undefined;
    return { preview: show(text, 'data', detail) };
  }
  return { preview: show(text, 'source') };
}
