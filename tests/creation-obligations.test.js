import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreCreation } from '../training/benchmarks/creation-obligations.mjs';

test('numeric-looking keys outside array indices cannot disappear during cloning', () => {
  const values = [];
  values['4294967295'] = 'must not be ignored';
  assert.throws(() => scoreCreation({ type: 'Widget', props: { values } }, null), /non-index/);
});

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function exactTree() {
  return {
    type: 'App',
    children: [
      {
        type: 'Card',
        props: { title: 'Main' },
        children: [
          { type: 'Heading', props: { text: 'Welcome' } },
          { type: 'Button', props: { label: 'Save' }, on: { click: 'save' } },
          { type: 'Input', props: { label: 'Name', disabled: false, max: 0, placeholder: '' }, bind: { value: 'name' } }
        ]
      }
    ]
  };
}

test('exact gold all1 including ordinary root with no optional fields', () => {
  const simple = { type: 'Root' };
  const simpleResult = scoreCreation(simple, { type: 'Root' });
  assert.equal(simpleResult.wholeInterface, true);
  for (const k of Object.keys(simpleResult.categories)) assert.equal(simpleResult.categories[k].f1, 1);

  const gold = exactTree();
  const result = scoreCreation(gold, clone(gold));
  for (const k of ['nodes', 'parents', 'properties', 'bindings', 'actions', 'order']) {
    assert.deepEqual(result.categories[k], { tp: result.categories[k].tp, fp: 0, fn: 0, precision: 1, recall: 1, f1: 1 });
  }
  assert.equal(result.categories.nodes.tp, 5);
  assert.equal(result.categories.parents.tp, 5);
  assert.equal(result.categories.properties.tp, 7);
  assert.equal(result.categories.bindings.tp, 1);
  assert.equal(result.categories.actions.tp, 1);
  assert.equal(result.categories.order.tp, 3);
  assert.equal(result.wholeInterface, true);
});

test('null prediction yields zero predicted obligations but no malformed perfection', () => {
  const result = scoreCreation(exactTree(), null);
  assert.equal(result.wholeInterface, false);
  assert.deepEqual(result.categories.nodes, { tp: 0, fp: 0, fn: 5, precision: 0, recall: 0, f1: 0 });
  assert.deepEqual(result.categories.parents, { tp: 0, fp: 0, fn: 5, precision: 0, recall: 0, f1: 0 });
  assert.deepEqual(result.categories.properties, { tp: 0, fp: 0, fn: 7, precision: 0, recall: 0, f1: 0 });
  assert.deepEqual(result.categories.bindings, { tp: 0, fp: 0, fn: 1, precision: 0, recall: 0, f1: 0 });
  assert.deepEqual(result.categories.actions, { tp: 0, fp: 0, fn: 1, precision: 0, recall: 0, f1: 0 });
  assert.deepEqual(result.categories.order, { tp: 0, fp: 0, fn: 3, precision: 0, recall: 0, f1: 0 });
});

test('missing heading does not shift later button input correspondence', () => {
  const pred = {
    type: 'App',
    children: [
      {
        type: 'Card',
        props: { title: 'Main' },
        children: [
          { type: 'Button', props: { label: 'Save' }, on: { click: 'save' } },
          { type: 'Input', props: { label: 'Name', disabled: false, max: 0, placeholder: '' }, bind: { value: 'name' } }
        ]
      }
    ]
  };
  const result = scoreCreation(exactTree(), pred);
  assert.equal(result.categories.nodes.tp, 4);
  assert.equal(result.categories.nodes.fn, 1);
  assert.equal(result.categories.nodes.fp, 0);
  assert.equal(result.categories.bindings.tp, 1);
  assert.equal(result.categories.bindings.fn, 0);
  assert.equal(result.categories.actions.tp, 1);
  assert.equal(result.categories.actions.fn, 0);
  assert.equal(result.categories.properties.fn, 1);
  assert.equal(result.categories.order.fn, 2);
});

test('changed explicit false zero empty string values count as changed not omitted', () => {
  const pred = exactTree();
  pred.children[0].children[2].props.disabled = true;
  pred.children[0].children[2].props.max = 1;
  pred.children[0].children[2].props.placeholder = 'x';
  const result = scoreCreation(exactTree(), pred);
  assert.equal(result.categories.properties.tp, 4);
  assert.equal(result.categories.properties.fn, 3);
  assert.equal(result.categories.properties.fp, 3);
});

test('omitted properties are missing facts only', () => {
  const pred = exactTree();
  delete pred.children[0].children[2].props.disabled;
  delete pred.children[0].children[2].props.max;
  delete pred.children[0].children[2].props.placeholder;
  const result = scoreCreation(exactTree(), pred);
  assert.equal(result.categories.properties.tp, 4);
  assert.equal(result.categories.properties.fn, 3);
  assert.equal(result.categories.properties.fp, 0);
});

