import { build } from 'vite';
import { resolve } from 'node:path';
await build({
 configFile: false,
 base: './',
 worker: { format: 'es' },
 build: {
  target: 'esnext', outDir: 'dist/sdk', emptyOutDir: true,
  rolldownOptions: {
   input: { satsuki: resolve('packages/facade/index.js'), library: resolve('packages/facade/library/index.js'), renderer: resolve('packages/renderer/core/index.js'), compiler: resolve('packages/compiler/compiler/index.js'), inference: resolve('packages/inference/inference/client.js'), ir: resolve('packages/ir/contracts/schema.js') },
   preserveEntrySignatures: 'strict', output: { format:'es', entryFileNames:'[name].js', chunkFileNames:'chunks/[name]-[hash].js' },
  },
 },
});
