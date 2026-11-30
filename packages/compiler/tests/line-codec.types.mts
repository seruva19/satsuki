import { createLineCodec, COMPACT_PLAN_VERSION, LINE_CODEC_VERSION, type CompactLinePlan, type LineAction } from '../compiler/line-codec.js';

const codec=createLineCodec({capabilities:{},recipes:{},qualification:{types:['custom'],layouts:['host']},maxSourceBytes:4096});
const create:CompactLinePlan={version:COMPACT_PLAN_VERSION,outcome:'create',layout:'host',items:[{type:'custom',label:'Payload',repeat:2}]};
codec.serialize(create);
const actions:LineAction[]=[{action:'set',target:{id:'a'},props:{label:'Changed'}},{action:'unset',target:{id:'a'},properties:['label']},{action:'remove',target:{id:'b'}},{action:'move',target:{id:'a'},parent:{id:'root'},beforeId:'c'},{action:'add',parent:{id:'root'},items:[{type:'custom'}]},{action:'replace',target:{id:'c'},item:{type:'custom'}}];
codec.serialize({version:COMPACT_PLAN_VERSION,outcome:'edit',actions});
const parsed=codec.parse('source');
if(parsed.outcome==='create')parsed.items[0].label='Mutable detached plan';
const lowered=codec.lower('source');
if(lowered.kind==='edit')lowered.plan.actions.push({action:'remove',target:{id:'a'}});
codec.compile('source',{currentSpec:{},data:{},state:{},actions:{save(){}}});
const version:typeof LINE_CODEC_VERSION=codec.version;
void version;
// @ts-expect-error frozen factory method cannot be overwritten
codec.parse=()=>create;
// @ts-expect-error unknown wire item field
codec.serialize({version:COMPACT_PLAN_VERSION,outcome:'create',layout:'host',items:[{type:'custom',value:1}]});
// @ts-expect-error outcome discriminant is fixed
codec.serialize({version:COMPACT_PLAN_VERSION,outcome:'success',reason:'invented'});
// @ts-expect-error exact-ID target is required for remove
const badAction:LineAction={action:'remove',target:{label:'fuzzy'}};
// @ts-expect-error before and after anchors are mutually exclusive
const badAnchor:LineAction={action:'move',target:{id:'a'},parent:{id:'root'},beforeId:'b',afterId:'c'};
// @ts-expect-error create cannot omit layout
const incomplete:CompactLinePlan={version:COMPACT_PLAN_VERSION,outcome:'create',items:[]};
void badAction;void badAnchor;void incomplete;
