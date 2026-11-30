import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {generateValidated,createSatsukiAiAdapter,createCheckpointPromptRegistry} from '../packages/facade/adapter/index.js';
const text=JSON.stringify({version:'1',root:{id:'root',type:'text',text:'Complete prefix'}});
const messages=[{role:'user',content:'Create a text label'}];

test('explicit truncation rejects a valid complete prefix before parsing',async()=>{
 for(const raw of [text,'not JSON']){
  let calls=0;const state={draft:'keep'},before=structuredClone(state);
  await assert.rejects(generateValidated({async generate(){calls++;return{text:raw,metrics:{truncated:true}};}},messages,{maxRetries:0,diagnostics:'local-full',context:{state}}),e=>{
   assert.match(e.message,/was truncated/);assert.equal(e.result.spec,null);assert.equal(e.attempts.length,1);assert.equal(e.generationOutcome.firstAttemptSuccess,false);return true;
  });assert.equal(calls,1);assert.deepEqual(state,before);
 }
});

test('generic retry retains existing contract; explicit false and absent truncation remain accepted',async()=>{
 let calls=0;const result=await generateValidated({async generate(){return{text,metrics:{truncated:++calls===1}};}},messages,{maxRetries:1});
 assert.equal(calls,2);assert.equal(result.spec.root.text,'Complete prefix');assert.equal(result.generationOutcome.assistedSuccess,true);
 const normal=await generateValidated({async generate(){return{text,metrics:{}};}},messages,{maxRetries:0});assert.equal(normal.spec.root.id,'root');
});

test('public checkpoint adapter never retries or commits a truncated create/edit prefix',async()=>{
 const sha=s=>createHash('sha256').update(s).digest('hex'),system='host-truncation';
 const profile={version:'satsuki-checkpoint-profile/1',id:'truncation-fixture',source:{dataset:'fixture',trainSha256:'a'.repeat(64),devSha256:'b'.repeat(64),sourceProvenanceSha256:'c'.repeat(64)},prompt:{protocolVersion:'fixture/1',serialization:'compact-json-v1',chatTemplate:{applyChatTemplate:true,addGenerationPrompt:true,enableThinking:false},maxSequenceTokens:1536,routes:{create:{systemSha256:sha(system)},edit:{systemSha256:sha(system)}}},outputs:{create:{format:'satsuki-ast/1'},edit:{format:'satsuki-edit/1'}},componentAbi:{version:'satsuki-component-abi/1',id:'fixture',sha256:'d'.repeat(64)}};
 const registry=createCheckpointPromptRegistry();registry.register({profile,buildMessages:c=>[{role:'system',content:system},{role:'user',content:JSON.stringify({request:c.request,data:c.data,actions:c.actions,state:c.state,...(c.currentSpec?{currentSpec:c.currentSpec}:{})})}]});
 let calls=0,commits=0;const scene={version:'1',root:{id:'root',type:'text',text:'Keep'}},state={draft:'keep'},snapshot=structuredClone({scene,state});
 const ui={getSpec:()=>scene,getState:()=>state,getContext:()=>({data:{},state,actions:{}}),getRevisions:()=>({uiRevision:0,stateRevision:0,catalogRevision:0,contextFingerprint:'same'}),commitPrepared(){commits++;},render(){commits++;}};
 const inference={async load(){return{model:{manifest:{compatibilityProfile:profile}}};},interruptGeneration(){},async generate(_m,o){calls++;return{text:o.uiConstraints.isEdit?JSON.stringify({version:'satsuki-edit/1',ops:[{op:'set',id:'root',props:{text:'Changed'}}]}):text,metrics:{truncated:true}};}};
 const adapter=createSatsukiAiAdapter({inference,checkpointProfiles:registry});await adapter.load();
 for(const update of [false,true])await assert.rejects(adapter.generate('Change the label',{ui,update}),e=>{assert.equal(e.result.spec,null);assert.equal(e.attempts.length,1);return true;});
 assert.equal(calls,2);assert.equal(commits,0);assert.deepEqual({scene,state},snapshot);
});
