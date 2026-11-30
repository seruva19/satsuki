import { freezeCapabilitySnapshot, validateCapabilitySnapshot } from '@satsuki/ir/contracts/capabilities.js';

const DEFAULT_LIMITS = Object.freeze({
  maxDepth: 12,
  maxNodes: 150,
  maxOperations: 32,
  maxRepeat: 12,
  maxStringLength: 4096,
  maxResponseBytes: 262144,
});

function normalizeAdapter(type, adapter, descriptor) {
  if (!adapter || typeof adapter !== 'object') throw new TypeError('Adapter must be an object');
  if (typeof adapter.mount !== 'function') throw new TypeError(`Adapter for "${type}" must provide a mount function`);
  const declaredProperties = new Set(adapter.properties ?? []);
  if (descriptor) {
    for (const property of declaredProperties) {
      if (property !== 'children' && !Object.hasOwn(descriptor.properties ?? {}, property)
        && !Object.hasOwn(descriptor.bindings ?? {}, property) && !Object.hasOwn(descriptor.events ?? {}, property)) {
        throw new TypeError(`Descriptor for "${type}" does not declare adapter property "${property}"`);
      }
    }
    if ((descriptor.children === 'ordered') !== Boolean(adapter.isContainer)) {
      throw new TypeError(`Descriptor child topology for "${type}" does not match its adapter`);
    }
  }
  const properties = descriptor
    ? new Set([...Object.keys(descriptor.properties ?? {}), ...Object.keys(descriptor.bindings ?? {}), ...Object.keys(descriptor.events ?? {}), ...(descriptor.children === 'ordered' ? ['children'] : [])])
    : declaredProperties;
  return {
    name: type,
    properties,
    isContainer: Boolean(adapter.isContainer),
    tag: adapter.tag ?? 'div',
    mount: adapter.mount,
    update: adapter.update ?? null,
    unmount: adapter.unmount ?? null,
    validate: adapter.validate ?? null,
    sanitize: adapter.sanitize ?? null,
    getChildrenContainer: adapter.getChildrenContainer ?? null,
    descriptor: descriptor ? structuredClone(descriptor) : null,
  };
}

export class ComponentCatalog {
  constructor({ catalogId = 'satsuki-catalog', limits = DEFAULT_LIMITS } = {}) {
    if (typeof catalogId !== 'string' || !catalogId.trim()) throw new TypeError('Catalog identity must be a non-empty string');
    this.catalogId = catalogId;
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.adapters = new Map();
    this.revision = 0;
  }

  register(type, adapter, descriptor = adapter?.descriptor ?? null) {
    if (!type || typeof type !== 'string') throw new TypeError('Component type must be a non-empty string');
    const normalized = normalizeAdapter(type, adapter, descriptor);
    if (descriptor) {
      const validation = validateCapabilitySnapshot({
        version: 'satsuki-capabilities/1', catalogId: this.catalogId, revision: this.revision,
        formats: ['satsuki-ast/1'], limits: this.limits, types: { [type]: normalized.descriptor }, bindings: [], actions: {},
      });
      if (!validation.valid) throw new TypeError(`Invalid descriptor for "${type}": ${validation.errors.join('; ')}`);
    }
    this.adapters.set(type, normalized);
    this.revision += 1;
    return this;
  }

  get(type) { return this.adapters.get(type); }
  has(type) { return this.adapters.has(type); }
  getTypes() { return Array.from(this.adapters.keys()); }
  getDescriptor(type) { return this.adapters.get(type)?.descriptor ?? null; }
  getDescriptors() {
    const descriptors = {};
    for (const [type, adapter] of this.adapters) if (adapter.descriptor) descriptors[type] = structuredClone(adapter.descriptor);
    return descriptors;
  }
  getAllowedProperties(type) { return this.adapters.get(type)?.properties ?? null; }
  isContainer(type) { return this.adapters.get(type)?.isContainer ?? false; }

  snapshot({ formats = ['satsuki-ast/1'], limits = this.limits, bindings = [], actions = {} } = {}) {
    const types = {};
    for (const [type, adapter] of this.adapters) if (adapter.descriptor) types[type] = structuredClone(adapter.descriptor);
    return freezeCapabilitySnapshot({
      version: 'satsuki-capabilities/1', catalogId: this.catalogId, revision: this.revision,
      formats: [...formats], limits: { ...limits }, types,
      bindings: structuredClone(bindings), actions: structuredClone(actions),
    });
  }

  clone() {
    const cloned = new ComponentCatalog({ catalogId: this.catalogId, limits: this.limits });
    for (const [key, value] of this.adapters) {
      cloned.adapters.set(key, { ...value, properties: new Set(value.properties), descriptor: value.descriptor ? structuredClone(value.descriptor) : null });
    }
    cloned.revision = this.revision;
    return cloned;
  }
}

export { DEFAULT_LIMITS };
