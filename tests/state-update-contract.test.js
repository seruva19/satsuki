import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createSatsukiUi } from '../src/library/index.js';

test('facade state patches define array replacement, detached updaters and explicit deletion', async () => {
  const dom = new JSDOM('<main></main>');
  const ui = createSatsukiUi({
    target: dom.window.document.querySelector('main'),
    state: { items: ['a'], profile: { name: 'Ada', retained: true } },
  });
  const snapshots = [];
  const unsubscribe = ui.subscribe((snapshot) => snapshots.push(snapshot));
  try {
    ui.setState((previous) => {
      previous.items.push('b');
      previous.profile.name = 'Grace';
      return { items: previous.items, profile: previous.profile };
    });
    assert.deepEqual(ui.getState(), { items: ['a', 'b'], profile: { name: 'Grace', retained: true } });

    const last = snapshots.at(-1);
    last.state.items.push('outside');
    assert.deepEqual(ui.getState().items, ['a', 'b'], 'subscriber snapshots must be detached');

    assert.equal(ui.deleteState('profile.name'), true);
    assert.deepEqual(ui.getState().profile, { retained: true });
    assert.equal(ui.deleteState('profile.name'), false);

    const before = ui.getState();
    ui.setState(() => undefined);
    assert.deepEqual(ui.getState(), before);
    assert.throws(() => ui.setState([]), /plain object/);
    assert.throws(() => ui.setState(new Date()), /plain object/);
    assert.throws(() => ui.setState(() => 1), /plain object/);
    assert.throws(() => ui.setState(() => Promise.resolve({ items: [] })), /plain object/);
  } finally {
    unsubscribe();
    await ui.destroy();
    dom.window.close();
  }
});
