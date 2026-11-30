import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createCheckpointPromptRegistry } from '../adapter/checkpoint-prompt-registry.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const system = 'Host-owned exact system prompt';
const profile = (id = 'host-profile') => ({version:'satsuki-checkpoint-profile/1',id,
  source:{dataset:'host-data',trainSha256:'a'.repeat(64),devSha256:'b'.repeat(64),sourceProvenanceSha256:'c'.repeat(64)},
  prompt:{protocolVersion:'host-messages/1',serialization:'compact-json-v1',chatTemplate:{applyChatTemplate:true,addGenerationPrompt:true,enableThinking:false},maxSequenceTokens:512,routes:{create:{systemSha256:digest(system)},edit:{systemSha256:digest(system)}}},
  outputs:{create:{format:'satsuki-ast/1'},edit:{format:'satsuki-edit/1'}},componentAbi:{version:'satsuki-component-abi/1',id:'host-kit',sha256:'d'.repeat(64)}});
const context = {request:'  Set the title to payload  ',data:{records:[1]},actions:['save'],state:{draft:'keep'}};
function builder(value) {const user={request:value.request.trim(),data:value.data??{},actions:value.actions??[],state:value.state??{}};if(value.currentSpec!=null)user.currentSpec=value.currentSpec;return[{role:'system',content:system},{role:'user',content:JSON.stringify(user)}];}
const constraints = edit => ({format:edit?'satsuki-edit/1':'satsuki-ast/1',isEdit:edit});

test('no profile preserves generic path; independent host profiles register without built-ins', async()=>{
  const registry=createCheckpointPromptRegistry();assert.equal(registry.resolve(null),null);assert.equal(registry.resolve(undefined),null);
  for(const id of ['host-one','host-two']){const p=profile(id);registry.register({profile:p,buildMessages:builder});p.source.dataset='mutated';const resolved=registry.resolve(profile(id));for(const edit of [false,true]){const input={...context,...(edit?{currentSpec:{root:{id:'r'}}}:{})};assert.deepEqual(await resolved.buildMessages(input,{uiConstraints:constraints(edit)}),builder(input));}}
});
test('duplicates, unknown and counterfeit same-ID profiles fail closed',()=>{
  const r=createCheckpointPromptRegistry();r.register({profile:profile(),buildMessages:builder});assert.throws(()=>r.register({profile:profile(),buildMessages:builder}),/Duplicate/);assert.throws(()=>r.resolve(profile('unknown')),/Unknown/);
  for(const mutate of [p=>p.source.trainSha256='f'.repeat(64),p=>p.componentAbi.sha256='e'.repeat(64),p=>p.prompt.routes.edit.systemSha256='0'.repeat(64)]){const p=profile();mutate(p);assert.throws(()=>r.resolve(p),/does not match/);}
  assert.throws(()=>r.register({profile:profile('bad'),buildMessages:null}),/must be a function/);
});
test('capability validation is explicit and incompatible hosts never invoke builder',async()=>{
  const r=createCheckpointPromptRegistry();let calls=0;r.register({profile:profile(),validateCapabilities:c=>({compatible:c?.kit==='expected'}),buildMessages:x=>(calls++,builder(x))});const p=r.resolve(profile());await assert.rejects(()=>p.buildMessages(context,{capabilities:{kit:'wrong'},uiConstraints:constraints(false)}),/capability/);assert.equal(calls,0);await p.buildMessages(context,{capabilities:{kit:'expected'},uiConstraints:constraints(false)});assert.equal(calls,1);
});
test('counterfeit prompts, changed user context, wrong route and malformed messages reject',async()=>{
  for(const mutate of [m=>m[0].content+=' altered',m=>{const c=JSON.parse(m[1].content);c.data={invented:true};m[1].content=JSON.stringify(c);},m=>m.push({role:'assistant',content:'success'})]){const r=createCheckpointPromptRegistry();r.register({profile:profile(),buildMessages:x=>{const m=builder(x);mutate(m);return m;}});await assert.rejects(()=>r.resolve(profile()).buildMessages(context,{uiConstraints:constraints(false)}));}
  const r=createCheckpointPromptRegistry();r.register({profile:profile(),buildMessages:builder});await assert.rejects(()=>r.resolve(profile()).buildMessages(context,{uiConstraints:constraints(true)}),/route/);
});
test('builder mutation is isolated and returned messages immutable',async()=>{
  const r=createCheckpointPromptRegistry();r.register({profile:profile(),buildMessages:x=>{const m=builder(x);x.data.records.push(2);return m;}});const input=structuredClone(context),messages=await r.resolve(profile()).buildMessages(input,{uiConstraints:constraints(false)});assert.deepEqual(input,context);assert.ok(Object.isFrozen(messages)&&Object.isFrozen(messages[0]));
});

test('distinct host integrations actually use distinct builders and exact edit scene context',async()=>{
  const r=createCheckpointPromptRegistry(),calls=[];
  for(const id of ['first','second']){const p=profile(id),ownSystem=`System for ${id}`;for(const route of ['create','edit'])p.prompt.routes[route].systemSha256=digest(ownSystem);r.register({profile:p,buildMessages:input=>{calls.push(id);const m=builder(input);m[0].content=ownSystem;return m;}});
    const scene={version:'1',root:{id:`${id}-root`,type:'column',children:[{id:'exact-target',type:'text',text:'keep'}]}},input={...context,currentSpec:scene};const messages=await r.resolve(p).buildMessages(input,{uiConstraints:constraints(true)});assert.equal(messages[0].content,ownSystem);assert.deepEqual(JSON.parse(messages[1].content).currentSpec,scene);
  }
  assert.deepEqual(calls,['first','second']);
});

test('async integration errors and altered edit context/system fail closed',async()=>{
  const input={...context,currentSpec:{root:{id:'real-parent',children:[{id:'real-target'}]}}};
  for(const buildMessages of [async()=>{throw new Error('host builder rejected');},async x=>{const m=builder(x),user=JSON.parse(m[1].content);user.currentSpec.root.id='counterfeit';m[1].content=JSON.stringify(user);return m;},async x=>{const m=builder(x);await Promise.resolve();m[0].content='counterfeit system';return m;}]){const r=createCheckpointPromptRegistry();r.register({profile:profile(),buildMessages});await assert.rejects(()=>r.resolve(profile()).buildMessages(input,{uiConstraints:constraints(true)}),/host builder rejected|changed request context|system prompt hash/);}
  assert.equal(input.currentSpec.root.id,'real-parent');
});

test('capability validator receives an isolated snapshot',async()=>{
  const r=createCheckpointPromptRegistry(),capabilities={types:{custom:{fields:['value']}}};r.register({profile:profile(),buildMessages:builder,validateCapabilities:async c=>{c.types.custom.fields.push('invented');return{compatible:true};}});await r.resolve(profile()).buildMessages(context,{capabilities,uiConstraints:constraints(false)});assert.deepEqual(capabilities,{types:{custom:{fields:['value']}}});
});
