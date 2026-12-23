import { MAX_MODEL_MESH_BYTES, modelCodeSchema } from './model';

declare const SCULTA_HISTORY_WORKER_SOURCE: string;

type HistoryFormat = 'glb' | 'png';
type HistoryFailure = 'evaluation' | 'runtime' | 'export';

const HISTORY_PREVIEW_TIMEOUT_MS = 10_000;

export class HistoryPreviewError extends Error {
  constructor(readonly kind: HistoryFailure, message: string) {
    super(message);
    this.name = 'HistoryPreviewError';
  }
}

export async function renderHistoryArtifact(
  code: string, format: HistoryFormat, signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  if (!modelCodeSchema.safeParse(code).success)
    throw new HistoryPreviewError('evaluation', 'The saved script is invalid or exceeds 24 KiB.');

  // Run exactly one job in a disposable realm. Historical views do not need an
  // MCP connection, file grant, or access to the live model editor to do this.
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined;
    let timer: number | undefined;
    let settled = false;
    const dispose = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker?.terminate();
      return true;
    };
    const fail = (error: unknown) => {
      if (dispose()) reject(error);
    };
    const abort = () => fail(signal.reason);
    try {
      const url = URL.createObjectURL(new Blob([SCULTA_HISTORY_WORKER_SOURCE], { type: 'text/javascript' }));
      try {
        worker = new Worker(url, { name: 'sculta-history-preview' });
      } finally {
        URL.revokeObjectURL(url);
      }
      worker.addEventListener('message', ({ data }) => {
        if (signal.aborted) { abort(); return; }
        if (data?.type === 'result' && data.format === format && data.bytes instanceof ArrayBuffer &&
            data.bytes.byteLength > 0 && data.bytes.byteLength <= MAX_MODEL_MESH_BYTES) {
          if (dispose()) resolve(new Uint8Array(data.bytes));
        } else if (data?.type === 'error' && typeof data.message === 'string' && data.message.length <= 400 &&
            (data.kind === 'evaluation' || data.kind === 'runtime' || data.kind === 'export')) {
          fail(new HistoryPreviewError(data.kind, data.message));
        } else {
          fail(new HistoryPreviewError('runtime', 'The history worker returned an invalid result.'));
        }
      });
      worker.addEventListener('error', event => {
        event.preventDefault();
        fail(new HistoryPreviewError('runtime', 'The history worker could not run.'));
      });
      worker.addEventListener('messageerror', () => {
        fail(new HistoryPreviewError('runtime', 'The history worker could not deliver the result.'));
      });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) { abort(); return; }
      timer = window.setTimeout(() => {
        fail(new HistoryPreviewError('runtime', 'Generating the history preview took too long.'));
      }, HISTORY_PREVIEW_TIMEOUT_MS);
      worker.postMessage({ code, format });
    } catch {
      fail(signal.aborted ? signal.reason : new HistoryPreviewError('runtime', 'The history worker could not start.'));
    }
  });
}
