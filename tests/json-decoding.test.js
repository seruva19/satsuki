import assert from 'node:assert/strict';
import test from 'node:test';
import { LogitsProcessorList, Tensor } from '@huggingface/transformers';
import { createJsonLogitsProcessor } from '../src/inference/json-decoding.js';
import { createSatsukiPrefixChecker } from '../src/inference/satsuki-prefix.js';
import { buildUIConstraints } from '../src/inference/ui-constraints.js';
import { buildCapabilitySnapshot } from '../src/library/capabilities.js';
import { defaultCatalog } from '../src/ui/catalog.js';

function fixture(tokens) {
  const tokenizer = {
    all_special_ids: [0, 1],
    decode(ids, options) {
      assert.ok(ids.length > 0, 'Transformers tokenizer rejects empty token arrays');
      assert.equal(options.clean_up_tokenization_spaces, false);
      return ids.map((id) => tokens[Number(id)] ?? '').join('');
    },
  };
  return createJsonLogitsProcessor(tokenizer, { promptTokens: 1, eosTokenIds: [0] });
}

function choose(processor, ids, scores) {
  const list = new LogitsProcessorList();
  list.push(processor);
  const logits = new Tensor('float32', Float32Array.from(scores), [1, 1, scores.length]);
  const result = list([ids], logits);
  assert.equal(result, logits);
  const permitted = Array.from(result.data).flatMap((score, id) => score === 0 ? [id] : []);
  assert.equal(permitted.length, 1);
  return permitted[0];
}

test('actual Transformers processor hook prevents missing commas and premature EOS', () => {
  const tokens = ['', '', '{"version":"1"', ' "root":{}', ',"root":{}}', '}'];
  const processor = fixture(tokens);
  // Prompt tokens are ignored; a missing comma and early EOS rank above JSON.
  assert.equal(choose(processor, [99n, 2n], [20, 19, -1, 18, 17, 16]), 4);
  assert.equal(choose(processor, [99n, 2n, 4n], [0, 30, 20, 19, 18, 17]), 0);
});

test('rejects prose, special tokens, empty continuations, trailing commas and data', () => {
  const tokens = ['', '', 'Sure! ', '{', '', '"x":1,}', '"x":1}', '{}more'];
  const processor = fixture(tokens);
  assert.equal(choose(processor, [99n], [10, 9, 8, 5, 7, 6, 4, 11]), 3);
  assert.equal(choose(processor, [99n, 3n], [10, 9, 8, 5, 7, 11, 4, 12]), 6);
});

test('uses full candidate decoding across token boundaries, including escaped strings', () => {
  const tokens = ['', '', '{"text":"hello', '\\"world"}', '"world"}'];
  assert.equal(choose(fixture(tokens), [99n, 2n], [10, 9, -1, 7, 8]), 3);
});

test('searches beyond eight rejected tokens without permitting invalid syntax', () => {
  const tokens = ['', '', ...Array(12).fill('prose'), '{}'];
  const scores = tokens.map((_, i) => tokens.length - i);
  assert.equal(choose(fixture(tokens), [99n], scores), 14);
});

test('fails explicitly when no permissible token exists or batch shape is unsupported', () => {
  assert.throws(() => choose(fixture(['', '', 'prose']), [99n], [3, 2, 1]), /No valid JSON continuation/);
  const processor = fixture(['', '', '{}']);
  assert.throws(() => processor([[99n], [99n]], { dims: [2, 3] }), /one sequence/);
  assert.throws(() => createJsonLogitsProcessor({}, { promptTokens: 1, eosTokenIds: [] }), /end-of-sequence/);
  assert.throws(() => choose(fixture(['', '', '{}']), [99n], [-Infinity, NaN, -Infinity]), /No valid JSON continuation/);
});

test('accepts multiple EOS ids and chooses the highest-scoring one on completion', () => {
  const tokenizer = { all_special_ids: [0, 1], decode: () => '{}' };
  const processor = createJsonLogitsProcessor(tokenizer, { promptTokens: 1, eosTokenIds: [0, 1] });
  assert.equal(choose(processor, [99n, 2n], [3, 4, 5]), 1);
});

