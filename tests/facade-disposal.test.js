import test from 'node:test';
import assert from 'node:assert/strict';
import { createSatsuki } from 'satsuki-ui';

test('facade disposes inference even when UI teardown fails', async () => {
  let adapterDisposals = 0;
  const uiError = new Error('ui teardown failed');
  const app = createSatsuki({
    ui: { async destroy() { throw uiError; } },
    adapter: { async dispose() { adapterDisposals += 1; } },
  });
  await assert.rejects(app.destroy(), (error) => error === uiError);
  assert.equal(adapterDisposals, 1);
});

test('facade attempts both teardown paths and retains secondary cleanup errors', async () => {
  let uiDisposals = 0;
  let adapterDisposals = 0;
  const uiError = new Error('ui teardown failed');
  const adapterError = new Error('adapter teardown failed');
  const app = createSatsuki({
    ui: { async destroy() { uiDisposals += 1; throw uiError; } },
    adapter: { async dispose() { adapterDisposals += 1; throw adapterError; } },
  });
  await assert.rejects(app.destroy(), (error) => {
    assert.equal(error, uiError);
    assert.deepEqual(error.cleanupErrors, [adapterError]);
    return true;
  });
  assert.equal(uiDisposals, 1);
  assert.equal(adapterDisposals, 1);
});
