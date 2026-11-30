import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runArchitectureCandidateGate } from '../scripts/check-architecture-candidate.mjs';

async function fixture({ failingPackage = false, mutate = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'architecture-gate-'));
  await mkdir(join(root, 'packages', 'one', 'tests'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"private":true,"type":"module"}');
  await writeFile(join(root, 'packages', 'one', 'package.json'), JSON.stringify({ name: 'one', type: 'module', scripts: { test: 'node --test tests/*.test.js' } }));
  await writeFile(join(root, 'packages', 'one', 'tests', 'one.test.js'), `import test from 'node:test';import assert from 'node:assert/strict';test('one',()=>assert.equal(1,${failingPackage ? 2 : 1}));`);
  const boundary = join(root, 'boundary.mjs');
  const ownership = join(root, 'ownership.mjs');
  await writeFile(boundary, mutate ? `import{appendFile}from'node:fs/promises';await appendFile(${JSON.stringify(join(root, 'package.json'))},' ');` : 'process.exitCode=0;');
  await writeFile(ownership, 'console.log(JSON.stringify({passed:true,entries:1}));');
  return { root, boundary, ownership };
}

async function protectProjectPackage(t) {
  const path = new URL('../package.json', import.meta.url);
  const before = await readFile(path);
  t.after(async () => assert.deepEqual(await readFile(path), before, 'gate test mutated repository package.json'));
}

test('gate runs every check, records failure, and never waives a failing package', async t=>{
  await protectProjectPackage(t);
  const {root,boundary,ownership}=await fixture({failingPackage:true});
  t.after(() => rm(root, { recursive: true, force: true }));
  const extra=join(root,'extra.test.mjs'); await writeFile(extra,"import test from'node:test';test('extra',()=>{});");
  const report=`${root}-report.json`;
  t.after(() => rm(report, { force: true }));
  const result=await runArchitectureCandidateGate({root,boundaryScript:boundary,ownershipScript:ownership,fixtures:[extra],report});
  assert.equal(result.passed,false); assert.equal(result.incomplete,false); assert.deepEqual(result.counts,{total:4,passed:3,failed:1,unrun:0});
  assert.equal(JSON.parse(await readFile(report,'utf8')).passed,false);
  await assert.rejects(runArchitectureCandidateGate({root,boundaryScript:boundary,ownershipScript:ownership,report}),/EEXIST/);
});

test('gate fails source mutation even when commands pass',async t=>{
  await protectProjectPackage(t);
  const {root,boundary,ownership}=await fixture({mutate:true});
  t.after(() => rm(root, { recursive: true, force: true }));
  const result=await runArchitectureCandidateGate({root,boundaryScript:boundary,ownershipScript:ownership});
  assert.equal(result.counts.failed,0); assert.equal(result.sourceStable,false); assert.equal(result.passed,false);
});

test('missing package test is incomplete rather than silently skipped',async t=>{
  await protectProjectPackage(t);
  const {root,boundary,ownership}=await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest=join(root,'packages','one','package.json'); await writeFile(manifest,'{"name":"one","type":"module"}');
  const result=await runArchitectureCandidateGate({root,boundaryScript:boundary,ownershipScript:ownership});
  assert.equal(result.incomplete,true); assert.equal(result.counts.unrun,1); assert.equal(result.passed,false);
});

