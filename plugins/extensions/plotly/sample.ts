/** Synthetic load-cell calibration with pointwise confidence limits for the fitted mean. */
export function calibrationPlot(locale: 'zh' | 'en') {
  const zh = locale === 'zh';
  const title = zh ? '载荷传感器标定' : 'Load cell calibration';
  const x = [0, 10, 20, 30, 40, 50, 60, 70];
  const y = [0.18, 0.48, 1.21, 1.43, 2.22, 2.54, 3.19, 3.48];
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const meanX = sum(x) / x.length, meanY = sum(y) / y.length;
  const xx = sum(x.map(value => (value - meanX) ** 2));
  const slope = sum(x.map((value, i) => (value - meanX) * (y[i] - meanY))) / xx;
  const fit = (value: number) => meanY + slope * (value - meanX);
  const residual = Math.sqrt(sum(x.map((value, i) => (fit(value) - y[i]) ** 2)) / (x.length - 2));
  // Student t (0.975, 6 df) for these eight observations and two fitted coefficients.
  const margin = (value: number) => 2.446912 * residual * Math.sqrt(1 / x.length + (value - meanX) ** 2 / xx);
  const line = Array.from({ length: 71 }, (_, i) => i);
  const band = {
    type: 'scatter', mode: 'lines', x: line, line: { width: 0 }, hoverinfo: 'skip', legendgroup: 'interval',
  };
  return {
    title,
    data: {
      data: [
        { ...band, y: line.map(value => fit(value) - margin(value)), showlegend: false },
        {
          ...band, y: line.map(value => fit(value) + margin(value)),
          name: zh ? '95% 置信带' : '95% confidence band', fill: 'tonexty', fillcolor: 'rgba(63,129,237,0.22)',
        },
        {
          type: 'scatter', mode: 'lines', x: line, y: line.map(fit),
          name: zh ? '线性拟合' : 'Linear fit', line: { width: 2, color: '#4484e4' },
        },
        {
          type: 'scatter', mode: 'markers', x, y, name: zh ? '测量值' : 'Measurements',
          marker: { size: 8, color: '#df7141' },
          error_y: { type: 'data', array: [0.12, 0.16, 0.14, 0.17, 0.13, 0.16, 0.14, 0.22], color: '#df7141' },
        },
      ],
      layout: {
        title: { text: title },
        xaxis: { title: { text: zh ? '载荷 (N)' : 'Load (N)' }, automargin: true },
        yaxis: { title: { text: zh ? '输出电压 (mV)' : 'Output (mV)' }, automargin: true },
        legend: { orientation: 'h', y: -0.24, yanchor: 'top' },
        margin: { l: 58, t: 58, r: 20, b: 72 },
      },
    },
  };
}
