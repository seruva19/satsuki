import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createRenderer, validateSpec, sanitizeSpec } from '../src/library/index.js';
import { ComponentCatalog } from '../src/library/index.js';
import { createSatsukiPrefixChecker } from '../src/inference/satsuki-prefix.js';
import { createJsonLogitsProcessor } from '../src/inference/json-decoding.js';
import { buildUIConstraints } from '../src/inference/ui-constraints.js';
import { createDefaultCatalog, buildCapabilitySnapshot } from '../src/library/index.js';

test('validateSpec approves itemTemplate on list and table with item-scoped bindings', () => {
  const spec = {
    version: '1',
    root: {
      type: 'card',
      id: 'main-card',
      children: [
        {
          type: 'list',
          id: 'task-list',
          bind: 'tasks',
          itemTemplate: {
            id: 'task-item',
            type: 'row',
            children: [
              { id: 'task-title', type: 'text', bind: 'title' },
              { id: 'task-status', type: 'badge', bind: 'status' },
            ],
          },
        },
        {
          type: 'table',
          id: 'user-table',
          bind: 'users',
          columns: ['Name', 'Role'],
          itemTemplate: {
            id: 'user-row-card',
            type: 'card',
            children: [
              { id: 'user-name', type: 'heading', bind: 'name' },
            ],
          },
        },
      ],
    },
  };
  const context = {
    data: {
      tasks: [
        { id: 1, title: 'Buy milk', status: 'pending' },
        { id: 2, title: 'Write tests', status: 'done' },
      ],
      users: [
        { id: 101, name: 'Alice', role: 'admin' },
      ],
    },
  };
  const res = validateSpec(spec, context);
  assert.equal(res.valid, true, res.errors?.join('; '));
});

test('validateSpec rejects itemTemplate on non-collection components or non-object template', () => {
  const badSpec1 = {
    version: '1',
    root: {
      id: 'btn',
      type: 'button',
      label: 'Click',
      itemTemplate: { id: 'x', type: 'text' },
    },
  };
  const res1 = validateSpec(badSpec1);
  assert.equal(res1.valid, false);
  assert.match(res1.errors.join('; '), /itemTemplate.*unknown property/);

  const badSpec2 = {
    version: '1',
    root: {
      id: 'list',
      type: 'list',
      bind: 'items',
      itemTemplate: 'not-an-object',
    },
  };
  const res2 = validateSpec(badSpec2, { data: { items: [] } });
  assert.equal(res2.valid, false);
  assert.match(res2.errors.join('; '), /itemTemplate.*node must be an object/);
});

test('sanitizeSpec preserves scoped bindings inside itemTemplate', () => {
  const spec = {
    version: '1',
    root: {
      id: 'list',
      type: 'list',
      bind: 'items',
      itemTemplate: {
        id: 'row-tpl',
        type: 'row',
        children: [
          { id: 'title-node', type: 'text', bind: 'productName' },
        ],
      },
    },
  };
  // 'productName' is not in global state/data, but should NOT be stripped by sanitizeSpec
  sanitizeSpec(spec, { data: { items: [{ productName: 'Keyboard' }] } });
  assert.equal(spec.root.itemTemplate.children[0].bind, 'productName');
});

test('renderer mounts list with itemTemplate and scoped data correctly', () => {
  const dom = new JSDOM('<div id="app"></div>');
  const target = dom.window.document.getElementById('app');
  const data = {
    todos: [
      { id: 't1', title: 'Buy milk', priority: 'high' },
      { id: 't2', title: 'Call Alice', priority: 'low' },
    ],
  };

  const renderer = createRenderer(target, {
    data,
    document: dom.window.document,
  });

  const spec = {
    version: '1',
    root: {
      id: 'todo-list',
      type: 'list',
      bind: 'todos',
      itemTemplate: {
        id: 'todo-row',
        type: 'row',
        children: [
          { id: 'todo-title', type: 'text', bind: 'title' },
          { id: 'todo-badge', type: 'badge', bind: 'priority' },
        ],
      },
    },
  };

  renderer.render(spec);

  const items = target.querySelectorAll('li.satsuki-template-item');
  assert.equal(items.length, 2);

  // Check first item content
  const firstText = items[0].querySelector('.satsuki-text');
  const firstBadge = items[0].querySelector('.satsuki-badge');
  assert.equal(firstText.textContent, 'Buy milk');
  assert.equal(firstBadge.textContent, 'high');

  // Check second item content
  const secondText = items[1].querySelector('.satsuki-text');
  const secondBadge = items[1].querySelector('.satsuki-badge');
  assert.equal(secondText.textContent, 'Call Alice');
  assert.equal(secondBadge.textContent, 'low');
});

