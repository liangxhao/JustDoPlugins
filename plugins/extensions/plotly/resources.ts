import hashes from './topology.json';

export const mapNames = Object.keys(hashes);
export const browserScripts = ['plotly.js', 'mathjax.js', 'script-worker.js', ...mapNames.map(name => name + '.js')];
