import ts from 'typescript';
import { readdir, copyFile, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { resolve, dirname, relative } from 'node:path';

// These declarations describe contracts that cannot be inferred precisely from
// JavaScript alone (readonly data, generics, and the typed event ABI). Keep the
// checked-in declaration as the source of truth and reapply it to both type
// outputs after TypeScript emits the inferred declarations.
const curatedDeclarations = [
 'compiler/compiler/prompt.d.ts',
 'ir/contracts/capabilities.d.ts',
 'ir/contracts/response.d.ts',
 'ir/contracts/events.d.ts',
 'facade/platform/indexeddb-scene-storage.d.ts',
 'ir/contracts/persistence.d.ts',
 'ir/contracts/scene-storage.d.ts',
 'ir/contracts/replay.d.ts',
 'ir/contracts/recipes.d.ts',
 'ir/contracts/schema.d.ts',
 'renderer/core/index.d.ts',
 'renderer/core/adapter-conformance.d.ts',
 'renderer/core/renderer.d.ts',
 'components/ui/controls.d.ts',
 'components/ui/descriptors.d.ts',
 'inference/inference/release-assets.d.ts',
 'inference/inference/browser-cache-storage.d.ts',
 'inference/inference/verified-transformers-assets.d.ts',
 'inference/inference/decoder-diagnostic.d.ts',
 'inference/inference/json-decoding.d.ts',
 'inference/inference/sha256-stream.d.ts',
 'facade/adapter/index.d.ts',
 'facade/adapter/checkpoint-prompt-registry.d.ts',
 'facade/adapter/generation.d.ts',
 'facade/index.d.ts',
 'facade/library/capabilities.d.ts',
 'facade/library/index.d.ts',
 'facade/library/prompt.d.ts',
];
const curatedContents = new Map(await Promise.all(curatedDeclarations.map(async path => [
 path,
 await readFile(resolve('packages',path),'utf8'),
])));

const files=[];
async function walk(path) { for(const entry of await readdir(path,{withFileTypes:true})) { const file=resolve(path,entry.name); if(entry.isDirectory()) await walk(file); else if(file.endsWith('.js')) files.push(file); } }
await walk('packages');
const output=resolve('artifacts/package-types');
// Never let declarations for deleted/moved implementation files leak back into
// a package from an earlier emit. Curated declarations are restored below.
await rm(output,{recursive:true,force:true});
const program=ts.createProgram(files.filter(file=>!/[\\/]playground[\\/]|[\\/]tests[\\/]/.test(file)), {allowJs:true,checkJs:false,declaration:true,emitDeclarationOnly:true,skipLibCheck:true,noEmitOnError:false,target:ts.ScriptTarget.ESNext,module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext,rootDir:resolve('packages'),outDir:output});
const result=program.emit();
const diagnostics=ts.getPreEmitDiagnostics(program).concat(result.diagnostics);
await mkdir(output,{recursive:true});
await writeFile(resolve(output,'diagnostics.log'),ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:x=>x,getCurrentDirectory:()=>process.cwd(),getNewLine:()=> '\n'}));
if(result.emitSkipped) throw new Error('Declaration emit skipped');
for(const unit of ['ir','compiler','renderer','inference','components','facade']) {
 const declarationFiles=[];
 async function copy(dir) {for(const entry of await readdir(dir,{withFileTypes:true})) { const file=resolve(dir,entry.name); if(entry.isDirectory()) await copy(file); else if(file.endsWith('.d.ts')) { const destination=resolve('packages',relative(output,file)); await mkdir(dirname(destination),{recursive:true}); await copyFile(file,destination); declarationFiles.push(destination); }}}
 await copy(resolve(output,unit));
 const path=resolve('packages',unit,'package.json'); const manifest=JSON.parse(await readFile(path,'utf8')); manifest.types=manifest.exports['.'].replace(/\.js$/,'.d.ts'); await writeFile(path,JSON.stringify(manifest,null,2)+'\n');
 console.log(`${unit}: ${declarationFiles.length} declarations`);
}
for(const [path,content] of curatedContents) {
 const packagePath=resolve('packages',path);
 const artifactPath=resolve(output,path);
 await mkdir(dirname(packagePath),{recursive:true});
 await mkdir(dirname(artifactPath),{recursive:true});
 await Promise.all([writeFile(packagePath,content),writeFile(artifactPath,content)]);
}
console.log(`${curatedContents.size} curated declarations preserved`);
console.log(`${diagnostics.length} declaration inference diagnostics recorded for review`);
