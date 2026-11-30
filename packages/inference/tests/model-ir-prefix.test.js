import assert from 'node:assert/strict';
import test from 'node:test';
import { createJsonLogitsProcessor } from '../inference/json-decoding.js';
import { createModelIrPrefixChecker } from '../inference/satsuki-prefix.js';

async function decodingConstraints(overrides = {}) {
  const payloadType = { type: 'null', required: false };
  const capabilities = {
    version: 'satsuki-capabilities/1', catalogId: 'dynamic-fixture', revision: 1,
    formats: ['satsuki-response/1'],
    limits: { maxDepth: 8, maxNodes: 40, maxOperations: 16, maxRepeat: 8, maxStringLength: 256, maxResponseBytes: 4096 },
    types: {
      gauge: {
        version: 1, description: 'Numeric gauge', generation: true, lowering: 'identity', children: 'none', repeat: true,
        properties: {
          label: { type: 'string', required: false }, value: { type: 'number', required: false },
          max: { type: 'number', required: false, default: 100, minimum: 10 },
        },
        bindings: { bind: { valueProperty: 'value', type: 'number', direction: 'read' } },
        events: { action: { event: 'activate', payloadType } },
      },
      column: {
        version: 1, description: 'Container', generation: true, lowering: 'identity', children: 'ordered', repeat: false,
        properties: {}, bindings: {}, events: {},
      },
      tabs: {
        version: 1, description: 'Tabs', generation: true, lowering: 'identity', children: 'none', repeat: false,
        properties: { items: { type: 'array', required: false, items: { type: 'string', required: false } } },
        bindings: {}, events: {},
      },
      timeline: {
        version: 1, description: 'Timeline', generation: true, lowering: 'identity', children: 'none', repeat: false,
        properties: { items: { type: 'array', required: false, items: {
          type: 'object', required: false,
          properties: { title: { type: 'string', required: false }, time: { type: 'string', required: false } },
          additionalProperties: false,
        } } },
        bindings: {}, events: {},
      },
      'radial gauge': {
        version: 1, description: 'Dynamically registered custom gauge', generation: true, lowering: 'identity',
        children: 'none', repeat: false,
        properties: { 'aria label': { type: 'string', required: true } }, bindings: {}, events: {},
      },
    },
    bindings: [{ path: 'metrics.load', namespace: 'data', type: 'number', writable: false }],
    actions: { save: { event: 'activate', payloadType } },
  };
  return {
    version: 'satsuki-decoding-constraints/1',
    format: 'satsuki-model/0',
    capabilities,
    isEdit: true,
    sceneIds: ['root', 'load'],
    sceneIndex: [
      { id: 'root', type: 'column', parentId: null, childIds: ['load'], propertyKeys: [] },
      { id: 'load', type: 'gauge', parentId: 'root', childIds: [], propertyKeys: ['label', 'value', 'max'] },
    ],
    planProfile: {
      version: 'satsuki-plan-decoding/1',
      compatibility: 'canonical',
      recipes: {
        version: 'satsuki-plan-recipes/2',
        defaultLayout: 'column',
        layouts: { column: { rootType: 'column' } },
      },
    },
    ...overrides,
  };
}

function assertEveryPrefix(check, text) {
  for (let index = 0; index <= text.length; index += 1) {
    assert.equal(check(text.slice(0, index)).valid, true, `rejected character prefix ${index}: ${JSON.stringify(text.slice(0, index))}`);
  }
  assert.deepEqual(check(text), { valid: true, complete: true });
}

