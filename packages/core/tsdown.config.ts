import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts', 'src/node.ts', 'src/node-worker.ts', 'src/web-worker.ts'],
  platform: 'neutral',
  external: [/^node:/],
  outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
  dts: true,
});
