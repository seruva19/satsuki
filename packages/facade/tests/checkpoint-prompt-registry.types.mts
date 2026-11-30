import { createCheckpointPromptRegistry, type CheckpointPromptProfile } from '../adapter/checkpoint-prompt-registry.js';

const input: CheckpointPromptProfile = {
  version:'satsuki-checkpoint-profile/1',id:'host',
  source:{dataset:'host',trainSha256:'a'.repeat(64),devSha256:'b'.repeat(64),sourceProvenanceSha256:'c'.repeat(64)},
  prompt:{protocolVersion:'host/1',serialization:'compact-json-v1',chatTemplate:{applyChatTemplate:true,addGenerationPrompt:true,enableThinking:false},maxSequenceTokens:512,routes:{create:{systemSha256:'d'.repeat(64)},edit:{systemSha256:'e'.repeat(64)}}},
  outputs:{create:{format:'satsuki-ast/1'},edit:{format:'satsuki-edit/1'}},
  componentAbi:{version:'satsuki-component-abi/1',id:'kit',sha256:'f'.repeat(64)},
};
const registry=createCheckpointPromptRegistry();
const validated=registry.register({profile:input,buildMessages:()=>[],validateCapabilities(_caps, profile){
  // @ts-expect-error callback receives the validated immutable identity
  profile.source.dataset='counterfeit';
  return {compatible:true};
}});
// Input remains caller-owned and mutable; runtime registration snapshots it.
input.source.dataset='caller update';
input.prompt.maxSequenceTokens=1024;
// @ts-expect-error registration result is deeply readonly
validated.source.dataset='counterfeit';
// @ts-expect-error nested prompt route identity is deeply readonly
validated.prompt.routes.create.systemSha256='counterfeit';
const resolved=registry.resolve(input);
// @ts-expect-error resolved profile nested ABI identity is deeply readonly
resolved.profile.componentAbi.sha256='counterfeit';
// @ts-expect-error resolved profile chat template is deeply readonly
resolved.profile.prompt.chatTemplate.enableThinking=false;
const absent: null=registry.resolve(null);
void absent;
