import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { assertAdapterConformance } from '../core/index.js';

test('published renderer entry point runs the adapter conformance contract', () => {
  const dom = new JSDOM('<main></main>', { url: 'https://app.test/' });
  const report = assertAdapterConformance({ document: dom.window.document });
  assert.equal(report.version, 'satsuki-adapter-conformance/1');
  assert.equal(report.passed, true);
  assert.equal(report.checks.length, 7);
  dom.window.close();
});
