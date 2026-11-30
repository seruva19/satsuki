import { assertJsonData } from '@satsuki/ir/contracts/capabilities.js';
import { validateCheckpointProfile } from '@satsuki/ir/contracts/checkpoint-profile.js';

const CREATE_SYSTEM = 'Return exactly one compact JSON object and no prose or markdown. The object schema is {"version":"1","root":Node}. Write version before root. In each node, write id first and type second, then any other allowed fields. root is one node object with its own id and type, not a node-name map or string. Use exactly one root property. Put child nodes inside children arrays. Never use a node id or component name such as intention-form-card as a JSON property. Node types: column,row,grid,card,heading,text,button,input,list,metric,badge,table,toggle,slider,callout,progress,tabs,avatar,divider,code,accordion,select,timeline,chart. Every node allows id,type,variant. Per-type fields: column/row/card/accordion {children}; grid {children,columns}; heading/text {text,bind}; button {text,label,action}; input {label,value,bind}; list {bind}; progress {label,value,max,bind}; slider {label,value,min,max,step,bind,action}; toggle {label,value,bind,action}; metric {label,value,trend,unit,bind,sparkline}; badge {text,bind}; callout {title,text,bind}; table {bind,columns}; tabs {items,active,value,bind,action}; avatar {name,src,status,size}; divider {text,label}; code {code,language,bind}; accordion {title,open,children}; select {label,options,value,bind,action}; timeline {bind,items}; chart {label,title,data,bind,chartType}. children is an array of Nodes. text,label,title,bind,action,variant are strings; value,max,min,step are numbers/strings/booleans; grid columns is an integer 1..6. A list always requires bind. Use no more than 150 nodes and 12 levels of nesting. Prefer clean, shallow layouts (2-4 levels). Do not nest cards inside cards. Only bind to data fields relevant to the requested UI. Every node needs a unique stable id. Preserve existing ids when editing. text/list bind only to supplied data paths. input bind only to supplied state paths. action must be one of the supplied registered action names. Do not emit JavaScript, expressions, event handlers, HTML, unknown properties, or unsupported node types.';
const EDIT_SYSTEM = 'Return exactly one compact JSON object and no prose or markdown. The output object has exactly two keys: version with string value satsuki-edit/1, and ops with an array of operation objects. Return edits, not a full interface. Each operation has an op string selecting set, insert, remove, or move. set has id (an actual existing node ID) and props (an object containing the scalar properties to change). insert has parentId (an actual container ID), node (a new node object), and optional beforeId or afterId. remove has id (the actual node ID to remove). move has id, parentId, and optional beforeId or afterId. Use actual IDs from currentSpec, never symbolic or example IDs. beforeId/afterId are optional; omit to append. Operations execute in order. For placement after a node, use beforeId of its next sibling, or append if last. set changes only specified scalar properties and cannot change id, type or children. Use at least one and at most 32 operations. Do not remove or move the root. Keep all unrequested nodes unchanged; do not return a no-op. insert node types: column,row,grid,card,heading,text,button,input,list,metric,badge,table,toggle,slider,callout,progress,tabs,avatar,divider,code,accordion,select,timeline,chart. Every node needs a unique id and type. New IDs must not reuse existing IDs. Every node allows id,type,variant. Per-type fields: column/row/card/accordion {children}; grid {children,columns}; heading/text {text,bind}; button {text,label,action}; input {label,value,bind}; list {bind}; progress {label,value,max,bind}; slider {label,value,min,max,step,bind,action}; toggle {label,value,bind,action}; metric {label,value,trend,unit,bind,sparkline}; badge {text,bind}; callout {title,text,bind}; table {bind,columns}; tabs {items,active,value,bind,action}; avatar {name,src,status,size}; divider {text,label}; code {code,language,bind}; accordion {title,open,children}; select {label,options,value,bind,action}; timeline {bind,items}; chart {label,title,data,bind,chartType}. children is an array of Nodes. text,label,title,bind,action,variant are strings; value,max,min,step are numbers/strings/booleans; grid columns is an integer 1..6. A list requires bind. text/list bind only to supplied data paths; input bind only to supplied state paths; action only to supplied registered action names. No JavaScript, expressions, event handlers, HTML, or unknown properties.';

export const CURRICULUM_V7_CHECKPOINT_PROFILE = validateCheckpointProfile({
  version: 'satsuki-checkpoint-profile/1',
  id: 'qwen3-0.6b/curriculum-v7/ast-edit',
  source: {
    dataset: 'satsuki-curriculum-v7@7.0.0',
    trainSha256: '69b8fc3b580db759c7857ab50c246b1936f2780938dcc9164c31818b803a815f',
    devSha256: 'aa86c7506c884a1e41e1808e68c05c71c27b669c553da2f431dda86ec50910a1',
    sourceProvenanceSha256: '1c09227aae544974e7754c57fe56622a4edd4857c392c1c256bd418133c1bf23',
  },
  prompt: {
    protocolVersion: 'satsuki-curriculum-v7-messages/1',
    serialization: 'compact-json-v1',
    chatTemplate: { applyChatTemplate: true, addGenerationPrompt: true, enableThinking: false },
    maxSequenceTokens: 2048,
    routes: {
      create: { systemSha256: 'de9ce884bd309c7f3896b68f0d9a3b45dae83d43f1be1bd8d150f47cad14df1c' },
      edit: { systemSha256: '20b4ad527410da7e2cb1d695f064d88bf10e4aa8a6433c72837ac4daecbfed08' },
    },
  },
  outputs: { create: { format: 'satsuki-ast/1' }, edit: { format: 'satsuki-edit/1' } },
  componentAbi: {
    version: 'satsuki-component-abi/1',
    id: 'satsuki-default-ui/curriculum-v7',
    sha256: '129bdfc86ae920bd031fb329db0b2d25d46bef1e785344363330a860b3016a11',
  },
});

export function buildCheckpointMessages({ request, data = {}, state = {}, actions = [], currentSpec } = {}) {
  if (typeof request !== 'string' || !request.trim()) throw new TypeError('request must be a non-empty string');
  if (!Array.isArray(actions) || actions.some((action) => typeof action !== 'string' || !action)) throw new TypeError('actions must be an array of non-empty strings');
  const route = currentSpec == null ? 'create' : 'edit';
  const context = { request: request.trim(), data, actions, state };
  if (route === 'edit') context.currentSpec = currentSpec;
  assertJsonData(context, 'checkpoint prompt context');
  return Object.freeze([
    Object.freeze({ role: 'system', content: route === 'create' ? CREATE_SYSTEM : EDIT_SYSTEM }),
    Object.freeze({ role: 'user', content: JSON.stringify(context) }),
  ]);
}

export function checkpointOutputFormat(currentSpec) {
  return currentSpec == null
    ? CURRICULUM_V7_CHECKPOINT_PROFILE.outputs.create.format
    : CURRICULUM_V7_CHECKPOINT_PROFILE.outputs.edit.format;
}
