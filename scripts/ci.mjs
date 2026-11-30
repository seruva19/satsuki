import { spawnSync } from 'node:child_process';

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('CI must be started through npm so npm_execpath is available');
const npm = process.execPath;
const npmArgs = (...args) => [npmCli, ...args];
const checks = [
  ['JavaScript regression', npm, npmArgs('test', '--', '--test-concurrency=4')],
  ['Workspace package tests', npm, npmArgs('test', '--workspaces', '--if-present')],
  ['Package boundaries', npm, npmArgs('run', 'check:boundaries')],
  ['SDK build', npm, npmArgs('run', 'build:sdk')],
  ['Declaration build', npm, npmArgs('run', 'build:types')],
  ['Packed consumer policy', npm, npmArgs('run', 'pack:consumer')],
];

for (const [label, command, args] of checks) {
  console.log(`\n[ci] ${label}`);
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log('\n[ci] Required CPU checks passed. Hardware browser/WebGPU qualification: UNRUN (separate hardware gate).');
