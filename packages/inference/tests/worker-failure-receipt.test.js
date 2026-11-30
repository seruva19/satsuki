import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWorkerErrorMessage,
  createWorkerFailureReceipt,
  validateWorkerErrorMessage,
  validateWorkerFailureReceipt,
} from '../inference/worker-failure-receipt.js';
import { createDecoderDeadEndDiagnostic } from '../inference/decoder-diagnostic.js';

const protocol = Object.freeze({ format: 'satsuki-response/1', decoderVersion: 'satsuki-json-prefix-v1' });
const sample = (overrides = {}) => ({
  outcome: 'failed', stage: 'backend-generate', outputProtocol: protocol,
  stages: { chatTemplateMs: 2, backendGenerateMs: 8, finalDecodeMs: null },
  completed: { chatTemplate: true, backendGenerate: false, finalDecode: false },
  workerTotalMs: 12, backendFirstTokenMs: 3, promptTokens: 40, outputTokens: 4, decoderOverlapMs: 1,
  ...overrides,
});

test('partial failure receipts reconcile completed and in-progress work without text fields', () => {
  const receipt = createWorkerFailureReceipt(sample());
  assert.equal(receipt.accountedMs, 10);
  assert.equal(receipt.unattributedMs, 2);
  assert.deepEqual(receipt.tokens, { prompt: 40, output: 4 });
  assert.equal(JSON.stringify(receipt).includes('promptText'), false);
  assert.equal(validateWorkerFailureReceipt(receipt, protocol).stage, 'backend-generate');
  const message = createWorkerErrorMessage({ outcome: 'failed', failureReceipt: receipt });
  assert.deepEqual(Object.keys(message).sort(), ['code', 'decoderDiagnostic', 'failureReceipt', 'message', 'name', 'version']);
  assert.equal(validateWorkerErrorMessage(message, protocol).failureReceipt.accountedMs, 10);
});

test('worker error envelope binds redacted diagnostics to decoder-specific codes', () => {
  const failureReceipt = createWorkerFailureReceipt(sample());
  const diagnostic = createDecoderDeadEndDiagnostic({
    terminal: 'finite_candidates_exhausted', phase: 'model_candidates', text: 'private', generatedTokens: 1,
  });
  const message = createWorkerErrorMessage({ outcome: 'failed', failureReceipt, decoderDiagnostic: diagnostic, errorCode: 'SATSUKI_DECODER_DEAD_END' });
  const checked = validateWorkerErrorMessage(message, protocol, 'redacted');
  assert.equal(checked.decoderDiagnostic, diagnostic);
  assert.equal(JSON.stringify(checked).includes('private'), false);
  assert.throws(() => validateWorkerErrorMessage({ ...message, decoderDiagnostic: null }, protocol, 'redacted'), /lacks matching diagnostics/);
  assert.throws(() => validateWorkerErrorMessage({ ...message, decoderDiagnostic: { ...diagnostic, leak: 'private' } }, protocol, 'redacted'), /envelope is invalid/);
});

test('failure receipt validation rejects incompatible, impossible, tampered, and protocol-drifted data', () => {
  const receipt = createWorkerFailureReceipt(sample());
  assert.throws(() => validateWorkerFailureReceipt({ ...receipt, version: 'future/1' }, protocol), /incompatible/);
  assert.throws(() => validateWorkerFailureReceipt({ ...receipt, unattributedMs: 99 }, protocol), /does not reconcile/);
  assert.throws(() => createWorkerFailureReceipt(sample({ completed: { chatTemplate: false, backendGenerate: true, finalDecode: false } })), /out of order/);
  assert.throws(() => validateWorkerFailureReceipt(receipt, { format: 'satsuki-model/0', decoderVersion: 'satsuki-model-prefix-v1' }), /does not match/);
  const message = createWorkerErrorMessage({ outcome: 'failed', failureReceipt: receipt });
  assert.throws(() => validateWorkerErrorMessage({ ...message, message: 'backend said secret output' }, protocol), /fields are invalid/);
});
