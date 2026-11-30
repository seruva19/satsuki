import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createLineCodec } from '../packages/compiler/compiler/line-codec.js';
import { SatsukiCompiler } from '../packages/compiler/compiler/index.js';
import { buildCapabilitySnapshot, defaultCatalog, defaultPlanRecipes } from '../packages/facade/library/index.js';
import { decodePlan, PLAN_FORMATS } from '../training/format-selection/plan-codecs.mjs';
import { COMPACT_PLAN_CONTRACT } from '../training/format-selection/compact-plan-contract.mjs';
import { lineOutputToCanonicalResponse } from '../training/format-selection/mixed-line-runtime-replay.mjs';

const qualification = {
  types: Object.keys(COMPACT_PLAN_CONTRACT.types),
  layouts: Object.keys(COMPACT_PLAN_CONTRACT.layouts),
};
const root = new URL('../artifacts/experiments/experiment-11-prefix-comparator-v1/', import.meta.url);

async function verifyGolds(corpusRoot, names, expectedCount) {
  let checked = 0;
  let ungroundedAmbiguities = 0;
  for (const name of names) {
    const rows = (await readFile(new URL(name, corpusRoot), 'utf8')).trim().split(/\r?\n/u).map(JSON.parse);
    for (const row of rows) {
      const context = {
        state: structuredClone(row.context?.state ?? {}),
        data: {},
        actions: Object.fromEntries((row.context?.actions ?? []).map(id => [id, () => {}])),
        ...(row.initialScene ? { currentSpec: structuredClone(row.initialScene) } : {}),
      };
      const capabilities = buildCapabilitySnapshot({ ...context, catalog: defaultCatalog });
      const codec = createLineCodec({ capabilities, recipes: defaultPlanRecipes, qualification });
      const oldPlan = decodePlan(PLAN_FORMATS.LINE, row.target);
      assert.deepEqual(codec.parse(row.target), oldPlan, `${row.id}: plan`);
      assert.equal(codec.serialize(oldPlan), row.target, `${row.id}: bytes`);
      const oldResponse = lineOutputToCanonicalResponse(row.target, capabilities);
      // Historical control examples may declare candidate IDs without a scene.
      // Preserve their syntax, but never invent scene grounding for admission.
      if (oldPlan.outcome === 'ambiguous' && !row.initialScene) {
        assert.throws(() => codec.compile(row.target, context), /unknown scene id/u, `${row.id}: ungrounded candidates reject`);
        ungroundedAmbiguities++;
        checked++;
        continue;
      }
      const compiled = codec.compile(row.target, context);
      assert.deepEqual(compiled.response, oldResponse, `${row.id}: response`);
      const operation = oldResponse.plan;
      const expected = operation ? new SatsukiCompiler().compileTransaction(operation, {
        ...context, capabilities, recipes: defaultPlanRecipes, format: 'satsuki-response/1',
      }) : null;
      assert.deepEqual(compiled.transaction, expected, `${row.id}: production transaction`);
      checked++;
    }
  }
  assert.equal(checked, expectedCount);
  return { syntaxRows: checked, groundedLowerings: checked - ungroundedAmbiguities, ungroundedAmbiguities };
}

test('native line codec preserves all 870 published Experiment11 golds and production transactions', async () => {
  await verifyGolds(root, ['line-train.jsonl', 'line-dev.jsonl', 'line-auxiliary-dev.jsonl'], 870);
});

test('native line codec preserves 1224 mixed syntaxes and grounded transactions; ungrounded candidates reject', async (t) => {
  const mixedRoot = new URL('../artifacts/experiments/mixed-rehearsal-cpu-preparation-v1/', import.meta.url);
  const coverage = await verifyGolds(mixedRoot, ['line-train.jsonl', 'line-primary-dev.jsonl', 'line-auxiliary-dev.jsonl'], 1224);
  t.diagnostic(JSON.stringify(coverage));
});
