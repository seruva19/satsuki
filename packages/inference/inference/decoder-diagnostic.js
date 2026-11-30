export const DECODER_DEAD_END_CODE = 'SATSUKI_DECODER_DEAD_END';
export const DECODER_INVALID_PREFIX_CODE = 'SATSUKI_DECODER_INVALID_PREFIX';
export const DECODER_DIAGNOSTIC_VERSION = 'satsuki-decoder-diagnostic/1';

const MODES = new Set(['redacted', 'local-full']);
const TERMINALS = new Set(['candidate_budget_exhausted', 'finite_candidates_exhausted', 'fallback_exhausted']);
const PHASES = new Set(['prefix_validation', 'model_candidates', 'fallback_candidates']);
const REJECTIONS = new Set(['eos_before_complete', 'special_token', 'no_text_progress', 'whitespace_only_progress', 'prefix_rejected']);
const snapshots = new WeakMap();
const encoder = new TextEncoder();
const SHA256 = /^sha256:[0-9a-f]{64}$/;

function boundedInteger(value, fallback, maximum) { return Number.isInteger(value) && value >= 0 ? Math.min(value, maximum) : fallback; }
function freezeDiagnostic(value) {
  for (const child of Object.values(value)) if (child && typeof child === 'object' && !Object.isFrozen(child)) freezeDiagnostic(child);
  return Object.freeze(value);
}
function utf8Prefix(text, maxBytes) {
  let result = ''; let used = 0;
  for (const point of text) { const bytes = encoder.encode(point).byteLength; if (used + bytes > maxBytes) break; result += point; used += bytes; }
  return result;
}
function utf8Tail(text, maxBytes) {
  const points = Array.from(text); let result = ''; let used = 0;
  for (let index = points.length - 1; index >= 0; index -= 1) { const bytes = encoder.encode(points[index]).byteLength; if (used + bytes > maxBytes) break; result = points[index] + result; used += bytes; }
  return result;
}
function hex(bytes) { return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join(''); }

export function normalizeDecoderDiagnosticOptions({ mode = 'redacted', maxTailBytes = 160, maxCandidateRecords = 16, maxCandidateDeltaBytes = 64 } = {}) {
  if (!MODES.has(mode)) throw new TypeError('Decoder diagnostic mode must be redacted or local-full');
  return Object.freeze({ mode, maxTailBytes: boundedInteger(maxTailBytes, 160, 1024), maxCandidateRecords: boundedInteger(maxCandidateRecords, 16, 64), maxCandidateDeltaBytes: boundedInteger(maxCandidateDeltaBytes, 64, 64) });
}

function validateCounts(counts) {
  const names = ['generatedTokens', 'utf8Bytes', 'codePoints', 'modelChecks', 'modelRejections', 'fallbackChecks', 'fallbackRejections', 'totalChecks', 'totalRejections'];
  if (!counts || Object.keys(counts).length !== names.length || !names.every((name) => Number.isInteger(counts[name]) && counts[name] >= 0)) throw new TypeError('Decoder diagnostic counts are invalid');
  if (counts.totalChecks !== counts.modelChecks + counts.fallbackChecks || counts.totalRejections !== counts.modelRejections + counts.fallbackRejections || counts.totalRejections > counts.totalChecks) throw new TypeError('Decoder diagnostic counts do not reconcile');
}

export function validateRedactedDecoderDiagnostic(value) {
  const outcome = TERMINALS.has(value?.terminal) && value?.fault == null
    ? 'terminal' : value?.fault === 'current_prefix_invalid' && value?.terminal == null ? 'fault' : null;
  const keys = ['version', 'mode', outcome, 'phase', 'counts', 'state'];
  if (!outcome || !value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key)) || value.version !== DECODER_DIAGNOSTIC_VERSION || value.mode !== 'redacted' || !PHASES.has(value.phase)) throw new TypeError('Redacted decoder diagnostic envelope is invalid');
  validateCounts(value.counts);
  if (!value.state || Object.keys(value.state).length !== 3 || typeof value.state.complete !== 'boolean' || typeof value.state.insideString !== 'boolean' || typeof value.state.fallbackConfigured !== 'boolean') throw new TypeError('Decoder diagnostic state is invalid');
  return value;
}

