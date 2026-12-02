import { validateWorkerStageReceipt } from './worker-stage-receipt.js';
import { validateCheckpointProfile } from '@satsuki/ir/contracts/checkpoint-profile.js';
import { LINE_PLAN_VERSION } from '@satsuki/ir/contracts/line-grammar.js';

export const PROMPT_PROTOCOL_VERSION = 'satsuki-chat-template-v1';
export const DECODER_VERSION = 'satsuki-json-prefix-v1';
export const JSON_OUTPUT_FORMAT = 'satsuki-response/1';
export const MODEL_IR_OUTPUT_FORMAT = 'satsuki-model/0';
export const MODEL_IR_DECODER_VERSION = 'satsuki-model-prefix-v1';
export const COMPACT_PLAN_OUTPUT_FORMAT = LINE_PLAN_VERSION;
export const COMPACT_PLAN_DECODER_VERSION = 'satsuki-compact-plan-greedy-v1';

export const DEFAULT_OUTPUT_PROTOCOL = Object.freeze({
  format: JSON_OUTPUT_FORMAT,
  decoderVersion: DECODER_VERSION,
});

export const COMPACT_PLAN_OUTPUT_PROTOCOL = Object.freeze({
  format: COMPACT_PLAN_OUTPUT_FORMAT,
  decoderVersion: COMPACT_PLAN_DECODER_VERSION,
});

const SHA256 = /^[0-9a-f]{64}$/i;

function protocolEqual(left, right) {
  return left?.format === right?.format && left?.decoderVersion === right?.decoderVersion;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function summarizeOutputProtocol(value) {
  if (value === undefined) return DEFAULT_OUTPUT_PROTOCOL;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Model export manifest output_protocol must be an object');
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes('format') || !keys.includes('decoder_version')) {
    throw new Error('Model export manifest output_protocol must contain only format and decoder_version');
  }
  const supported = (value.format === MODEL_IR_OUTPUT_FORMAT && value.decoder_version === MODEL_IR_DECODER_VERSION)
    || (value.format === COMPACT_PLAN_OUTPUT_FORMAT && value.decoder_version === COMPACT_PLAN_DECODER_VERSION);
  if (!supported) {
    throw new Error(`Unsupported model output protocol ${value.format ?? 'unknown'}/${value.decoder_version ?? 'unknown'}`);
  }
  return Object.freeze({ format: value.format, decoderVersion: value.decoder_version });
}

export function validateOutputProtocol(value, name = 'output protocol') {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![JSON_OUTPUT_FORMAT, MODEL_IR_OUTPUT_FORMAT, COMPACT_PLAN_OUTPUT_FORMAT].includes(value.format)) {
    throw new Error(`${name} has an unsupported format`);
  }
  const expectedDecoder = value.format === MODEL_IR_OUTPUT_FORMAT
    ? MODEL_IR_DECODER_VERSION
    : value.format === COMPACT_PLAN_OUTPUT_FORMAT
      ? COMPACT_PLAN_DECODER_VERSION
      : DECODER_VERSION;
  if (value.decoderVersion !== expectedDecoder) throw new Error(`${name} has an incompatible decoder version`);
  return Object.freeze({ format: value.format, decoderVersion: value.decoderVersion });
}

export function validateCheckpointTokenBudget(profile, promptTokens, maxNewTokens) {
  const checked = validateCheckpointProfile(profile, 'Checkpoint token-budget profile');
  if (!Number.isSafeInteger(promptTokens) || promptTokens < 0) throw new TypeError('promptTokens must be a non-negative safe integer');
  if (!Number.isSafeInteger(maxNewTokens) || maxNewTokens < 1) throw new TypeError('maxNewTokens must be a positive safe integer');
  const limit = checked.prompt.maxSequenceTokens;
  if (promptTokens + maxNewTokens > limit) {
    throw new RangeError(`Checkpoint token budget exceeded: ${promptTokens} prompt + ${maxNewTokens} output > ${limit}`);
  }
  return Object.freeze({ promptTokens, maxNewTokens, totalTokens: promptTokens + maxNewTokens, limit });
}

