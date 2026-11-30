import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectWebGPU } from '../src/inference/gpu.js';

test('GPU preflight distinguishes API, adapter, feature, and device failures before download', async () => {
  await assert.rejects(inspectWebGPU(null), /WebGPU is unavailable/);
  await assert.rejects(inspectWebGPU({ requestAdapter: async () => null }), /no GPU adapter/);
  await assert.rejects(inspectWebGPU({ requestAdapter: async () => ({ features: new Set() }) }, { requiredFeatures: ['shader-f16'] }), /shader-f16/);
  await assert.rejects(inspectWebGPU({ requestAdapter: async () => ({ features: new Set(['shader-f16']), requestDevice: async () => { throw new Error('driver failure'); } }) }, { requiredFeatures: ['shader-f16'] }), /device initialization failed: driver failure/);
});

test('GPU preflight records adapter information and releases its temporary device', async () => {
  let destroyed = false;
  const gpu = { requestAdapter: async () => ({
    info: { vendor: 'test', architecture: 'test-arch', device: 'test-device', description: 'Test GPU' },
    features: new Set(['shader-f16']),
    requestDevice: async ({ requiredFeatures }) => {
      assert.deepEqual(requiredFeatures, ['shader-f16']);
      return { destroy() { destroyed = true; } };
    },
  }) };
  const info = await inspectWebGPU(gpu, { requiredFeatures: ['shader-f16'] });
  assert.equal(info.vendor, 'test');
  assert.equal(info.shaderF16, true);
  assert.equal(destroyed, true);
});

test('GPU preflight requests only host-supplied features', async () => {
  const requested = [];
  const gpu = { requestAdapter: async () => ({
    features: new Set(['shader-f16']),
    requestDevice: async ({ requiredFeatures }) => {
      requested.push(requiredFeatures);
      return { destroy() {} };
    },
  }) };
  const info = await inspectWebGPU(gpu);
  assert.deepEqual(requested, [[]]);
  assert.equal(info.shaderF16, true);
});
