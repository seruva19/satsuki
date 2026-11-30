import { defineConfig } from 'vite';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const showcaseDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(showcaseDir, '..');
const modelDir = resolve(repoRoot, 'artifacts/satsuki-qwen3-0.6b-webgpu');

const MIME = {
  '.json': 'application/json',
  '.onnx': 'application/octet-stream',
  '.onnx_data': 'application/octet-stream',
  '.txt': 'text/plain',
  '.jinja': 'text/plain',
  '.wasm': 'application/wasm',
};

function serveShowcaseModel() {
  return {
    name: 'serve-showcase-model',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        const url = new URL(req.url, 'http://localhost');
        if (!url.pathname.startsWith('/models/satsuki-qwen3-0.6b-webgpu/')) return next();
        const rel = decodeURIComponent(url.pathname.slice('/models/satsuki-qwen3-0.6b-webgpu/'.length));
        const filePath = resolve(modelDir, rel);
        if (!filePath.startsWith(modelDir)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        try {
          const info = await stat(filePath);
          if (!info.isFile()) return next();
          const ext = extname(filePath);
          res.statusCode = 200;
          res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
          res.setHeader('Content-Length', info.size);
          res.setHeader('Cache-Control', 'no-store');
          if (req.method === 'HEAD') {
            res.end();
          } else {
            createReadStream(filePath).pipe(res);
          }
        } catch {
          res.statusCode = 404;
          res.end('Model file not found');
        }
      });
    },
  };
}

export default defineConfig({
  root: showcaseDir,
  server: {
    host: '127.0.0.1',
    port: 4179,
    allowedHosts: ['.colab.dev', '.colab.googleusercontent.com', 'localhost', '127.0.0.1'],
    fs: { allow: [repoRoot] },
  },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
  plugins: [serveShowcaseModel()],
});
