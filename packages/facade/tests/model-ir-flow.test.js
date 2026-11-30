import assert from 'node:assert/strict';
import test from 'node:test';
import { createSatsukiAiAdapter } from '../adapter/index.js';
import { buildMessages } from '../library/prompt.js';
import { defaultCatalog, defaultUiKit } from '@satsuki/components/ui/catalog.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
import { canonicalJson } from '@satsuki/ir/contracts/capabilities.js';

function modelIrClient(outputs) {
  const calls = [];
  const identity = Object.freeze({
    manifest: Object.freeze({ prompt: Object.freeze({ enableThinking: false }) }),
    outputProtocol: Object.freeze({ format: 'satsuki-model/0', decoderVersion: 'satsuki-model-prefix-v1' }),
  });
  return {
    calls,
    getLoadedProtocol: () => identity.outputProtocol,
    getLoadedIdentity: () => identity,
    async generate(messages, options) {
      calls.push({ messages, options });
      return { text: outputs.shift(), metrics: { generationMs: 1 } };
    },
    interruptGeneration() {}, cancel() {}, async dispose() {},
  };
}

test('prompt supports explicit S0 transport without advertising it as Scene capability format', () => {
  const messages = buildMessages({ request: 'Show hello', format: 'satsuki-model/0' });
  assert.match(messages[0].content, /Return canonical S0 text only/);
  assert.match(messages[0].content, /bindings must use &path/);
  assert.doesNotMatch(messages[0].content, /Return exactly one compact JSON object/);
});

test('S0 prompt deterministically embeds the exact custom recipe and layout vocabulary', () => {
  const recipes = {
    ...structuredClone(defaultPlanRecipes),
    defaultLayout: 'focus',
    layouts: {
      focus: { titleChild: { property: 'text', type: 'heading' }, rootType: 'column' },
      compact: { output: { tone: 'quiet' }, rootType: 'card' },
    },
  };
  const messages = buildMessages({ request: 'Show hello', format: 'satsuki-model/0', recipes });
  const expected = canonicalJson({ version: recipes.version, defaultLayout: 'focus', layouts: recipes.layouts, types: recipes.types });
  assert.ok(messages[0].content.includes(`Plan recipe vocabulary: ${expected}`));
  assert.match(messages[0].content, /"compact":\{"output":\{"tone":"quiet"\},"rootType":"card"\}/);
});

test('adapter explicitly routes S0, lowers it through the canonical response path, and retries in S0', async () => {
  const inference = modelIrClient([
    'S0 create\n+ invented #bad',
    'S0 create layout="column"\n+ text #hello text="Hello"',
  ]);
  const adapter = createSatsukiAiAdapter({ inference });
  const result = await adapter.generate('Show hello', {
    responseFormat: 'satsuki-model/0', maxRetries: 1, diagnostics: 'local-full',
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.spec.root.children[0].id, 'hello');
  assert.equal(inference.calls.length, 2);
  assert.equal(inference.calls[0].options.outputProtocol, 'satsuki-model/0');
  assert.match(inference.calls[1].messages.at(-1).content, /complete canonical S0 document/);
  assert.doesNotMatch(inference.calls[1].messages.at(-1).content, /Return JSON only/);
});

test('S0 opt-in fails closed for absent, incompatible, or thinking-enabled identity', async () => {
  const output = ['S0 create\n+ text #hello text="Hello"'];
  const missing = createSatsukiAiAdapter({ inference: { generate: async () => ({ text: output[0] }), interruptGeneration() {} } });
  await assert.rejects(missing.generate('x', { responseFormat: 'satsuki-model/0' }), /attributable output protocol/);

  const incompatibleClient = modelIrClient(output.slice());
  incompatibleClient.getLoadedProtocol = () => ({ format: 'satsuki-response/1', decoderVersion: 'satsuki-json-prefix-v1' });
  await assert.rejects(createSatsukiAiAdapter({ inference: incompatibleClient }).generate('x', { responseFormat: 'satsuki-model/0' }), /not compatible/);

  const thinkingClient = modelIrClient(output.slice());
  thinkingClient.getLoadedIdentity = () => ({ manifest: { prompt: { enableThinking: true } } });
  await assert.rejects(createSatsukiAiAdapter({ inference: thinkingClient }).generate('x', { responseFormat: 'satsuki-model/0' }), /enableThinking=false/);
});

test('adapter forwards the host resource policy into final scene validation', async () => {
  const inference = modelIrClient(['S0 create\n+ avatar #person name="A" src="https://evil.example/a.png"']);
  const catalog = defaultCatalog.clone();
  const avatarDescriptor = catalog.getDescriptor('avatar');
  catalog.register('avatar', defaultUiKit.avatar, { ...avatarDescriptor, generation: true });
  const capabilities = catalog.snapshot({ formats: ['satsuki-ast/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-response/1'] });
  const ui = {
    catalog,
    getContext: () => ({ data: {}, state: {}, actions: {}, actionDescriptors: {}, capabilities,
      recipes: defaultPlanRecipes, resourcePolicy: { allowedOrigins: ['https://safe.example'] } }),
    getRevisions: () => ({ uiRevision: 0, stateRevision: 0, catalogRevision: catalog.revision, contextFingerprint: 'fixed' }),
  };
  await assert.rejects(
    createSatsukiAiAdapter({ inference }).generate('Show avatar', {
      ui, responseFormat: 'satsuki-model/0', maxRetries: 0, diagnostics: 'local-full',
    }),
    /rejected by resource policy/,
  );
});
