import { validateOutputProtocol } from './model-identity.js';
import { validateDecoderDiagnostic } from './decoder-diagnostic.js';

export const WORKER_FAILURE_RECEIPT_VERSION = 'satsuki-worker-failure/1';
export const WORKER_ERROR_MESSAGE_VERSION = 'satsuki-worker-error/2';
export const LEGACY_WORKER_ERROR_MESSAGE_VERSION = 'satsuki-worker-error/1';

const STAGES = Object.freeze(['chat-template', 'backend-generate', 'final-decode']);
const TOLERANCE_MS = 0.5;

/** @typedef {'satsuki-response/1' | 'satsuki-model/0'} OutputFormat */
/** @typedef {Readonly<{format: OutputFormat, decoderVersion: string}>} OutputProtocol */
/** @typedef {'chat-template' | 'backend-generate' | 'final-decode'} FailureStage */
/** @typedef {Readonly<{
 * version: typeof WORKER_FAILURE_RECEIPT_VERSION,
 * outcome: 'failed' | 'cancelled', stage: FailureStage, outputProtocol: OutputProtocol,
 * stages: Readonly<{chatTemplateMs: number | null, backendGenerateMs: number | null, finalDecodeMs: number | null}>,
 * completed: Readonly<{chatTemplate: boolean, backendGenerate: boolean, finalDecode: boolean}>,
 * workerTotalMs: number, backendFirstTokenMs: number | null,
 * tokens: Readonly<{prompt: number | null, output: number}>, decoderOverlapMs: number,
 * accountedMs: number, unattributedMs: number
 * }>} WorkerFailureReceipt */

function duration(value, name, nullable = false) {
  if (nullable && value == null) return null;
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative finite number`);
  return value;
}

function tokenCount(value, name, nullable = false) {
  if (nullable && value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative safe integer`);
  return value;
}

function sameProtocol(left, right) {
  return left.format === right.format && left.decoderVersion === right.decoderVersion;
}

/**
 * Builds a data-only receipt for generation work that ended before a normal
 * result. It contains timings and counts only; prompt and generated text are
 * deliberately outside the contract.
 * @param {{outcome: 'failed' | 'cancelled', stage: FailureStage, outputProtocol: OutputProtocol,
 * stages: {chatTemplateMs: number | null, backendGenerateMs: number | null, finalDecodeMs: number | null},
 * completed: {chatTemplate: boolean, backendGenerate: boolean, finalDecode: boolean}, workerTotalMs: number,
 * backendFirstTokenMs?: number | null, promptTokens?: number | null, outputTokens?: number, decoderOverlapMs?: number}} value
 * @returns {WorkerFailureReceipt}
 */
export function createWorkerFailureReceipt({ outcome, stage, outputProtocol, stages,
  completed, workerTotalMs, backendFirstTokenMs = null, promptTokens = null,
  outputTokens = 0, decoderOverlapMs = 0 }) {
  if (!['failed', 'cancelled'].includes(outcome)) throw new Error('Worker failure outcome is invalid');
  if (!STAGES.includes(stage)) throw new Error('Worker failure stage is invalid');
  const protocol = validateOutputProtocol(outputProtocol, 'Worker failure output protocol');
  const normalizedStages = Object.freeze({
    chatTemplateMs: duration(stages?.chatTemplateMs, 'chatTemplateMs', true),
    backendGenerateMs: duration(stages?.backendGenerateMs, 'backendGenerateMs', true),
    finalDecodeMs: duration(stages?.finalDecodeMs, 'finalDecodeMs', true),
  });
  const normalizedCompleted = Object.freeze({
    chatTemplate: completed?.chatTemplate === true,
    backendGenerate: completed?.backendGenerate === true,
    finalDecode: completed?.finalDecode === true,
  });
  const pairs = [
    [normalizedCompleted.chatTemplate, normalizedStages.chatTemplateMs, 'chatTemplate'],
    [normalizedCompleted.backendGenerate, normalizedStages.backendGenerateMs, 'backendGenerate'],
    [normalizedCompleted.finalDecode, normalizedStages.finalDecodeMs, 'finalDecode'],
  ];
  for (const [isCompleted, elapsed, name] of pairs) {
    if (isCompleted && elapsed == null) throw new Error(`Completed worker failure stage ${name} lacks a duration`);
  }
  if (normalizedCompleted.backendGenerate && !normalizedCompleted.chatTemplate) throw new Error('Worker failure stages are out of order');
  if (normalizedCompleted.finalDecode && !normalizedCompleted.backendGenerate) throw new Error('Worker failure stages are out of order');
  const total = duration(workerTotalMs, 'workerTotalMs');
  const accountedMs = Object.values(normalizedStages).reduce((sum, value) => sum + (value ?? 0), 0);
  if (accountedMs > total + TOLERANCE_MS) throw new Error('Worker failure stage durations exceed workerTotalMs');
  const overlap = duration(decoderOverlapMs, 'decoderOverlapMs');
  if (normalizedStages.backendGenerateMs == null && overlap !== 0) throw new Error('decoderOverlapMs requires a backend stage');
  if (normalizedStages.backendGenerateMs != null && overlap > normalizedStages.backendGenerateMs + TOLERANCE_MS) throw new Error('decoderOverlapMs exceeds backendGenerateMs');
  const firstToken = duration(backendFirstTokenMs, 'backendFirstTokenMs', true);
  if (firstToken != null && (normalizedStages.backendGenerateMs == null || firstToken > normalizedStages.backendGenerateMs + TOLERANCE_MS)) {
    throw new Error('backendFirstTokenMs exceeds backendGenerateMs');
  }
  return Object.freeze({
    version: WORKER_FAILURE_RECEIPT_VERSION,
    outcome,
    stage,
    outputProtocol: protocol,
    stages: normalizedStages,
    completed: normalizedCompleted,
    workerTotalMs: total,
    backendFirstTokenMs: firstToken,
    tokens: Object.freeze({
      prompt: tokenCount(promptTokens, 'promptTokens', true),
      output: tokenCount(outputTokens, 'outputTokens'),
    }),
    decoderOverlapMs: overlap,
    accountedMs,
    unattributedMs: Math.max(0, total - accountedMs),
  });
}

