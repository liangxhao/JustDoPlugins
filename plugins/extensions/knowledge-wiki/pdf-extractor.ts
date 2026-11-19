import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { extractionInputSchema, KnowledgeError, LIMITS, type ExtractionInput } from './contracts';

export interface PdfExtractionRequest {
  sourceVersionId: string;
  bytes: Uint8Array;
  /** The installed extension's dist directory, never an untrusted document path. */
  assetDirectory: string;
  signal?: AbortSignal;
  onProgress?: (progress: { page: number; totalPages: number }) => void;
}

const DEADLINE_MS = 20000;
let active = false;

function failed(message: string): ExtractionInput {
  return { method: 'pdfjs', methodVersion: '6.4.299', status: 'failed', blocks: [], warnings: [message] };
}

/** PDF preparation is isolated from SQLite; the caller must recheck its write guard afterwards. */
export async function extractPdf(input: PdfExtractionRequest): Promise<ExtractionInput> {
  if (input.signal?.aborted) throw new KnowledgeError('CANCELLED', 'PDF extraction was cancelled.');
  if (!input.bytes.length || input.bytes.length > LIMITS.sourceBytes)
    throw new KnowledgeError('LIMIT_EXCEEDED', 'PDF original exceeds the supported source size.');
  if (active) throw new KnowledgeError('LIMIT_EXCEEDED', 'Another PDF extraction is running. Retry after it finishes.');
  active = true;
  try {
    // Transfer a dedicated copy, preserving the caller's immutable original for its final hash guard.
    const bytes = Uint8Array.from(input.bytes);
    return await new Promise<ExtractionInput>((resolve, reject) => {
      let worker: Worker | undefined;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result?: ExtractionInput, error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', abort);
        const stopped = worker ? worker.terminate() : Promise.resolve();
        void stopped.catch(() => undefined).then(() => error ? reject(error) : resolve(result!));
      };
      const abort = () => finish(undefined, new KnowledgeError('CANCELLED', 'PDF extraction was cancelled.'));
      input.signal?.addEventListener('abort', abort, { once: true });
      if (input.signal?.aborted) { abort(); return; }
      try {
        worker = new Worker(join(input.assetDirectory, 'pdf-extraction-worker.mjs'), {
          workerData: { sourceVersionId: input.sourceVersionId, bytes, assetDirectory: input.assetDirectory },
          transferList: [bytes.buffer],
          // V8 heap limits do not cover ArrayBuffer allocations; input/output are bounded separately.
          resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
          stdout: true,
          stderr: true,
        });
        // Third-party diagnostics can contain document text. Consume them without forwarding to MCP.
        worker.stdout.resume();
        worker.stderr.resume();
        worker.on('error', () => finish(failed('The isolated PDF engine stopped before completing extraction.')));
        worker.on('exit', () => finish(failed('The isolated PDF engine stopped before completing extraction.')));
        worker.on('message', (message: unknown) => {
          if (settled || !message || typeof message !== 'object') return;
          const result = message as Record<string, unknown>;
          if (result.sourceVersionId !== input.sourceVersionId) {
            finish(undefined, new KnowledgeError('INTEGRITY', 'PDF engine returned an unexpected source version.'));
            return;
          }
          if (result.kind === 'progress') {
            if (Number.isInteger(result.page) && Number.isInteger(result.totalPages) && Number(result.page) > 0 && Number(result.page) <= 2048 && Number(result.totalPages) >= Number(result.page)) {
              try { input.onProgress?.({ page: Number(result.page), totalPages: Number(result.totalPages) }); } catch { /* An observer cannot change extraction or commit semantics. */ }
            }
            return;
          }
          if (result.kind === 'unavailable') {
            finish(undefined, new KnowledgeError('INTEGRITY', 'The packaged offline PDF engine is unavailable or damaged.'));
            return;
          }
          if (result.kind !== 'result') return;
          const parsed = extractionInputSchema.safeParse(result.extraction);
          if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data.blocks)) > LIMITS.extractionBytes)
            finish(undefined, new KnowledgeError('INTEGRITY', 'PDF engine returned invalid or oversized evidence.'));
          else if (input.signal?.aborted) abort();
          else finish(parsed.data);
        });
        timer = setTimeout(() => finish(failed('PDF extraction exceeded the 20 second limit; no text from this attempt was retained.')), DEADLINE_MS);
      } catch {
        finish(undefined, new KnowledgeError('INTEGRITY', 'The packaged offline PDF worker could not be started.'));
      }
    });
  } finally {
    active = false;
  }
}
