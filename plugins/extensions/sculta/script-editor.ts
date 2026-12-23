const keywords = new Set(['def', 'for', 'in', 'true', 'True', 'false', 'False', 'pi', 'PI']);

// Sculta-Pipe uses # comments, raw quoted strings, and // for floor division.
const scriptTokens = /(?<comment>#[^\n]*)|(?<string>"[^"]*"?|'[^']*'?)|(?<number>(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|(?<word>[a-zA-Z_][a-zA-Z_0-9]*)|(?<operator>[-+=|*/%()[\],;]+)/g;
const callSuffix = /[ \t]*\(/y;

function highlight(code: string, mirror: HTMLElement) {
  const document = mirror.ownerDocument;
  const fragment = document.createDocumentFragment();
  let end = 0;
  for (const match of code.matchAll(scriptTokens)) {
    const [token] = match;
    const groups = match.groups!;
    const tokenEnd = match.index + token.length;
    let kind = 'operator';
    if (groups.word) {
      callSuffix.lastIndex = tokenEnd;
      if (keywords.has(token)) kind = 'keyword';
      else if (callSuffix.test(code)) kind = 'function';
      else continue;
    } else if (groups.comment) kind = 'comment';
    else if (groups.string) kind = 'string';
    else if (groups.number) kind = 'number';
    if (match.index > end) fragment.append(code.slice(end, match.index));
    const span = document.createElement('span');
    span.dataset.token = kind;
    span.textContent = token;
    fragment.append(span);
    end = tokenEnd;
  }
  if (end < code.length) fragment.append(code.slice(end));
  mirror.replaceChildren(fragment);
}

export function bindScriptEditor(input: HTMLTextAreaElement, signal: AbortSignal): () => void {
  if (signal.aborted) return () => {};
  const editor = input.parentElement!;
  const mirror = editor.querySelector<HTMLElement>('.sculta-script-highlight')!;
  const document = input.ownerDocument;
  const gutter = document.createElement('div');
  const numbers = document.createElement('div');
  const activity = document.createElement('div');
  gutter.className = 'sculta-script-gutter';
  gutter.setAttribute('aria-hidden', 'true');
  gutter.append(numbers);
  activity.className = 'sculta-script-activity';
  activity.setAttribute('aria-hidden', 'true');
  mirror.before(gutter, activity);
  let code: string | undefined;
  let rendered: string | undefined;
  const lineStarts = [0];
  let activeLine = 0;
  let activeNumber: Element | undefined;
  let firstNumber = -1;
  let lastNumber = -1;
  let composing = false;
  let width = -1;
  let height = -1;
  let lineHeight = 0;
  let paddingTop = 0;

  function syncScroll() {
    mirror.scrollTop = input.scrollTop;
    mirror.scrollLeft = input.scrollLeft;
    if (!lineHeight || height <= 0) return;

    const offset = input.scrollTop - paddingTop;
    const first = Math.max(0, Math.floor(offset / lineHeight));
    const last = Math.min(lineStarts.length, Math.ceil((offset + height) / lineHeight));
    if (first !== firstNumber || last !== lastNumber) {
      const rows = document.createDocumentFragment();
      for (let index = first; index < last; index++) {
        const row = document.createElement('div');
        row.dataset.line = String(index + 1);
        row.textContent = row.dataset.line;
        rows.append(row);
      }
      numbers.replaceChildren(rows);
      firstNumber = first;
      lastNumber = last;
      activeNumber = undefined;
    }
    const visibleNumber = numbers.children[activeLine - firstNumber];
    if (activeNumber !== visibleNumber) {
      activeNumber?.removeAttribute('data-active');
      visibleNumber?.setAttribute('data-active', '');
      activeNumber = visibleNumber;
    }
    numbers.style.transform = `translateY(${first * lineHeight - offset}px)`;
    activity.style.setProperty('--sculta-code-active-top', `${activeLine * lineHeight - offset}px`);
  }

  function updateActiveLine() {
    const caret = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd;
    let first = 0;
    let end = lineStarts.length;
    while (first + 1 < end) {
      const middle = Math.floor((first + end) / 2);
      if (lineStarts[middle] <= caret) first = middle;
      else end = middle;
    }
    activeLine = first;
  }

  function syncSize() {
    if (signal.aborted) return;
    const nextWidth = input.clientWidth;
    const nextHeight = input.clientHeight;
    if (!nextHeight) {
      if (rendered !== undefined) mirror.replaceChildren();
      if (firstNumber !== -1) numbers.replaceChildren();
      rendered = undefined;
      activeNumber = undefined;
      firstNumber = lastNumber = -1;
      height = 0;
      return;
    }
    if (!composing && code !== undefined && rendered !== code) {
      highlight(code, mirror);
      rendered = code;
    }
    if (!lineHeight) {
      const metrics = getComputedStyle(input);
      lineHeight = Number.parseFloat(metrics.lineHeight);
      paddingTop = Number.parseFloat(metrics.paddingTop);
    }
    if (width !== nextWidth || height !== nextHeight) {
      width = nextWidth;
      height = nextHeight;
      mirror.style.width = `${width}px`;
      mirror.style.height = `${height}px`;
      activity.style.width = `${width}px`;
      activity.style.height = gutter.style.height = `${height}px`;
    }
    syncScroll();
  }

  function refresh() {
    if (signal.aborted) return;
    const draft = input.value;
    if (code !== draft) {
      code = draft;
      lineStarts.length = 1;
      for (let index = code.indexOf('\n'); index !== -1; index = code.indexOf('\n', index + 1))
        lineStarts.push(index + 1);
      const digits = Math.max(2, String(lineStarts.length).length);
      editor.style.setProperty('--sculta-code-gutter-width', `calc(${digits}ch + 24px)`);
    }
    updateActiveLine();
    syncSize();
  }

  const resize = new ResizeObserver(syncSize);
  resize.observe(input);
  signal.addEventListener('abort', () => {
    resize.disconnect();
    gutter.remove();
    activity.remove();
  }, { once: true });
  input.addEventListener('scroll', syncScroll, { signal, passive: true });
  input.addEventListener('input', refresh, { signal });
  input.addEventListener('selectionchange', () => {
    updateActiveLine();
    syncScroll();
  }, { signal });
  input.addEventListener('compositionstart', () => {
    composing = true;
    editor.setAttribute('data-composing', '');
  }, { signal });
  input.addEventListener('compositionend', () => {
    composing = false;
    refresh();
    editor.removeAttribute('data-composing');
  }, { signal });
  refresh();
  return refresh;
}
