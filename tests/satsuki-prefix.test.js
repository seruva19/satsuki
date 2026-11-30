import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSatsukiPrefixChecker } from '../src/inference/satsuki-prefix.js';
import { createEidosPrefixChecker } from '../src/inference/eidos-prefix.js';
import { buildUIConstraints } from '../src/inference/ui-constraints.js';

const capabilities = JSON.parse(readFileSync(new URL('./fixtures/contracts/capabilities-gauge.json', import.meta.url), 'utf8'));
const makeCheck = (caps = capabilities) => createSatsukiPrefixChecker(buildUIConstraints({ capabilities: caps, format: 'satsuki-ast/1' }));

test('keeps the deprecated Eidos prefix-checker import compatible', () => {
  assert.equal(createEidosPrefixChecker, createSatsukiPrefixChecker);
});

test('accepts every JSON prefix and validates a completed descriptor-driven AST', () => {
  const check = makeCheck();
  const spec = JSON.stringify({ version: '1', root: { id: 'root', type: 'column', children: [
    { id: 'load', type: 'gauge', label: 'Load', bind: 'metrics.load', max: 100 },
  ] } });
  for (let length = 0; length <= spec.length; length += 1) assert.equal(check(spec.slice(0, length)).valid, true, spec.slice(0, length));
  assert.deepEqual(check(spec), { valid: true, complete: true });
});

test('completed AST rejects unknown, removed, disabled, and incompatible descriptor data', () => {
  const check = makeCheck();
  const invalid = [
    { version: '1', root: { id: 'x', type: 'gauge', surprise: true } },
    { version: '1', root: { id: 'x', type: 'text' } },
    { version: '1', root: { id: 'x', type: 'gauge', bind: 'missing.path' } },
    { version: '1', root: { id: 'x', type: 'gauge', max: 0 } },
    { version: '1', root: { id: 'x', type: 'gauge', children: [] } },
  ];
  for (const value of invalid) assert.equal(check(JSON.stringify(value)).valid, false, JSON.stringify(value));
  const disabled = structuredClone(capabilities); disabled.types.gauge.generation = false;
  assert.equal(makeCheck(disabled)(JSON.stringify({ version: '1', root: { id: 'x', type: 'gauge' } })).valid, false);
});

test('rejects duplicate keys, trailing data and response byte limits', () => {
  const limited = structuredClone(capabilities); limited.limits.maxResponseBytes = 100;
  const check = makeCheck(limited);
  assert.equal(check('{"version":"1","version":"1","root":{"id":"x","type":"gauge"}}').valid, false);
  assert.equal(check('{}{}').valid, false);
  assert.equal(check(JSON.stringify({ version: '1', root: { id: 'x', type: 'gauge', label: 'x'.repeat(100) } })).valid, false);
});
