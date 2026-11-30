import { canonicalJson, validateCapabilitySnapshot } from '@satsuki/ir/contracts/capabilities.js';

export const CURRICULUM_V7_COMPONENT_ABI = Object.freeze({
  version: 'satsuki-component-abi/1',
  id: 'satsuki-default-ui/curriculum-v7',
  nodeLimit: 150,
  depthLimit: 12,
  types: Object.freeze({
    column: ['children'], row: ['children'], grid: ['children', 'columns'], card: ['children'],
    heading: ['text', 'bind'], text: ['text', 'bind'], button: ['text', 'label', 'action'],
    input: ['label', 'value', 'bind'], list: ['bind'], metric: ['label', 'value', 'trend', 'unit', 'bind', 'sparkline'],
    badge: ['text', 'bind'], table: ['bind', 'columns'], toggle: ['label', 'value', 'bind', 'action'],
    slider: ['label', 'value', 'min', 'max', 'step', 'bind', 'action'], callout: ['title', 'text', 'bind'],
    progress: ['label', 'value', 'max', 'bind'], tabs: ['items', 'active', 'value', 'bind', 'action'],
    avatar: ['name', 'src', 'status', 'size'], divider: ['text', 'label'], code: ['code', 'language', 'bind'],
    accordion: ['title', 'open', 'children'], select: ['label', 'options', 'value', 'bind', 'action'],
    timeline: ['bind', 'items'], chart: ['label', 'title', 'data', 'bind', 'chartType'],
  }),
});

export const CURRICULUM_V7_COMPONENT_ABI_CANONICAL = canonicalJson(CURRICULUM_V7_COMPONENT_ABI);

export function matchCurriculumV7ComponentAbi(capabilities) {
  const validation = validateCapabilitySnapshot(capabilities);
  if (!validation.valid) return Object.freeze({ compatible: false, errors: Object.freeze(validation.errors) });
  const errors = [];
  if (capabilities.limits.maxNodes < CURRICULUM_V7_COMPONENT_ABI.nodeLimit) errors.push('maxNodes is below the checkpoint ABI limit');
  if (capabilities.limits.maxDepth < CURRICULUM_V7_COMPONENT_ABI.depthLimit) errors.push('maxDepth is below the checkpoint ABI limit');
  for (const [type, fields] of Object.entries(CURRICULUM_V7_COMPONENT_ABI.types)) {
    const descriptor = capabilities.types[type];
    if (!descriptor) { errors.push(`missing type ${type}`); continue; }
    for (const field of fields) {
      if (field === 'children') {
        if (descriptor.children !== 'ordered') errors.push(`type ${type} does not accept ordered children`);
      } else if (!Object.hasOwn(descriptor.properties, field) && !Object.hasOwn(descriptor.bindings, field) && !Object.hasOwn(descriptor.events, field)) {
        errors.push(`type ${type} lacks field ${field}`);
      }
    }
  }
  return Object.freeze({ compatible: errors.length === 0, errors: Object.freeze(errors) });
}
