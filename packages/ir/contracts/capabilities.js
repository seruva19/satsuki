const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const JSON_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']);
const FORMATS = new Set(['satsuki-response/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-ast/1']);

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function assertJsonData(value, path = '$', ancestors = new Set(), depth = 0) {
  if (depth > 64) throw new TypeError(`${path}: JSON exceeds maximum nesting`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) return;
  if (typeof value !== 'object' || value === null) throw new TypeError(`${path}: expected finite plain JSON data`);
  if (ancestors.has(value)) throw new TypeError(`${path}: cyclic JSON data`);
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TypeError(`${path}: expected plain JSON object`);
  }
  const next = new Set(ancestors).add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) throw new TypeError(`${path}: forbidden JSON key`);
    if (Array.isArray(value) && key === 'length') continue;
    if (Array.isArray(value) && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) throw new TypeError(`${path}.${key}: decorated array`);
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !('value' in property) || !property.enumerable) throw new TypeError(`${path}.${key}: expected JSON value property`);
    assertJsonData(property.value, `${path}.${key}`, next, depth + 1);
  }
  if (Array.isArray(value) && Object.keys(value).length !== value.length) throw new TypeError(`${path}: sparse or decorated array`);
}

export function matchesJsonType(value, type) {
  if (type === 'scalar') return value == null || ['string', 'number', 'boolean'].includes(typeof value);
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === type;
}