test('Model IR checker accepts every character and token-text prefix of canonical dynamic fixtures', async () => {
  const check = createModelIrPrefixChecker(await decodingConstraints());
  const fixtures = [
    [
      'S0 create layout="column"',
      '+ gauge #fresh action=!save bind=&metrics.load label="Температура ☃" max=100',
      '+ "radial gauge" #radial "aria label"="雪\\n\\\"quoted\\\""',
      '+ tabs #views ["items"]=["Summary","Details"]',
      '+ timeline #history ["items"]=[{"time":"Now","title":"Loaded"}]',
    ].join('\n'),
    [
      'S0 edit',
      'add #root after=#load',
      '  + gauge #spare label="Spare" value=4',
      'set #spare max=120',
      'move #spare parent=#root before=#load',
      'unset #spare ["max"]',
      'replace #spare',
      '  + column #replacement',
      'remove #replacement',
    ].join('\n'),
    'S0 unsupported reason="Нет подходящего действия ☃"',
    'S0 ambiguous question="Which gauge?" candidates=["load","root"]',
    'S0 create\n+ gauge value=1e-10',
    'S0 create\n+ gauge value=1.01',
    'S0 create\n+ gauge value=-0.1',
  ];

  for (const fixture of fixtures) {
    assertEveryPrefix(check, fixture);
    const tokenEnds = [...fixture.matchAll(/\S+|\s+/g)].map((match) => match.index + match[0].length);
    for (const end of tokenEnds) assert.equal(check(fixture.slice(0, end)).valid, true);
  }
});

test('Model IR checker rejects decisive invalid continuations and permits EOS only for complete canonical text', async () => {
  const check = createModelIrPrefixChecker(await decodingConstraints());
  for (const invalid of [
    'X',
    'S0 created',
    'S0 create\n+ invented',
    'S0 create\n+ gauge mystery=',
    'S0 create\n+ gauge bind="metrics.load"',
    'S0 create\n+ gauge label="x" label=',
    'S0 edit\nremove #missing',
    'S0 edit\nremove #root',
    'S0 edit\nmove #root parent=#root\nremove #root',
    'S0 edit\nset #load bind=&metrics.load',
    'S0 ambiguous question="Which?" candidates=["missing"]',
    'S0 unsupported reason="x" ',
    'S0 unsupported reason="x"\n',
  ]) assert.deepEqual(check(invalid), { valid: false, complete: false }, invalid);

  assert.deepEqual(check('S0 unsupported reason="x'), { valid: true, complete: false });
  assert.deepEqual(check('S0 unsupported reason="x"'), { valid: true, complete: true });
  assert.deepEqual(check('S0 unsupported reason="x"x'), { valid: false, complete: false });
});

test('Model IR edit prefix state tracks explicit descendants below anonymous additions', async () => {
  const check = createModelIrPrefixChecker(await decodingConstraints());
  const text = [
    'S0 edit',
    'add #root',
    '  + column',
    '    + gauge #fresh label="Fresh"',
    'set #fresh max=120',
  ].join('\n');
  assertEveryPrefix(check, text);
});

test('Model IR prefix checking fails closed at monotonic node and operation limits', async () => {
  const constraints = await decodingConstraints();
  const check = createModelIrPrefixChecker(constraints);
  const withinNodes = ['S0 create', ...Array(39).fill('+ gauge')].join('\n');
  const excessNodes = `${withinNodes}\n+ gauge`;
  assert.deepEqual(check(withinNodes), { valid: true, complete: true });
  assert.deepEqual(check(excessNodes), { valid: false, complete: false });

  const withinOperations = ['S0 edit', ...Array(16).fill('set #load max=120')].join('\n');
  const excessOperations = `${withinOperations}\nset #load max=120`;
  assert.deepEqual(check(withinOperations), { valid: true, complete: true });
  assert.deepEqual(check(excessOperations), { valid: false, complete: false });

  const tight = await decodingConstraints();
  tight.capabilities.limits.maxOperations = 2;
  const tightCheck = createModelIrPrefixChecker(tight);
  const expandedThree = [
    'S0 edit',
    'replace #root',
    '  + column',
    '    + gauge #fresh label="x"',
    'replace #fresh',
    '  + gauge label="y"',
  ].join('\n');
  assert.deepEqual(tightCheck(expandedThree), { valid: false, complete: false });
});

