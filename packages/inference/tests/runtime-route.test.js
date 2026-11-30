import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelResolver, resolveLocalRuntimeUrls } from '../inference/model-request.js';

const manifest = Object.freeze({ version: 'fixture' });
const sha = 'a'.repeat(64);
const base = {
  key: 'local', repo: 'fixture/model', local: true, localBaseUrl: '/models/',
  runtimeBaseUrl: '/runtime/onnxruntime-web/pinned/', dtype: 'q4f16', device: 'webgpu',
  releaseAssetManifest: manifest, releaseAssetManifestSha256: sha,
};

test('verified local models require an explicit same-origin ONNX runtime route', () => {
  assert.throws(() => createModelResolver([{ ...base, runtimeBaseUrl: undefined }], 'local')(), /runtimeBaseUrl/);
  assert.throws(() => resolveLocalRuntimeUrls({ ...base, runtimeBaseUrl: 'https://cdn.example/ort/' }, 'https://app.test/workers/inference.js'), /worker origin/);
  assert.throws(() => resolveLocalRuntimeUrls({ ...base, runtimeBaseUrl: '/runtime/%2e%2e/' }, 'https://app.test/workers/inference.js'), /parent segments/);
  assert.deepEqual(resolveLocalRuntimeUrls(base, 'https://app.test/workers/inference.js'), {
    mjs: 'https://app.test/runtime/onnxruntime-web/pinned/ort-wasm-simd-threaded.asyncify.mjs',
    wasm: 'https://app.test/runtime/onnxruntime-web/pinned/ort-wasm-simd-threaded.asyncify.wasm',
  });
});

