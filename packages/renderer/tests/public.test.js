import test from 'node:test';
import assert from 'node:assert/strict';
import { ComponentCatalog } from '@satsuki/renderer';
test('renderer public catalog accepts host adapter and rejects invalid lifecycle',()=>{
 const catalog=new ComponentCatalog();
 catalog.register('host',{mount(){},properties:['text']});
 assert.ok(catalog.has('host')); assert.equal(catalog.clone().get('host').mount,catalog.get('host').mount);
 assert.throws(()=>catalog.register('broken',{}),/mount/);
});
