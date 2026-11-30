import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEditOperations, parseEditOperations } from '../src/library/edit-operations.js';

const context = {
  data: { title: 'Plan', items: ['one'] },
  state: { form: { name: '' } },
  actions: { save() {} },
};

function initialSpec() {
  return {
    version: '1',
    root: {
      id: 'root', type: 'column', children: [
        { id: 'title', type: 'heading', bind: 'title' },
        { id: 'card', type: 'card', children: [
          { id: 'items', type: 'list', bind: 'items' },
          { id: 'save', type: 'button', text: 'Save', action: 'save' },
        ] },
        { id: 'footer', type: 'row', children: [] },
      ],
    },
  };
}

test('parses the strict versioned envelope', () => {
  const parsed = parseEditOperations('{"version":"satsuki-edit/1","ops":[{"op":"remove","id":"x"}]}');
  assert.equal(parsed.ops[0].id, 'x');
  assert.throws(() => parseEditOperations('{'), /invalid edit operations JSON/);
  assert.throws(() => parseEditOperations('{"version":"satsuki-edit\/1","version":"satsuki-edit\/1","ops":[{"op":"remove","id":"x"}]}'), /duplicate JSON property/);
  assert.throws(() => parseEditOperations('{"version":"satsuki-edit\/1","ops":[{"op":"remove","id":"x","id":"y"}]}'), /duplicate JSON property/);
  assert.throws(() => parseEditOperations('{"version":"satsuki-edit\/1","ops":[],"extra":1}'), /unknown property/);
  assert.throws(() => parseEditOperations('{"version":"satsuki-edit\/1","ops":[]}'), /must not be empty/);
  assert.throws(() => parseEditOperations(JSON.stringify({ version: 'satsuki-edit/1', ops: Array.from({ length: 33 }, () => ({ op: 'remove', id: 'x' })) })), /maximum of 32/);
});

test('requires exact IDs and anchors without mutating rejected envelopes', () => {
  const source = initialSpec();
  const snapshot = structuredClone(source);
  for (const id of ['Save', 'button', 'sav']) {
    assert.throws(() => applyEditOperations(source, {
      version: 'satsuki-edit/1', ops: [{ op: 'remove', id }],
    }, context), /unknown node id/);
  }
  for (const anchor of [{ afterId: 'missing' }, { beforeId: 'Save' }, { beforeId: 'save', afterId: 'save' }]) {
    assert.throws(() => applyEditOperations(source, {
      version: 'satsuki-edit/1', ops: [{ op: 'insert', parentId: 'card', ...anchor, node: { id: 'new', type: 'text', text: 'New' } }],
    }, context), /direct child|only one insertion anchor/);
  }
  const envelope = { version: 'satsuki-edit/1', ops: [{ op: 'set', id: 'save', props: { id: 'save', type: 'button', text: 'Changed' } }] };
  const before = structuredClone(envelope);
  assert.throws(() => applyEditOperations(source, envelope, context), /forbidden/);
  assert.deepEqual(envelope, before);
  assert.deepEqual(source, snapshot);
});

test('honors a host operation limit and rejects malformed JSON instead of repairing it', () => {
  assert.throws(() => applyEditOperations(initialSpec(), {
    version: 'satsuki-edit/1', ops: [{ op: 'remove', id: 'title' }, { op: 'remove', id: 'card' }],
  }, { ...context, capabilities: { limits: { maxOperations: 1 } } }), /maximum of 1/);
  assert.throws(() => parseEditOperations('{"version":"satsuki-edit/1","ops":[{"op":"remove","id":"x"}]},{"op":"remove","id":"y"}]}'), /invalid edit operations JSON/);
});

test('applies ordered compound set, move, removal, and insertion edits', () => {
  const source = initialSpec();
  const result = applyEditOperations(source, {
    version: 'satsuki-edit/1',
    ops: [
      { op: 'set', id: 'save', props: { label: 'Publish', text: 'Publish' } },
      { op: 'move', id: 'save', parentId: 'footer' },
      { op: 'remove', id: 'items' },
      { op: 'insert', parentId: 'card', node: { id: 'note', type: 'text', text: 'Ready' } },
      { op: 'move', id: 'footer', parentId: 'root', beforeId: 'card' },
    ],
  }, context);

  assert.deepEqual(result.root.children.map((node) => node.id), ['title', 'footer', 'card']);
  assert.deepEqual(result.root.children[1].children, [
    { id: 'save', type: 'button', text: 'Publish', action: 'save', label: 'Publish' },
  ]);
  assert.deepEqual(result.root.children[2].children, [{ id: 'note', type: 'text', text: 'Ready' }]);
  assert.deepEqual(source, initialSpec());
});

