import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLineCodec } from '../../packages/compiler/compiler/line-codec.js';
import { buildCapabilitySnapshot, defaultCatalog, defaultPlanRecipes } from '../../packages/facade/library/index.js';
import { SATSUKI_QUALIFICATION } from '../data/satsuki-vocab.mjs';
import { scoreCreationIR } from './creation-ir-metrics.mjs';

const DESCRIPTORS = defaultCatalog.getDescriptors();

function makeContextAndCodec(row) {
  const ctx = {
    state: structuredClone(row.context?.state ?? {}),
    data: {},
    actions: Object.fromEntries((row.context?.actions ?? []).map((a) => [a, () => {}])),
    ...(row.context?.currentSpec ? { currentSpec: structuredClone(row.context.currentSpec) } : {}),
  };
  const capabilities = buildCapabilitySnapshot({ ...ctx, catalog: defaultCatalog });
  const codec = createLineCodec({
    capabilities,
    recipes: defaultPlanRecipes,
    qualification: SATSUKI_QUALIFICATION,
  });
  return { ctx, capabilities, codec };
}

export function scoreRow(row, predictionText) {
  const { ctx, codec } = makeContextAndCodec(row);
  const goldPlan = codec.parse(row.target);
  let predPlan;
  try {
    predPlan = codec.parse(predictionText);
  } catch (err) {
    return { kind: row.kind, validSyntax: false, validCompile: false, exactPass: false, error: `parse: ${err.message}` };
  }

  let goldCompiled, predCompiled;
  try {
    goldCompiled = codec.compile(row.target, ctx);
    predCompiled = codec.compile(predictionText, ctx);
  } catch (err) {
    return { kind: row.kind, validSyntax: true, validCompile: false, exactPass: false, error: `compile: ${err.message}` };
  }

  if (goldPlan.outcome !== predPlan.outcome) {
    return { kind: row.kind, validSyntax: true, validCompile: true, exactPass: false, error: `outcome ${predPlan.outcome} != ${goldPlan.outcome}` };
  }

  if (goldPlan.outcome === 'unsupported') {
    return { kind: row.kind, validSyntax: true, validCompile: true, exactPass: true };
  }

  if (goldPlan.outcome === 'ambiguous') {
    const gSet = [...goldPlan.candidates].sort().join(',');
    const pSet = [...predPlan.candidates].sort().join(',');
    return { kind: row.kind, validSyntax: true, validCompile: true, exactPass: gSet === pSet };
  }

  // Both 'create' and 'edit' produce a compiled transaction.spec we can score via creation-ir-metrics
  const metric = scoreCreationIR(goldCompiled.transaction.spec.root, predCompiled.transaction.spec.root, DESCRIPTORS);
  return {
    kind: row.kind,
    editOp: row.editOp ?? null,
    validSyntax: true,
    validCompile: true,
    exactPass: metric.wholeInterface === true,
    nodeF1: metric.categories.nodes.f1,
    propF1: metric.categories.properties.f1,
    bindF1: metric.categories.bindings.f1,
    actF1: metric.categories.actions.f1,
  };
}

export async function evaluateFile(datasetPath, predictionsPath = null, { selfCheck = false } = {}) {
  const rows = (await readFile(datasetPath, 'utf8')).trim().split(/\r?\n/u).map(JSON.parse);
  let preds = null;
  if (predictionsPath) {
    const raw = (await readFile(predictionsPath, 'utf8')).trim().split(/\r?\n/u).map(JSON.parse);
    preds = new Map(raw.map((r) => [r.id, r.prediction ?? r.output ?? r.text ?? '']));
  }

  const buckets = {};
  const addBucket = (k, res) => {
    if (!buckets[k]) buckets[k] = { total: 0, validSyntax: 0, validCompile: 0, exactPass: 0 };
    buckets[k].total++;
    if (res.validSyntax) buckets[k].validSyntax++;
    if (res.validCompile) buckets[k].validCompile++;
    if (res.exactPass) buckets[k].exactPass++;
  };

  for (const row of rows) {
    const predText = selfCheck ? row.target : (preds?.get(row.id) ?? '');
    const res = scoreRow(row, predText);
    addBucket('overall', res);
    addBucket(row.kind, res);
    if (row.editOp) addBucket(`edit:${row.editOp}`, res);
  }

  const summary = Object.fromEntries(
    Object.entries(buckets).map(([k, v]) => [
      k,
      {
        ...v,
        syntaxRate: +(v.validSyntax / v.total).toFixed(4),
        compileRate: +(v.validCompile / v.total).toFixed(4),
        exactRate: +(v.exactPass / v.total).toFixed(4),
      },
    ]),
  );

  if (selfCheck) {
    // Sensitivity check: mutate 50 create/edit rows and confirm exactPass drops to 0%
    let mutatedPassed = 0;
    const sample = rows.filter((r) => r.kind === 'create' || r.kind === 'edit').slice(0, 50);
    for (const r of sample) {
      const broken = r.target.replace(/"([^"]+)"/, '"MUTATED_WRONG_VALUE"');
      const mutated = broken === r.target ? 'satsuki-compact-plan/1 unsupported\nreason "broken"\nend' : broken;
      if (scoreRow(r, mutated).exactPass) mutatedPassed++;
    }
    summary.mutationSensitivity = { tested: sample.length, falsePasses: mutatedPassed };
  }

  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const selfCheck = args.includes('--self-check');
  const positional = args.filter((a) => !a.startsWith('--'));
  const [datasetPath, predictionsPath] = positional;
  if (!datasetPath) {
    console.error('Usage: node eval-dsl.mjs <dataset.jsonl> [predictions.jsonl] [--self-check]');
    process.exit(1);
  }
  const result = await evaluateFile(datasetPath, predictionsPath ?? null, { selfCheck });
  console.log(JSON.stringify(result, null, 2));
}
