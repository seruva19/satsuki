import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { buildMessages, parseModelOutput } from '../src/library/prompt.js';
import { buildCapabilitySnapshot, createDefaultCatalog, createSatsukiUi, defaultPromptKit, validateSpec } from '../src/library/index.js';

test('few-shot guidance demonstrates valid structures and keeps actual context last', () => {
  const messages = buildMessages({ request: 'Build my interface', data: { project: 'Actual project', tasks: ['Check facts'] }, state: { focus: '' }, strategy: 'few-shot' });
  assert.equal(messages.length, 4);
  for (let index = 1; index < messages.length - 1; index += 2) {
    const context = JSON.parse(messages[index].content);
    const actions = Object.fromEntries(context.actions.map((name) => [name, () => {}]));
    assert.equal(validateSpec(parseModelOutput(messages[index + 1].content), { ...context, actions }).valid, true);
  }
  assert.equal(JSON.parse(messages.at(-1).content).data.project, 'Actual project');
  assert.throws(() => buildMessages({ request: 'Test', strategy: 'unknown' }), /Unknown prompt strategy/);
});

test('few-shot custom capabilities do not receive default-kit examples or bindings', () => {
  const capabilities = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8'));
  delete capabilities.types.column;
  const messages = buildMessages({
    request: 'Show load',
    data: { metrics: { load: 42 } },
    capabilities,
    format: 'satsuki-ast/1',
    strategy: 'few-shot',
  });
  assert.equal(messages.length, 2);
  const prompt = messages.map((message) => message.content).join('\n');
  for (const leaked of ['"column"', '"heading"', '"text"', '"list"', '"input"', '"tasks"', '"focus"']) {
    assert.equal(prompt.includes(leaked), false, `unexpected default example vocabulary ${leaked}`);
  }
});

test('explicit default-kit prompt configuration preserves compatible few-shot examples', () => {
  const data = { tasks: ['Check facts'] };
  const state = { focus: '' };
  const capabilities = buildCapabilitySnapshot({ catalog: createDefaultCatalog(), data, state });
  const messages = buildMessages({
    request: 'Build my interface', data, state, capabilities, promptKit: defaultPromptKit,
    format: 'satsuki-ast/1', strategy: 'few-shot',
  });
  assert.equal(messages.length, 4);
});

test('default facade UI carries an explicitly qualified prompt kit', async () => {
  const dom = new JSDOM('<main></main>');
  const ui = createSatsukiUi({
    target: dom.window.document.querySelector('main'),
    data: { tasks: ['Check facts'] },
    state: { focus: '' },
  });
  try {
    const context = ui.getContext();
    assert.equal(context.promptKit.catalogId, context.capabilities.catalogId);
    const messages = buildMessages({ ...context, request: 'Build my interface', strategy: 'few-shot', format: 'satsuki-ast/1' });
    assert.equal(messages.length, 4);
  } finally {
    await ui.destroy();
    dom.window.close();
  }
});

test('explicit examples are validated against the supplied capability snapshot', () => {
  const capabilities = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8'));
  delete capabilities.types.column;
  assert.throws(() => buildMessages({
    request: 'Show load', capabilities, format: 'satsuki-ast/1', strategy: 'few-shot',
    examples: [{
      user: { request: 'Show tasks', data: { tasks: ['one'] }, actions: [], state: {} },
      assistant: { version: '1', root: { id: 'tasks', type: 'list', bind: 'tasks' } },
    }],
  }), /Invalid prompt examples.*unsupported type "list"/);
});

test('few-shot examples cannot teach a manually renderable but generation-disabled type', () => {
  const capabilities = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8'));
  capabilities.types.gauge.generation = false;
  const example = {
    user: { request: 'Show load', data: {}, actions: [], state: {} },
    assistant: { version: '1', root: { id: 'load', type: 'gauge', value: 42 } },
  };
  assert.throws(() => buildMessages({ request: 'Show load', capabilities, format: 'satsuki-ast/1', strategy: 'few-shot', examples: [example] }), /not generation-qualified/);
  assert.deepEqual(buildMessages({ request: 'Show load', capabilities, format: 'satsuki-ast/1', strategy: 'few-shot', promptKit: { catalogId: capabilities.catalogId, examples: { 'satsuki-ast\/1': [example] } } }).length, 2);
});

test('missing root node fields produce the reported validation failure', () => {
  const spec = parseModelOutput('{"version":"1","root":{}}');
  const validation = validateSpec(spec);
  assert.equal(validation.valid, false);
  assert.match(validation.errors.join('\n'), /root.id must be a non-empty string/);
  assert.match(validation.errors.join('\n'), /unsupported type "undefined"/);
});

test('buildMessages describes the constrained schema and compact context', () => {
  const messages = buildMessages({
    request: 'Show tasks', data: { tasks: ['one'] }, actions: { complete: () => {} }, state: { draft: '' },
  });
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /Return exactly one compact JSON object/);
  assert.deepEqual(JSON.parse(messages[1].content), {
    request: 'Show tasks', data: { tasks: ['one'] }, actions: ['complete'], state: { draft: '' },
  });
});

test('parseModelOutput accepts plain and fenced complete JSON', () => {
  const json = '{"version":"1","root":{"id":"root","type":"column","children":[{"id":"title","type":"heading","text":"Tasks"}]}}';
  assert.equal(parseModelOutput(json).root.children[0].text, 'Tasks');
  assert.deepEqual(parseModelOutput('```json\n' + json + '\n```'), parseModelOutput(json));
});

test('parseModelOutput rejects malformed, truncated, and invalid envelopes', () => {
  assert.throws(() => parseModelOutput('{"version":"1"'), /complete JSON object/);
  assert.throws(() => parseModelOutput('```json\n{"version":"1"}'), /truncated JSON fence/);
  assert.throws(() => parseModelOutput('{"version":"2","root":{}}'), /schema version/);
  assert.throws(() => parseModelOutput('{"version":"1","root":null}'), /root node/);
  assert.throws(() => parseModelOutput('{"version":"1","root":{},"extra":true}'), /top-level/);
});
