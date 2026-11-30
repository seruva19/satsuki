export type DecoderDiagnosticMode = 'redacted' | 'local-full';
export type DecoderTerminal = 'candidate_budget_exhausted' | 'finite_candidates_exhausted' | 'fallback_exhausted';
export type DecoderPhase = 'prefix_validation' | 'model_candidates' | 'fallback_candidates';
export type DecoderCandidateRejection = 'eos_before_complete' | 'special_token' | 'no_text_progress' | 'whitespace_only_progress' | 'prefix_rejected';
export interface DecoderDiagnosticOptions { mode?: DecoderDiagnosticMode; maxTailBytes?: number; maxCandidateRecords?: number; maxCandidateDeltaBytes?: number; }
export interface DecoderCandidateRecord { source: 'model' | 'fallback'; rank: number; tokenId: number; score?: number; rejection: DecoderCandidateRejection; delta?: string; }
export interface DecoderDiagnosticBase { readonly version: 'satsuki-decoder-diagnostic/1'; readonly phase: DecoderPhase; readonly counts: Readonly<{ generatedTokens: number; utf8Bytes: number; codePoints: number; modelChecks: number; modelRejections: number; fallbackChecks: number; fallbackRejections: number; totalChecks: number; totalRejections: number; }>; readonly state: Readonly<{ complete: boolean; insideString: boolean; fallbackConfigured: boolean; }>; }
export type DecoderOutcome = Readonly<{ terminal: DecoderTerminal }> | Readonly<{ fault: 'current_prefix_invalid' }>;
export type RedactedDecoderDiagnostic = DecoderDiagnosticBase & DecoderOutcome & Readonly<{ mode: 'redacted' }>;
export type LocalFullDecoderDiagnostic = DecoderDiagnosticBase & DecoderOutcome & Readonly<{ mode: 'local-full'; local: Readonly<{ finalized: boolean; sha256: string | null; tail: string; candidates: readonly Readonly<DecoderCandidateRecord>[]; }> }>;
export type DecoderDiagnostic = RedactedDecoderDiagnostic | LocalFullDecoderDiagnostic;
export declare const DECODER_DEAD_END_CODE: 'SATSUKI_DECODER_DEAD_END';
export declare const DECODER_INVALID_PREFIX_CODE: 'SATSUKI_DECODER_INVALID_PREFIX';
export declare const DECODER_DIAGNOSTIC_VERSION: 'satsuki-decoder-diagnostic/1';
export declare function normalizeDecoderDiagnosticOptions(options?: DecoderDiagnosticOptions): Readonly<Required<DecoderDiagnosticOptions>>;
export declare function validateRedactedDecoderDiagnostic(value: unknown): RedactedDecoderDiagnostic;
export declare function validateDecoderDiagnostic(value: unknown, expectedMode?: DecoderDiagnosticMode): DecoderDiagnostic;
export declare function createDecoderDeadEndDiagnostic(input: { options?: DecoderDiagnosticOptions; terminal: DecoderTerminal; phase: DecoderPhase; text?: string; generatedTokens?: number; complete?: boolean; insideString?: boolean; fallbackConfigured?: boolean; modelChecks?: number; modelRejections?: number; fallbackChecks?: number; fallbackRejections?: number; candidateRecords?: readonly DecoderCandidateRecord[]; }): DecoderDiagnostic;
export declare function createDecoderInvalidPrefixDiagnostic(input: { options?: DecoderDiagnosticOptions; phase: 'prefix_validation'; text?: string; generatedTokens?: number; complete?: boolean; insideString?: boolean; fallbackConfigured?: boolean; }): DecoderDiagnostic;
export declare function finalizeDecoderDiagnostic(diagnostic: DecoderDiagnostic): Promise<DecoderDiagnostic>;
export declare class DecoderDeadEndError extends Error { readonly code: typeof DECODER_DEAD_END_CODE; readonly diagnostic: DecoderDiagnostic; constructor(message: string, diagnostic: DecoderDiagnostic, options?: ErrorOptions); }
export declare class DecoderInvalidPrefixError extends Error { readonly code: typeof DECODER_INVALID_PREFIX_CODE; readonly diagnostic: DecoderDiagnostic; constructor(message: string, diagnostic: DecoderDiagnostic, options?: ErrorOptions); }