test('Model IR checker enforces serializability, canonical Unicode escaping, and byte bounds', async () => {
  const constraints = await decodingConstraints();
  assert.throws(() => createModelIrPrefixChecker({ ...constraints, callback() {} }), /Serializable/);
  assert.throws(() => createModelIrPrefixChecker({ ...constraints, format: 'satsuki-response/1' }), /satsuki-model\/0/);
  const check = createModelIrPrefixChecker(constraints);
  assert.deepEqual(check('S0 unsupported reason="\\u96ea"'), { valid: false, complete: false });
  assert.deepEqual(check('S0 unsupported reason="雪"'), { valid: true, complete: true });
  assert.deepEqual(check('S0 unsupported reason="\udc00"'), { valid: false, complete: false });

  const bounded = await decodingConstraints();
  bounded.capabilities.limits.maxResponseBytes = 33;
  const boundedCheck = createModelIrPrefixChecker(bounded);
  assert.equal(boundedCheck('S0 unsupported reason="123456789"').valid, true);
  assert.deepEqual(boundedCheck('S0 unsupported reason="1234567890"'), { valid: false, complete: false });
});

function fixtureTokenizer(pieces) {
  return {
    all_special_ids: [0],
    decode(ids) { return ids.map((id) => pieces[Number(id)] ?? '').join(''); },
  };
}

function logits(values) {
  return { dims: [1, values.length], data: Float32Array.from(values) };
}

test('generic constrained decoding honors Model IR EOS, cancellation, and fallback recovery', async () => {
  const check = createModelIrPrefixChecker(await decodingConstraints());
  const complete = 'S0 unsupported reason="x"';
  const tokenizer = fixtureTokenizer({ 0: '', 1: '"', 2: complete, 3: 'S0 unsupported reason="x', 4: '\n' });

  const eosProcessor = createJsonLogitsProcessor(tokenizer, {
    promptTokens: 0, eosTokenIds: [0], checkPrefix: check,
  });
  const eosScores = logits([1, 9, 8, 7]);
  eosProcessor([[2n]], eosScores);
  assert.equal(eosScores.data[0], 0);
  assert.equal(eosScores.data[1], -Infinity);

  const multilineScores = logits([8, -Infinity, -Infinity, -Infinity, 9, -Infinity]);
  const createHeaderTokenizer = fixtureTokenizer({ 0: '', 4: '\n', 5: 'S0 create' });
  const multilineProcessor = createJsonLogitsProcessor(createHeaderTokenizer, {
    promptTokens: 0, eosTokenIds: [0], checkPrefix: check,
    allowWhitespaceProgress: true, allowCompleteContinuation: true,
  });
  multilineProcessor([[5n]], multilineScores);
  assert.equal(multilineScores.data[4], 0);

  const cancelled = createJsonLogitsProcessor(tokenizer, {
    promptTokens: 0, eosTokenIds: [0], checkPrefix: check, isCancelled: () => true,
  });
  const cancelledScores = logits([-3, 9, 8, 7]);
  cancelled([[3n]], cancelledScores);
  assert.equal(cancelledScores.data[0], 0);

  const fallback = createJsonLogitsProcessor(tokenizer, {
    promptTokens: 0, eosTokenIds: [0], checkPrefix: check, fallbackTokens: [1], maxCandidateChecks: 1,
  });
  const fallbackScores = logits([-Infinity, -Infinity, -Infinity, -Infinity]);
  fallback([[3n]], fallbackScores);
  assert.equal(fallbackScores.data[1], 0);
  assert.equal(fallback.stats.fallbackRecoveries, 1);

  const newlineFallback = createJsonLogitsProcessor(createHeaderTokenizer, {
    promptTokens: 0, eosTokenIds: [0], checkPrefix: check, fallbackTokens: [4], maxCandidateChecks: 1,
    allowWhitespaceProgress: true, allowCompleteContinuation: true,
  });
  const newlineScores = logits(Array(6).fill(-Infinity));
  newlineFallback([[5n]], newlineScores);
  assert.equal(newlineScores.data[4], 0);
  assert.equal(newlineFallback.stats.fallbackRecoveries, 1);
});