/** @param {unknown} value @param {OutputProtocol} expectedProtocol @returns {WorkerFailureReceipt} */
export function validateWorkerFailureReceipt(value, expectedProtocol) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== WORKER_FAILURE_RECEIPT_VERSION) {
    throw new Error('Generation worker failure receipt is missing or incompatible');
  }
  const canonical = createWorkerFailureReceipt({
    outcome: value.outcome, stage: value.stage, outputProtocol: value.outputProtocol,
    stages: value.stages, completed: value.completed, workerTotalMs: value.workerTotalMs,
    backendFirstTokenMs: value.backendFirstTokenMs, promptTokens: value.tokens?.prompt,
    outputTokens: value.tokens?.output, decoderOverlapMs: value.decoderOverlapMs,
  });
  const expected = validateOutputProtocol(expectedProtocol, 'Loaded worker failure output protocol');
  if (!sameProtocol(canonical.outputProtocol, expected)) throw new Error('Generation worker failure receipt protocol does not match the loaded model');
  for (const field of ['accountedMs', 'unattributedMs']) {
    if (!Number.isFinite(value[field]) || Math.abs(value[field] - canonical[field]) > TOLERANCE_MS) {
      throw new Error(`Generation worker failure receipt ${field} does not reconcile`);
    }
  }
  return canonical;
}

/** Creates the bounded public error envelope used by current workers. */
/** @param {{outcome: 'failed' | 'cancelled', failureReceipt: WorkerFailureReceipt}} value */
export function createWorkerErrorMessage({ outcome, failureReceipt, decoderDiagnostic = null, errorCode = null }) {
  const cancelled = outcome === 'cancelled';
  const code = cancelled ? 'GENERATION_CANCELLED' : (errorCode ?? 'GENERATION_FAILED');
  if (!cancelled && !['GENERATION_FAILED', 'SATSUKI_DECODER_DEAD_END', 'SATSUKI_DECODER_INVALID_PREFIX'].includes(code)) {
    throw new Error('Generation worker error code is invalid');
  }
  if (cancelled && decoderDiagnostic != null) throw new Error('Cancelled generation cannot contain a decoder diagnostic');
  return Object.freeze({
    version: WORKER_ERROR_MESSAGE_VERSION,
    name: cancelled ? 'AbortError' : 'Error',
    code,
    message: cancelled ? 'Generation interrupted' : 'Generation failed in inference worker',
    failureReceipt,
    decoderDiagnostic,
  });
}

/** @param {unknown} value @param {OutputProtocol} expectedProtocol */
export function validateWorkerErrorMessage(value, expectedProtocol, expectedDiagnosticMode = 'redacted') {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![WORKER_ERROR_MESSAGE_VERSION, LEGACY_WORKER_ERROR_MESSAGE_VERSION].includes(value.version)) {
    throw new Error('Generation worker error message is incompatible');
  }
  const legacy = value.version === LEGACY_WORKER_ERROR_MESSAGE_VERSION;
  if (!['GENERATION_CANCELLED', 'GENERATION_FAILED', 'SATSUKI_DECODER_DEAD_END', 'SATSUKI_DECODER_INVALID_PREFIX'].includes(value.code)
      || (legacy && !['GENERATION_CANCELLED', 'GENERATION_FAILED'].includes(value.code))) throw new Error('Generation worker error code is invalid');
  const expectedName = value.code === 'GENERATION_CANCELLED' ? 'AbortError' : 'Error';
  const expectedMessage = value.code === 'GENERATION_CANCELLED' ? 'Generation interrupted' : 'Generation failed in inference worker';
  if (value.name !== expectedName || value.message !== expectedMessage) throw new Error('Generation worker error fields are invalid');
  const failureReceipt = validateWorkerFailureReceipt(value.failureReceipt, expectedProtocol);
  if ((value.code === 'GENERATION_CANCELLED') !== (failureReceipt.outcome === 'cancelled')) {
    throw new Error('Generation worker error outcome does not match its receipt');
  }
  let decoderDiagnostic = null;
  if (!legacy) {
    const expectedKeys = ['version', 'name', 'code', 'message', 'failureReceipt', 'decoderDiagnostic'].sort();
    if (Object.keys(value).sort().join('\0') !== expectedKeys.join('\0')) throw new Error('Generation worker error fields are invalid');
    if (value.decoderDiagnostic != null) decoderDiagnostic = validateDecoderDiagnostic(value.decoderDiagnostic, expectedDiagnosticMode);
    const decoderCode = ['SATSUKI_DECODER_DEAD_END', 'SATSUKI_DECODER_INVALID_PREFIX'].includes(value.code);
    if (decoderCode !== (decoderDiagnostic != null)) throw new Error('Generation worker decoder error lacks matching diagnostics');
  }
  return Object.freeze({ version: value.version, name: expectedName, code: value.code, message: expectedMessage, failureReceipt, decoderDiagnostic });
}
