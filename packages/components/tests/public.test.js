import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCatalog } from '@satsuki/components';
test('component catalog owns concrete descriptor vocabulary without requiring a DOM',()=>{
 const catalog=createDefaultCatalog(); assert.equal(catalog.getTypes().length,24);
 assert.ok(catalog.getDescriptor('button').events.action);
 assert.notEqual(catalog,createDefaultCatalog());
});
