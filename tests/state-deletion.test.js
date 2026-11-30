import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { deletePath, resolvePath } from '@satsuki/ir';
import { createSatsukiUi } from 'satsuki-ui/library/index.js';
import { createSatsuki } from 'satsuki-ui';

test('deletePath deletes only existing own paths and rejects unsafe paths', () => {
  const state = { profile: { nickname: 'Ada' }, nullable: null };
  assert.equal(deletePath(state, 'profile.nickname'), true);
  assert.deepEqual(resolvePath(state, 'profile.nickname'), { found: false, value: undefined });
  assert.equal(deletePath(state, 'profile.nickname'), false);
  assert.equal(deletePath(state, 'profile.missing.child'), false);
  assert.equal(deletePath(state, '__proto__.polluted'), false);
  assert.equal(deletePath(state, 'constructor.prototype.polluted'), false);
  assert.equal({}.polluted, undefined);
  assert.equal(deletePath(state, 'nullable.child'), false);
});

test('UI and one-install facade expose explicit observable state deletion', async () => {
  const dom = new JSDOM('<div id="ui"></div><div id="sdk"></div>');
  const ui = createSatsukiUi({
    target: dom.window.document.getElementById('ui'),
    state: { profile: { nickname: 'Ada' }, retained: true },
  });
  let uiNotifications = 0;
  ui.subscribe(() => { uiNotifications += 1; });
  const before = ui.getRevisions().stateRevision;
  assert.equal(ui.deleteState('profile.nickname'), true);
  assert.deepEqual(ui.getState(), { profile: {}, retained: true });
  assert.equal(ui.getRevisions().stateRevision, before + 1);
  assert.equal(uiNotifications, 1);
  assert.equal(ui.deleteState('profile.nickname'), false);
  assert.equal(ui.getRevisions().stateRevision, before + 1);
  assert.equal(uiNotifications, 1);

  const sdk = createSatsuki({
    target: dom.window.document.getElementById('sdk'),
    state: { transient: 'remove', retained: 7 },
  });
  assert.equal(sdk.deleteState('transient'), true);
  assert.deepEqual(sdk.getState(), { retained: 7 });
  await sdk.destroy();
  assert.throws(() => sdk.deleteState('retained'), /destroyed/);
  await ui.destroy();
});