test('extra node contributes node fp parent fp property fp and order fp', () => {
  const pred = exactTree();
  pred.children[0].children.push({ type: 'Text', props: { text: 'Extra' } });
  const result = scoreCreation(exactTree(), pred);
  assert.equal(result.categories.nodes.tp, 5);
  assert.equal(result.categories.nodes.fp, 1);
  assert.equal(result.categories.nodes.fn, 0);
  assert.equal(result.categories.parents.fp, 1);
  assert.equal(result.categories.properties.fp, 1);
  assert.equal(result.categories.order.fp, 3);
});

test('wrong type does not align incompatibly and facts are not borrowed across types', () => {
  const pred = exactTree();
  pred.children[0].children[1] = { type: 'Link', props: { label: 'Save' }, on: { click: 'save' } };
  const result = scoreCreation(exactTree(), pred);
  assert.equal(result.categories.nodes.tp, 4);
  assert.equal(result.categories.nodes.fn, 1);
  assert.equal(result.categories.nodes.fp, 1);
  assert.equal(result.categories.actions.tp, 0);
  assert.equal(result.categories.actions.fn, 1);
  assert.equal(result.categories.actions.fp, 1);
  assert.equal(result.categories.properties.fn, 1);
  assert.equal(result.categories.properties.fp, 1);
});

test('reordered siblings fail order while preserving other aligned facts', () => {
  const pred = exactTree();
  const kids = pred.children[0].children;
  pred.children[0].children = [kids[2], kids[1], kids[0]];
  const result = scoreCreation(exactTree(), pred);
  assert.equal(result.categories.nodes.tp, 5);
  assert.equal(result.categories.order.tp, 0);
  assert.equal(result.categories.order.fn, 3);
  assert.equal(result.categories.order.fp, 3);
  assert.equal(result.categories.bindings.tp, 1);
  assert.equal(result.categories.actions.tp, 1);
});

test('moving a control between cards fails parent obligations', () => {
  const gold = {
    type: 'Board',
    children: [
      { type: 'Card', props: { title: 'A' }, children: [{ type: 'Button', props: { label: 'Run' }, on: { click: 'run' } }] },
      { type: 'Card', props: { title: 'B' }, children: [] }
    ]
  };
  const pred = {
    type: 'Board',
    children: [
      { type: 'Card', props: { title: 'A' }, children: [] },
      { type: 'Card', props: { title: 'B' }, children: [{ type: 'Button', props: { label: 'Run' }, on: { click: 'run' } }] }
    ]
  };
  const result = scoreCreation(gold, pred);
  assert.equal(result.categories.nodes.tp, 4);
  assert.equal(result.categories.parents.tp, 3);
  assert.equal(result.categories.parents.fn, 1);
  assert.equal(result.categories.parents.fp, 1);
});

test('swapped binding and action ownership fails those categories', () => {
  const gold = {
    type: 'Root',
    children: [
      { type: 'Button', props: { label: 'Commit' }, on: { click: 'commit' } },
      { type: 'Input', props: { label: 'Commit' }, bind: { value: 'commit' } }
    ]
  };
  const pred = {
    type: 'Root',
    children: [
      { type: 'Button', props: { label: 'Commit' }, bind: { value: 'commit' } },
      { type: 'Input', props: { label: 'Commit' }, on: { click: 'commit' } }
    ]
  };
  const result = scoreCreation(gold, pred);
  assert.equal(result.categories.bindings.tp, 0);
  assert.equal(result.categories.bindings.fn, 1);
  assert.equal(result.categories.bindings.fp, 1);
  assert.equal(result.categories.actions.tp, 0);
  assert.equal(result.categories.actions.fn, 1);
  assert.equal(result.categories.actions.fp, 1);
});

test('duplicate label instances produce deterministic repeated results and ambiguity note', () => {
  const gold = {
    type: 'Root',
    children: [
      { type: 'Button', props: { label: 'Go' } },
      { type: 'Button', props: { label: 'Go' } }
    ]
  };
  const pred = clone(gold);
  const a = scoreCreation(gold, pred);
  const b = scoreCreation(gold, pred);
  assert.deepEqual(a, b);
  assert.equal(a.alignment.ambiguous, true);
});

test('object key insertion order is immaterial', () => {
  const gold = { type: 'Widget', props: { a: 1, b: 2, c: [3, 4] } };
  const pred1 = { type: 'Widget', props: { c: [3, 4], b: 2, a: 1 } };
  const pred2 = { type: 'Widget', props: { b: 2, a: 1, c: [3, 4] } };
  assert.deepEqual(scoreCreation(gold, pred1), scoreCreation(gold, pred2));
  assert.equal(scoreCreation(gold, pred1).wholeInterface, true);
});

