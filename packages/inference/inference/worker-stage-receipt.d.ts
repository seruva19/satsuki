/**
 * Creates the timing receipt at the worker boundary. Decoder processing runs
 * inside backend generation, so decoderOverlapMs is reported separately and
 * intentionally excluded from accountedMs.
 * @param {{chatTemplateMs: number, backendGenerateMs: number, finalDecodeMs: number,
 * workerTotalMs: number, backendFirstTokenMs?: number | null, promptTokens: number,
 * outputTokens: number, decoderOverlapMs: number}} value
 * @returns {WorkerStageReceipt}
 */
export function createWorkerStageReceipt({ chatTemplateMs, backendGenerateMs, finalDecodeMs, workerTotalMs, backendFirstTokenMs, promptTokens, outputTokens, decoderOverlapMs }: {
    chatTemplateMs: number;
    backendGenerateMs: number;
    finalDecodeMs: number;
    workerTotalMs: number;
    backendFirstTokenMs?: number | null;
    promptTokens: number;
    outputTokens: number;
    decoderOverlapMs: number;
}): WorkerStageReceipt;
/** @param {unknown} value @returns {WorkerStageReceipt} */
export function validateWorkerStageReceipt(value: unknown): WorkerStageReceipt;
export const WORKER_STAGE_RECEIPT_VERSION: "satsuki-worker-stages/1";
export type WorkerStageReceipt = Readonly<{
    version: typeof WORKER_STAGE_RECEIPT_VERSION;
    stages: Readonly<{
        chatTemplateMs: number;
        backendGenerateMs: number;
        finalDecodeMs: number;
    }>;
    workerTotalMs: number;
    backendFirstTokenMs: number | null;
    tokens: Readonly<{
        prompt: number;
        output: number;
    }>;
    decoderOverlapMs: number;
    accountedMs: number;
    unattributedMs: number;
}>;
