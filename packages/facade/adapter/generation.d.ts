export interface RetryDiagnostic { attempt: number; errors: string[]; messages?: unknown[] }
export type RequestPolicy = (request: string, context: Record<string, unknown>) => {
    allowed: boolean;
    reason?: string;
    refusalMessage?: string;
};
export function generateValidated(client: any, messages: unknown[], options?: {
    maxNewTokens?: number;
    context?: Record<string, unknown>;
    maxRetries?: number;
    onRetry?: (details: RetryDiagnostic) => void;
    requestPolicy?: RequestPolicy;
    diagnostics?: 'redacted' | 'local-full';
}): Promise<any>;