export function validateDecoderDiagnostic(value, expectedMode = 'redacted') {
  if (expectedMode === 'redacted') return validateRedactedDecoderDiagnostic(value);
  if (expectedMode !== 'local-full') throw new TypeError('Expected decoder diagnostic mode is invalid');
  const outcome = TERMINALS.has(value?.terminal) && value?.fault == null
    ? 'terminal' : value?.fault === 'current_prefix_invalid' && value?.terminal == null ? 'fault' : null;
  const keys = ['version', 'mode', outcome, 'phase', 'counts', 'state', 'local'];
  if (!outcome || !value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))
      || value.version !== DECODER_DIAGNOSTIC_VERSION || value.mode !== 'local-full' || !PHASES.has(value.phase)) {
    throw new TypeError('Local decoder diagnostic envelope is invalid');
  }
  validateCounts(value.counts);
  if (!value.state || Object.keys(value.state).length !== 3 || typeof value.state.complete !== 'boolean'
      || typeof value.state.insideString !== 'boolean' || typeof value.state.fallbackConfigured !== 'boolean') {
    throw new TypeError('Decoder diagnostic state is invalid');
  }
  const local = value.local;
  if (!local || Object.keys(local).length !== 4 || local.finalized !== true || !SHA256.test(local.sha256)
      || typeof local.tail !== 'string' || encoder.encode(local.tail).byteLength > 1024
      || !Array.isArray(local.candidates) || local.candidates.length > 64) {
    throw new TypeError('Local decoder diagnostic details are invalid');
  }
  for (const candidate of local.candidates) {
    const candidateKeys = ['source', 'rank', 'tokenId', 'rejection', 'delta'];
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
        || Object.keys(candidate).length !== candidateKeys.length || !candidateKeys.every((key) => Object.hasOwn(candidate, key))
        || !['model', 'fallback'].includes(candidate.source) || !REJECTIONS.has(candidate.rejection)
        || !Number.isSafeInteger(candidate.rank) || candidate.rank < 1
        || !Number.isSafeInteger(candidate.tokenId) || candidate.tokenId < 0
        || typeof candidate.delta !== 'string' || encoder.encode(candidate.delta).byteLength > 64) {
      throw new TypeError('Local decoder candidate diagnostic is invalid');
    }
  }
  return value;
}

function createDiagnostic({ options, terminal, fault, phase, text, generatedTokens = 0, complete = false, insideString = false, fallbackConfigured = false, modelChecks = 0, modelRejections = 0, fallbackChecks = 0, fallbackRejections = 0, candidateRecords = [] }) {
  const normalized = normalizeDecoderDiagnosticOptions(options);
  if ((!TERMINALS.has(terminal) && fault !== 'current_prefix_invalid') || (terminal != null && fault != null) || !PHASES.has(phase)) throw new TypeError('Decoder diagnostic taxonomy is invalid');
  const safeText = typeof text === 'string' ? text : '';
  const base = {
    version: DECODER_DIAGNOSTIC_VERSION, mode: normalized.mode, ...(terminal == null ? { fault } : { terminal }), phase,
    counts: { generatedTokens, utf8Bytes: encoder.encode(safeText).byteLength, codePoints: Array.from(safeText).length, modelChecks, modelRejections, fallbackChecks, fallbackRejections, totalChecks: modelChecks + fallbackChecks, totalRejections: modelRejections + fallbackRejections },
    state: { complete: Boolean(complete), insideString: Boolean(insideString), fallbackConfigured: Boolean(fallbackConfigured) },
  };
  validateCounts(base.counts);
  if (normalized.mode === 'redacted') return freezeDiagnostic(base);
  const candidates = candidateRecords.slice(0, normalized.maxCandidateRecords).map((record) => {
    if ((record.source !== 'model' && record.source !== 'fallback') || !REJECTIONS.has(record.rejection)) throw new TypeError('Decoder candidate diagnostic taxonomy is invalid');
    const candidate = { source: record.source, rank: record.rank, tokenId: record.tokenId, rejection: record.rejection, delta: utf8Prefix(typeof record.delta === 'string' ? record.delta : '', normalized.maxCandidateDeltaBytes) };
    return candidate;
  });
  const diagnostic = freezeDiagnostic({ ...base, local: { finalized: false, sha256: null, tail: utf8Tail(safeText, normalized.maxTailBytes), candidates } });
  snapshots.set(diagnostic, safeText);
  return diagnostic;
}

export function createDecoderDeadEndDiagnostic(input) { return createDiagnostic(input); }
export function createDecoderInvalidPrefixDiagnostic(input) { return createDiagnostic({ ...input, fault: 'current_prefix_invalid' }); }

export async function finalizeDecoderDiagnostic(diagnostic) {
  if (diagnostic?.mode !== 'local-full') return validateRedactedDecoderDiagnostic(diagnostic);
  if (diagnostic.local?.finalized === true) return diagnostic;
  const text = snapshots.get(diagnostic);
  if (text == null) throw new TypeError('Local decoder diagnostic snapshot is unavailable or was tampered with');
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto SHA-256 is unavailable');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(text));
  return validateDecoderDiagnostic(freezeDiagnostic({ ...diagnostic, local: { ...diagnostic.local, finalized: true, sha256: `sha256:${hex(digest)}` } }), 'local-full');
}

export class DecoderDeadEndError extends Error {
  constructor(message, diagnostic, options) { super(message, options); this.name = 'DecoderDeadEndError'; this.code = DECODER_DEAD_END_CODE; this.diagnostic = diagnostic; }
}
export class DecoderInvalidPrefixError extends Error {
  constructor(message, diagnostic, options) { super(message, options); this.name = 'DecoderInvalidPrefixError'; this.code = DECODER_INVALID_PREFIX_CODE; this.diagnostic = diagnostic; }
}
