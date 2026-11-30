import assert from 'node:assert/strict';
import test from 'node:test';
import { parseModelOutput } from '../src/library/prompt.js';

test('rejects duplicate JSON properties rather than silently losing UI nodes', () => {
  assert.throws(() => parseModelOutput('{"version":"1","root":{"id":"one","type":"heading"},"root":{"id":"two","type":"text"}}'), /Duplicate JSON property: root/);
  assert.throws(() => parseModelOutput('{"version":"1","root":{"id":"one","type":"text","text":"first","text":"second"}}'), /Duplicate JSON property: text/);
  assert.throws(() => parseModelOutput('{"version":"1","root":{"id":"one","type":"text"},"\\u0072oot":{"id":"two","type":"text"}}'), /Duplicate JSON property: root/);
});

test('allows the same property name on distinct objects and braces inside strings', () => {
  const spec = parseModelOutput('{"version":"1","root":{"id":"parent","type":"column","children":[{"id":"one","type":"text","text":"{ root: fake }"},{"id":"two","type":"text","text":"another"}]}}');
  assert.equal(spec.root.children.length, 2);
});
