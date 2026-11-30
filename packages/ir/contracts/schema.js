import { assertJsonData, resolveCapabilityBinding, validateBindingValue, validatePropertyValue, validateResourceUrl } from './capabilities.js';
import { eventDescriptorsCompatible } from './events.js';

const BLOCKED_PATH_PARTS = new Set(['__proto__', 'prototype', 'constructor']);
const STRUCTURAL_PROPERTIES = new Set(['id', 'type', 'children']);

export function parsePath(path) {
  if (typeof path !== 'string' || path.length === 0) return null;
  const parts = path.split('.');
  return parts.some((part) => !part || BLOCKED_PATH_PARTS.has(part)) ? null : parts;
}

export function resolvePath(object, path) {
  const parts = parsePath(path);
  if (!parts) return { found: false, value: undefined };
  let current = object;
  for (const part of parts) {
    if ((typeof current !== 'object' && typeof current !== 'function') || current === null || !Object.hasOwn(current, part)) {
      return { found: false, value: undefined };
    }
    current = current[part];
  }
  return { found: true, value: current };
}

export function setPath(object, path, value) {
  const parts = parsePath(path);
  if (!parts) return false;
  let current = object;
  for (const part of parts.slice(0, -1)) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, part)) return false;
    current = current[part];
  }
  const last = parts.at(-1);
  if (typeof current !== 'object' || current === null || !Object.hasOwn(current, last)) return false;
  current[last] = value;
  return true;
}

export function deletePath(object, path) {
  const parts = parsePath(path);
  if (!parts) return false;
  let current = object;
  for (const part of parts.slice(0, -1)) {
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, part)) return false;
    current = current[part];
  }
  const last = parts.at(-1);
  if (typeof current !== 'object' || current === null || !Object.hasOwn(current, last)) return false;
  return delete current[last];
}

export function isScalar(value) {
  return value == null || ['string', 'number', 'boolean'].includes(typeof value);
}

function metadata(context) {
  const catalog = context.catalog;
  const capabilities = context.capabilities;
  return {
    catalog,
    limits: capabilities?.limits ?? catalog?.limits ?? { maxDepth: 12, maxNodes: 150 },
    has(type) { return Boolean(capabilities?.types?.[type] || catalog?.has(type)); },
    descriptor(type) { return capabilities?.types?.[type] ?? catalog?.getDescriptor?.(type) ?? null; },
    adapter(type) { return catalog?.get?.(type) ?? null; },
  };
}

function resolveBinding(node, binding, context, itemScope) {
  if (itemScope) {
    if (itemScope.aliases?.includes(node[binding])) return { found: true, value: itemScope.sampleItem };
    if (itemScope.sampleItem && typeof itemScope.sampleItem === 'object') {
      const item = resolvePath(itemScope.sampleItem, node[binding]);
      if (item.found) return item;
    }
    if (itemScope.empty) return { found: true, value: '' };
  }
  const descriptor = context.descriptor.bindings[binding];
  const declared = resolveCapabilityBinding(context.capabilities, node[binding], descriptor.direction);
  const sources = context.capabilities
    ? (declared ? [declared.namespace === 'data' ? context.data : context.state] : [])
    : descriptor.direction === 'readWrite' ? [context.state] : [context.data, context.state];
  for (const source of sources) {
    const result = resolvePath(source, node[binding]);
    if (result.found) return result;
  }
  return { found: false, value: undefined };
}

function compatibleBindingType(expected, actual) {
  return expected === actual || (expected === 'scalar' && ['string', 'number', 'boolean', 'null'].includes(actual));
}

