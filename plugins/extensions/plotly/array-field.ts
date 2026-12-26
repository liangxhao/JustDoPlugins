const PAGE = 100;

/** Keep edits by page until the entire draft is committed; navigation never writes to the figure. */
export function arrayField(
  name: string, title: string, value: unknown, tr: (zh: string, en: string) => string,
) {
  const box = document.createElement('div');
  box.className = 'plot-array';
  const heading = document.createElement('div');
  const caption = document.createElement('span');
  caption.textContent = title;
  heading.append(caption);
  box.append(heading);
  const source: unknown[] = Array.isArray(value) ? value : [];
  // Do not expand a binary array into text or replace it with an empty array.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const hint = document.createElement('small');
    hint.textContent = tr('二进制数据可在 JSON 面板中修改', 'Edit binary data in the JSON panel');
    box.append(hint);
    return { box, read: undefined };
  }
  const text = document.createElement('textarea');
  text.name = name;
  text.setAttribute('aria-label', title);
  text.spellcheck = false;
  text.rows = 2;
  box.append(text);
  const pages = new Map<number, string>();
  const length = Math.max(1, Math.ceil(source.length / PAGE));
  let page = 0;
  text.oninput = () => pages.set(page, text.value);
  const position = document.createElement('input');
  position.type = 'number';
  position.min = '1';
  position.max = String(length);
  position.setAttribute('aria-label', title + tr(' 页码', ' page'));
  position.oninput = event => event.stopPropagation();
  function show(next: number) {
    if (Number.isInteger(next) && next >= 0 && next < length) page = next;
    position.value = String(page + 1);
    const start = PAGE * page;
    const slice = source.slice(start, start + PAGE);
    caption.textContent = length === 1 ? title : title + ' · ' + (start + 1) + '–' + (start + slice.length);
    text.value = pages.get(page) ?? JSON.stringify(slice);
    text.scrollTop = 0;
  }
  if (length > 1) {
    const step = (direction: number) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.field = '';
      button.textContent = direction < 0 ? '‹' : '›';
      button.setAttribute('aria-label', title + (direction < 0 ? tr(' 上一页', ' previous page') : tr(' 下一页', ' next page')));
      button.onclick = () => show(page + direction);
      return button;
    };
    position.onchange = () => show(position.valueAsNumber - 1);
    heading.append(step(-1), position, '/ ' + length, step(1));
  }
  show(0);
  function read() {
    if (!pages.size) return;
    const result = source.slice();
    for (const [index, raw] of pages) {
      let entries: unknown;
      try { entries = raw.trim() ? JSON.parse(raw) : []; } catch { entries = undefined; }
      const offset = index * PAGE;
      const count = Math.min(PAGE, source.length - offset);
      if (!Array.isArray(entries) || (length > 1 && entries.length !== count)) {
        show(index);
        const description = length > 1
          ? tr('请保留本页 ' + count + ' 项，增删项请用 JSON 面板。', 'Keep ' + count + ' items on this page. Resize in JSON.')
          : tr('请输入 JSON 数组。', 'Enter a JSON array.');
        throw new Error(title + ' · ' + description);
      }
      if (length === 1) return entries;
      for (let i = 0; i < count; i++) result[offset + i] = entries[i];
    }
    return result;
  }
  return { box, read };
}