test('malformed input cycle depth nodecount and accessor restrictions reject', () => {
  assert.throws(() => scoreCreation(null, null), /goldRoot/);
  assert.throws(() => scoreCreation({ type: 'X', extra: true }, null), /unknown field/);

  const cyc = { type: 'X' };
  cyc.children = [cyc];
  assert.throws(() => scoreCreation(cyc, null), /cycle|shared/);

  const sharedLeaf = { type: 'Leaf' };
  const shared = { type: 'Root', children: [sharedLeaf, sharedLeaf] };
  assert.throws(() => scoreCreation(shared, null), /shared/);

  let deep = { type: 'N' };
  for (let i = 0; i < 65; i++) deep = { type: 'N', children: [deep] };
  assert.throws(() => scoreCreation(deep, null), /depth/);

  const wide = { type: 'N', children: [] };
  for (let i = 0; i < 128; i++) wide.children.push({ type: 'C' + i });
  assert.throws(() => scoreCreation(wide, null), /nodes/);

  const withGetter = { type: 'G' };
  Object.defineProperty(withGetter, 'props', { enumerable: true, get() { return {}; } });
  assert.throws(() => scoreCreation(withGetter, null), /getter/);
});

test('normalizeNode applies symmetrically and inputs are not mutated', () => {
  const gold = { type: 'Button', props: { title: 'OK' } };
  const pred = { type: 'Button', props: { label: 'OK' } };
  const goldBefore = clone(gold);
  const predBefore = clone(pred);
  const result = scoreCreation(gold, pred, {
    normalizeNode(node) {
      const props = node.props ? { ...node.props } : {};
      if (!Object.prototype.hasOwnProperty.call(props, 'label') && Object.prototype.hasOwnProperty.call(props, 'title')) {
        props.label = props.title;
        delete props.title;
      }
      return { ...node, props };
    }
  });
  assert.equal(result.alignment.appliedNormalization, true);
  assert.equal(result.categories.properties.f1, 1);
  assert.deepEqual(gold, goldBefore);
  assert.deepEqual(pred, predBefore);
});

test('no mutation on ordinary scoring', () => {
  const gold = exactTree();
  const pred = exactTree();
  const goldBefore = clone(gold);
  const predBefore = clone(pred);
  scoreCreation(gold, pred);
  assert.deepEqual(gold, goldBefore);
  assert.deepEqual(pred, predBefore);
});

test('same-type global matching prefers anchor with extra property and local ties remain ambiguous', () => {
  const gold = {
    type: 'Root',
    children: [
      { type: 'Button', props: { label: 'Go' } },
      { type: 'Button', props: { label: 'Go', title: 'Primary' } }
    ]
  };
  const pred = {
    type: 'Root',
    children: [
      { type: 'Button', props: { label: 'Go', title: 'Primary' } },
      { type: 'Button', props: { label: 'Go' } }
    ]
  };
  const result = scoreCreation(gold, pred);
  assert.equal(result.wholeInterface, false);
  assert.equal(result.categories.properties.tp, 3);
  assert.equal(result.categories.properties.fn, 0);
  assert.equal(result.categories.order.fn, 1);
  assert.equal(result.categories.order.fp, 1);
  assert.equal(result.alignment.ambiguous, true);
});

test('cloneJson preserves own __proto__ payload value safely', () => {
  const props = Object.create(null);
  props['__proto__'] = { safe: true };
  const gold = { type: 'Widget', props };
  const pred = { type: 'Widget', props: clone(props) };
  const result = scoreCreation(gold, pred);
  assert.equal(result.wholeInterface, true);
});

test('nested invalid json-like values reject', () => {
  assert.throws(() => scoreCreation({ type: 'X', props: { nested: [NaN] } }, null), /finite numbers/);
  assert.throws(() => scoreCreation({ type: 'X', props: { nested: [Infinity] } }, null), /finite numbers/);
  assert.throws(() => scoreCreation({ type: 'X', props: { nested: [undefined] } }, null), /JSON-serializable/);
  const inner = {};
  inner.self = inner;
  assert.throws(() => scoreCreation({ type: 'X', props: { nested: inner } }, null), /cycle|shared/);
});

test('normalization output validation and traversal bounds reject cycles and growth', () => {
  const gold = { type: 'Root' };
  assert.throws(() => scoreCreation(gold, clone(gold), {
    normalizeNode(node) {
      const out = { ...node };
      out.children = [out];
      return out;
    }
  }), /cycle|shared/);

  assert.throws(() => scoreCreation(gold, clone(gold), {
    normalizeNode(node) {
      return { ...node, children: Array.from({ length: 129 }, () => ({ type: 'Leaf' })) };
    }
  }), /nodes/);
});

test('deep key order and repeated indistinguishable sibling identity stay deterministic', () => {
  const gold = {
    type: 'Root',
    props: { z: 1, a: { y: 2, x: [3, 4] } },
    children: [
      { type: 'Text', props: { text: 'Same' } },
      { type: 'Text', props: { text: 'Same' } },
      { type: 'Text', props: { text: 'Same' } }
    ]
  };
  const pred = {
    type: 'Root',
    props: { a: { x: [3, 4], y: 2 }, z: 1 },
    children: [
      { type: 'Text', props: { text: 'Same' } },
      { type: 'Text', props: { text: 'Same' } },
      { type: 'Text', props: { text: 'Same' } }
    ]
  };
  const a = scoreCreation(gold, pred);
  const b = scoreCreation(gold, pred);
  assert.deepEqual(a, b);
  assert.equal(a.wholeInterface, true);
});
