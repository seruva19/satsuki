import { resolveModelRequest } from '@satsuki/playground/models.js';
import { CURRICULUM_V7_CHECKPOINT_PROFILE } from '@satsuki/components/ui/checkpoint-profile.js';

const sha = (digit) => digit.repeat(64);
const fixtureCompatibilityProfile = (sourceProvenanceSha256) => ({
  ...structuredClone(CURRICULUM_V7_CHECKPOINT_PROFILE),
  id: 'fixture/checkpoint',
  source: { ...CURRICULUM_V7_CHECKPOINT_PROFILE.source, sourceProvenanceSha256 },
});

export function mockModelIdentity(modelKey = 'qwen3-0.6b') {
  const request = resolveModelRequest(modelKey);
  const config = request.config;
  return {
    key: request.requestedKey,
    requestedKey: request.requestedKey,
    resolvedKey: request.resolvedKey,
    repo: config.repo,
    revision: config.revision,
    dtype: config.dtype,
    device: config.device,
    manifest: config.local ? {
      format: 'eidos-transformersjs-export-v1',
      manifestUrl: `/models/${config.repo}/export-manifest.json`,
      manifestSha256: sha('a'),
      baseModel: 'Qwen/Qwen3-0.6B',
      baseRevision: 'base-revision',
      sourceProvenanceSha256: sha('b'),
      target: { dtype: config.dtype, device: config.device },
      hashes: { tokenizer: sha('1'), tokenizerConfig: sha('2'), chatTemplate: sha('3'), config: sha('4'), generationConfig: sha('5'), onnx: sha('6'), weights: sha('7') },
      prompt: { protocolVersion: 'satsuki-chat-template-v1', applyChatTemplate: true, addGenerationPrompt: true, enableThinking: false },
      decoderVersion: 'satsuki-json-prefix-v1',
      compatibilityProfile: fixtureCompatibilityProfile(sha('b')),
    } : null,
  };
}

export function mockLoaded(message, overrides = {}) {
  const identity = message.modelRequest
    ? identityFromRequest(message.modelRequest)
    : mockModelIdentity(message.modelKey);
  return { type: 'loaded', id: message.id, identity: { ...identity, ...overrides }, loadMs: 1 };
}

export function mockResult(message, text, metrics = {}, identity = mockModelIdentity()) {
  return { type: 'result', id: message.id, text, metrics, identity };
}

export const fixtureModelRegistry = Object.freeze([
  Object.freeze({ key: 'fixture-default', aliasFor: 'fixture-local' }),
  Object.freeze({ key: 'fixture-local', repo: 'fixture/local', local: true, localBaseUrl: '/fixtures/models/', dtype: 'q4f16', device: 'webgpu', webgpuRequiredFeatures: ['shader-f16'] }),
  Object.freeze({ key: 'fixture-remote', repo: 'fixture/remote', revision: 'fixture-revision', networkPolicy: 'remote-only', dtype: 'fp16', device: 'wasm' }),
]);

export const fixtureClientOptions = Object.freeze({ modelRegistry: fixtureModelRegistry, defaultModelKey: 'fixture-default' });
export const fixtureRemoteClientOptions = Object.freeze({ modelRegistry: fixtureModelRegistry, defaultModelKey: 'fixture-remote' });

export function fixtureIdentity(modelKey = 'fixture-default') {
  const requested = fixtureModelRegistry.find((model) => model.key === modelKey);
  const config = requested.aliasFor ? fixtureModelRegistry.find((model) => model.key === requested.aliasFor) : requested;
  return identityFromRequest({ requestedKey: requested.key, resolvedKey: config.key, config });
}

function identityFromRequest(request) {
  const config = request.config;
  return {
    key: request.requestedKey,
    requestedKey: request.requestedKey,
    resolvedKey: request.resolvedKey,
    repo: config.repo,
    revision: config.revision,
    dtype: config.dtype,
    device: config.device,
    manifest: config.local ? {
      format: 'eidos-transformersjs-export-v1', manifestUrl: `/models/${config.repo}/export-manifest.json`, manifestSha256: sha('a'),
      baseModel: 'Fixture/Base', baseRevision: 'fixture-base-revision', sourceProvenanceSha256: sha('b'), target: { dtype: config.dtype, device: config.device },
      hashes: { tokenizer: sha('1'), tokenizerConfig: sha('2'), chatTemplate: sha('3'), config: sha('4'), generationConfig: sha('5'), onnx: sha('6'), weights: sha('7') },
      prompt: { protocolVersion: 'satsuki-chat-template-v1', applyChatTemplate: true, addGenerationPrompt: true, enableThinking: false }, decoderVersion: 'satsuki-json-prefix-v1',
      compatibilityProfile: fixtureCompatibilityProfile(sha('b')),
    } : null,
  };
}