test('renderer updates reactive list with itemTemplate when state changes', () => {
  const dom = new JSDOM('<div id="app"></div>');
  const target = dom.window.document.getElementById('app');
  const state = {
    articles: [
      { slug: 'intro', title: 'Getting Started' },
    ],
  };

  const renderer = createRenderer(target, {
    state,
    document: dom.window.document,
  });

  const spec = {
    version: '1',
    root: {
      id: 'art-list',
      type: 'list',
      bind: 'articles',
      itemTemplate: {
        id: 'art-heading',
        type: 'heading',
        bind: 'title',
      },
    },
  };

  renderer.render(spec);
  assert.equal(target.querySelectorAll('li.satsuki-template-item').length, 1);
  assert.equal(target.querySelector('h2').textContent, 'Getting Started');

  // Mutate state via reactive setState
  renderer.setState('articles', [
    { slug: 'intro', title: 'Getting Started' },
    { slug: 'adv', title: 'Advanced Satsuki' },
  ]);

  const headings = target.querySelectorAll('h2');
  assert.equal(headings.length, 2);
  assert.equal(headings[0].textContent, 'Getting Started');
  assert.equal(headings[1].textContent, 'Advanced Satsuki');
});

test('createSatsukiPrefixChecker accepts itemTemplate syntax and dynamic catalog types', () => {
  const catalog = createDefaultCatalog();
  catalog.register('custom-card', {
    mount(node, context) { return context.document.createElement('div'); },
    properties: ['customProp', 'children'],
    isContainer: true,
    descriptor: { version: 1, description: 'Custom container', generation: true, lowering: 'identity',
      children: 'ordered', repeat: false, bindings: {}, events: {}, properties: { customProp: { type: 'string', required: false } } },
  });

  const listAdapter = catalog.get('list');
  catalog.register('list', listAdapter, { ...listAdapter.descriptor, generation: true });
  const checker = createSatsukiPrefixChecker(buildUIConstraints({
    capabilities: buildCapabilitySnapshot({ catalog, data: { tasks: [{ customItemTitle: 'Test' }] } }), format: 'satsuki-ast/1',
  }));

  // Valid prefix with custom component and itemTemplate
  const validSpec = JSON.stringify({
    version: '1',
    root: {
      id: 'custom-root',
      type: 'custom-card',
      children: [
        {
          id: 'list-1',
          type: 'list',
          bind: 'tasks',
          itemTemplate: {
            id: 'item-text',
            type: 'text',
            bind: 'customItemTitle',
          },
        },
      ],
    },
  });

  const res = checker(validSpec);
  assert.equal(res.valid, true);
  assert.equal(res.complete, true);
  for (let index = 0; index <= validSpec.length; index += 1) {
    assert.equal(checker(validSpec.slice(0, index)).valid, true, `template prefix ${index}`);
  }

  const unsafe = JSON.parse(validSpec);
  unsafe.root.children[0].itemTemplate.bind = '__proto__.customItemTitle';
  assert.equal(checker(JSON.stringify(unsafe)).valid, false);
});

test('createJsonLogitsProcessor successfully avoids dead-ends with fallbackTokens', () => {
  // Vocabulary has: 0: eos, 1: special, 2: '{"version":"1","root":{"id":"b","type":"button",', 3: 'bad_token', 4: '"label":"Ok"}}'
  const tokens = ['', '', '{"version":"1","root":{"id":"b","type":"button",', 'bad_token', '"label":"Ok"}}'];
  const tokenizer = {
    all_special_ids: [0, 1],
    decode(ids) { return ids.map((id) => tokens[Number(id)] ?? '').join(''); },
  };

  const processor = createJsonLogitsProcessor(tokenizer, {
    promptTokens: 1,
    eosTokenIds: [0],
    fallbackTokens: [4],
  });

  // Candidate logits: model ranks token 3 (bad_token) highest (+50), but it's invalid syntax
  const scores = [-Infinity, -Infinity, -Infinity, 50, -Infinity];
  const logits = { dims: [1, 1, 5], data: Float32Array.from(scores) };

  // Step 1: Input has prompt token 99 and token 2.
  const chosen = processor([[99n, 2n]], logits);
  const permitted = Array.from(chosen.data).findIndex((s) => s === 0);
  assert.equal(permitted, 4); // Picked fallback token 4
  assert.equal(processor.stats.fallbackRecoveries, 1);
});
