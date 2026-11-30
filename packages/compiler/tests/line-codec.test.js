import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLineCodec, LINE_CODEC_VERSION } from '../compiler/line-codec.js';

const capabilities=JSON.parse(await readFile(new URL('./fixtures/capabilities-gauge.json',import.meta.url),'utf8'));
const recipes={version:'satsuki-plan-recipes/1',defaultLayout:'column',layouts:{column:{rootType:'column'}},types:{column:{astType:'column',properties:[],children:'ordered'},gauge:{astType:'gauge',properties:['label','value','max','bind'],repeat:true}}};
const make=options=>createLineCodec({capabilities,recipes,...options});
const create='satsuki-compact-plan/1 create column\ngauge repeat=2 label="Load" bind=metrics.load\nend';
const scene={version:'1',root:{id:'root',type:'column',children:['a','b','c'].map(id=>({id,type:'gauge',label:id,max:100}))}};
const edit=body=>`satsuki-compact-plan/1 edit\n${body}\nend`;

test('injected custom component supports canonical parse/serialize/lower/unchanged compiler',()=>{
  const codec=make();assert.equal(codec.version,LINE_CODEC_VERSION);const plan=codec.parse(create);assert.equal(plan.items[0].type,'gauge');assert.equal(codec.serialize(plan),create);assert.equal(codec.lower(create).catalog.id,capabilities.catalogId);const result=codec.compile(create,{data:{metrics:{load:42}},state:{},actions:{}});assert.equal(result.transaction.spec.root.children.length,2);assert.equal(result.transaction.spec.root.children[0].type,'gauge');
});
test('all six edit operations compile with exact IDs and compound order',()=>{
  const codec=make();for(const source of ['set a {"label":"Changed"}','unset a label','add root before b\n  gauge label="Added"','remove b','move a root after c','replace c\n  gauge label="New"'])assert.ok(codec.compile(edit(source),{currentSpec:scene}).transaction);
  const source=edit('set a {"label":"Changed"}\nmove a root after c');const {transaction}=codec.compile(source,{currentSpec:scene});assert.equal(transaction.spec.root.children.at(-1).id,'a');assert.equal(transaction.spec.root.children.at(-1).label,'Changed');assert.equal(codec.serialize(codec.parse(source)),source);
});
test('unsupported and ambiguous lower explicitly without transaction',()=>{
  const codec=make();for(const source of ['satsuki-compact-plan/1 unsupported\nreason "Unavailable"\nend','satsuki-compact-plan/1 ambiguous\nquestion "Which gauge?"\ncandidate a\ncandidate b\nend'])assert.equal(codec.compile(source,{currentSpec:scene}).transaction,null);
  assert.throws(()=>codec.lower('satsuki-compact-plan/1 ambiguous\nquestion "Which?"\ncandidate a\ncandidate missing\nend',{currentSpec:scene}),/unknown scene id/);
});
test('syntax rejects aliases, duplicate JSON fields, indentation, unsupported item fields and protocol bounds',()=>{
  const codec=make();for(const source of [create+'\n',create.replace('repeat=2','repeat=13'),create.replace('repeat=2','repeat=1'),create.replace('label="Load"','label="Load" label="Other"'),create.replace('gauge repeat','gauge value=4 repeat'),create.replace('gauge repeat','unknown repeat'),create.replace('gauge repeat','  gauge repeat'),edit('set a {"label":"one","label":"two"}'),edit('unset a label label'),edit(Array(9).fill('remove a').join('\n')),`satsuki-compact-plan/1 create column\n${Array.from({length:5},(_,i)=>'  '.repeat(i)+'column').join('\n')}\nend`])assert.throws(()=>codec.parse(source),undefined,source);
});
test('syntax parsing is separate from capability, reference, parent, anchor and property validation',()=>{
  const codec=make();for(const body of ['set a {"invented":1}','set a {"max":0}','remove missing','move a missing','move a root before missing','move a b']){const source=edit(body);assert.ok(codec.parse(source));assert.throws(()=>codec.compile(source,{currentSpec:scene}),undefined,source);}
  const badBinding=create.replace('metrics.load','metrics.missing');assert.ok(codec.parse(badBinding));assert.throws(()=>codec.compile(badBinding,{data:{metrics:{load:42}}}),/binding/i);
});
test('explicit qualification subset and source-byte ceiling fail closed; injected snapshots detached',()=>{
  const codec=make({qualification:{types:['column'],layouts:['column']}});assert.throws(()=>codec.parse('satsuki-compact-plan/1 create column\ngauge\nend'),/unsupported component/);assert.throws(()=>make({qualification:{types:['invented'],layouts:['column']}}),/qualification/);assert.throws(()=>make({maxSourceBytes:65537}),/maxSourceBytes/);const bounded=make({maxSourceBytes:20});assert.throws(()=>bounded.parse(create),/source exceeds/);assert.throws(()=>bounded.serialize(make().parse(create)),/source exceeds/);
  const own=structuredClone(recipes),snapshot=createLineCodec({capabilities,recipes:own});own.types.gauge.properties=[];assert.equal(snapshot.serialize(snapshot.parse(create)),create);
});
