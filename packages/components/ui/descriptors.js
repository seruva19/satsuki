const string = (extra = {}) => ({ type: 'string', required: false, ...extra });
const number = (extra = {}) => ({ type: 'number', required: false, ...extra });
const boolean = (extra = {}) => ({ type: 'boolean', required: false, ...extra });
const scalar = (extra = {}) => ({ type: ['string', 'number', 'boolean', 'null'], required: false, ...extra });
const array = (items, extra = {}) => ({ type: 'array', required: false, items, ...extra });
const object = (properties, extra = {}) => ({ type: 'object', required: false, properties, additionalProperties: false, ...extra });

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const commonPropertySchemas = deepFreeze({
  variant: string({ format: 'token' }),
  tone: string({ format: 'token' }),
  size: { type: ['string', 'number'], required: false },
  flex: number({ minimum: Number.MIN_VALUE }),
  showIf: string({ format: 'condition-path' }),
});

const bind = string({ format: 'path' });
const action = string();
const eventPayload = SATSUKI_EVENT_PAYLOAD_SCHEMA;
const common = () => structuredClone(commonPropertySchemas);
const props = (properties = {}) => ({ ...common(), ...properties });
const read = (type = 'scalar', valueProperty = 'value') => ({ bind: { valueProperty, type, direction: 'read' } });
const readWrite = (type = 'scalar', valueProperty = 'value') => ({ bind: { valueProperty, type, direction: 'readWrite' } });
const event = () => ({ action: { event: 'activate', payloadType: eventPayload } });
const descriptor = ({ description, properties, children = 'none', bindings = {}, events = {}, generation = false, repeat = false, collection = null }) => ({
  version: 1,
  description,
  generation,
  lowering: 'identity',
  properties: props(properties),
  children,
  bindings,
  events,
  repeat,
  ...(collection ? { collection } : {}),
});

const itemTemplate = { $ref: 'node', required: false };
const strings = array(string());
const numbers = array(number());
const option = { type: ['string', 'number', 'boolean', 'object'], required: false, properties: { label: string(), value: scalar(), key: string() }, additionalProperties: false };
const options = array(option);
const timelineItems = array(object({ title: string(), time: string(), description: string(), desc: string(), status: string({ format: 'token' }) }));
const chartItems = array({ type: ['number', 'object'], required: false, properties: { value: number(), label: string() }, additionalProperties: false });
const inputTypes = ['text', 'number', 'password', 'email', 'search', 'tel', 'url'];

export const defaultUiDescriptors = deepFreeze({
  column: descriptor({ description: 'Vertical ordered layout', properties: {}, children: 'ordered', generation: true }),
  row: descriptor({ description: 'Horizontal ordered layout', properties: {}, children: 'ordered', generation: true }),
  grid: descriptor({ description: 'Grid layout', properties: { columns: { type: 'integer', required: false, minimum: 1, maximum: 6, default: 2 } }, children: 'ordered', generation: true }),
  card: descriptor({ description: 'Grouped content surface', properties: { interactive: boolean({ default: false }) }, children: 'ordered', generation: true }),
  accordion: descriptor({ description: 'Collapsible content group', properties: { title: string(), open: boolean({ default: false }) }, children: 'ordered' }),
  heading: descriptor({ description: 'Heading text', properties: { text: string(), bind }, bindings: read('scalar', 'text'), generation: true }),
  text: descriptor({ description: 'Body text', properties: { text: string(), bind }, bindings: read('scalar', 'text'), generation: true }),
  metric: descriptor({ description: 'Numeric or textual metric', properties: { label: string(), value: scalar(), bind, trend: { type: ['string', 'object'], required: false, properties: { direction: string({ enum: ['up', 'down', 'neutral'] }), value: string() }, additionalProperties: false }, unit: string(), sparkline: numbers }, bindings: read('scalar') }),
  badge: descriptor({ description: 'Compact status label', properties: { text: string(), bind }, bindings: read('scalar', 'text') }),
  list: descriptor({ description: 'Bound collection', properties: { bind: { ...bind, required: true }, itemTemplate }, bindings: read('array', null), collection: { source: 'bind', template: 'itemTemplate', itemAliases: ['item', 'value'] } }),
  table: descriptor({ description: 'Bound tabular collection', properties: { label: string(), bind: { ...bind, required: true }, columns: strings, itemTemplate }, bindings: read('array', null), collection: { source: 'bind', template: 'itemTemplate', itemAliases: ['item', 'value'] }, generation: true }),
  callout: descriptor({ description: 'Highlighted message', properties: { title: string(), text: string(), bind }, bindings: read('scalar', 'text') }),
  progress: descriptor({ description: 'Progress indicator', properties: { label: string(), value: number(), bind, max: number({ minimum: 0, default: 100 }) }, bindings: read('number') }),
  avatar: descriptor({ description: 'Person avatar', properties: { name: string(), src: string({ format: 'resource-url' }), status: string(), size: { type: ['string', 'number'], required: false } } }),
  divider: descriptor({ description: 'Content divider', properties: { text: string(), label: string() } }),
  code: descriptor({ description: 'Code block', properties: { code: string(), language: string(), bind }, bindings: read('scalar', 'code') }),
  timeline: descriptor({ description: 'Timeline collection', properties: { bind, items: timelineItems }, bindings: read('array', null) }),
  chart: descriptor({ description: 'Chart display', properties: { label: string(), title: string(), data: chartItems, bind, chartType: string({ enum: ['bar', 'line', 'area', 'pie', 'donut'], default: 'bar' }) }, bindings: read('array', 'data') }),
  button: descriptor({ description: 'Action button', properties: { text: string(), label: string(), action, disabled: boolean({ default: false }), loading: boolean({ default: false }) }, events: event(), generation: true, repeat: true }),
  input: descriptor({ description: 'Text input', properties: { label: string(), value: scalar({ default: '' }), bind, inputType: string({ enum: inputTypes, default: 'text' }), placeholder: string(), required: boolean({ default: false }), disabled: boolean({ default: false }) }, bindings: readWrite('scalar'), generation: true, repeat: true }),
  toggle: descriptor({ description: 'Boolean switch', properties: { label: string(), value: boolean({ default: false }), bind, action }, bindings: readWrite('boolean'), events: event(), generation: true, repeat: true }),
  slider: descriptor({ description: 'Numeric range input', properties: { label: string(), value: number({ default: 0 }), bind, min: number({ default: 0 }), max: number({ default: 100 }), step: number({ minimum: Number.MIN_VALUE, default: 1 }), action }, bindings: readWrite('number'), events: event(), generation: true, repeat: true }),
  select: descriptor({ description: 'Option selector', properties: { label: string(), options, value: scalar({ default: '' }), bind, action }, bindings: readWrite('scalar'), events: event(), generation: true }),
  tabs: descriptor({ description: 'Tab selector', properties: { label: string(), items: options, active: scalar({ default: '' }), value: scalar({ default: '' }), bind, action }, bindings: readWrite('scalar'), events: event() }),
});

