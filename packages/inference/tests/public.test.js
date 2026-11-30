import test from 'node:test';
import assert from 'node:assert/strict';
import { createInferenceClient } from '@satsuki/inference';
test('inference client generates raw text through an injected worker without UI/compiler/backend',async()=>{
 const client=createInferenceClient({modelRegistry:[{key:'host',repo:'host',revision:'pinned',networkPolicy:'remote-only',dtype:'q4',device:'webgpu'}],defaultModelKey:'host'});
 assert.equal(typeof globalThis.Worker,'undefined');
 class FixtureWorker {
  addEventListener(type,listener) { if(type==='message') this.listener=listener; }
  postMessage(message) {
   queueMicrotask(()=>{
    if(message.type==='load') { const request=message.modelRequest; this.identity={requestedKey:request.requestedKey,resolvedKey:request.resolvedKey,...request.config,manifest:null}; this.listener({data:{type:'loaded',id:message.id,identity:this.identity,loadMs:0}}); }
    else if(message.type==='generate') this.listener({data:{type:'result',id:message.id,text:'Raw worker text',identity:this.identity,metrics:{generationMs:0}}});
    else if(message.type==='dispose') this.listener({data:{type:'disposed',id:message.id}});
   });
  }
  terminate() {}
 }
 globalThis.Worker=FixtureWorker;
 try {
  await client.load(); const result=await client.generate([{role:'user',content:'Raw text only'}]);
  assert.equal(result.text,'Raw worker text'); assert.equal(result.spec,undefined); await client.dispose();
 } finally { delete globalThis.Worker; }
});
test('inference requires host model configuration',()=>{
 assert.throws(()=>createInferenceClient(),/modelRegistry must be a non-empty array/);
});

test('cancel and pagehide terminate in-flight loading, reject callers, and never retain a stale model', async () => {
 let worker; let terminations=0;
 class ControlledWorker {
  constructor(){ worker=this; this.listeners={}; }
  addEventListener(type,listener){ this.listeners[type]=listener; }
  postMessage(message){ this.last=message; }
  terminate(){ terminations++; }
 }
 const lifecycle=new EventTarget();
 const options={
  modelRegistry:[{key:'host',repo:'host',revision:'pinned',networkPolicy:'remote-only',dtype:'q4',device:'wasm'}],
  defaultModelKey:'host',workerFactory:()=>new ControlledWorker(),lifecycleTarget:lifecycle,
 };
 const client=createInferenceClient(options);
 const loading=client.load();
 lifecycle.dispatchEvent(new Event('pagehide'));
 await assert.rejects(loading,{name:'AbortError'});
 assert.equal(terminations,1);
 // A late message from the terminated worker cannot resurrect loaded state.
 worker.listeners.message({data:{type:'loaded',id:worker.last.id,identity:{},loadMs:1}});
 await assert.rejects(client.generate([{role:'user',content:'x'}]),/Load a model/);
 await client.dispose();
});

test('disposed clients fail closed instead of recreating workers', async () => {
 let creations=0;
 const client=createInferenceClient({
  modelRegistry:[{key:'host',repo:'host',revision:'pinned',networkPolicy:'remote-only',dtype:'q4',device:'wasm'}],
  defaultModelKey:'host',workerFactory:()=>{ creations++; throw new Error('must not create'); },lifecycleTarget:null,
 });
 await client.dispose();
 await assert.rejects(client.load(),/disposed/);
 assert.equal(creations,0);
});