export function summarizeManifest(manifest, { manifestUrl, manifestSha256 = null, expectedTarget = null } = {}) {
  if (!manifest || manifest.format !== 'eidos-transformersjs-export-v1') throw new Error('Unsupported or missing model export manifest');
  if (!SHA256.test(manifestSha256 ?? '')) throw new Error('Model export manifest has no valid content SHA-256');
  if (typeof manifest.base_model !== 'string' || !manifest.base_model || typeof manifest.base_revision !== 'string' || !manifest.base_revision) throw new Error('Model export manifest lacks base model/revision metadata');
  if (!SHA256.test(manifest.source_provenance?.sha256 ?? '')) throw new Error('Model export manifest lacks a valid source provenance SHA-256');
  if (!manifest.target || typeof manifest.target.device !== 'string' || typeof manifest.target.dtype !== 'string') throw new Error('Model export manifest lacks target device/dtype metadata');
  if (expectedTarget && (manifest.target.device !== expectedTarget.device || manifest.target.dtype !== expectedTarget.dtype)) {
    throw new Error(`Model export manifest target ${manifest.target.device}/${manifest.target.dtype} does not match requested ${expectedTarget.device}/${expectedTarget.dtype}`);
  }
  if (!manifest.prompt || manifest.prompt.apply_chat_template !== true || manifest.prompt.add_generation_prompt !== true || manifest.prompt.enable_thinking !== false) {
    throw new Error('Model export manifest lacks required prompt metadata');
  }
  if (manifest.compatibility_profile == null) throw new Error('Model export manifest lacks a checkpoint compatibility profile');
  const compatibilityProfile = validateCheckpointProfile(manifest.compatibility_profile, 'Model export compatibility profile');
  if (compatibilityProfile.source.sourceProvenanceSha256 !== manifest.source_provenance.sha256) {
    throw new Error('Model export compatibility profile does not match source provenance');
  }
  const outputProtocol = summarizeOutputProtocol(manifest.output_protocol);
  const checkpoint = manifest.checkpoint_sha256 ?? {};
  const artifacts = manifest.artifact_sha256 ?? {};
  for (const [name, hash] of [...Object.entries(checkpoint), ...Object.entries(artifacts)]) {
    if (!SHA256.test(hash)) throw new Error(`Invalid declared hash for ${name}`);
  }
  const dtypeToken = manifest.target.dtype;
  if (!/^[A-Za-z0-9_-]+$/.test(dtypeToken)) throw new Error('Model export manifest target dtype is not a safe artifact token');
  // Exact filenames are part of the installed Transformers.js model-loading
  // protocol. Keep this mapping in the inference package so manifests cannot
  // silently select a different graph when a dtype is requested.
  const transformerArtifactNames = Object.freeze({
    fp32: 'onnx/model.onnx',
    fp16: 'onnx/model_fp16.onnx',
    int8: 'onnx/model_int8.onnx',
    uint8: 'onnx/model_uint8.onnx',
    q8: 'onnx/model_quantized.onnx',
    q4: 'onnx/model_q4.onnx',
    q2: 'onnx/model_q2.onnx',
    q1: 'onnx/model_q1.onnx',
    q4f16: 'onnx/model_q4f16.onnx',
    q2f16: 'onnx/model_q2f16.onnx',
    q1f16: 'onnx/model_q1f16.onnx',
    bnb4: 'onnx/model_bnb4.onnx',
  });
  const onnxName = transformerArtifactNames[dtypeToken];
  if (!onnxName) throw new Error(`Unsupported local Transformers.js dtype artifact: ${dtypeToken}`);
  const selectedOnnxName = artifacts[onnxName] ? onnxName : undefined;
  const weightsName = selectedOnnxName && [`${selectedOnnxName}_data`, `${selectedOnnxName}.data`].find((name) => artifacts[name]);
  const hashes = {
    tokenizer: checkpoint['tokenizer.json'],
    tokenizerConfig: checkpoint['tokenizer_config.json'],
    chatTemplate: checkpoint['chat_template.jinja'],
    config: checkpoint['config.json'],
    generationConfig: checkpoint['generation_config.json'],
    onnx: selectedOnnxName ? artifacts[selectedOnnxName] : undefined,
    weights: weightsName ? artifacts[weightsName] : undefined,
    hybridOnnx: artifacts[`onnx/model_hybrid_${dtypeToken}.onnx`],
  };
  for (const [name, hash] of Object.entries(hashes)) {
    if (hash != null && !SHA256.test(hash)) throw new Error(`Invalid ${name} hash in model export manifest`);
  }
  if (!hashes.tokenizer || !hashes.config || !hashes.onnx || !hashes.weights) throw new Error('Model export manifest lacks required tokenizer/config/ONNX hashes');
  return Object.freeze({
    format: manifest.format,
    manifestUrl,
    manifestSha256,
    baseModel: manifest.base_model,
    baseRevision: manifest.base_revision,
    sourceProvenanceSha256: manifest.source_provenance?.sha256 ?? null,
    target: Object.freeze({ device: manifest.target.device, dtype: manifest.target.dtype }),
    hashes: Object.freeze(hashes),
    artifacts: Object.freeze({ onnx: selectedOnnxName, weights: weightsName }),
    prompt: Object.freeze({
      protocolVersion: PROMPT_PROTOCOL_VERSION,
      applyChatTemplate: manifest.prompt?.apply_chat_template === true,
      addGenerationPrompt: manifest.prompt?.add_generation_prompt === true,
      enableThinking: manifest.prompt?.enable_thinking === true,
    }),
    compatibilityProfile,
    outputProtocol,
    decoderVersion: outputProtocol.decoderVersion,
  });
}

