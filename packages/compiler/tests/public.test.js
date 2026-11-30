import test from 'node:test';
import assert from 'node:assert/strict';
import { SatsukiCompiler } from '@satsuki/compiler';
test('standalone compiler rejects malformed plan without mutating caller context',()=>{
 const context={state:{existing:3},data:{},actions:{}};
 assert.throws(()=>new SatsukiCompiler().compileTransaction({op:'create',items:[{type:'undeclared'}]},context));
 assert.deepEqual(context.state,{existing:3});
 assert.equal(typeof globalThis.document,'undefined');
});
