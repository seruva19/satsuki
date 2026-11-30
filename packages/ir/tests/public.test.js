import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePath, setPath } from '@satsuki/ir';
import { assertJsonData } from '@satsuki/ir/contracts/capabilities.js';
import { createTopologyReplay, indexSceneTopology } from '@satsuki/ir/contracts/replay.js';
test('IR paths and JSON safety work without DOM/backend',()=>{
 const state={settings:{volume:4}};
 assert.deepEqual(resolvePath(state,'settings.volume'),{found:true,value:4});
 setPath(state,'settings.volume',7); assert.equal(state.settings.volume,7);
 assert.throws(()=>assertJsonData({callback(){}}));
});

test('canonical topology replay is sequential and atomic', () => {
 const spec={version:'1',root:{id:'root',type:'column',children:[
  {id:'a',type:'text'}, {id:'box',type:'card',children:[{id:'nested',type:'text'}]},
 ]}};
 const replay=createTopologyReplay(indexSceneTopology(spec));
 replay.apply({op:'insert',parentId:'root',afterId:'a',nodes:[{id:'new',type:'text',parentId:null,childIds:[]}]});
 replay.apply({op:'set',id:'new'});
 replay.apply({op:'move',id:'new',parentId:'root',beforeId:'a'});
 assert.deepEqual(replay.get('root').childIds,['new','a','box']);
 replay.apply({op:'remove',id:'box'});
 assert.equal(replay.has('nested'),false);
 const before=replay.snapshot();
 assert.throws(()=>replay.applyAll([
  {op:'insert',parentId:'root',nodes:[{id:'x',type:'text',parentId:null,childIds:[]}]},
  {op:'set',id:'box'},
 ]),/Unknown node/);
 assert.deepEqual(replay.snapshot(),before);
 assert.throws(()=>createTopologyReplay([
  {id:'root',type:'column',parentId:null,childIds:['root']},
 ]),/Child relation|cycle/);
 assert.throws(()=>replay.apply({op:'insert',parentId:'root',nodes:[{id:'a',type:'text',parentId:null,childIds:[]}]}),/duplicate id/);
 assert.throws(()=>replay.apply({op:'remove',id:'root'}),/Root node/);
});
