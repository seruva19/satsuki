import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  MODEL_IR_VERSION,
  lowerModelIr,
  parseModelIr,
  serializeModelIr,
} from '@satsuki/compiler/compiler/model-ir.js';

const fixtureUrl = new URL('./fixtures/capabilities-gauge.json', import.meta.url);

async function capabilities() {
  const value = JSON.parse(await readFile(fixtureUrl, 'utf8'));
  const payloadType = { type: 'null', required: false };
  value.types.gauge.events.action = { event: 'activate', payloadType };
  value.actions.save = { event: 'activate', payloadType };
  const optionalString = { type: 'string', required: false };
  const optionalScalar = { type: ['string', 'number', 'boolean', 'null'], required: false };
  value.types.tabs = {
    version: 1, description: 'Tabs', generation: true, lowering: 'identity', children: 'none', repeat: false,
    properties: {
      items: { type: 'array', required: false, items: {
        type: ['string', 'number', 'boolean', 'object'], required: false,
        properties: { label: optionalString, value: optionalScalar, key: optionalString }, additionalProperties: false,
      } },
      value: optionalScalar,
    },
    bindings: {}, events: {},
  };
  value.types.timeline = {
    version: 1, description: 'Timeline', generation: true, lowering: 'identity', children: 'none', repeat: false,
    properties: {
      items: { type: 'array', required: false, items: {
        type: 'object', required: false,
        properties: { title: optionalString, time: optionalString, status: optionalString }, additionalProperties: false,
      } },
    },
    bindings: {}, events: {},
  };
  return value;
}

const currentSpec = {
  version: '1',
  root: {
    id: 'root', type: 'column', children: [
      { id: 'load', type: 'gauge', label: 'Load', value: 42, max: 100 },
    ],
  },
};

test('S0 create parses semantic markers, serializes canonically, and lowers with request catalog identity', async () => {
  const source = [
    'S0 create title="Telemetry" layout="column"',
    '+ gauge #load action=!save label="Load" bind=&metrics.load',
  ].join('\n');
  const parsed = parseModelIr(source);
  assert.equal(parsed.version, MODEL_IR_VERSION);
  assert.deepEqual(parsed.plan.items[0].props.bind, { kind: 'binding', value: 'metrics.load' });
  assert.deepEqual(parsed.plan.items[0].props.action, { kind: 'action', value: 'save' });
  assert.equal(serializeModelIr(parsed), [
    'S0 create layout="column" title="Telemetry"',
    '+ gauge #load action=!save bind=&metrics.load label="Load"',
  ].join('\n'));

  const caps = await capabilities();
  const lowered = lowerModelIr(parsed, { capabilities: caps });
  assert.deepEqual(lowered, {
    version: 'satsuki-response/1',
    kind: 'create',
    catalog: { id: 'gauge-fixture', revision: 1 },
    plan: {
      op: 'create', layout: 'column', title: 'Telemetry',
      items: [{ type: 'gauge', id: 'load', action: 'save', bind: 'metrics.load', label: 'Load' }],
    },
  });
});

test('S0 escapes structural property names and preserves literal items with JSON plan parity', async () => {
  const source = [
    'S0 create layout="column"',
    '+ tabs #views ["items"]=[{"key":"summary","label":"Summary"},{"key":"details","label":"Details"}] value="summary"',
    '+ timeline #history ["items"]=[{"status":"success","time":"Now","title":"Loaded"}]',
  ].join('\n');
  const caps = await capabilities();
  const parsed = parseModelIr(source);
  assert.deepEqual(parsed.plan.items[0].props.items, { kind: 'literal', value: [
    { key: 'summary', label: 'Summary' }, { key: 'details', label: 'Details' },
  ] });
  assert.deepEqual(parsed.plan.items[0].items, []);
  assert.equal(serializeModelIr(parsed), source);

  const plan = {
    op: 'create', layout: 'column', items: [
      { type: 'tabs', id: 'views', items: [
        { key: 'summary', label: 'Summary' }, { key: 'details', label: 'Details' },
      ], value: 'summary' },
      { type: 'timeline', id: 'history', items: [
        { status: 'success', time: 'Now', title: 'Loaded' },
      ] },
    ],
  };
  assert.equal(serializeModelIr(plan, { capabilities: caps }), source);
  assert.deepEqual(lowerModelIr(source, { capabilities: caps }).plan, plan);
  assert.throws(() => parseModelIr('S0 create\n+ tabs items=[]'), { code: 'forbidden_property' });

  const tabsSpec = { version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'views', type: 'tabs', items: ['Old'] },
  ] } };
  const edit = { op: 'edit', actions: [
    { action: 'set', target: { id: 'views' }, props: { items: ['Summary', 'Details'] } },
  ] };
  const editSource = 'S0 edit\nset #views ["items"]=["Summary","Details"]';
  assert.equal(serializeModelIr(edit, { capabilities: caps, currentSpec: tabsSpec }), editSource);
  assert.deepEqual(lowerModelIr(editSource, { capabilities: caps, currentSpec: tabsSpec }).plan, edit);
  assert.throws(() => parseModelIr('S0 edit\nset #views items=[]'), { code: 'forbidden_property' });
});

