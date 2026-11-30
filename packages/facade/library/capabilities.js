import { assertJsonData, validBindingPath } from '@satsuki/ir/contracts/capabilities.js';
import { LEGACY_ACTION_DESCRIPTOR } from '@satsuki/ir/contracts/events.js';

export function buildCapabilitySnapshot({ catalog, data = {}, state = {}, actions = {}, actionDescriptors = {}, formats = ['satsuki-ast/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-response/1'] }) {
  if (!catalog?.snapshot) throw new TypeError('Capability preparation requires a catalog');
  const bindings = [];
  const visit = (value, path, namespace, ancestors) => {
    if (ancestors.has(value)) return;
    let validJson = true;
    try { assertJsonData(value); } catch { validJson = false; }
    const scope = namespace === 'host' && path.startsWith('uiLocal.') ? 'local' : namespace;
    if (path && path !== 'uiLocal' && validJson && validBindingPath(path)) {
      const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
      bindings.push({ path, namespace: scope, type, writable: scope !== 'data' });
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const seen = new Set(ancestors).add(value);
      for (const [key, child] of Object.entries(value)) if (!key.includes('.') && validBindingPath(key)) visit(child, path ? `${path}.${key}` : key, namespace, seen);
    }
  };
  visit(data, '', 'data', new Set()); visit(state, '', 'host', new Set());
  const declaredActions = {};
  for (const [name, callback] of Object.entries(actions)) if (typeof callback === 'function') {
    declaredActions[name] = actionDescriptors[name] ?? LEGACY_ACTION_DESCRIPTOR;
  }
  return catalog.snapshot({ formats, bindings, actions: declaredActions });
}