export function validateSpec(spec, context = {}) {
  const errors = [];
  const ids = new Set();
  const meta = metadata(context);
  let count = 0;
  function validateValueLimits(value, path, depth = 0) {
    if (typeof value === 'string' && value.length > (meta.limits.maxStringLength ?? 4096)) {
      errors.push(`${path}: exceeds maximum string length of ${meta.limits.maxStringLength ?? 4096}`);
      return;
    }
    if (depth > meta.limits.maxDepth) { errors.push(`${path}: value exceeds maximum depth of ${meta.limits.maxDepth}`); return; }
    if (Array.isArray(value)) {
      if (value.length > meta.limits.maxNodes) { errors.push(`${path}: exceeds maximum collection size of ${meta.limits.maxNodes}`); return; }
      value.forEach((item, index) => validateValueLimits(item, `${path}[${index}]`, depth + 1));
    } else if (value && typeof value === 'object') {
      const entries = Object.entries(value);
      if (entries.length > meta.limits.maxNodes) { errors.push(`${path}: exceeds maximum object size of ${meta.limits.maxNodes}`); return; }
      for (const [key, item] of entries) validateValueLimits(item, `${path}.${key}`, depth + 1);
    }
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return { valid: false, errors: ['spec must be an object'] };
  try { assertJsonData(spec, 'spec'); } catch (error) { return { valid: false, errors: [error.message] }; }
  for (const key of Object.keys(spec)) if (!['version', 'root'].includes(key)) errors.push(`spec.${key}: unknown property`);
  if (spec.version !== '1') errors.push('spec.version must be "1"');
  if (!Object.hasOwn(spec, 'root')) errors.push('spec.root is required');

  function visit(node, path, depth, itemScope = null) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) { errors.push(`${path}: node must be an object`); return; }
    if (depth > meta.limits.maxDepth) { errors.push(`${path}: exceeds maximum depth of ${meta.limits.maxDepth}`); return; }
    count += 1;
    if (count > meta.limits.maxNodes) { if (count === meta.limits.maxNodes + 1) errors.push(`spec exceeds maximum of ${meta.limits.maxNodes} nodes`); return; }
    if (typeof node.id !== 'string' || !node.id) errors.push(`${path}.id must be a non-empty string`);
    else if (ids.has(node.id)) errors.push(`${path}.id: duplicate id "${node.id}"`); else ids.add(node.id);
    if (typeof node.type !== 'string' || !meta.has(node.type)) { errors.push(`${path}.type: unsupported type "${String(node.type)}"`); return; }

    const descriptor = meta.descriptor(node.type);
    const adapter = meta.adapter(node.type);
    if (!descriptor) {
      const allowed = adapter?.properties ?? new Set();
      for (const key of Object.keys(node)) if (!STRUCTURAL_PROPERTIES.has(key) && !allowed.has(key)) errors.push(`${path}.${key}: unknown property`);
      if (adapter?.isContainer) {
        if ('children' in node && !Array.isArray(node.children)) errors.push(`${path}.children must be an array`);
        else for (const [index, child] of (node.children ?? []).entries()) visit(child, `${path}.children[${index}]`, depth + 1, itemScope);
      } else if ('children' in node) errors.push(`${path}.children: unknown property`);
      if (typeof adapter?.validate === 'function') for (const error of adapter.validate(node, context, { resolvePath, isScalar }) ?? []) errors.push(`${path}: ${error}`);
      return;
    }

    const properties = descriptor.properties ?? {};
    for (const [key, value] of Object.entries(node)) validateValueLimits(value, `${path}.${key}`);
    for (const key of Object.keys(node)) {
      if (!STRUCTURAL_PROPERTIES.has(key) && !Object.hasOwn(properties, key)
        && !Object.hasOwn(descriptor.bindings ?? {}, key) && !Object.hasOwn(descriptor.events ?? {}, key)) errors.push(`${path}.${key}: unknown property`);
    }
    for (const [property, schema] of Object.entries(properties)) {
      if (!Object.hasOwn(node, property)) { if (schema.required) errors.push(`${path}.${property}: required`); continue; }
      if (schema.$ref === 'node') {
        visit(node[property], `${path}.${property}`, depth + 1, referencedNodeScope(node, descriptor, property, context, itemScope));
      } else {
        errors.push(...validatePropertyValue(node[property], schema, `${path}.${property}`));
        if (schema.format === 'resource-url' && !validateResourceUrl(node[property], context.resourcePolicy)) {
          errors.push(`${path}.${property}: rejected by resource policy`);
        }
      }
    }
    for (const [property, bindingDescriptor] of Object.entries(descriptor.bindings ?? {})) {
      if (!Object.hasOwn(node, property)) continue;
      if (!parsePath(node[property])) { errors.push(`${path}.${property}: invalid or forbidden path`); continue; }
      const declared = resolveCapabilityBinding(context.capabilities, node[property], bindingDescriptor.direction);
      if (context.capabilities && !itemScope && !declared) errors.push(`${path}.${property}: unknown binding "${node[property]}"`);
      else if (declared && (!compatibleBindingType(bindingDescriptor.type, declared.type)
        || (bindingDescriptor.direction === 'readWrite' && !declared.writable))) {
        errors.push(`${path}.${property}: incompatible binding "${node[property]}"`);
      }
      const hasRuntimeBindings = Object.hasOwn(context, 'data') || Object.hasOwn(context, 'state') || itemScope;
      const result = hasRuntimeBindings ? resolveBinding(node, property, { ...context, descriptor }, itemScope) : { found: Boolean(declared) };
      if (hasRuntimeBindings && !result.found) errors.push(`${path}.${property}: unknown binding "${node[property]}"`);
      else if (hasRuntimeBindings && result.found) {
        validateValueLimits(result.value, `${path}.${property}`);
        errors.push(...validateBindingValue(result.value, bindingDescriptor.type, `${path}.${property}`));
        if (bindingDescriptor.type === 'array') {
          for (const [index, value] of (Array.isArray(result.value) ? result.value : []).entries()) {
            try { assertJsonData(value, `${path}.${property}[${index}]`); }
            catch { errors.push(`${path}.${property} item at index ${index} must be a JSON scalar or JSON-serializable object`); }
          }
        }
      }
    }
    for (const property of Object.keys(descriptor.events ?? {})) {
      if (!Object.hasOwn(node, property)) continue;
      const name = node[property];
      const componentEvent = descriptor.events[property];
      const actionMetadata = context.capabilities?.actions?.[name] ?? context.actionDescriptors?.[name];
      const requiresMetadata = Boolean(context.capabilities) || Object.hasOwn(context.actionDescriptors ?? {}, name);
      if (typeof name !== 'string'
        || (requiresMetadata && (!actionMetadata || !eventDescriptorsCompatible(componentEvent, actionMetadata)))
        || (Object.hasOwn(context, 'actions') && typeof context.actions?.[name] !== 'function')) {
        errors.push(`${path}.${property}: unknown action "${String(name)}" or incompatible event payload descriptor`);
      }
    }
    if (descriptor.children === 'ordered') {
      if ('children' in node && !Array.isArray(node.children)) errors.push(`${path}.children must be an array`);
      else for (const [index, child] of (node.children ?? []).entries()) visit(child, `${path}.children[${index}]`, depth + 1, itemScope);
    } else if ('children' in node) errors.push(`${path}.children: unknown property`);
    if (typeof adapter?.validate === 'function') for (const error of adapter.validate(node, context, { resolvePath, isScalar }) ?? []) errors.push(`${path}: ${error}`);
  }

  function referencedNodeScope(node, descriptor, property, ctx, parentScope) {
    const collection = descriptor.collection;
    if (!collection || collection.template !== property) return parentScope;
    const source = collection.source;
    if (typeof node[source] !== 'string') return null;
    const result = resolveBinding(node, source, { ...ctx, descriptor }, parentScope);
    const values = Array.isArray(result.value) ? result.value : [];
    return { sampleItem: values[0] ?? null, empty: values.length === 0, aliases: collection.itemAliases ?? [] };
  }

  if (spec.root !== undefined) visit(spec.root, 'spec.root', 1);
  return { valid: errors.length === 0, errors };
}

export function sanitizeSpec(spec, context = {}) {
  if (!spec || typeof spec !== 'object' || !spec.root) return spec;
  const seen = new Set();
  function visit(node, inTemplate = false) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (typeof node.id === 'string' && node.id) {
      if (seen.has(node.id)) { let suffix = 2; while (seen.has(`${node.id}-${suffix}`)) suffix += 1; node.id = `${node.id}-${suffix}`; }
      seen.add(node.id);
    }
    const adapter = context.catalog?.get?.(node.type);
    const descriptor = context.capabilities?.types?.[node.type] ?? context.catalog?.getDescriptor?.(node.type) ?? adapter?.descriptor;
    adapter?.sanitize?.(node, context, { parsePath, resolvePath, setPath, isScalar }, inTemplate);
    for (const [property, schema] of Object.entries(descriptor?.properties ?? {})) {
      if (schema.$ref === 'node' && node[property] && typeof node[property] === 'object') {
        visit(node[property], inTemplate || descriptor.collection?.template === property);
      }
    }
    if (Array.isArray(node.children)) for (const child of node.children) visit(child, inTemplate);
  }
  visit(spec.root);
  return spec;
}