test('uses production context validation for bindings, actions, and type-specific properties', () => {
  assert.throws(() => applyEditOperations(initialSpec(), {
    version: 'satsuki-edit/1', ops: [{ op: 'set', id: 'title', props: { bind: 'missing' } }],
  }, context), /unknown binding/);
  assert.throws(() => applyEditOperations(initialSpec(), {
    version: 'satsuki-edit/1', ops: [{ op: 'set', id: 'save', props: { action: 'missing' } }],
  }, context), /unknown action/);
  assert.throws(() => applyEditOperations(initialSpec(), {
    version: 'satsuki-edit/1', ops: [{ op: 'set', id: 'save', props: { columns: 2 } }],
  }, context), /unknown property/);
});

test('inserts and moves into valid containers whose children field is omitted', () => {
  const source = initialSpec();
  source.root.children.push({ id: 'empty', type: 'card' });
  const snapshot = structuredClone(source);
  const result = applyEditOperations(source, {
    version: 'satsuki-edit/1',
    ops: [
      { op: 'insert', parentId: 'empty', node: { id: 'note', type: 'text', text: 'First' } },
      { op: 'move', id: 'save', parentId: 'empty', beforeId: 'note' },
    ],
  }, context);

  assert.deepEqual(result.root.children.at(-1).children.map((node) => node.id), ['save', 'note']);
  assert.deepEqual(source, snapshot);
  assert.equal(Object.hasOwn(source.root.children.at(-1), 'children'), false);
});

test('rejects unsafe shapes, forbidden set fields, duplicates, invalid anchors, roots, and cycles atomically', () => {
  const source = initialSpec();
  const snapshot = structuredClone(source);
  const bad = [
    [{ op: 'set', id: 'save', props: { id: 'changed' } }, /forbidden/],
    [{ op: 'set', id: 'save', props: { children: null } }, /forbidden/],
    [{ op: 'insert', parentId: 'card', node: { id: 'title', type: 'text', text: 'duplicate' } }, /duplicate id/],
    [{ op: 'insert', parentId: 'title', node: { id: 'new', type: 'text', text: 'x' } }, /not a container/],
    [{ op: 'move', id: 'save', parentId: 'footer', beforeId: 'title' }, /not a direct child/],
    [{ op: 'remove', id: 'root' }, /root node cannot be removed/],
    [{ op: 'move', id: 'card', parentId: 'card' }, /cycle/],
    [{ op: 'remove', id: 'missing' }, /unknown node id/],
  ];
  for (const [operation, expected] of bad) {
    assert.throws(() => applyEditOperations(source, { version: 'satsuki-edit/1', ops: [operation] }, context), expected);
    assert.deepEqual(source, snapshot);
  }

  const polluted = JSON.parse('{"version":"satsuki-edit/1","ops":[{"op":"set","id":"save","props":{"__proto__":"x"}}]}');
  assert.throws(() => applyEditOperations(source, polluted, context), /forbidden/);
  assert.equal({}.x, undefined);
});

test('validates initial and every intermediate spec and rejects final canonical no-ops', () => {
  const invalid = initialSpec();
  invalid.root.children[0].bind = 'missing';
  assert.throws(() => applyEditOperations(invalid, {
    version: 'satsuki-edit/1', ops: [{ op: 'remove', id: 'title' }],
  }, context), /initial spec is invalid/);

  assert.throws(() => applyEditOperations(initialSpec(), {
    version: 'satsuki-edit/1',
    ops: [
      { op: 'insert', parentId: 'card', node: { id: 'temporary', type: 'text', bind: 'missing' } },
      { op: 'remove', id: 'temporary' },
    ],
  }, context), /result after operation 0 is invalid/);

  assert.throws(() => applyEditOperations(initialSpec(), {
    version: 'satsuki-edit/1', ops: [{ op: 'set', id: 'save', props: { text: 'Save' } }],
  }, context), /canonical no-op/);
});