test('a timed-out check fails while all later checks still execute', async t => {
  await protectProjectPackage(t);
  const { root, ownership } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const boundary = join(root, 'slow-boundary.mjs');
  const childPidFile = join(root, 'child.pid');
  const extra = join(root, 'after-timeout.test.mjs');
  await writeFile(boundary, `import{spawn}from'node:child_process';import{writeFile}from'node:fs/promises';const child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore'});await writeFile(${JSON.stringify(childPidFile)},String(child.pid));await new Promise(resolve=>setTimeout(resolve,30000));`);
  await writeFile(extra, "import test from 'node:test';test('still runs',()=>{});");
  const result = await runArchitectureCandidateGate({ root, boundaryScript: boundary, ownershipScript: ownership, fixtures: [extra], timeoutMs: 5000 });
  assert.equal(result.passed, false);
  assert.equal(result.checks.length, 4);
  assert.ok(result.checks.slice(1).every(check => check.status !== 'unrun'));
  assert.equal(result.checks[0].timedOut, true);
  const childPid = Number(await readFile(childPidFile, 'utf8'));
  assert.throws(() => process.kill(childPid, 0), /ESRCH|no such process|not found/i);
});

test('report output cannot mutate the candidate tree', async t => {
  await protectProjectPackage(t);
  const { root, boundary, ownership } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    runArchitectureCandidateGate({ root, boundaryScript: boundary, ownershipScript: ownership, report: join(root, 'gate.json') }),
    /outside candidate root/
  );
  await assert.rejects(
    runArchitectureCandidateGate({ root, boundaryScript: boundary, ownershipScript: ownership, report: join(root, '..report.json') }),
    /outside candidate root/
  );
});

test('report confinement resolves an outside junction before admitting output', async t => {
  await protectProjectPackage(t);
  const { root, boundary, ownership } = await fixture();
  const container = await mkdtemp(join(tmpdir(), 'architecture-report-link-'));
  const link = join(container, 'candidate-link');
  t.after(() => rm(container, { recursive: true, force: true }));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(root, link, 'junction');
  await assert.rejects(
    runArchitectureCandidateGate({ root, boundaryScript: boundary, ownershipScript: ownership, report: join(link, 'gate.json') }),
    /outside candidate root/
  );
});

test('runtime ownership audit rejects a V7 profile leaked from components even when legacy boundaries pass', async t => {
  await protectProjectPackage(t);
  const root = await mkdtemp(join(tmpdir(), 'architecture-ownership-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'));
  await mkdir(join(root, 'packages', 'components', 'tests'), { recursive: true });
  await writeFile(join(root, 'packages', 'components', 'package.json'), JSON.stringify({
    name: '@satsuki/components', type: 'module', exports: './index.js',
    scripts: { test: 'node --test tests/*.test.js' }
  }));
  await writeFile(join(root, 'packages', 'components', 'index.js'), 'export const CURRICULUM_V7_CHECKPOINT_PROFILE = {};');
  await writeFile(join(root, 'packages', 'components', 'tests', 'pass.test.js'), "import test from 'node:test';test('pass',()=>{});");
  const result = await runArchitectureCandidateGate({ root });
  assert.equal(result.checks[0].name, 'package-boundary-audit');
  assert.equal(result.checks[0].status, 'passed', result.checks[0].stdoutTail || result.checks[0].stderrTail);
  assert.equal(result.checks[1].name, 'runtime-entry-ownership-audit');
  assert.equal(result.checks[1].status, 'failed');
  assert.match(result.checks[1].stdoutTail, /checkpoint_symbol_outside_host/);
  assert.equal(result.passed, false);
});

test('empty package and runtime inventories cannot pass', async t => {
  await protectProjectPackage(t);
  const root = await mkdtemp(join(tmpdir(), 'architecture-empty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'packages'));
  const boundary = join(root, 'boundary.mjs');
  const ownership = join(root, 'ownership.mjs');
  await writeFile(boundary, 'process.exitCode=0;');
  await writeFile(ownership, 'console.log(JSON.stringify({passed:true,entries:0}));');
  const result = await runArchitectureCandidateGate({ root, boundaryScript: boundary, ownershipScript: ownership });
  assert.equal(result.passed, false);
  assert.equal(result.checks.find(check => check.name === 'runtime-entry-ownership-audit').status, 'failed');
  assert.equal(result.checks.find(check => check.name === 'package-test-inventory').status, 'failed');
});
