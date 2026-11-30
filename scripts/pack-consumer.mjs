import { cp, mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

export const PACK_SIZE_BUDGETS = Object.freeze({
  runtimeBytes: 1_000_000,
  inferenceBytes: 30_000_000,
  totalBytes: 31_000_000,
});

const forbiddenPathRules = [
  [/(^|\/)(?:training|corpora?|checkpoints?|weights?|artifacts?|playground|examples?)(\/|$)/i, 'development, model-weight or product-demo content'],
  [/(^|\/)(?:\.env(?:\.[^/]*)?|\.git(?:\/|$)|\.npmrc|\.pypirc|id_rsa|id_ed25519)(?:\/|$)/i, 'private environment or credential content'],
  [/(^|\/)(?:config\/models?|models?\/checkpoints?)(?:\.|\/|$)/i, 'concrete model registry or checkpoint content'],
  [/\.(?:pem|key|p12|pfx|ckpt|safetensors|gguf|onnx|onnx_data)$/i, 'credential or model-weight file'],
];

export function auditPackedFiles(files) {
  const violations = [];
  for (const file of files ?? []) {
    const path = String(file.path ?? '').replaceAll('\\', '/');
    for (const [pattern, reason] of forbiddenPathRules) if (pattern.test(path)) {
      violations.push({ path, reason });
      break;
    }
  }
  return violations;
}

export function measurePackedFiles(files) {
  const result = { runtimeBytes: 0, inferenceBytes: 0, totalBytes: 0 };
  for (const file of files ?? []) {
    const path = String(file.path ?? '').replaceAll('\\', '/');
    const bytes = Number(file.size) || 0;
    const inference = /^browser\/assets\/(?:worker-|.*\.wasm$)/.test(path)
      || /^node_modules\/@satsuki\/inference\//.test(path);
    result[inference ? 'inferenceBytes' : 'runtimeBytes'] += bytes;
    result.totalBytes += bytes;
  }
  return result;
}

export function assertPackPolicy(pack, budgets = PACK_SIZE_BUDGETS) {
  const violations = auditPackedFiles(pack.files);
  if (violations.length) throw new Error(`Forbidden tarball contents: ${violations.map(({ path, reason }) => `${path} (${reason})`).join(', ')}`);
  const sizes = measurePackedFiles(pack.files);
  for (const key of ['runtimeBytes', 'inferenceBytes', 'totalBytes']) {
    if (sizes[key] > budgets[key]) throw new Error(`Packed ${key} ${sizes[key]} exceeds budget ${budgets[key]}`);
  }
  return sizes;
}

export async function packConsumer(root = process.cwd()) {
  const staging = await mkdtemp(join(tmpdir(), 'satsuki-pack-'));
  const units = ['ir','compiler','renderer','inference','components'];
  await cp(resolve(root,'packages/facade'), staging, {recursive:true});
  await cp(resolve(root,'dist/sdk'),join(staging,'browser'),{recursive:true});
  await cp(resolve(root,'packages/components/styles'),join(staging,'browser/styles'),{recursive:true});
  for(const unit of units) {
    await mkdir(join(staging,'node_modules/@satsuki'),{recursive:true});
    await cp(resolve(root,`packages/${unit}`),join(staging,'node_modules/@satsuki',unit),{recursive:true});
  }
  const manifest=JSON.parse(await readFile(join(staging,'package.json'),'utf8'));
  manifest.bundledDependencies=units.map(unit=>`@satsuki/${unit}`);
  manifest.files.push('browser/**');
  manifest.exports['./browser/*']='./browser/*';
  // npm does not install unbundled transitive dependencies of bundled local packages.
  // Hoist their external runtime requirements into the single-install manifest.
  for(const unit of units) {
    const dependencyManifest=JSON.parse(await readFile(resolve(root,`packages/${unit}/package.json`),'utf8'));
    for(const [name,version] of Object.entries(dependencyManifest.dependencies ?? {})) if(!name.startsWith('@satsuki/')) manifest.dependencies[name]=version;
  }
  await writeFile(join(staging,'package.json'),JSON.stringify(manifest,null,2));
  await mkdir(resolve(root,'artifacts/packages'),{recursive:true});
  const npm=process.platform==='win32'?'npm.cmd':'npm';
  const result=execFileSync(npm,['pack','--json','--pack-destination',resolve(root,'artifacts/packages')],{cwd:staging,encoding:'utf8',shell:process.platform==='win32'});
  const packages=JSON.parse(result);
  const sizes = assertPackPolicy(packages[0]);
  const receipt = { staging, policy: { passed: true, forbiddenFileCount: 0, explicitAbsences: ['config/models.js','training/','corpus/','checkpoints/','playground/','examples/','.env'], budgets: PACK_SIZE_BUDGETS, sizes }, packages };
  await writeFile(resolve(root,'artifacts/packages/pack-receipt.json'),JSON.stringify(receipt,null,2));
  return {tarball:resolve(root,'artifacts/packages',packages[0].filename),files:packages[0].entryCount,bytes:packages[0].size,staging,sizes};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(await packConsumer()));
}
