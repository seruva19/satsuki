import test from 'node:test';
import assert from 'node:assert/strict';
import { auditPackedFiles, assertPackPolicy, measurePackedFiles } from '../scripts/pack-consumer.mjs';

test('tarball policy rejects private, training, demo and concrete model artifacts', () => {
  const paths = ['training/train.jsonl', 'examples/demo.js', 'config/models.js', '.env.local', 'weights/model.safetensors', 'public/model.onnx'];
  const violations = auditPackedFiles(paths.map((path) => ({ path, size: 1 })));
  assert.deepEqual(violations.map(({ path }) => path), paths);
});

test('tarball policy separates runtime and inference bytes and enforces each budget', () => {
  const files = [
    { path: 'index.js', size: 100 },
    { path: 'browser/assets/worker-abc.js', size: 200 },
    { path: 'browser/assets/runtime.wasm', size: 300 },
    { path: 'node_modules/@satsuki/inference/inference/client.js', size: 400 },
  ];
  assert.deepEqual(measurePackedFiles(files), { runtimeBytes: 100, inferenceBytes: 900, totalBytes: 1000 });
  assert.deepEqual(assertPackPolicy({ files }, { runtimeBytes: 100, inferenceBytes: 900, totalBytes: 1000 }), { runtimeBytes: 100, inferenceBytes: 900, totalBytes: 1000 });
  assert.throws(() => assertPackPolicy({ files }, { runtimeBytes: 99, inferenceBytes: 900, totalBytes: 1000 }), /runtimeBytes/);
  assert.throws(() => assertPackPolicy({ files }, { runtimeBytes: 100, inferenceBytes: 899, totalBytes: 1000 }), /inferenceBytes/);
  assert.throws(() => assertPackPolicy({ files }, { runtimeBytes: 100, inferenceBytes: 900, totalBytes: 999 }), /totalBytes/);
});
