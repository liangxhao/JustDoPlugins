import assert from 'node:assert/strict';

export async function verifyVector({ canvas, read, exportFile, operation }) {
  const xml = file => file.text ?? Buffer.from(file.blob, 'base64').toString();
  const vector = async () => {
    const before = await read('plot_snapshot');
    const file = await exportFile('svg-vector');
    assert.equal(file.mimeType, 'image/svg+xml');
    assert.equal((await read('plot_snapshot')).contentStamp, before.contentStamp);
    const text = xml(file);
    assert.ok(text.includes('<path'));
    assert.ok(!/<image\b|data:image\//i.test(text), 'Vector export still contains an embedded bitmap');
    return text;
  };
  const replace = async trace => {
    await read('plot_apply', {
      ...operation(await read('plot_snapshot')),
      patch: { operations: [{ op: 'set', path: ['data'], value: [trace] }] },
    });
  };
  const native = xml(await exportFile('svg'));
  assert.ok(native.includes('<image'));
  const surface = await vector();
  assert.ok(surface.includes('data-traced-resolution'));
  assert.ok(await canvas.evaluate(async (_, text) => {
    const picture = new Image();
    picture.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
    await picture.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 100;
    const ctx = c.getContext('2d');
    ctx.drawImage(picture, 0, 0, 100, 100);
    const pixels = ctx.getImageData(15, 15, 70, 70).data;
    let colored = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (Math.abs(pixels[i] - pixels[i + 2]) > 50) colored++;
    return colored > 100;
  }, surface), 'The traced surface must have a visible color field');

  await replace({ type: 'scattergl', mode: 'lines+markers', x: [1, 2, 3], y: [2, 4, 1] });
  const scatter = await vector();
  assert.ok(scatter.includes('class="point"') && !scatter.includes('data-traced-resolution'));
  assert.equal((await read('plot_query', { path: ['data', 0, 'type'] })).value, 'scattergl');

  await replace({ type: 'heatmap', z: [[1, 2], [2, 3]] });
  const heatmap = await vector();
  assert.ok(heatmap.includes('data-traced-resolution'));
}
