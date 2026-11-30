/** Deterministic CPU SDK contract evidence; no model quality measurement. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {createSatsuki} from '../artifacts/native-line-sdk-draft-v1/packages/facade/index.js';
import {createCheckpointPromptRegistry,buildLineCheckpointMessages} from '../artifacts/native-line-sdk-draft-v1/packages/facade/adapter/index.js';
import {createLineCodec} from '../packages/compiler/compiler/line-codec.js';
import {defaultPlanRecipes} from '../packages/components/ui/plan-recipes.js';
import {defaultCatalog} from '../packages/components/ui/catalog.js';
import {buildCapabilitySnapshot} from '../packages/facade/library/capabilities.js';
const SYSTEM='CPU contract fixture: canonical compact line output.';
const sha=x=>createHash('sha256').update(x).digest('hex');
const codec=createLineCodec({capabilities:buildCapabilitySnapshot({catalog:defaultCatalog}),recipes:defaultPlanRecipes});
const plan=fields=>({version:'satsuki-compact-plan/1',...fields});
const edit=actions=>plan({outcome:'edit',actions});
const select=id=>({id});
const nodes=node=>[node,...(node.children??[]).flatMap(nodes)];
const path=(object,key)=>key.split('.').reduce((value,part)=>value?.[part],object);
async function fixture(){
  const dom=new JSDOM('<main></main>'),target=dom.window.document.querySelector('main'),queue=[],calls=[];
  const profile={version:'satsuki-checkpoint-profile/1',id:'local-journey-fixture',source:{dataset:'cpu-contract',trainSha256:'a'.repeat(64),devSha256:'b'.repeat(64),sourceProvenanceSha256:'c'.repeat(64)},prompt:{protocolVersion:'fixture/1',serialization:'satsuki-compact-plan-line/1',chatTemplate:{applyChatTemplate:true,addGenerationPrompt:true,enableThinking:false},maxSequenceTokens:1536,routes:{create:{systemSha256:sha(SYSTEM)},edit:{systemSha256:sha(SYSTEM)}}},outputs:{create:{format:'satsuki-compact-plan-line/1'},edit:{format:'satsuki-compact-plan-line/1'}},componentAbi:{version:'satsuki-component-abi/1',id:'fixture',sha256:'d'.repeat(64)}};
  const identity={manifest:{compatibilityProfile:profile},outputProtocol:{format:'satsuki-compact-plan-line/1',decoderVersion:'satsuki-line-greedy-v1'}};
  const inference={load:async()=>({model:identity}),getLoadedProtocol:()=>identity.outputProtocol,interruptGeneration(){},async generate(messages){assert.ok(queue.length,'No unplanned inference');calls.push(messages);return{text:queue.shift(),metrics:{truncated:false}};}};
  const registry=createCheckpointPromptRegistry();registry.register({profile,buildMessages:c=>buildLineCheckpointMessages(c,{systemPrompt:SYSTEM})});
  const app=createSatsuki({target,state:{hostMarker:'preserve'},actions:{},inference,checkpointProfiles:registry,ambientCanvas:false});
  await app.load('fixture');
  return {app,dom,target,calls,async turn(value,request,create=false){queue.push(codec.serialize(value));return create?app.generate(request,{maxRetries:0,maxNewTokens:384}):app.update(request,{maxRetries:0,maxNewTokens:384});},async close(){assert.equal(queue.length,0);await app.destroy();dom.window.close();}};
}

test('create, type, rename and removals preserve input identity/value and remove only its local state',async()=>{
  const f=await fixture();try{
    assert.equal((await f.turn(plan({outcome:'create',layout:'column',items:[{type:'heading',text:'Address book'},{type:'input',label:'Contact name'},{type:'button',label:'Add contact'}]}),'Make a column with heading Address book, input Contact name and button Add contact.',true)).status,'ready');
    const initial=nodes(f.app.getSpec().root),input=initial.find(n=>n.type==='input'),heading=initial.find(n=>n.type==='heading'),button=initial.find(n=>n.type==='button');
    const element=f.target.querySelector('input');element.value='Juniper';element.dispatchEvent(new f.dom.window.Event('input',{bubbles:true}));
    assert.equal(path(f.app.getState(),input.bind),'Juniper');
    const localBefore=structuredClone(f.app.getState());
    assert.equal((await f.turn(edit([{action:'set',target:select(heading.id),props:{text:'Friends'}}]),'Rename the heading to Friends.')).status,'ready');
    assert.equal(nodes(f.app.getSpec().root).find(n=>n.type==='input').id,input.id);assert.equal(f.target.querySelector('input').value,'Juniper');
    assert.equal((await f.turn(edit([{action:'remove',target:select(button.id)}]),'Remove the Add contact button.')).status,'ready');
    assert.equal(f.target.querySelector('button'),null);assert.equal(f.target.querySelector('input').value,'Juniper');assert.deepEqual(f.app.getState(),localBefore);
    assert.equal((await f.turn(edit([{action:'remove',target:select(input.id)}]),'Remove the Contact name input.')).status,'ready');
    assert.equal(f.target.querySelector('input'),null);assert.equal(path(f.app.getState(),input.bind),undefined);assert.equal(f.app.getState().hostMarker,'preserve');
    assert.deepEqual(nodes(f.app.getSpec().root).map(n=>n.type),['column','heading']);assert.equal(f.calls.length,4);
  }finally{await f.close();}
});

test('slider value survives a cross-container move with stable identity and binding',async()=>{
  const f=await fixture();try{
    await f.turn(plan({outcome:'create',layout:'column',items:[{type:'row',items:[{type:'slider',label:'Lamp power'}]},{type:'card',items:[{type:'text',text:'Destination'}]}]}),'Create a row with Lamp power slider and a card containing Destination text.',true);
    const all=nodes(f.app.getSpec().root),slider=all.find(n=>n.type==='slider'),card=all.find(n=>n.type==='card');
    const element=f.target.querySelector('input[type="range"]');element.value='73';element.dispatchEvent(new f.dom.window.Event('input',{bubbles:true}));
    const before=structuredClone(f.app.getState());
    assert.equal((await f.turn(edit([{action:'move',target:select(slider.id),parent:select(card.id)}]),'Move the Lamp power slider into the card after its text.')).status,'ready');
    const moved=nodes(f.app.getSpec().root).find(n=>n.type==='card').children.at(-1);
    assert.equal(moved.id,slider.id);assert.equal(moved.bind,slider.bind);assert.equal(f.target.querySelector('input[type="range"]').value,'73');assert.deepEqual(f.app.getState(),before);assert.equal(f.calls.length,2);
  }finally{await f.close();}
});

test('grounded ambiguity, unsupported and semantic no-change preserve the committed scene/state',async()=>{
  const f=await fixture();try{
    await f.turn(plan({outcome:'create',layout:'row',items:[{type:'button',label:'Open'},{type:'button',label:'Open'}]}),'Put two buttons labelled Open in a row.',true);
    const before={spec:structuredClone(f.app.getSpec()),state:structuredClone(f.app.getState()),html:f.target.innerHTML};
    const rootElement=f.target.firstElementChild;
    const unchanged=()=>{assert.deepEqual(f.app.getSpec(),before.spec);assert.deepEqual(f.app.getState(),before.state);assert.equal(f.target.innerHTML,before.html);assert.equal(f.target.firstElementChild,rootElement);};
    const candidates=nodes(before.spec.root).filter(n=>n.type==='button').map(n=>n.id);
    const ambiguous=await f.turn(plan({outcome:'ambiguous',question:'Which Open button?',candidates}),'Rename the Open button.');assert.equal(ambiguous.status,'ambiguous');
    assert.deepEqual(ambiguous.candidates,candidates);unchanged();
    assert.equal((await f.turn(plan({outcome:'unsupported',reason:'No camera component is available.'}),'Add a live camera feed.')).status,'unsupported');
    unchanged();
    assert.equal((await f.turn(edit([{action:'set',target:select(candidates[0]),props:{label:'Open'}}]),'Keep the first button labelled Open.')).status,'no_change');
    unchanged();assert.equal(f.calls.length,4);
  }finally{await f.close();}
});
