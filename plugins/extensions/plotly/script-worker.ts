import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';

// This entire program runs inside QuickJS. No DOM, worker API, module loader,
// host functions, handles or bridge objects are installed in the guest.
const program = String.raw`
(() => {
  'use strict';
  const stringify = JSON.stringify;
  const finite = Number.isFinite;
  const formatError = String;
  const figure = JSON.parse(inputJson);
  let plotted;
  const capture = (_target, data, layout, config) => {
    if (Array.isArray(data)) {
      plotted = { data };
      if (layout !== undefined) plotted.layout = layout;
      if (config !== undefined) plotted.config = config;
    } else {
      plotted = data;
    }
    return plotted;
  };
  const Plotly = Object.freeze({ newPlot: capture, react: capture });
  try {
    const run = new Function('figure', 'Plotly', '"use strict";\n' + sourceCode);
    const returned = run(figure, Plotly);
    const result = returned === undefined ? plotted : returned;
    if (!result || !Array.isArray(result.data))
      throw new Error('Return a figure with data or call Plotly.newPlot / Plotly.react.');
    const json = stringify(result, (_key, item) => {
      if (typeof item === 'number' && !finite(item)) throw new Error('Non-finite number. Use null for missing data.');
      if (['function', 'bigint', 'symbol', 'undefined'].includes(typeof item))
        throw new Error('Return JSON data only.');
      return item;
    });
    if (json.length > 4194304) throw new Error('Figure exceeds 4 MiB.');
    return '+' + json;
  } catch (error) {
    return '-' + formatError(error).slice(0, 240);
  }
})()
`;

async function run(code: string, input: string) {
  const module = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = module.newRuntime();
  try {
    runtime.setMemoryLimit(64 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    const deadline = performance.now() + 1500;
    runtime.setInterruptHandler(() => performance.now() >= deadline);
    const context = runtime.newContext();
    try {
      context.newString(input).consume(value => context.setProp(context.global, 'inputJson', value));
      context.newString(code).consume(value => context.setProp(context.global, 'sourceCode', value));
      const result = context.evalCode(program, 'figure.js', { type: 'global' });
      try {
        if (result.error || context.typeof(result.value) !== 'string') return null;
        const text = context.getString(result.value);
        if (new TextEncoder().encode(text).byteLength > 4 * 1024 * 1024 + 1) return null;
        return text;
      } finally {
        result.dispose();
      }
    } finally {
      context.dispose();
    }
  } finally {
    runtime.dispose();
  }
}

self.onmessage = (event: MessageEvent<{ code: string; input: string }>) => {
  self.onmessage = null;
  const send = (result: string | null) => self.postMessage(result);
  void run(event.data.code, event.data.input).then(send, () => send(null));
};
