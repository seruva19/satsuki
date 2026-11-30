import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const CURATED_EVENT_DECLARATIONS = [
  'packages/ir/contracts/capabilities.d.ts',
  'packages/ir/contracts/events.d.ts',
  'packages/facade/platform/indexeddb-scene-storage.d.ts',
  'packages/ir/contracts/persistence.d.ts',
  'packages/ir/contracts/scene-storage.d.ts',
  'packages/ir/contracts/schema.d.ts',
  'packages/renderer/core/index.d.ts',
  'packages/renderer/core/renderer.d.ts',
  'packages/components/ui/controls.d.ts',
  'packages/components/ui/descriptors.d.ts',
  'packages/inference/inference/release-assets.d.ts',
  'packages/inference/inference/sha256-stream.d.ts',
  'packages/facade/adapter/index.d.ts',
  'packages/facade/index.d.ts',
  'packages/facade/library/capabilities.d.ts',
  'packages/facade/library/index.d.ts',
];

async function declarationHashes(root = '.') {
  return Object.fromEntries(await Promise.all(CURATED_EVENT_DECLARATIONS.map(async path => [
    path,
    createHash('sha256').update(await readFile(`${root}/${path.replace(/^packages\//, '')}`)).digest('hex'),
  ])));
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join('\n'));
}

test('build:types preserves precise curated declarations across repeated runs', { timeout: 120_000 }, async () => {
  const before = await declarationHashes('packages');
  run(process.execPath, ['scripts/build-types.mjs']);
  const afterFirstBuild = await declarationHashes('packages');
  const artifactAfterFirstBuild = await declarationHashes('artifacts/package-types');
  run(process.execPath, ['scripts/build-types.mjs']);
  const afterSecondBuild = await declarationHashes('packages');
  const artifactAfterSecondBuild = await declarationHashes('artifacts/package-types');

  assert.deepEqual(afterFirstBuild, before);
  assert.deepEqual(afterSecondBuild, before);
  assert.deepEqual(artifactAfterFirstBuild, before);
  assert.deepEqual(artifactAfterSecondBuild, before);

  run(process.execPath, [
    'node_modules/typescript/bin/tsc',
    '--noEmit',
    '--strict',
    '--skipLibCheck',
    '--module', 'nodenext',
    '--moduleResolution', 'nodenext',
    '--target', 'esnext',
    '--lib', 'esnext,dom',
    'tests/types/event-payload-abi.ts',
  ]);
  run(process.execPath, [
    'node_modules/typescript/bin/tsc',
    '--noEmit',
    '--strict',
    '--module', 'nodenext',
    '--moduleResolution', 'nodenext',
    '--target', 'esnext',
    '--lib', 'esnext,dom',
    'tests/types/release-assets-abi.ts',
  ]);
});