test('S0 edit lowers every exact-id action to canonical Plan IR and validates sequential topology', async () => {
  const source = [
    'S0 edit',
    'set #load max=120',
    'unset #load ["max"]',
    'add #root after=#load',
    '  + gauge #spare label="Spare" value=4',
    'move #spare parent=#root before=#load',
    'replace #spare',
    '  + column #replacement',
    'remove #replacement',
  ].join('\n');
  const caps = await capabilities();
  const lowered = lowerModelIr(source, { capabilities: caps, currentSpec });
  assert.equal(lowered.kind, 'edit');
  assert.deepEqual(lowered.plan, {
    op: 'edit',
    actions: [
      { action: 'set', target: { id: 'load' }, props: { max: 120 } },
      { action: 'unset', target: { id: 'load' }, properties: ['max'] },
      { action: 'add', parent: { id: 'root' }, items: [{ type: 'gauge', id: 'spare', label: 'Spare', value: 4 }], afterId: 'load' },
      { action: 'move', target: { id: 'spare' }, parent: { id: 'root' }, beforeId: 'load' },
      { action: 'replace', target: { id: 'spare' }, item: { type: 'column', id: 'replacement' } },
      { action: 'remove', target: { id: 'replacement' } },
    ],
  });
  assert.equal(serializeModelIr(parseModelIr(source)), source);
});

test('unsupported and ambiguous outcomes gain a request-bound canonical envelope', async () => {
  const caps = await capabilities();
  assert.deepEqual(lowerModelIr('S0 unsupported reason="No qualified chart"', { capabilities: caps }), {
    version: 'satsuki-response/1', kind: 'unsupported', catalog: { id: 'gauge-fixture', revision: 1 }, reason: 'No qualified chart',
  });
  assert.deepEqual(lowerModelIr('S0 ambiguous candidates=["load"] question="Which gauge?"', { capabilities: caps, currentSpec }), {
    version: 'satsuki-response/1', kind: 'ambiguous', catalog: { id: 'gauge-fixture', revision: 1 }, question: 'Which gauge?', candidates: ['load'],
  });
});

test('descriptor validation is generic and semantic markers are mandatory for bindings and actions', async () => {
  const caps = await capabilities();
  assert.throws(() => lowerModelIr('S0 create\n+ gauge bind="metrics.load"', { capabilities: caps }), { code: 'binding_marker_required' });
  assert.throws(() => lowerModelIr('S0 create\n+ gauge action="save"', { capabilities: caps }), { code: 'action_marker_required' });
  assert.throws(() => lowerModelIr('S0 create\n+ invented value=1', { capabilities: caps }), { code: 'unsupported_type' });
  assert.throws(() => lowerModelIr('S0 create\n+ gauge bind=&missing.path', { capabilities: caps }), { code: 'unknown_binding' });
});

test('parser rejects loose selectors, duplicate JSON keys, malformed indentation, and unknown action fields', () => {
  assert.throws(() => parseModelIr('S0 edit\nremove gauge'), { code: 'exact_id_required' });
  assert.throws(() => parseModelIr('S0 create\n+ gauge config={"x":1,"x":2}'), { code: 'duplicate_key' });
  assert.throws(() => parseModelIr('S0 create\n + gauge value=1'), { code: 'invalid_indent' });
  assert.throws(() => parseModelIr('S0 edit\nmove #load parent=#root mystery=#x'), { code: 'unknown_property' });
});

test('canonical Plan IR can be serialized with descriptor-derived semantic markers', async () => {
  const caps = await capabilities();
  const plan = { op: 'create', layout: 'column', items: [{ type: 'gauge', label: 'Load', bind: 'metrics.load', action: 'save' }] };
  const text = serializeModelIr(plan, { capabilities: caps });
  assert.equal(text, 'S0 create layout="column"\n+ gauge action=!save bind=&metrics.load label="Load"');
  assert.deepEqual(lowerModelIr(text), plan);
});

test('canonical edit serialization tracks descriptors for nodes added earlier in the action sequence', async () => {
  const caps = await capabilities();
  const plan = { op: 'edit', actions: [
    { action: 'add', parent: { id: 'root' }, items: [{ type: 'gauge', id: 'new', label: 'New' }] },
    { action: 'set', target: { id: 'new' }, props: { bind: 'metrics.load', action: 'save' } },
  ] };
  const text = serializeModelIr(plan, { capabilities: caps, currentSpec });
  assert.equal(text, [
    'S0 edit',
    'add #root',
    '  + gauge #new label="New"',
    'set #new action=!save bind=&metrics.load',
  ].join('\n'));
  assert.deepEqual(lowerModelIr(text, { capabilities: caps, currentSpec }).plan, plan);
});
