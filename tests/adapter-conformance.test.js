import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  ADAPTER_CONFORMANCE_VERSION,
  assertAdapterConformance,
  runAdapterConformance,
} from '@satsuki/renderer/core/adapter-conformance.js';

test('custom-adapter harness covers every security and lifecycle guarantee without the default component package', () => {
  const dom = new JSDOM('<main id="target"></main>', { url: 'https://app.test/' });
  const report = runAdapterConformance({
    document: dom.window.document,
    target: dom.window.document.querySelector('#target'),
  });

  assert.equal(report.version, ADAPTER_CONFORMANCE_VERSION);
  assert.equal(report.passed, true, JSON.stringify(report.failures));
  assert.deepEqual(report.checks.map(({ name }) => name), [
    'lifecycle-cleanup-and-post-destroy',
    'exception-rollback-and-cleanup',
    'unmount-exception-containment',
    'resource-policy-before-adapter',
    'typed-event-isolation-and-authorization',
    'scoped-context-and-binding-authorization',
    'limits-before-adapter',
  ]);
  assert.ok(report.checks.every(({ passed }) => passed));
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.checks));
  assert.doesNotThrow(() => assertAdapterConformance({ document: dom.window.document }));
  dom.window.close();
});

test('custom-adapter harness requires an explicit DOM when none is globally available', () => {
  assert.throws(() => runAdapterConformance({ document: null }), /requires a DOM document/);
});
