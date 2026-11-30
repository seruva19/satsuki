import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerStageReceipt, validateWorkerStageReceipt } from '../inference/worker-stage-receipt.js';

const sample = (overrides = {}) => ({
  chatTemplateMs: 2,
  backendGenerateMs: 80,
  finalDecodeMs: 3,
  workerTotalMs: 90,
  backendFirstTokenMs: 12,
  promptTokens: 40,
  outputTokens: 20,
  decoderOverlapMs: 7,
  ...overrides,
});

test('receipt reconciles serial stages and keeps decoder work as backend overlap', () => {
  const receipt = createWorkerStageReceipt(sample());
  assert.equal(receipt.accountedMs, 85);
  assert.equal(receipt.unattributedMs, 5);
  assert.equal(receipt.decoderOverlapMs, 7);
  assert.equal(receipt.backendFirstTokenMs, 12);
  assert.deepEqual(receipt.tokens, { prompt: 40, output: 20 });
  assert.equal(Object.isFrozen(receipt), true);
  assert.equal(validateWorkerStageReceipt(receipt).accountedMs, 85);
});

test('receipt rejects impossible timings, token counts, and reconciliation tampering', () => {
  assert.throws(() => createWorkerStageReceipt(sample({ backendFirstTokenMs: 81 })), /FirstToken/);
  assert.throws(() => createWorkerStageReceipt(sample({ decoderOverlapMs: 81 })), /decoderOverlap/);
  assert.throws(() => createWorkerStageReceipt(sample({ workerTotalMs: 84 })), /exceed/);
  assert.throws(() => createWorkerStageReceipt(sample({ outputTokens: 1.5 })), /safe integer/);
  const receipt = createWorkerStageReceipt(sample());
  assert.throws(() => validateWorkerStageReceipt({ ...receipt, unattributedMs: 6 }), /does not reconcile/);
  assert.throws(() => validateWorkerStageReceipt({ ...receipt, version: 'future/1' }), /incompatible/);
});
