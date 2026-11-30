import test from "node:test";
import assert from "node:assert/strict";

import { isJsonObjectPrefix } from "../src/inference/json-prefix.js";

const validObjects = [
  "{}",
  '  {"name":"Umaru","ok":true,"no":false,"nil":null} \n',
  '{"nested":{"array":[1,-2,0.25,6e3,-7.1E-2,{"x":"y"}]}}',
  '{"escapes":"\\\"\\\\\\/\\b\\f\\n\\r\\t\\u0041","braces":"{[}]"}',
  '{"empty":[],"unicode":"雪","key\\u0031":"value"}',
];

test("every character prefix of diverse valid objects remains valid", () => {
  for (const json of validObjects) {
    for (let length = 0; length <= json.length; length += 1) {
      const result = isJsonObjectPrefix(json.slice(0, length));
      assert.equal(result.valid, true, `${JSON.stringify(json.slice(0, length))} should be valid`);
      if (length < json.trimEnd().length) assert.equal(result.complete, false);
    }
    assert.deepEqual(isJsonObjectPrefix(json), { valid: true, complete: true });
  }
});

test("root must be exactly one object, with surrounding whitespace allowed", () => {
  assert.deepEqual(isJsonObjectPrefix(" \t\r\n"), { valid: true, complete: false });
  assert.deepEqual(isJsonObjectPrefix(" {} \n\t"), { valid: true, complete: true });
  for (const text of ["[]", '"x"', "null", "42", "{}{}", "{}x"]) {
    assert.deepEqual(isJsonObjectPrefix(text), { valid: false, complete: false });
  }
});

test("rejects malformed structure and trailing commas", () => {
  for (const text of [
    '{"a":1 "b":2}',
    '{"a":1,}',
    '{"a":[1,]}',
    '{"a" 1}',
    '{"a":}',
    '{"a"]',
    '{"a":"x" "y"}',
  ]) {
    assert.equal(isJsonObjectPrefix(text).valid, false, text);
  }
});

test("validates strings, escapes, unicode escapes, and control characters", () => {
  for (const text of ['{"x":"\\q"}', '{"x":"\\u12xz"}', '{"x":"line\nbreak"}', '{"x":"a"b"}']) {
    assert.equal(isJsonObjectPrefix(text).valid, false, JSON.stringify(text));
  }
  for (const text of ['{"x":"', '{"x":"\\', '{"x":"\\u', '{"x":"\\u12']) {
    assert.deepEqual(isJsonObjectPrefix(text), { valid: true, complete: false });
  }
});

test("handles incomplete and invalid literals and numbers", () => {
  for (const text of [
    '{"x":t', '{"x":tru', '{"x":fals', '{"x":nul',
    '{"x":-', '{"x":1.', '{"x":1e', '{"x":1e+', '{"x":-0.2E-',
  ]) {
    assert.deepEqual(isJsonObjectPrefix(text), { valid: true, complete: false }, text);
  }
  for (const text of [
    '{"x":tx', '{"x":truth', '{"x":01}', '{"x":1.e2}',
    '{"x":1e+}', '{"x":--1}', '{"x":NaN}',
  ]) {
    assert.equal(isJsonObjectPrefix(text).valid, false, text);
  }
});

test("enforces configurable container nesting limit", () => {
  assert.deepEqual(isJsonObjectPrefix('{"a":[]} ', { maxDepth: 2 }), { valid: true, complete: true });
  assert.deepEqual(isJsonObjectPrefix('{"a":[{}]}', { maxDepth: 2 }), { valid: false, complete: false });
  assert.throws(() => isJsonObjectPrefix("{}", { maxDepth: 0 }), RangeError);
});
