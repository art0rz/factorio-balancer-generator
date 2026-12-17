import { defineConfig } from 'vite';

export default defineConfig({
  // Relative links, so the built page works from any folder of any site.
  base: './',
  worker: { format: 'es' },
  // Pre-bundling would separate the solver from its .wasm file.
  optimizeDeps: { exclude: ['cadical-wasm'] },
});