export function validateLoadedIdentity(request, loaded) {
  if (!loaded || loaded.requestedKey !== request.requestedKey || loaded.resolvedKey !== request.resolvedKey) {
    throw new Error(`Model identity mismatch: requested ${request.requestedKey} (${request.resolvedKey}), loaded ${loaded?.requestedKey ?? 'unknown'} (${loaded?.resolvedKey ?? 'unknown'})`);
  }
  if (loaded.repo !== request.config.repo) throw new Error(`Model identity mismatch: expected repository ${request.config.repo}, loaded ${loaded.repo ?? 'unknown'}`);
  if ((loaded.revision ?? null) !== (request.config.revision ?? null)) throw new Error(`Model identity mismatch: expected revision ${request.config.revision ?? 'none'}, loaded ${loaded.revision ?? 'none'}`);
  if (loaded.dtype !== request.config.dtype) throw new Error(`Model identity mismatch: expected dtype ${request.config.dtype}, loaded ${loaded.dtype ?? 'unknown'}`);
  if (loaded.device !== request.config.device) throw new Error(`Model identity mismatch: expected device ${request.config.device}, loaded ${loaded.device ?? 'unknown'}`);
  let expectedProtocol = DEFAULT_OUTPUT_PROTOCOL;
  let manifest = loaded.manifest ?? null;
  if (request.config.local) {
    if (!manifest?.hashes?.onnx || !SHA256.test(manifest.manifestSha256 ?? '')) throw new Error('Loaded local model has no attributable manifest/ONNX identity');
    if (manifest.target?.dtype !== request.config.dtype || manifest.target?.device !== request.config.device) throw new Error('Loaded model manifest target does not match requested dtype/device');
    expectedProtocol = manifest.outputProtocol == null && manifest.decoderVersion === DECODER_VERSION
      ? DEFAULT_OUTPUT_PROTOCOL
      : validateOutputProtocol(manifest.outputProtocol, 'Loaded model manifest output protocol');
    if (manifest.decoderVersion !== expectedProtocol.decoderVersion) {
      throw new Error('Loaded model manifest decoder does not match its output protocol');
    }
    validateCheckpointProfile(manifest.compatibilityProfile, 'Loaded model compatibility profile');
    if (request.config.outputProtocol != null) {
      const configuredProtocol = validateOutputProtocol(request.config.outputProtocol, 'Local model configured output protocol');
      if (!protocolEqual(configuredProtocol, expectedProtocol)) {
        throw new Error('Local model configured output protocol does not match its export manifest');
      }
    }
    manifest = deepFreeze({ ...structuredClone(manifest), outputProtocol: expectedProtocol });
  } else if (manifest != null) {
    throw new Error('Remote model unexpectedly reported a local export manifest');
  } else if (request.config.outputProtocol != null) {
    expectedProtocol = validateOutputProtocol(request.config.outputProtocol, 'Remote model configured output protocol');
    if (!protocolEqual(expectedProtocol, DEFAULT_OUTPUT_PROTOCOL) && !protocolEqual(expectedProtocol, COMPACT_PLAN_OUTPUT_PROTOCOL)) {
      throw new Error('Remote model output protocol must be the default protocol or an explicit compact-plan protocol');
    }
  }
  const outputProtocol = loaded.outputProtocol == null
    ? (request.config.local
        ? (protocolEqual(expectedProtocol, DEFAULT_OUTPUT_PROTOCOL)
            ? DEFAULT_OUTPUT_PROTOCOL
            : validateOutputProtocol(loaded.outputProtocol, 'Loaded model output protocol'))
        : expectedProtocol)
    : validateOutputProtocol(loaded.outputProtocol, 'Loaded model output protocol');
  if (request.config.local) {
    if (!protocolEqual(outputProtocol, expectedProtocol)) {
      throw new Error('Loaded model output protocol does not match its manifest');
    }
  } else if (!protocolEqual(outputProtocol, expectedProtocol)) {
    throw new Error('Remote model output protocol does not match its validated model configuration');
  }
  return deepFreeze({
    key: request.requestedKey,
    requestedKey: request.requestedKey,
    resolvedKey: request.resolvedKey,
    repo: request.config.repo,
    revision: request.config.revision ?? null,
    dtype: request.config.dtype,
    device: request.config.device,
    manifest,
    outputProtocol,
  });
}

