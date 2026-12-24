# Sculta history preview worker

The browser history worker and its build script are distributed under GPL-3.0-or-later. The `LICENSE` in this directory contains the license text. The separate Sculta `sculta-0.4.7.tar.gz` source archive in the parent `sources/` directory contains the engine and its upstream WebAssembly and JavaScript build sources. The packaged dependency is `sculta-3d@0.4.7`, corresponding to upstream commit `72f85d57e766fcaab7cf7d23e638c77cd653566a`.

To reproduce the standalone worker used by the App, prepare a local Node 24 project with `esbuild@0.28.1` and `sculta-3d@0.4.7`. Place `history-worker.mjs` and `history-worker-build.mjs` in that project. Run `node history-worker-build.mjs history-preview.js`. The build script verifies the upstream WebAssembly checksum and checks that the module requires no imports. The generated classic script embeds the upstream WebAssembly module and runs in a dedicated Worker. The installed CLI uses the same upstream binary.
