export const WORKER_STAGE_RECEIPT_VERSION = 'satsuki-worker-stages/1';

const TOLERANCE_MS = 0.5;

/** @typedef {Readonly<{
 * version: typeof WORKER_STAGE_RECEIPT_VERSION,
 * stages: Readonly<{chatTemplateMs: number, backendGenerateMs: number, finalDecodeMs: number}>,
 * workerTotalMs: number, backendFirstTokenMs: number | null,
 * tokens: Readonly<{prompt: number, output: number}>, decoderOverlapMs: number,
 * accountedMs: number, unattributedMs: number
 * }>} WorkerStageReceipt */

function duration(value, name) {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative finite number`);
  return value;
}

function tokenCount(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative safe integer`);
  return value;
}

/**
 * Creates the timing receipt at the worker boundary. Decoder processing runs
 * inside backend generation, so decoderOverlapMs is reported separately and
 * intentionally excluded from accountedMs.
 * @param {{chatTemplateMs: number, backendGenerateMs: number, finalDecodeMs: number,
 * workerTotalMs: number, backendFirstTokenMs?: number | null, promptTokens: number,
 * outputTokens: number, decoderOverlapMs: number}} value
 * @returns {WorkerStageReceipt}
 */
export function createWorkerStageReceipt({ chatTemplateMs, backendGenerateMs, finalDecodeMs,
  workerTotalMs, backendFirstTokenMs = null, promptTokens, outputTokens, decoderOverlapMs }) {
  const stages = Object.freeze({
    chatTemplateMs: duration(chatTemplateMs, 'chatTemplateMs'),
    backendGenerateMs: duration(backendGenerateMs, 'backendGenerateMs'),
    finalDecodeMs: duration(finalDecodeMs, 'finalDecodeMs'),
  });
  const total = duration(workerTotalMs, 'workerTotalMs');
  const overlap = duration(decoderOverlapMs, 'decoderOverlapMs');
  if (overlap > stages.backendGenerateMs + TOLERANCE_MS) throw new Error('decoderOverlapMs exceeds backendGenerateMs');
  if (backendFirstTokenMs != null) {
    duration(backendFirstTokenMs, 'backendFirstTokenMs');
    if (backendFirstTokenMs > stages.backendGenerateMs + TOLERANCE_MS) throw new Error('backendFirstTokenMs exceeds backendGenerateMs');
  }
  const accountedMs = stages.chatTemplateMs + stages.backendGenerateMs + stages.finalDecodeMs;
  if (accountedMs > total + TOLERANCE_MS) throw new Error('worker stage durations exceed workerTotalMs');
  return Object.freeze({
    version: WORKER_STAGE_RECEIPT_VERSION,
    stages,
    workerTotalMs: total,
    backendFirstTokenMs,
    tokens: Object.freeze({ prompt: tokenCount(promptTokens, 'promptTokens'), output: tokenCount(outputTokens, 'outputTokens') }),
    decoderOverlapMs: overlap,
    accountedMs,
    unattributedMs: Math.max(0, total - accountedMs),
  });
}

/** @param {unknown} value @returns {WorkerStageReceipt} */
export function validateWorkerStageReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== WORKER_STAGE_RECEIPT_VERSION) {
    throw new Error('Generation worker stage receipt is missing or incompatible');
  }
  const canonical = createWorkerStageReceipt({
    chatTemplateMs: value.stages?.chatTemplateMs,
    backendGenerateMs: value.stages?.backendGenerateMs,
    finalDecodeMs: value.stages?.finalDecodeMs,
    workerTotalMs: value.workerTotalMs,
    backendFirstTokenMs: value.backendFirstTokenMs,
    promptTokens: value.tokens?.prompt,
    outputTokens: value.tokens?.output,
    decoderOverlapMs: value.decoderOverlapMs,
  });
  for (const field of ['accountedMs', 'unattributedMs']) {
    if (!Number.isFinite(value[field]) || Math.abs(value[field] - canonical[field]) > TOLERANCE_MS) {
      throw new Error(`Generation worker stage receipt ${field} does not reconcile`);
    }
  }
  return canonical;
}