export function validateGenerationIdentity(loaded, reported) {
  const fields = ['requestedKey', 'resolvedKey', 'repo', 'revision', 'dtype', 'device'];
  for (const field of fields) {
    if ((reported?.[field] ?? null) !== (loaded?.[field] ?? null)) throw new Error(`Generation identity mismatch for ${field}`);
  }
  if ((reported?.manifest?.manifestSha256 ?? null) !== (loaded?.manifest?.manifestSha256 ?? null)) throw new Error('Generation identity mismatch for manifest SHA-256');
  if ((reported?.manifest?.hashes?.onnx ?? null) !== (loaded?.manifest?.hashes?.onnx ?? null)) throw new Error('Generation identity mismatch for ONNX SHA-256');
  if ((reported?.manifest?.compatibilityProfile?.id ?? null) !== (loaded?.manifest?.compatibilityProfile?.id ?? null)) throw new Error('Generation identity mismatch for checkpoint compatibility profile');
  const reportedProtocol = reported?.outputProtocol == null && protocolEqual(loaded?.outputProtocol, DEFAULT_OUTPUT_PROTOCOL)
    ? DEFAULT_OUTPUT_PROTOCOL
    : validateOutputProtocol(reported?.outputProtocol, 'Reported generation output protocol');
  if (!protocolEqual(reportedProtocol, loaded?.outputProtocol)) throw new Error('Generation identity mismatch for output protocol');
  const reportedManifestProtocol = reported?.manifest == null ? null
    : reported.manifest.outputProtocol == null && reported.manifest.decoderVersion === DECODER_VERSION
      ? DEFAULT_OUTPUT_PROTOCOL
      : validateOutputProtocol(reported.manifest.outputProtocol, 'Reported generation manifest output protocol');
  if ((reportedManifestProtocol?.format ?? null) !== (loaded?.manifest?.outputProtocol?.format ?? null)
      || (reportedManifestProtocol?.decoderVersion ?? null) !== (loaded?.manifest?.outputProtocol?.decoderVersion ?? null)) {
    throw new Error('Generation identity mismatch for manifest output protocol');
  }
  return reported;
}

const DECODER_STAT_FIELDS = Object.freeze([
  'processingMs', 'candidateChecks', 'rejectedTokens',
  'fallbackChecks', 'fallbackRejectedTokens', 'fallbackRecoveries',
]);

function validDecoderStats(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && DECODER_STAT_FIELDS.every((field) => Number.isFinite(value[field]) && value[field] >= 0);
}

function sameDecoderStats(left, right) {
  return DECODER_STAT_FIELDS.every((field) => left[field] === right[field]);
}

const FAST_DECODER_TELEMETRY_SPEC = Object.freeze({
  modelVariant: 'string',
  hybridFallbackReason: 'nullable-string',
  warmupMs: 'nullable-number',
  available: 'boolean',
  unavailableReason: 'nullable-string',
  kvCacheHitLen: 'nullable-number',
  kvCacheSlot: 'nullable-string',
  forwardTotalMs: 'nullable-number',
  argmaxTotalMs: 'nullable-number',
  trackerTotalMs: 'nullable-number',
  hasGpuArgMax: 'nullable-boolean',
  specEnabled: 'nullable-boolean',
  specForwardSteps: 'nullable-number',
  specDraftedTokens: 'nullable-number',
  specAcceptedTokens: 'nullable-number',
  specCropCount: 'nullable-number',
  specCropTotalMs: 'nullable-number',
  specTokensPerStep: 'nullable-number',
  activeVocabSize: 'nullable-number',
});

function validateFastDecoderTelemetry(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Generation fast-decoder telemetry is invalid');
  }
  const normalized = {};
  for (const [key, fieldValue] of Object.entries(value)) {
    const expected = FAST_DECODER_TELEMETRY_SPEC[key];
    if (!expected) throw new Error(`Generation fast-decoder telemetry contains unsupported field "${key}"`);
    if (fieldValue === undefined) continue;
    if (expected === 'string') {
      if (typeof fieldValue !== 'string' || !fieldValue) throw new Error(`Generation fast-decoder telemetry.${key} must be a non-empty string`);
    } else if (expected === 'nullable-string') {
      if (fieldValue !== null && typeof fieldValue !== 'string') throw new Error(`Generation fast-decoder telemetry.${key} must be a string or null`);
    } else if (expected === 'boolean') {
      if (typeof fieldValue !== 'boolean') throw new Error(`Generation fast-decoder telemetry.${key} must be a boolean`);
    } else if (expected === 'nullable-boolean') {
      if (fieldValue !== null && typeof fieldValue !== 'boolean') throw new Error(`Generation fast-decoder telemetry.${key} must be a boolean or null`);
    } else if (expected === 'nullable-number') {
      if (fieldValue !== null && (!Number.isFinite(fieldValue) || fieldValue < 0)) {
        throw new Error(`Generation fast-decoder telemetry.${key} must be a finite non-negative number or null`);
      }
    }
    normalized[key] = fieldValue;
  }
  return Object.freeze(normalized);
}

