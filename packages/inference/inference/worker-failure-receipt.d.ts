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
export function createWorkerFailureReceipt({ outcome, stage, outputProtocol, stages, completed, workerTotalMs, backendFirstTokenMs, promptTokens, outputTokens, decoderOverlapMs }: {
    outcome: "failed" | "cancelled";
    stage: FailureStage;
    outputProtocol: OutputProtocol;
    stages: {
        chatTemplateMs: number | null;
        backendGenerateMs: number | null;
        finalDecodeMs: number | null;
    };
    completed: {
        chatTemplate: boolean;
        backendGenerate: boolean;
        finalDecode: boolean;
    };
    workerTotalMs: number;
    backendFirstTokenMs?: number | null;
    promptTokens?: number | null;
    outputTokens?: number;
    decoderOverlapMs?: number;
}): WorkerFailureReceipt;
/** @param {unknown} value @param {OutputProtocol} expectedProtocol @returns {WorkerFailureReceipt} */
export function validateWorkerFailureReceipt(value: unknown, expectedProtocol: OutputProtocol): WorkerFailureReceipt;
/** Creates the bounded public error envelope used by current workers. */
/** @param {{outcome: 'failed' | 'cancelled', failureReceipt: WorkerFailureReceipt}} value */
export function createWorkerErrorMessage({ outcome, failureReceipt, decoderDiagnostic, errorCode }: {
    outcome: "failed" | "cancelled";
    failureReceipt: WorkerFailureReceipt;
}): Readonly<{
    version: "satsuki-worker-error/2";
    name: "AbortError" | "Error";
    code: any;
    message: "Generation interrupted" | "Generation failed in inference worker";
    failureReceipt: Readonly<{
        version: typeof WORKER_FAILURE_RECEIPT_VERSION;
        outcome: "failed" | "cancelled";
        stage: FailureStage;
        outputProtocol: OutputProtocol;
        stages: Readonly<{
            chatTemplateMs: number | null;
            backendGenerateMs: number | null;
            finalDecodeMs: number | null;
        }>;
        completed: Readonly<{
            chatTemplate: boolean;
            backendGenerate: boolean;
            finalDecode: boolean;
        }>;
        workerTotalMs: number;
        backendFirstTokenMs: number | null;
        tokens: Readonly<{
            prompt: number | null;
            output: number;
        }>;
        decoderOverlapMs: number;
        accountedMs: number;
        unattributedMs: number;
    }>;
    decoderDiagnostic: any;
}>;
/** @param {unknown} value @param {OutputProtocol} expectedProtocol */
export function validateWorkerErrorMessage(value: unknown, expectedProtocol: OutputProtocol, expectedDiagnosticMode?: string): Readonly<{
    version: any;
    name: "AbortError" | "Error";
    code: any;
    message: "Generation interrupted" | "Generation failed in inference worker";
    failureReceipt: Readonly<{
        version: typeof WORKER_FAILURE_RECEIPT_VERSION;
        outcome: "failed" | "cancelled";
        stage: FailureStage;
        outputProtocol: OutputProtocol;
        stages: Readonly<{
            chatTemplateMs: number | null;
            backendGenerateMs: number | null;
            finalDecodeMs: number | null;
        }>;
        completed: Readonly<{
            chatTemplate: boolean;
            backendGenerate: boolean;
            finalDecode: boolean;
        }>;
        workerTotalMs: number;
        backendFirstTokenMs: number | null;
        tokens: Readonly<{
            prompt: number | null;
            output: number;
        }>;
        decoderOverlapMs: number;
        accountedMs: number;
        unattributedMs: number;
    }>;
    decoderDiagnostic: import("./decoder-diagnostic.js").DecoderDiagnostic;
}>;
export const WORKER_FAILURE_RECEIPT_VERSION: "satsuki-worker-failure/1";
export const WORKER_ERROR_MESSAGE_VERSION: "satsuki-worker-error/2";
export const LEGACY_WORKER_ERROR_MESSAGE_VERSION: "satsuki-worker-error/1";
export type OutputFormat = "satsuki-response/1" | "satsuki-model/0";
export type OutputProtocol = Readonly<{
    format: OutputFormat;
    decoderVersion: string;
}>;
export type FailureStage = "chat-template" | "backend-generate" | "final-decode";
export type WorkerFailureReceipt = Readonly<{
    version: typeof WORKER_FAILURE_RECEIPT_VERSION;
    outcome: "failed" | "cancelled";
    stage: FailureStage;
    outputProtocol: OutputProtocol;
    stages: Readonly<{
        chatTemplateMs: number | null;
        backendGenerateMs: number | null;
        finalDecodeMs: number | null;
    }>;
    completed: Readonly<{
        chatTemplate: boolean;
        backendGenerate: boolean;
        finalDecode: boolean;
    }>;
    workerTotalMs: number;
    backendFirstTokenMs: number | null;
    tokens: Readonly<{
        prompt: number | null;
        output: number;
    }>;
    decoderOverlapMs: number;
    accountedMs: number;
    unattributedMs: number;
}>;
