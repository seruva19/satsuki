import test from "node:test";
import assert from "node:assert/strict";
import { generateValidated } from "../src/adapter/generation.js";
import { checkUIRequest } from "../packages/facade/adapter/request-policy.js";
import { createSatsukiAiAdapter } from "../packages/facade/adapter/index.js";

const validText = JSON.stringify({
  version: "1",
  root: { id: "root", type: "text", text: "Ready" },
});

function mockClient(results) {
  const calls = [];
  return {
    calls,
    async generate(messages, options) {
      calls.push({ messages, options });
      const result = results.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

test("retries malformed JSON with raw output and exact parser error", async () => {
  const malformed = '{"version":"1"';
  const client = mockClient([
    { text: malformed, metrics: { outputTokens: 4 } },
    { text: validText, metrics: { outputTokens: 12 } },
  ]);
  const messages = [{ role: "user", content: "Build it" }];
  const snapshot = structuredClone(messages);
  const retries = [];

  const result = await generateValidated(client, messages, {
    maxNewTokens: 99,
    onRetry: (details) => retries.push(details),
    diagnostics: 'local-full',
  });

  assert.equal(result.spec.root.id, "root");
  assert.equal(result.text, validText);
  assert.equal(result.attempts.length, 2);
  assert.deepEqual(result.generationOutcome, {
    attemptCount: 2,
    firstAttemptSuccess: false,
    assistedSuccess: true,
  });
  assert.equal(Object.isFrozen(result.generationOutcome), true);
  assert.match(result.attempts[0].errors[0], /complete JSON object/);
  assert.deepEqual(messages, snapshot);
  assert.equal(client.calls[0].options.maxNewTokens, 99);
  assert.equal(client.calls[0].options.uiConstraints.version, 'satsuki-decoding-constraints/1');
  assert.deepEqual(client.calls[0].options.uiConstraints.capabilities.bindings, []);
  assert.deepEqual(client.calls[0].options.uiConstraints.capabilities.actions, {});
  assert.doesNotThrow(() => structuredClone(client.calls[0].options.uiConstraints));
  assert.deepEqual(client.calls[1].messages.slice(-2), [
    { role: "assistant", content: malformed },
    { role: "user", content: client.calls[1].messages.at(-1).content },
  ]);
  assert.match(
    client.calls[1].messages.at(-1).content,
    /Expected one complete JSON object/,
  );
  assert.equal(retries.length, 1);
});

test("retries schema failure with every validation error", async () => {
  const invalid = JSON.stringify({ version: "1", root: {} });
  const client = mockClient([
    { text: invalid, metrics: {} },
    { text: validText, metrics: {} },
  ]);

  const result = await generateValidated(client, [
    { role: "user", content: "Build it" },
  ], { diagnostics: 'local-full' });

  assert.equal(result.attempts[0].errors.length, 2);
  const correction = client.calls[1].messages.at(-1).content;
  for (const error of result.attempts[0].errors)
    assert.match(
      correction,
      new RegExp(error.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
});

test("exhaustion throws the final validation error with raw diagnostics", async () => {
  const client = mockClient([
    { text: "{", metrics: { outputTokens: 1 } },
    { text: '{"version":"1"', metrics: { outputTokens: 4 } },
  ]);

  await assert.rejects(
    generateValidated(client, [{ role: "user", content: "Build it" }], { diagnostics: 'local-full' }),
    (error) => {
      assert.match(error.message, /complete JSON object/);
      assert.equal(error.result.spec, null);
      assert.equal(error.result.text, '{"version":"1"');
      assert.equal(error.result.attempts, error.attempts);
      assert.deepEqual(error.generationOutcome, {
        attemptCount: 2,
        firstAttemptSuccess: false,
        assistedSuccess: false,
      });
      assert.equal(error.result.generationOutcome, error.generationOutcome);
      assert.deepEqual(
        error.attempts.map((attempt) => attempt.text),
        ["{", '{"version":"1"'],
      );
      assert.equal(error.attempts[1].messages.at(-2).content, "{");
      return true;
    },
  );
  assert.equal(client.calls.length, 2);
});

test('diagnostics redact prompts and model output by default and bound retries', async () => {
  const secret = 'customer-secret-123';
  const client = mockClient([{ text: `{\"bad\":\"${secret}\"}`, metrics: {} }]);
  await assert.rejects(generateValidated(client, [{ role: 'user', content: secret }], { maxRetries: 0 }), (error) => {
    const diagnostic = JSON.stringify(error.result);
    assert.equal(diagnostic.includes(secret), false);
    assert.equal(error.result.text, undefined);
    assert.equal(error.result.attempts[0].messages, undefined);
    assert.ok(error.result.attempts[0].outputBytes > 0);
    return true;
  });
  await assert.rejects(generateValidated(client, [{ role: 'user', content: 'x' }], { maxRetries: 4 }), /integer from 0 to 3/);
});

test('redacted attempts retain validated stage and decoder accounting', async () => {
  const workerStages = {
    version: 'satsuki-worker-stages/1',
    stages: { chatTemplateMs: 1, backendGenerateMs: 8, finalDecodeMs: 1 },
    workerTotalMs: 11,
    backendFirstTokenMs: 2,
    tokens: { prompt: 20, output: 4 },
    decoderOverlapMs: 0.5,
    accountedMs: 10,
    unattributedMs: 1,
  };
  const decoderMetrics = { processingMs: 0.5, candidateChecks: 5, rejectedTokens: 1,
    fallbackChecks: 1, fallbackRejectedTokens: 0, fallbackRecoveries: 1 };
  const client = mockClient([{ text: '{', metrics: { outputTokens: 4, workerStages, decoderMetrics } }]);
  await assert.rejects(generateValidated(client, [{ role: 'user', content: 'safe' }], { maxRetries: 0 }), (error) => {
    assert.deepEqual(error.attempts[0].metrics.workerStages, workerStages);
    assert.deepEqual(error.attempts[0].metrics.decoderMetrics, decoderMetrics);
    return true;
  });
});

test('redacted diagnostics do not echo hostile type, property, binding, or action names', async () => {
  const secret = 'private-output-token-987';
  const outputs = [
    { version: '1', root: { id: 'x', type: secret } },
    { version: '1', root: { id: 'x', type: 'text', [secret]: true } },
  ];
  for (const output of outputs) {
    const client = mockClient([{ text: JSON.stringify(output), metrics: { generationMs: 1, debug: secret } }]);
    await assert.rejects(generateValidated(client, [{ role: 'user', content: 'safe' }], { maxRetries: 0 }), (error) => {
      assert.equal(error.message.includes(secret), false);
      assert.equal(JSON.stringify(error.result).includes(secret), false);
      assert.equal(JSON.stringify(error.attempts).includes(secret), false);
      assert.deepEqual(error.result.metrics, { generationMs: 1 });
      return true;
    });
  }
});

test("generation runtime errors propagate without retry diagnostics", async () => {
  const failure = new DOMException("Inference cancelled", "AbortError");
  const client = mockClient([failure, { text: validText, metrics: {} }]);

  await assert.rejects(
    generateValidated(client, [{ role: "user", content: "Build it" }]),
    (error) => {
      assert.equal(error, failure);
      assert.equal(Object.hasOwn(error, "result"), false);
      assert.deepEqual(error.generationOutcome, {
        attemptCount: 1,
        firstAttemptSuccess: false,
        assistedSuccess: false,
      });
      assert.equal(Object.isFrozen(error.generationOutcome), true);
      return true;
    },
  );
  assert.equal(client.calls.length, 1);
});

test("generateValidated: compiles Plan IR creation output into validated AST spec", async () => {
  const planIR = JSON.stringify({
    op: "create",
    layout: "card",
    title: "Control Center",
    items: [
      { type: "slider", label: "Volume", min: 0, max: 100 },
      { type: "button", repeat: 6, prefix: "Preset " },
    ],
  });

  const client = mockClient([{ text: planIR, metrics: { outputTokens: 35 } }]);
  const result = await generateValidated(client, [
    { role: "user", content: "шесть кнопок и слайдер" },
  ]);

  assert.ok(result.spec);
  assert.deepEqual(result.generationOutcome, {
    attemptCount: 1,
    firstAttemptSuccess: true,
    assistedSuccess: false,
  });
  assert.equal(result.spec.version, "1");
  assert.equal(result.spec.root.type, "card");
  // 1 title + 1 slider + 6 buttons = 8
  assert.equal(result.spec.root.children.length, 8);
  assert.equal(client.calls.length, 1);
});

test("generateValidated: compiles Plan IR edit output and applies to currentSpec", async () => {
  const currentSpec = {
    version: "1",
    root: {
      id: "main-card",
      type: "card",
      children: [{ id: "heading-1", type: "heading", text: "Old Title" }],
    },
  };

  const editIR = JSON.stringify({
    op: "edit",
    actions: [
      { action: "set", target: "heading-1", props: { text: "New Title" } },
      {
        action: "add",
        to: "main-card",
        item: { type: "button", label: "Save", action: "save" },
      },
    ],
  });

  const client = mockClient([{ text: editIR, metrics: { outputTokens: 28 } }]);
  const result = await generateValidated(
    client,
    [{ role: "user", content: "add save button" }],
    {
      context: { currentSpec, actions: { save() {} } },
      maxRetries: 0,
    },
  );

  assert.ok(result.spec);
  assert.equal(result.spec.root.children.length, 2);
  assert.equal(result.spec.root.children[0].text, "New Title");
  assert.equal(result.spec.root.children[1].type, "button");
  assert.equal(result.spec.root.children[1].label, "Save");
});

test("generateValidated: intercept non-UI queries via preflight guardrails without calling model", async () => {
  const client = mockClient([]);
  const result = await generateValidated(client, [
    { role: "user", content: "Привет, расскажи анекдот" },
  ], { requestPolicy: checkUIRequest });

  assert.equal(client.calls.length, 0); // Model inference was completely skipped!
  assert.equal(result.status, "unsupported");
  assert.equal(result.spec, undefined);
  assert.deepEqual(result.attempts, []);
});


test('Canonical preflight rejection is unsupported without fabricated success', async () => {
  const client = mockClient([]);
  const result = await generateValidated(client, [{ role: 'user', content: JSON.stringify({ request: 'Hello!' }) }], {
    context: { responseFormat: 'satsuki-response/1' },
    requestPolicy: checkUIRequest,
  });
  assert.equal(client.calls.length, 0);
  assert.equal(result.status, 'unsupported');
  assert.equal(result.spec, undefined);
  assert.equal(result.text, undefined);
  assert.deepEqual(result.attempts, []);
});


test('Adapter request policy can be supplied by the host', async () => {
  const client = mockClient([{ text: validText }]);
  const result = await generateValidated(client, [{ role: 'user', content: 'Hello!' }], {
    requestPolicy: () => ({ allowed: true }),
  });
  assert.equal(client.calls.length, 1);
  assert.equal(result.status, 'ready');
  assert.equal(result.spec.root.text, 'Ready');
});

test('public adapter defaults to domain-neutral preflight for payload and exploit labels', async () => {
  for (const request of [
    'Create a dashboard with a payload column for each request.',
    'Create a security table showing exploit attempts as literal labels.',
  ]) {
    const calls = [];
    const adapter = createSatsukiAiAdapter({ inference: {
      async generate(messages) { calls.push(messages); return { text: validText }; },
      interruptGeneration() {},
    } });
    const result = await adapter.generate(request);
    assert.equal(calls.length, 1);
    assert.equal(result.status, 'ready');
    assert.equal(result.spec.root.text, 'Ready');
    assert.ok(JSON.stringify(calls[0]).includes(request));
  }
});

test('public adapter constructor policy can refuse before inference', async () => {
  const calls = [];
  const adapter = createSatsukiAiAdapter({
    inference: { async generate(messages) { calls.push(messages); return { text: validText }; }, interruptGeneration() {} },
    requestPolicy: (request) => ({ allowed: false, reason: `host:${request}` }),
  });
  const result = await adapter.generate('Create a payload viewer');
  assert.equal(result.status, 'unsupported');
  assert.equal(calls.length, 0);
});

test('generic non-empty preflight remains mandatory with a custom policy', async () => {
  const client = mockClient([{ text: validText }]);
  const result = await generateValidated(client, [{ role: 'user', content: '   ' }], {
    requestPolicy: () => ({ allowed: true }), maxRetries: 0,
  });
  assert.equal(result.status, 'unsupported');
  assert.equal(result.reason, 'Request must be a non-empty string.');
  assert.equal(client.calls.length, 0);
});

test('requestPolicy must be a function at either public construction surface', async () => {
  assert.throws(() => createSatsukiAiAdapter({ requestPolicy: true }), /requestPolicy must be a function/);
  await assert.rejects(generateValidated(mockClient([]), [{ role: 'user', content: 'Build it' }], {
    requestPolicy: true,
  }), /requestPolicy must be a function/);
});
