import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const candidate = resolve(root, 'artifacts/package-architecture-next-v1');
const contracts = [
  'compiler/compiler/prompt.d.ts',
  'ir/contracts/capabilities.d.ts',
  'ir/contracts/response.d.ts',
  'renderer/core/adapter-conformance.d.ts',
  'components/ui/descriptors.d.ts',
  'facade/adapter/checkpoint-prompt-registry.d.ts',
  'facade/index.d.ts',
  'facade/library/index.d.ts',
  'facade/library/prompt.d.ts',
];

async function snapshots(base) {
  return Object.fromEntries(await Promise.all(contracts.map(async path => [
    path, await readFile(join(base, path), 'utf8'),
  ])));
}

test('declaration regeneration preserves repaired public contracts in a disposable candidate copy', { timeout: 120000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'satsuki-declarations-next-'));
  try {
    await cp(join(candidate, 'packages'), join(scratch, 'packages'), { recursive: true });
    const before = await snapshots(join(scratch, 'packages'));
    for (let iteration = 0; iteration < 2; iteration++) {
      const result = spawnSync(process.execPath, [resolve(root, 'scripts/build-types.mjs')], {
        cwd: scratch, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(await snapshots(join(scratch, 'packages')), before);
      assert.deepEqual(await snapshots(join(scratch, 'artifacts/package-types')), before);
    }
    // Emitting from the removed modules must not resurrect their old declarations.
    const files = [];
    async function walk(dir) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else files.push(relative(scratch, path).replaceAll('\\', '/'));
      }
    }
    await walk(join(scratch, 'packages/components'));
    assert.equal(files.some(path => /checkpoint-(?:profile|abi)\.d\.ts$/.test(path)), false);
    assert.deepEqual(await snapshots(join(candidate, 'packages')), before, 'original candidate remains untouched');
  } finally {
    assert.match(relative(resolve(tmpdir()), scratch), /^satsuki-declarations-next-[^/\\]+$/);
    await rm(scratch, { recursive: true, force: true });
  }
});