export function validateGenerationMetrics(loaded, metrics) {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
    throw new Error('Generation metrics are missing or invalid');
  }
  validateOutputProtocol(loaded?.outputProtocol, 'Loaded generation output protocol');
  const protocol = loaded.outputProtocol;
  const json = protocolEqual(protocol, DEFAULT_OUTPUT_PROTOCOL);
  const compactPlan = protocolEqual(protocol, COMPACT_PLAN_OUTPUT_PROTOCOL);
  const legacyJson = json && metrics.outputProtocol == null && metrics.decoderVersion == null;
  const allowedDecoding = json
    ? new Set(['json-object-greedy', 'satsuki-schema-greedy'])
    : compactPlan
      ? new Set(['satsuki-compact-plan-webgpu-fast', 'satsuki-compact-plan-greedy'])
      : new Set(['satsuki-model-prefix-greedy']);

  if (!compactPlan && metrics.fastDecoder != null) {
    throw new Error('Generation fast-decoder telemetry is only valid for compact-plan output protocol');
  }
  const fastDecoder = compactPlan ? validateFastDecoderTelemetry(metrics.fastDecoder) : null;

  if (legacyJson) {
    if (metrics.decoding != null && !allowedDecoding.has(metrics.decoding)) {
      throw new Error('Generation metrics decoding mode does not match the loaded JSON protocol');
    }
    if (metrics.modelIrDecoding != null || metrics.compactPlanDecoding != null) {
      throw new Error('Legacy JSON generation metrics contain non-JSON decoder metrics');
    }
    // Compatibility for workers predating satsuki-worker-stages/1. Once a
    // receipt is present it is still validated fail-closed.
    if (metrics.workerStages != null) validateWorkerStageReceipt(metrics.workerStages);
    return metrics;
  }

  const reportedProtocol = validateOutputProtocol(metrics.outputProtocol, 'Generation metrics output protocol');
  if (!protocolEqual(reportedProtocol, protocol)) throw new Error('Generation metrics output protocol does not match the loaded model');
  if (metrics.decoderVersion !== protocol.decoderVersion) throw new Error('Generation metrics decoder version does not match the loaded model');
  if (!allowedDecoding.has(metrics.decoding)) throw new Error('Generation metrics decoding mode does not match the loaded output protocol');
  if (!validDecoderStats(metrics.decoderMetrics)) throw new Error('Generation decoder metrics are missing or invalid');
  const workerStages = validateWorkerStageReceipt(metrics.workerStages);
  if (workerStages.tokens.output !== metrics.outputTokens) throw new Error('Generation worker stage output token count does not match metrics');
  const protocolMetrics = json
    ? metrics.jsonDecoding
    : compactPlan
      ? metrics.compactPlanDecoding
      : metrics.modelIrDecoding;
  const hasWrongMetrics = json
    ? metrics.modelIrDecoding != null || metrics.compactPlanDecoding != null
    : compactPlan
      ? metrics.jsonDecoding != null || metrics.modelIrDecoding != null
      : metrics.jsonDecoding != null || metrics.compactPlanDecoding != null;
  if (!validDecoderStats(protocolMetrics) || hasWrongMetrics || !sameDecoderStats(metrics.decoderMetrics, protocolMetrics)) {
    throw new Error('Generation decoder metrics do not match the loaded output protocol');
  }
  return Object.freeze({
    ...metrics,
    outputProtocol: protocol,
    workerStages,
    ...(fastDecoder ? { fastDecoder } : {}),
  });
}

export function createGenerationReceipt(loadedIdentity) {
  return Object.freeze({
    requestedModelKey: loadedIdentity.requestedKey,
    resolvedModelKey: loadedIdentity.resolvedKey,
    repo: loadedIdentity.repo,
    revision: loadedIdentity.revision ?? null,
    manifest: loadedIdentity.manifest ?? null,
    outputProtocol: loadedIdentity.outputProtocol,
  });
}
