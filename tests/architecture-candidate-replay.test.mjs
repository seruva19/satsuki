import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { replayNaturalPilot } from '../training/benchmarks/replay-natural-pilot.mjs';
import { replayExposedRegression } from '../training/benchmarks/replay-exposed-regression-v1.mjs';
import { assertEvidenceUnchanged, assertReportOutsideSdk, bindFile, captureEvidence, loadGoldCohorts, outputsFromTargets, requireSuccessfulReplay, writeExclusiveReport } from '../scripts/replay-architecture-candidate.mjs';

const project = resolve('.');
const sdkRoot = resolve('artifacts/package-architecture-next-v1');

test('loads the four pinned, disjoint gold cohorts and derives one untruncated target per row', async () => {
  const loaded = await loadGoldCohorts(project);
  assert.deepEqual(Object.fromEntries(Object.entries(loaded.groups).map(([k, v]) => [k, v.length])),
    { train: 63, dev: 42, holdout: 24, regression: 4 });
  assert.equal(loaded.rows.length, 133);
  const outputs = outputsFromTargets(loaded.rows);
  assert.equal(outputs.length, 133);
  assert.ok(outputs.every(o => typeof o.id === 'string' && o.text.length > 0 && o.truncated === false));
  assert.deepEqual(outputs[0], { id: loaded.rows[0].id, text: loaded.rows[0].target, truncated: false });
});

test('malformed pilot output and failed regression output cannot pass their cohorts', async () => {
  const loaded = await loadGoldCohorts(project);
  const row = loaded.groups.dev[0], badRow = structuredClone(row);
  const pilot = await replayNaturalPilot({ rows: [badRow], outputs: [{ id: row.id, text: 'not a canonical line plan', truncated: false }], sdkRoot });
  assert.throws(() => requireSuccessfulReplay('malformed-pilot', pilot, 1), /replay failures/);

  const regressionRows = loaded.groups.regression;
  const outputs = outputsFromTargets(regressionRows); outputs[0].text = 'malformed';
  const regression = await replayExposedRegression({ rows: regressionRows, outputs, sdkRoot });
  assert.throws(() => requireSuccessfulReplay('failed-regression', regression, 4), /replay failures/);
});

test('source and input byte drift is detected, and report writes never overwrite', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'architecture-replay-test-'));
  try {
    const input = join(temp, 'input.jsonl'); await writeFile(input, '{"x":1}\n');
    const binding = await bindFile(input); await writeFile(input, '{"x":2}\n');
    await assert.rejects(assertEvidenceUnchanged(project, {}, sdkRoot, [binding]), /input changed during replay/);

    const fakeSdk = join(temp, 'sdk'); await mkdir(join(fakeSdk, 'packages'), { recursive: true });
    await writeFile(join(fakeSdk, 'package.json'), '{"version":"test"}');
    await writeFile(join(fakeSdk, 'package-lock.json'), '{}');
    await writeFile(join(fakeSdk, 'packages', 'a.js'), 'export {};');
    const evidence = await captureEvidence(project, fakeSdk);
    await writeFile(join(fakeSdk, 'packages', 'b.js'), 'export {};');
    await assert.rejects(assertEvidenceUnchanged(project, evidence, fakeSdk, []), /candidate SDK or replay source changed/);

    const report = join(temp, 'report.json'); await writeExclusiveReport(report, { status: 'first' });
    const original = await readFile(report, 'utf8');
    await assert.rejects(writeExclusiveReport(report, { status: 'replacement' }));
    assert.equal(await readFile(report, 'utf8'), original);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('report destinations are rejected inside the SDK by lexical path or junction resolution', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'architecture-report-confinement-'));
  try {
    const sdk = join(temp, 'sdk'); await mkdir(join(sdk, 'packages'), { recursive: true });
    await assert.rejects(assertReportOutsideSdk(join(sdk, 'packages', 'report.json'), sdk), /outside the candidate SDK root/);
    const alias = join(temp, 'sdk-alias');
    try { await symlink(join(sdk, 'packages'), alias, 'junction'); }
    catch (error) { t.skip(`junction unavailable: ${error.message}`); return; }
    await assert.rejects(assertReportOutsideSdk(join(alias, 'report.json'), sdk), /resolves inside the candidate SDK root/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
