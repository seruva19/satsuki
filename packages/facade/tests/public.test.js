import test from 'node:test';
import assert from 'node:assert/strict';
import { ComponentCatalog, assertAdapterConformance } from 'satsuki-ui/renderer';
import { SatsukiCompiler } from 'satsuki-ui/compiler';
import { createInferenceClient, createProductionDecoding as facadeProductionDecoding } from 'satsuki-ui/inference';
import { createProductionDecoding as inferenceProductionDecoding } from '@satsuki/inference/inference/worker-decoding.js';
import { createSavedScene, createSavedSceneStore } from 'satsuki-ui/ir';
import { createIndexedDbSavedSceneAdapter } from 'satsuki-ui/persistence';
import * as facade from 'satsuki-ui';
test('single-install facade exposes isolated public units',()=>{
 assert.equal(typeof ComponentCatalog,'function'); assert.equal(typeof assertAdapterConformance,'function'); assert.equal(typeof SatsukiCompiler,'function'); assert.equal(typeof createInferenceClient,'function');
 assert.equal(typeof createSavedScene,'function'); assert.equal(typeof createSavedSceneStore,'function'); assert.equal(typeof createIndexedDbSavedSceneAdapter,'function');
 assert.equal(facadeProductionDecoding, inferenceProductionDecoding);
 assert.equal(typeof facade.createModelResolver,'function'); assert.equal('models' in facade,false); assert.equal('DEFAULT_MODEL_KEY' in facade,false);
});
