import { load } from './engine';
import { type Figure, figureBytes, validateFigure } from './figure';

let running = false;
const error = (zh: string, en: string) => new Error(document.documentElement.lang === 'zh' ? zh : en);

/** Run only on explicit request. Only a validated Figure can leave this API.
 * The editor must still check the target and draft generation before applying. */
export async function runScript(code: string, figure: Figure, signal: AbortSignal): Promise<Figure> {
  signal.throwIfAborted();
  if (running) throw error('已有脚本正在运行。', 'A script is already running.');
  if (!code.trim() || code.includes('\0') || new TextEncoder().encode(code).length > 64 * 1024)
    throw error('请输入不超过 64 KiB 的脚本。', 'Enter a script up to 64 KiB.');
  if (figureBytes(figure) > 4 * 1024 * 1024)
    throw error('脚本输入图表不能超过 4 MiB。', 'Script input figures must not exceed 4 MiB.');

  running = true;
  let worker: Worker | undefined;
  let url: string | undefined;
  let timer: number | undefined;
  let abort: (() => void) | undefined;
  try {
    const text = await new Promise<string>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      const timeout = () => reject(error('脚本运行超时。', 'Script timed out.'));
      timer = window.setTimeout(timeout, 10000);
      void load('script-worker.js').then(() => {
        if (!abort || signal.aborted) return;
        const source = (window as Window & { plotlyScriptWorkerSource?: string }).plotlyScriptWorkerSource;
        if (!source) throw error('无法载入脚本引擎。', 'Failed to load the script engine.');
        url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        worker = new Worker(url);
        window.clearTimeout(timer);
        timer = window.setTimeout(timeout, 5000);
        worker.onerror = event => {
          event.preventDefault();
          reject(error('脚本引擎启动失败。', 'Script engine failed to start.'));
        };
        worker.onmessage = ({ data }) => {
          if (typeof data !== 'string')
            reject(error('脚本失败或超出时间、内存或输出限制。', 'Script failed or exceeded the time, memory or output limit.'));
          else if (!data.startsWith('+')) {
            const detail = data.slice(1, 241);
            reject(error('脚本错误 · ' + detail, 'Script error · ' + detail));
          } else resolve(data.slice(1));
        };
        worker.postMessage({ code, input: JSON.stringify(figure) });
      }).catch(reject);
    });
    signal.throwIfAborted();
    return validateFigure(JSON.parse(text));
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    abort = undefined;
    window.clearTimeout(timer);
    worker?.terminate();
    if (url) URL.revokeObjectURL(url);
    running = false;
  }
}
