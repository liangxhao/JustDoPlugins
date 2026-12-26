declare module 'plotly.js-strict-dist-min' {
  type Options = Record<string, unknown>;
  export interface Plot extends HTMLDivElement {
    data: Options[];
    layout: Options;
    on(event: 'plotly_relayout', handler: (changes: Options) => void): void;
    on(event: 'plotly_restyle', handler: (changes: [Options, number[]]) => void): void;
    on(event: 'plotly_update', handler: (changes: { data?: [Options, number[]]; layout?: Options }) => void): void;
  }
  const engine: {
    register(locale: unknown): void;
    react(plot: Plot, figure: Options): Promise<Plot>;
    relayout(plot: Plot, layout: Options): Promise<Plot>;
    animate(plot: Plot, frames: string[] | null, options: Options): Promise<void>;
    newPlot(plot: Plot, figure: Options): Promise<Plot>;
    purge(plot: Plot): void;
    toImage(plot: Plot | Options, options: Options): Promise<string>;
    Plots: { resize(plot: Plot): Promise<void> };
  };
  export default engine;
}
declare module 'plotly.js-locales/zh-cn.js' {
  const locale: unknown;
  export default locale;
}
