import assert from 'node:assert/strict';
import test from 'node:test';
import { createSatsuki } from '../index.js';
import { createSatsukiAiAdapter, createCheckpointPromptRegistry } from '../adapter/index.js';
import { buildCapabilitySnapshot } from '../library/capabilities.js';
import { createDefaultCatalog } from '@satsuki/components/ui/catalog.js';
import { CURRICULUM_V7_CHECKPOINT_PROFILE, buildCheckpointMessages } from '@satsuki/components/ui/checkpoint-profile.js';
import { matchCurriculumV7ComponentAbi } from '@satsuki/components/ui/checkpoint-abi.js';

function legacyProfiles() {
  const registry = createCheckpointPromptRegistry();
  registry.register({ profile: CURRICULUM_V7_CHECKPOINT_PROFILE, buildMessages: buildCheckpointMessages, validateCapabilities: matchCurriculumV7ComponentAbi });
  return registry;
}

function checkpointClient() {
  const calls = [];
  const identity = Object.freeze({
    key: 'checkpoint',
    manifest: Object.freeze({ compatibilityProfile: CURRICULUM_V7_CHECKPOINT_PROFILE }),
    outputProtocol: Object.freeze({ format: 'satsuki-response/1', decoderVersion: 'satsuki-json-prefix-v1' }),
  });
  return {
    calls,
    async load() { return { model: identity, loadMs: 1 }; },
    async generate(messages, options) {
      calls.push({ messages, options });
      return { text: '{"version":"1","root":{"id":"root","type":"column","children":[{"id":"title","type":"heading","text":"Orders"}]}}', metrics: { generationMs: 1 } };
    },
    getLoadedIdentity: () => identity,
    getLoadedProtocol: () => identity.outputProtocol,
    interruptGeneration() {}, cancel() {}, async dispose() {},
  };
}

test('adapter uses the explicitly registered exact checkpoint route and forbids incompatible overrides', async () => {
  const inference = checkpointClient();
  const adapter = createSatsukiAiAdapter({ inference, checkpointProfiles: legacyProfiles() });
  await adapter.load('checkpoint');
  const result = await adapter.generate('Show orders', { data: { orders: [] }, actions: {}, maxRetries: 0 });
  assert.equal(result.spec.root.id, 'root');
  assert.deepEqual(inference.calls[0].messages, buildCheckpointMessages({ request: 'Show orders', data: { orders: [] }, state: {}, actions: [], currentSpec: null }));
  assert.equal(inference.calls[0].options.diagnostics, 'redacted');
  await assert.rejects(adapter.generate('Show orders', { strategy: 'few-shot' }), /does not allow strategy/);
  await assert.rejects(adapter.generate('Show orders', { promptKit: {} }), /does not allow strategy or promptKit/);
  await assert.rejects(adapter.generate('Show orders', { responseFormat: 'satsuki-ir/1' }), /requires response format satsuki-ast\/1/);
});

test('checkpoint without a trained response-envelope route rejects deterministically without inference', async () => {
  const inference = checkpointClient();
  const adapter = createSatsukiAiAdapter({ inference, checkpointProfiles: legacyProfiles() });
  await adapter.load('checkpoint');
  const result = await adapter.update('Which filter?', { responseFormat: 'satsuki-response/1', maxRetries: 0 });
  assert.equal(result.status, 'unsupported');
  assert.match(result.reason, /no trained ambiguity/i);
  assert.equal(result.generationOutcome.attemptCount, 0);
  assert.equal(inference.calls.length, 0);
});

test('high-level facade does not manufacture a prompt strategy override for checkpoint-bound generation', async () => {
  const inference = checkpointClient();
  const catalog = createDefaultCatalog();
  const capabilities = buildCapabilitySnapshot({ catalog });
  const ui = {
    catalog,
    getState: () => ({}),
    getRevisions: () => ({ catalog: 0, state: 0, ui: 0 }),
    getContext: () => ({ data: {}, state: {}, actions: {}, actionDescriptors: {}, catalog, capabilities }),
    destroy() {},
  };
  const satsuki = createSatsuki({ ui, inference, checkpointProfiles: legacyProfiles() });
  await satsuki.load('checkpoint');
  const result = await satsuki.generate('Which filter?', { responseFormat: 'satsuki-response/1', maxRetries: 0 });
  assert.equal(result.status, 'unsupported');
  assert.equal(inference.calls.length, 0);
});

test('known checkpoint id with any profile drift is rejected before inference', async () => {
  const inference = checkpointClient();
  const drifted = structuredClone(CURRICULUM_V7_CHECKPOINT_PROFILE);
  drifted.prompt.routes.create.systemSha256 = '0'.repeat(64);
  inference.load = async () => ({ model: { ...await checkpointClient().load().then(({ model }) => model), manifest: { compatibilityProfile: drifted } }, loadMs: 1 });
  const adapter = createSatsukiAiAdapter({ inference, checkpointProfiles: legacyProfiles() });
  await adapter.load('checkpoint');
  await assert.rejects(adapter.generate('Show orders', { maxRetries: 0 }), /does not match the selected checkpoint/);
  assert.equal(inference.calls.length, 0);
});
