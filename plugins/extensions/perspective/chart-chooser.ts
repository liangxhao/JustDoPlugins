import { analysisPlugins, type AnalysisTypes } from '../../../shared/analysis';

type Localize = (zh: string, en: string) => string;
type Plugin = (typeof analysisPlugins)[number];

export const chartLabels = {
  Datagrid: ['数据表', 'Table'],
  'X Bar': ['条形图', 'Bar chart'],
  'Y Bar': ['柱状图', 'Column chart'],
  'Y Line': ['折线图', 'Line chart'],
  'Y Scatter': ['分类散点图', 'Category scatter plot'],
  'Y Area': ['面积图', 'Area chart'],
  'X/Y Scatter': ['数值散点图', 'Scatter plot'],
  'X/Y Line': ['数值折线图', 'XY line chart'],
  Density: ['密度图', 'Density plot'],
  Treemap: ['矩形树图', 'Treemap'],
  Sunburst: ['旭日图', 'Sunburst'],
  Heatmap: ['热力图', 'Heatmap'],
  Box: ['箱线图', 'Box plot'],
  Candlestick: ['蜡烛图', 'Candlestick'],
  OHLC: ['开高低收图', 'OHLC chart'],
} as const satisfies Record<Plugin, readonly [string, string]>;

function field(label: string, select: HTMLSelectElement) {
  const element = document.createElement('label');
  element.className = 'analysis-field';
  element.append(label, select);
  return element;
}

export function createChartChooser(text: Localize, source: () => AnalysisTypes, signal: AbortSignal) {
  const popover = document.createElement('section');
  popover.className = 'analysis-popover analysis-chooser';
  popover.popover = 'auto';
  const title = document.createElement('h2');
  title.textContent = text('新增图表', 'Add a chart');
  popover.setAttribute('aria-label', title.textContent);
  const type = document.createElement('select');
  type.dataset.analysisChart = '';
  popover.addEventListener('toggle', () => {
    if (popover.matches(':popover-open')) type.focus({ preventScroll: true });
  }, { signal });
  const common = new Set<Plugin>(['Y Bar', 'Y Line', 'X Bar', 'Y Area', 'X/Y Scatter', 'Datagrid']);
  for (const [label, plugins] of [
    [text('常用视图', 'Common views'), [...common]],
    [text('更多图表', 'More charts'), analysisPlugins.filter(plugin => !common.has(plugin))],
  ] as const) {
    const group = document.createElement('optgroup');
    group.label = label;
    group.append(...plugins.map(plugin => {
      const [cn, en] = chartLabels[plugin];
      return new Option(text(cn, en), plugin);
    }));
    type.append(group);
  }
  const hint = document.createElement('p');
  hint.className = 'analysis-chooser-hint';
  const metric = document.createElement('select');
  metric.dataset.analysisMetric = '';
  const group = document.createElement('select');
  group.dataset.analysisGroup = '';
  const aggregate = document.createElement('select');
  aggregate.dataset.analysisAggregate = '';
  aggregate.append(new Option(text('求和', 'Sum'), 'sum'), new Option(text('平均值', 'Average'), 'avg'), new Option(text('计数', 'Count'), 'count'));
  const fields = document.createElement('div');
  fields.className = 'analysis-chooser-fields';
  const aggregateField = field(text('汇总方式', 'Summarize by'), aggregate);
  fields.append(field(text('数值字段', 'Measure'), metric), field(text('分组字段', 'Group by'), group), aggregateField);
  const footer = document.createElement('div');
  footer.className = 'analysis-chooser-footer';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = text('取消', 'Cancel');
  cancel.addEventListener('click', () => popover.hidePopover(), { signal });
  const submit = document.createElement('button');
  submit.type = 'button';
  submit.className = 'analysis-primary';
  submit.dataset.analysisAction = 'add';
  submit.textContent = text('创建视图', 'Create view');
  footer.append(cancel, submit);
  popover.append(title, field(text('图表类型', 'Chart type'), type), hint, fields, footer);

  function update() {
    const guided = ['X Bar', 'Y Bar', 'Y Line', 'Y Area'].includes(type.value);
    fields.hidden = !guided || !metric.value;
    aggregateField.hidden = !group.value;
    hint.textContent = guided && !metric.value
      ? text('没有数值列，将使用图表的默认字段。', 'This chart will use its default fields because there are no numeric columns.')
      : guided ? text('选择要比较的数值和分组。', 'Choose the measure and groups you want to compare.')
      : type.value === 'Datagrid' ? text('并排查看源数据中的所有列。', 'See all columns from the source data.')
      : text('创建后，可在分析设置中调整字段。', 'Adjust the fields in Analysis settings after creating the view.');
  }
  type.addEventListener('change', update, { signal });
  group.addEventListener('change', update, { signal });

  let ready = false;
  popover.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open' || ready) return;
    const entries = Object.entries(source());
    metric.replaceChildren(...entries.filter(([, kind]) => ['float', 'integer'].includes(kind)).map(([name]) => new Option(name, name)));
    group.replaceChildren(new Option(text('不分组', 'No grouping'), ''), ...entries.map(([name]) => new Option(name, name)));
    group.value = entries.find(([, kind]) => ['string', 'date', 'datetime', 'boolean'].includes(kind))?.[0] ?? '';
    type.value = metric.options.length ? 'Y Bar' : 'Datagrid';
    ready = true;
    update();
  }, { signal });

  return {
    popover,
    submit,
    value() {
      const plugin = type.value as Plugin;
      return { plugin, metric: fields.hidden ? '' : metric.value, group: group.value, aggregate: aggregate.value };
    },
  };
}