test('schema decoding suppresses the reported named-card property while permitting children', () => {
  const tokens = ['', '{"version":"1","root":{"id":"form","type":"card"', ',"intention-form-card":{}', ',"children":[]}}'];
  const tokenizer = { all_special_ids: [0], decode: (ids) => ids.map((id) => tokens[Number(id)]).join('') };
  const capabilities = buildCapabilitySnapshot({ catalog: defaultCatalog });
  const constraints = buildUIConstraints({ capabilities, format: 'satsuki-ast/1' });
  const processor = createJsonLogitsProcessor(tokenizer, { promptTokens: 1, eosTokenIds: [0], checkPrefix: createSatsukiPrefixChecker(constraints) });
  assert.equal(choose(processor, [99n, 1n], [10, -1, 9, 8]), 3);
  assert.equal(choose(processor, [99n, 1n, 3n], [1, 10, 9, 8]), 0);
});

test('prevents outside-string whitespace loops while allowing spaces inside strings', () => {
  const tokens = ['', '', '{"text":"hello"', '\n\n  ', '}', '{"text":"hello', ' '];
  assert.equal(choose(fixture(tokens), [99n, 2n], [10, 9, -1, 8, 7, -2, 6]), 4);
  assert.equal(choose(fixture(tokens), [99n, 5n], [10, 9, -1, -2, -3, -4, 8]), 6);
});

test('forces EOS immediately when cancelled without computing candidates', () => {
  let cancelled = false;
  const tokenizer = { all_special_ids: [0], decode: () => '{"unfinishe' };
  const processor = createJsonLogitsProcessor(tokenizer, {
    promptTokens: 1,
    eosTokenIds: [0],
    isCancelled: () => cancelled,
  });

  cancelled = true;
  assert.equal(choose(processor, [99n, 2n], [5, 10, 20]), 0);
});

test('recovers using fallbackTokens when model logits are exhausted on invalid tokens', () => {
  // Token 0: eos, Token 1: special, Token 2: '{', Token 3: 'invalid_syntax', Token 4: '}'
  const tokens = ['', '', '{', 'invalid_syntax', '}'];
  const tokenizer = {
    all_special_ids: [0, 1],
    decode(ids) {
      return ids.map((id) => tokens[Number(id)] ?? '').join('');
    },
  };
  const processor = createJsonLogitsProcessor(tokenizer, {
    promptTokens: 1,
    eosTokenIds: [0],
    fallbackTokens: [4], // Token 4 is '}'
  });

  // Generated so far: '{' (token 2). Model predicts token 3 with high score.
  // Token 3 yields '{invalid_syntax' which is invalid JSON prefix.
  // Model scores for tokens 0, 1, 2, 4 are -Infinity or very low.
  const scores = [-Infinity, -Infinity, -Infinity, 100, -Infinity];
  const chosen = choose(processor, [99n, 2n], scores);
  assert.equal(chosen, 4); // Successfully recovered with fallback token '}'
  assert.equal(processor.stats.fallbackRecoveries, 1);
});

test('accounts for fallback probes and failed processor time', () => {
  const tokens = ['', '', '{', 'invalid', ']', '}'];
  const tokenizer = { all_special_ids: [0, 1], decode: (ids) => ids.map((id) => tokens[Number(id)] ?? '').join('') };
  const processor = createJsonLogitsProcessor(tokenizer, {
    promptTokens: 1,
    eosTokenIds: [0],
    fallbackTokens: [4, 5],
    maxCandidateChecks: 1,
  });
  assert.equal(choose(processor, [99n, 2n], [-Infinity, -Infinity, -Infinity, 5, -Infinity, -Infinity]), 5);
  assert.equal(processor.stats.candidateChecks, 3);
  assert.equal(processor.stats.fallbackChecks, 2);
  assert.equal(processor.stats.fallbackRejectedTokens, 1);
  assert.equal(processor.stats.fallbackRecoveries, 1);
  assert.ok(processor.stats.processingMs >= 0);

  const failed = createJsonLogitsProcessor(tokenizer, { promptTokens: 1, eosTokenIds: [0], maxCandidateChecks: 1 });
  assert.throws(() => choose(failed, [99n, 2n], [-Infinity, -Infinity, -Infinity, 5, -Infinity, -Infinity]), /No valid JSON continuation/);
  assert.equal(failed.stats.candidateChecks, 1);
  assert.equal(failed.stats.rejectedTokens, 1);
  assert.ok(failed.stats.processingMs >= 0);
});