const STATEFUL = new Set(['input', 'toggle', 'slider', 'select', 'tabs']);
const COLLECTIONS = new Set(['list', 'table', 'timeline']);

export function sanitizeDefaultNode(node, context, helpers, inTemplate = false) {
  const { data = {}, state = {}, actions = {} } = context;
  const { resolvePath, parsePath } = helpers;
  if (typeof node.action === 'string' && (node.action.length === 0 || typeof actions[node.action] !== 'function')) delete node.action;
  if (node.type === 'text' && 'label' in node && !('text' in node)) { node.text = String(node.label); delete node.label; }
  if (node.type === 'card') { delete node.label; delete node.action; }
  for (const key of ['min', 'max', 'step']) {
    if (!(key in node)) continue;
    if (typeof node[key] === 'string' && node[key].trim() !== '' && Number.isFinite(Number(node[key]))) node[key] = Number(node[key]);
    else if (typeof node[key] !== 'number' || !Number.isFinite(node[key])) delete node[key];
  }
  if (node.type === 'slider' && typeof node.min === 'number' && typeof node.max === 'number' && node.min > node.max) [node.min, node.max] = [node.max, node.min];
  if (['slider', 'progress'].includes(node.type) && typeof node.value === 'string' && node.value.trim() && Number.isFinite(Number(node.value))) node.value = Number(node.value);
  if ('columns' in node && node.type === 'grid') {
    if (typeof node.columns === 'string' && Number.isFinite(Number(node.columns))) node.columns = Number(node.columns);
    if (!Number.isInteger(node.columns) || node.columns < 1 || node.columns > 6) node.columns = Math.max(1, Math.min(6, Math.round(Number(node.columns)) || 2));
  }
  for (const key of ['interactive', 'open', 'disabled', 'loading', 'required']) {
    if (!(key in node)) continue;
    if (typeof node[key] === 'string') node[key] = node[key] === 'true' || node[key] === '1';
    else if (typeof node[key] !== 'boolean') delete node[key];
  }
  if ('inputType' in node && (typeof node.inputType !== 'string' || !inputTypes.includes(node.inputType))) delete node.inputType;
  if ('showIf' in node) {
    const path = typeof node.showIf === 'string' && node.showIf.startsWith('!') ? node.showIf.slice(1) : node.showIf;
    if (!parsePath(path)) delete node.showIf;
  }
  for (const key of ['text', 'label', 'title', 'unit', 'name', 'code', 'language', 'placeholder']) {
    if (!(key in node) || typeof node[key] === 'string') continue;
    if (node[key] != null && typeof node[key] !== 'object') node[key] = String(node[key]); else delete node[key];
  }
  if (typeof node.bind !== 'string' || inTemplate) return;
  const stateful = STATEFUL.has(node.type);
  const primary = resolvePath(stateful ? state : data, node.bind);
  if (!primary.found && stateful) {
    const fallback = resolvePath(data, node.bind);
    if (fallback.found) { node.type = Array.isArray(fallback.value) ? 'list' : 'text'; delete node.min; delete node.max; delete node.step; }
    else delete node.bind;
  } else if (!primary.found) {
    const fallback = resolvePath(state, node.bind);
    if (!fallback.found && !['list', 'table'].includes(node.type)) delete node.bind;
  } else if (COLLECTIONS.has(node.type) && !Array.isArray(primary.value)) { node.type = 'text'; delete node.columns; }
  else if (['text', 'heading', 'badge', 'metric'].includes(node.type) && Array.isArray(primary.value)) node.type = 'list';
}
import { SATSUKI_EVENT_PAYLOAD_SCHEMA } from '@satsuki/ir/contracts/events.js';