export function validatePropertyValue(value, schema, path = '$') {
  const errors = [];
  try { assertJsonData(value, path); } catch (error) { return [error.message]; }
  const types = Array.isArray(schema?.type) ? schema.type : [schema?.type];
  if (!types.some((type) => matchesJsonType(value, type))) return [`${path}: expected ${types.join('|')}`];
  if (schema.enum && !schema.enum.some((candidate) => JSON.stringify(candidate) === JSON.stringify(value))) errors.push(`${path}: value is not in enum`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: above maximum`);
  }
  if (typeof value === 'string') {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: string too long`);
    if (schema.format === 'token' && !/^[a-zA-Z0-9_-]+$/.test(value)) errors.push(`${path}: expected safe token`);
    if (schema.format === 'path' && !validBindingPath(value)) errors.push(`${path}: invalid binding path`);
    if (schema.format === 'condition-path') {
      const conditionPath = value.startsWith('!') ? value.slice(1) : value;
      if (!validBindingPath(conditionPath)) errors.push(`${path}: invalid condition path`);
    }
    if (schema.format === 'resource-url' && !isSafeResourceUrl(value)) errors.push(`${path}: unsafe resource URL`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: too few items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: too many items`);
    value.forEach((item, index) => errors.push(...validatePropertyValue(item, schema.items, `${path}[${index}]`)));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const properties = schema.properties ?? {};
    for (const [key, definition] of Object.entries(properties)) {
      if (!Object.hasOwn(value, key)) {
        if (definition.required) errors.push(`${path}.${key}: required`);
      } else errors.push(...validatePropertyValue(value[key], definition, `${path}.${key}`));
    }
    for (const key of Object.keys(value)) if (!Object.hasOwn(properties, key)) errors.push(`${path}.${key}: unknown property`);
  }
  return errors;
}

export function validateBindingValue(value, type, path = '$') {
  try { assertJsonData(value, path); } catch (error) { return [error.message]; }
  return matchesJsonType(value, type) ? [] : [`${path}: expected ${type}`];
}

export function validBindingPath(path) {
  return typeof path === 'string' && path.length > 0 && path.split('.').every((part) => part.length > 0 && !FORBIDDEN_KEYS.has(part));
}

export function isSafeResourceUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || /[\u0000-\u001f\u007f]/.test(value)) return false;
  const compact = value.trim();
  if (!compact || compact.startsWith('//') || compact.startsWith('\\\\')) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)?.[1]?.toLowerCase();
  return scheme == null || scheme === 'https' || scheme === 'http';
}

export function validateResourceUrl(value, policy = {}) {
  if (!isSafeResourceUrl(value)) return false;
  const { baseUrl, allowedOrigins, allowHttp = false } = policy;
  let parsed;
  try { parsed = new URL(value, baseUrl ?? 'https://satsuki.invalid/'); } catch { return false; }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === 'http:' && !allowHttp) return false;
  if (allowedOrigins !== undefined) {
    if (!Array.isArray(allowedOrigins) || !allowedOrigins.every((origin) => typeof origin === 'string')) return false;
    const canonicalOrigins = [];
    for (const origin of allowedOrigins) {
      let allowed;
      try { allowed = new URL(origin); } catch { return false; }
      if (allowed.origin === 'null' || allowed.href !== `${allowed.origin}/`) return false;
      canonicalOrigins.push(allowed.origin);
    }
    if (!canonicalOrigins.includes(parsed.origin)) return false;
  }
  return true;
}

/** AST V1 direction selects scope before type/permission validation. */
export function resolveCapabilityBinding(snapshot, path, direction = 'read') {
  const scopes = direction === 'readWrite' ? ['host', 'local'] : ['data', 'host', 'local'];
  for (const namespace of scopes) {
    const binding = snapshot?.bindings?.find((entry) => entry.path === path && entry.namespace === namespace);
    if (binding) return binding;
  }
  return null;
}

function exactKeys(value, allowed, path, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { errors.push(`${path}: expected object`); return false; }
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push(`${path}.${key}: unknown field`);
  return true;
}

function validateSchema(schema, path, errors, depth = 0) {
  if (depth > 32) { errors.push(`${path}: schema too deep`); return; }
  if (!exactKeys(schema, ['$ref', 'type', 'required', 'default', 'enum', 'minimum', 'maximum', 'maxLength', 'items', 'properties', 'additionalProperties', 'minItems', 'maxItems', 'format'], path, errors)) return;
  if (schema.$ref !== undefined) {
    if (schema.$ref !== 'node') errors.push(`${path}.$ref: unsupported schema reference`);
    if (Object.keys(schema).some((key) => !['$ref', 'required', 'default'].includes(key))) errors.push(`${path}: node reference cannot include value constraints`);
    if (schema.required !== undefined && typeof schema.required !== 'boolean') errors.push(`${path}.required: expected boolean`);
    if (Object.hasOwn(schema, 'default')) errors.push(`${path}: node reference cannot have a default`);
    return;
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (!types.length || types.some((type) => !JSON_TYPES.has(type)) || new Set(types).size !== types.length) errors.push(`${path}.type: unsupported type`);
  if (schema.required !== undefined && typeof schema.required !== 'boolean') errors.push(`${path}.required: expected boolean`);
  for (const key of ['minimum', 'maximum']) if (schema[key] !== undefined && (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))) errors.push(`${path}.${key}: expected finite number`);
  if (schema.minimum > schema.maximum) errors.push(`${path}: invalid bounds`);
  for (const key of ['maxLength', 'minItems', 'maxItems']) if (schema[key] !== undefined && (!Number.isSafeInteger(schema[key]) || schema[key] < 0)) errors.push(`${path}.${key}: expected nonnegative integer`);
  if (schema.minItems > schema.maxItems) errors.push(`${path}: invalid item bounds`);
  if (schema.format !== undefined && !['token', 'path', 'condition-path', 'resource-url'].includes(schema.format)) errors.push(`${path}.format: unsupported format`);
  if (types.includes('array')) {
    if (!schema.items) errors.push(`${path}.items: required array schema`);
    else validateSchema(schema.items, `${path}.items`, errors, depth + 1);
  } else if (schema.items !== undefined) errors.push(`${path}.items: requires array type`);
  if (types.includes('object')) {
    if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) errors.push(`${path}.properties: explicit object properties required`);
    else for (const [name, property] of Object.entries(schema.properties)) validateSchema(property, `${path}.properties.${name}`, errors, depth + 1);
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) errors.push(`${path}: arbitrary object properties forbidden`);
  } else if (schema.properties !== undefined || schema.additionalProperties !== undefined) errors.push(`${path}: object schema fields require object type`);
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || !schema.enum.length) errors.push(`${path}.enum: nonempty array required`);
    else for (const value of schema.enum) errors.push(...validatePropertyValue(value, { ...schema, enum: undefined }, `${path}.enum`));
  }
  if (Object.hasOwn(schema, 'default')) {
    if (schema.required) errors.push(`${path}: required and default conflict`);
    errors.push(...validatePropertyValue(schema.default, schema, `${path}.default`));
  }
}

export function validateCapabilitySnapshot(snapshot) {
  const errors = [];
  try { assertJsonData(snapshot); } catch (error) { return { valid: false, errors: [error.message] }; }
  if (!exactKeys(snapshot, ['version', 'catalogId', 'revision', 'formats', 'limits', 'types', 'bindings', 'actions'], '$', errors)) return { valid: false, errors };
  if (snapshot.version !== 'satsuki-capabilities/1') errors.push('$.version: unsupported capability version');
  if (typeof snapshot.catalogId !== 'string' || !snapshot.catalogId.trim()) errors.push('$.catalogId: nonempty identity required');
  if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) errors.push('$.revision: nonnegative safe integer required');
  if (!Array.isArray(snapshot.formats) || !snapshot.formats.length || snapshot.formats.some((format) => !FORMATS.has(format)) || new Set(snapshot.formats).size !== snapshot.formats.length) errors.push('$.formats: unique supported formats required');
  const limitNames = ['maxDepth', 'maxNodes', 'maxOperations', 'maxRepeat', 'maxStringLength', 'maxResponseBytes'];
  if (exactKeys(snapshot.limits, limitNames, '$.limits', errors)) for (const name of limitNames) if (!Number.isSafeInteger(snapshot.limits[name]) || snapshot.limits[name] < 1) errors.push(`$.limits.${name}: positive safe integer required`);
  if (exactKeys(snapshot.types, Object.keys(snapshot.types ?? {}), '$.types', errors)) {
    for (const [name, descriptor] of Object.entries(snapshot.types)) {
      const path = `$.types.${name}`;
      if (!name.trim()) errors.push(`${path}: empty component type`);
      if (!exactKeys(descriptor, ['version', 'description', 'generation', 'lowering', 'properties', 'children', 'bindings', 'events', 'repeat', 'collection'], path, errors)) continue;
      if (!Number.isSafeInteger(descriptor.version) || descriptor.version < 1) errors.push(`${path}.version: positive integer required`);
      if (typeof descriptor.description !== 'string') errors.push(`${path}.description: expected string`);
      for (const flag of ['generation', 'repeat']) if (typeof descriptor[flag] !== 'boolean') errors.push(`${path}.${flag}: expected boolean`);
      if (!['identity', 'builtin'].includes(descriptor.lowering)) errors.push(`${path}.lowering: unsupported lowering`);
      if (!['none', 'ordered'].includes(descriptor.children)) errors.push(`${path}.children: unsupported child topology`);
      if (exactKeys(descriptor.properties, Object.keys(descriptor.properties ?? {}), `${path}.properties`, errors)) {
        for (const [property, schema] of Object.entries(descriptor.properties)) {
          if (['id', 'type', 'children'].includes(property)) errors.push(`${path}.properties.${property}: structural field cannot be property`);
          validateSchema(schema, `${path}.properties.${property}`, errors);
        }
      }
      if (exactKeys(descriptor.bindings, Object.keys(descriptor.bindings ?? {}), `${path}.bindings`, errors)) for (const [property, binding] of Object.entries(descriptor.bindings)) {
        const bindingPath = `${path}.bindings.${property}`;
        if (!exactKeys(binding, ['valueProperty', 'type', 'direction'], bindingPath, errors)) continue;
        if (binding.valueProperty !== undefined && binding.valueProperty !== null
          && !Object.hasOwn(descriptor.properties ?? {}, binding.valueProperty)) errors.push(`${bindingPath}: undeclared value property`);
        if (binding.valueProperty !== undefined && binding.valueProperty !== null && typeof binding.valueProperty !== 'string') errors.push(`${bindingPath}.valueProperty: expected property name or null`);
        if (![...JSON_TYPES, 'scalar'].includes(binding.type)) errors.push(`${bindingPath}.type: unsupported binding type`);
        if (!['read', 'readWrite'].includes(binding.direction)) errors.push(`${bindingPath}.direction: unsupported direction`);
      }
      if (exactKeys(descriptor.events, Object.keys(descriptor.events ?? {}), `${path}.events`, errors)) for (const [property, event] of Object.entries(descriptor.events)) {
        if (!exactKeys(event, ['event', 'payloadType'], `${path}.events.${property}`, errors)) continue;
        if (typeof event.event !== 'string' || !event.event) errors.push(`${path}.events.${property}: event required`);
        validateSchema(event.payloadType, `${path}.events.${property}.payloadType`, errors);
      }
      if (descriptor.collection !== undefined) {
        const collectionPath = `${path}.collection`;
        if (exactKeys(descriptor.collection, ['source', 'template', 'itemAliases'], collectionPath, errors)) {
          const { source, template, itemAliases } = descriptor.collection;
          if (typeof source !== 'string' || !source) errors.push(`${collectionPath}.source: nonempty property name required`);
          else {
            const sourceBinding = descriptor.bindings?.[source];
            if (!sourceBinding || sourceBinding.type !== 'array') {
              errors.push(`${collectionPath}.source: must name an array binding`);
            }
          }
          if (typeof template !== 'string' || !template) errors.push(`${collectionPath}.template: nonempty property name required`);
          else if (descriptor.properties?.[template]?.$ref !== 'node') errors.push(`${collectionPath}.template: must name a node-reference property`);
          if (!Array.isArray(itemAliases)
              || itemAliases.some((alias) => typeof alias !== 'string' || !validBindingPath(alias))
              || new Set(itemAliases).size !== itemAliases.length) {
            errors.push(`${collectionPath}.itemAliases: unique nonempty binding aliases required`);
          }
        }
      }
    }
  }
  const bindingPaths = new Set();
  if (!Array.isArray(snapshot.bindings)) errors.push('$.bindings: expected array');
  else snapshot.bindings.forEach((binding, index) => {
    const path = `$.bindings[${index}]`;
    if (!exactKeys(binding, ['path', 'namespace', 'type', 'writable'], path, errors)) return;
    if (!validBindingPath(binding.path) || bindingPaths.has(JSON.stringify([binding.namespace, binding.path]))) errors.push(`${path}.path: invalid or duplicate binding`);
    bindingPaths.add(JSON.stringify([binding.namespace, binding.path]));
    if (!['data', 'host', 'local'].includes(binding.namespace)) errors.push(`${path}.namespace: unsupported namespace`);
    if (!JSON_TYPES.has(binding.type)) errors.push(`${path}.type: unsupported type`);
    if (typeof binding.writable !== 'boolean' || (binding.namespace === 'data' && binding.writable)) errors.push(`${path}.writable: invalid write permission`);
    if (binding.namespace !== 'local' && (binding.path === 'uiLocal' || binding.path?.startsWith('uiLocal.'))) errors.push(`${path}: uiLocal is reserved`);
    if (binding.namespace === 'local' && !binding.path?.startsWith('uiLocal.')) errors.push(`${path}: local binding must use uiLocal namespace`);
  });
  if (exactKeys(snapshot.actions, Object.keys(snapshot.actions ?? {}), '$.actions', errors)) for (const [name, action] of Object.entries(snapshot.actions)) {
    const path = `$.actions.${name}`;
    if (!name || !exactKeys(action, ['event', 'payloadType'], path, errors)) continue;
    if (typeof action.event !== 'string' || !action.event) errors.push(`${path}.event: nonempty string required`);
    validateSchema(action.payloadType, `${path}.payloadType`, errors);
  }
  return { valid: errors.length === 0, errors };
}

export function freezeCapabilitySnapshot(snapshot) {
  const validation = validateCapabilitySnapshot(snapshot);
  if (!validation.valid) throw new TypeError(`Invalid capability snapshot: ${validation.errors.join('; ')}`);
  const cloned = structuredClone(snapshot);
  function freeze(value) {
    if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
  }
  return freeze(cloned);
}
