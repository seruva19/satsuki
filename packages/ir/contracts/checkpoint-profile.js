import { assertJsonData } from './capabilities.js';

export const CHECKPOINT_PROFILE_VERSION = 'satsuki-checkpoint-profile/1';
export const COMPONENT_ABI_VERSION = 'satsuki-component-abi/1';

const SHA256 = /^[0-9a-f]{64}$/;
const ROUTES = new Set(['create', 'edit']);
const FORMATS = new Set(['satsuki-ast/1', 'satsuki-edit/1']);

function exactKeys(value, expected, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${path} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new TypeError(`${path} must contain exactly ${wanted.join(', ')}`);
  }
}

function string(value, path) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${path} must be a non-empty string`);
}

export function validateComponentAbi(value, path = 'component ABI') {
  assertJsonData(value, path);
  exactKeys(value, ['version', 'id', 'sha256'], path);
  if (value.version !== COMPONENT_ABI_VERSION) throw new TypeError(`${path}.version is unsupported`);
  string(value.id, `${path}.id`);
  if (!SHA256.test(value.sha256)) throw new TypeError(`${path}.sha256 must be a lowercase SHA-256`);
  return Object.freeze(structuredClone(value));
}

export function validateCheckpointProfile(value, path = 'checkpoint profile') {
  assertJsonData(value, path);
  exactKeys(value, ['version', 'id', 'source', 'prompt', 'outputs', 'componentAbi'], path);
  if (value.version !== CHECKPOINT_PROFILE_VERSION) throw new TypeError(`${path}.version is unsupported`);
  string(value.id, `${path}.id`);
  exactKeys(value.source, ['dataset', 'trainSha256', 'devSha256', 'sourceProvenanceSha256'], `${path}.source`);
  string(value.source.dataset, `${path}.source.dataset`);
  for (const key of ['trainSha256', 'devSha256', 'sourceProvenanceSha256']) if (!SHA256.test(value.source[key])) throw new TypeError(`${path}.source.${key} must be a lowercase SHA-256`);
  exactKeys(value.prompt, ['protocolVersion', 'serialization', 'chatTemplate', 'maxSequenceTokens', 'routes'], `${path}.prompt`);
  string(value.prompt.protocolVersion, `${path}.prompt.protocolVersion`);
  if (value.prompt.serialization !== 'compact-json-v1') throw new TypeError(`${path}.prompt.serialization is unsupported`);
  exactKeys(value.prompt.chatTemplate, ['applyChatTemplate', 'addGenerationPrompt', 'enableThinking'], `${path}.prompt.chatTemplate`);
  if (value.prompt.chatTemplate.applyChatTemplate !== true || value.prompt.chatTemplate.addGenerationPrompt !== true || value.prompt.chatTemplate.enableThinking !== false) {
    throw new TypeError(`${path}.prompt.chatTemplate is incompatible`);
  }
  if (!Number.isSafeInteger(value.prompt.maxSequenceTokens) || value.prompt.maxSequenceTokens < 1) throw new TypeError(`${path}.prompt.maxSequenceTokens must be a positive safe integer`);
  exactKeys(value.prompt.routes, ['create', 'edit'], `${path}.prompt.routes`);
  for (const route of ROUTES) {
    exactKeys(value.prompt.routes[route], ['systemSha256'], `${path}.prompt.routes.${route}`);
    if (!SHA256.test(value.prompt.routes[route].systemSha256)) throw new TypeError(`${path}.prompt.routes.${route}.systemSha256 must be a lowercase SHA-256`);
  }
  exactKeys(value.outputs, ['create', 'edit'], `${path}.outputs`);
  for (const route of ROUTES) {
    exactKeys(value.outputs[route], ['format'], `${path}.outputs.${route}`);
    if (!FORMATS.has(value.outputs[route].format)) throw new TypeError(`${path}.outputs.${route}.format is unsupported`);
  }
  if (value.outputs.create.format !== 'satsuki-ast/1' || value.outputs.edit.format !== 'satsuki-edit/1') throw new TypeError(`${path}.outputs do not match the checkpoint routes`);
  validateComponentAbi(value.componentAbi, `${path}.componentAbi`);
  return deepFreeze(structuredClone(value));
}

export function assertCheckpointProfileMatch(expected, actual, path = 'checkpoint profile') {
  const left = validateCheckpointProfile(expected, `${path} expected`);
  const right = validateCheckpointProfile(actual, `${path} actual`);
  if (JSON.stringify(left) !== JSON.stringify(right)) throw new Error(`${path} does not match the selected checkpoint`);
  return right;
}

export function validateCheckpointRouteRequest(profile, route, messages, uiConstraints, path = 'checkpoint request') {
  const checked = validateCheckpointProfile(profile, `${path} profile`);
  if (!ROUTES.has(route)) throw new TypeError(`${path} route is unsupported`);
  if (!Array.isArray(messages) || messages.length !== 2
      || messages[0]?.role !== 'system' || typeof messages[0]?.content !== 'string'
      || messages[1]?.role !== 'user' || typeof messages[1]?.content !== 'string') {
    throw new TypeError(`${path} must contain exactly one system and one user message`);
  }
  let context;
  try { context = JSON.parse(messages[1].content); } catch { throw new TypeError(`${path} user message must be JSON`); }
  assertJsonData(context, `${path} user context`);
  exactKeys(context, route === 'create' ? ['request', 'data', 'actions', 'state'] : ['request', 'data', 'actions', 'state', 'currentSpec'], `${path} user context`);
  string(context.request, `${path} user context.request`);
  if (!Array.isArray(context.actions) || context.actions.some((action) => typeof action !== 'string' || !action)) throw new TypeError(`${path} actions must be non-empty strings`);
  const canonicalContext = { request: context.request, data: context.data, actions: context.actions, state: context.state };
  if (route === 'edit') canonicalContext.currentSpec = context.currentSpec;
  if (JSON.stringify(canonicalContext) !== messages[1].content) throw new TypeError(`${path} user context must use canonical compact JSON serialization`);
  if (!uiConstraints || typeof uiConstraints !== 'object' || Array.isArray(uiConstraints)) throw new TypeError(`${path} requires decoding constraints`);
  if (uiConstraints.format !== checked.outputs[route].format) throw new TypeError(`${path} route and output format do not match`);
  if (uiConstraints.isEdit !== (route === 'edit')) throw new TypeError(`${path} route and edit constraints do not match`);
  return Object.freeze({ route, format: checked.outputs[route].format, context: deepFreeze(structuredClone(context)) });
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
