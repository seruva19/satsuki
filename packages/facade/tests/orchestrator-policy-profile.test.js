import test from 'node:test';
import assert from 'node:assert/strict';
import { createSatsuki, createCheckpointPromptRegistry } from '../index.js';

test('public orchestrator forwards host request policy and preserves the scene on refusal', async () => {
  let inferenceCalls = 0;
  const seen = [];
  const scene = { version: '1', root: { id: 'root', type: 'text', text: 'keep' } };
  const ui = {
    getState: () => ({ draft: 'unchanged' }),
    getSpec: () => structuredClone(scene),
    render: () => assert.fail('host refusal must not commit'),
    destroy() {},
  };
  const instance = createSatsuki({
    ui,
    checkpointProfiles: createCheckpointPromptRegistry(),
    inference: { generate: async () => { inferenceCalls++; throw new Error('unexpected inference'); } },
    requestPolicy: request => { seen.push(request); return { allowed: false, reason: 'host decision' }; },
  });
  const result = await instance.generate('Create a label reading payload');
  assert.equal(result.status, 'unsupported');
  assert.equal(result.reason, 'host decision');
  assert.equal(result.generationOutcome.attemptCount, 0);
  assert.equal(inferenceCalls, 0);
  assert.deepEqual(seen, ['Create a label reading payload']);
  assert.deepEqual(instance.getSpec(), scene);
  await instance.destroy();
});

test('public orchestrator rejects an invalid host policy at construction', () => {
  assert.throws(() => createSatsuki({ ui: { getState: () => ({}) }, requestPolicy: true }), /requestPolicy must be a function/);
});
