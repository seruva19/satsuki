import { validateCreateRecipeCall, validateCreateRecipeRegistry } from '@satsuki/ir/contracts/create-recipes.js';
import { parseTree } from 'jsonc-parser';
import { parseModelIr, serializeModelIr } from './model-ir.js';

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseCreateRecipeCall(text) {
  if (typeof text !== 'string') throw new TypeError('Recipe call must be text');
  const match = /^R1 ([a-z][a-z0-9-]{0,63}(?:\/[1-9][0-9]*)?) (\{.*\})$/s.exec(text.trim());
  if (!match) throw new SyntaxError('Malformed create recipe call');
  let params;
  const tree = parseTree(match[2]);
  const visit = node => {
    if (node?.type === 'object') {
      const keys = new Set();
      for (const property of node.children ?? []) {
        const [key, value] = property.children ?? [];
        if (keys.has(key.value)) throw new SyntaxError(`Duplicate recipe parameter: ${key.value}`);
        keys.add(key.value); visit(value);
      }
    } else for (const child of node?.children ?? []) visit(child);
  };
  try { visit(tree); params = JSON.parse(match[2]); } catch (error) { throw new SyntaxError(`Malformed recipe parameters: ${error.message}`); }
  return { version: 'satsuki-create-recipe/1', recipe: match[1], params };
}

export function serializeCreateRecipeCall(call) {
  return `R1 ${call.recipe} ${JSON.stringify(call.params)}`;
}

export function parseS0CreateRecipeCall(text) {
  if (typeof text !== 'string') throw new TypeError('Recipe call must be text');
  const [header, ...bodyLines] = text.trim().split(/\r?\n/);
  const match = /^S0 create recipe=("(?:[^"\\]|\\.)*") path=(\[[^\n]*\])(?: label=("(?:[^"\\]|\\.)*"))?(?: literal=("(?:[^"\\]|\\.)*"))?$/.exec(header);
  if (!match) throw new SyntaxError('Malformed S0 create recipe header');
  let recipe, path, label, literal;
  try {
    recipe = JSON.parse(match[1]); path = JSON.parse(match[2]);
    if (match[3]) label = JSON.parse(match[3]);
    if (match[4]) literal = JSON.parse(match[4]);
  } catch (error) { throw new SyntaxError(`Malformed S0 create recipe header: ${error.message}`); }
  if (!bodyLines.length) throw new SyntaxError('S0 create recipe body must contain exactly one focus subtree');
  const parsed = parseModelIr(`S0 create layout="column"\n${bodyLines.join('\n')}`);
  if (parsed.plan.items.length !== 1) throw new SyntaxError('S0 create recipe body must contain exactly one focus subtree');
  if (parsed.plan.items[0].id !== 'focus') throw new SyntaxError('S0 create recipe body root must be #focus');
  return { version: 'satsuki-create-recipe/1', recipe, params: {
    path, ...(label !== undefined ? { label } : {}), ...(literal !== undefined ? { literal } : {}), focus: parsed.plan.items[0],
  } };
}

export function serializeS0CreateRecipeCall(call) {
  const { path, label, literal, focus } = call.params ?? {};
  const header = [`S0 create recipe=${JSON.stringify(call.recipe)}`, `path=${JSON.stringify(path)}`,
    ...(label !== undefined ? [`label=${JSON.stringify(label)}`] : []),
    ...(literal !== undefined ? [`literal=${JSON.stringify(literal)}`] : [])].join(' ');
  const body = serializeModelIr({ version: 'satsuki-model/0', kind: 'create',
    plan: { op: 'create', layout: 'column', items: [focus] } }).split('\n').slice(1).join('\n');
  return `${header}\n${body}`;
}

function substitute(value, params, path = '$') {
  if (Array.isArray(value)) return value.map((item, index) => substitute(item, params, `${path}[${index}]`));
  if (!plain(value)) return value;
  if (Object.keys(value).length === 1 && typeof value.$param === 'string') {
    if (!Object.hasOwn(params, value.$param)) throw new TypeError(`${path}: missing parameter ${value.$param}`);
    return structuredClone(params[value.$param]);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, params, `${path}.${key}`)]));
}

export function expandCreateRecipeCall(input, registry) {
  const registryCheck = validateCreateRecipeRegistry(registry);
  if (!registryCheck.valid) throw new TypeError(registryCheck.errors.join('; '));
  const call = typeof input === 'string'
    ? (input.trimStart().startsWith('S0 create ') ? parseS0CreateRecipeCall(input) : parseCreateRecipeCall(input))
    : structuredClone(input);
  const callCheck = validateCreateRecipeCall(call, registry);
  if (!callCheck.valid) throw new TypeError(callCheck.errors.join('; '));
  const recipe = registry.recipes[call.recipe];
  if (recipe.plan) return substitute(recipe.plan, call.params);
  const composition = recipe.composition;
  const path = call.params[composition.pathParam];
  if (!Array.isArray(path) || path.length === 0 || path.some(type => typeof type !== 'string' || !type)) throw new TypeError('Recipe path must be a nonempty string array');
  let body = structuredClone(call.params[composition.bodyParam]);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const type = path[index];
    const rule = composition.pathRules[type] ?? {};
    if (rule.requiredParam && !Object.hasOwn(call.params, rule.requiredParam)) throw new TypeError(`Recipe path ${type} requires ${rule.requiredParam}`);
    body = { type, id: `section-${index}`, ...substitute(rule.properties ?? {}, call.params), items: [body] };
  }
  for (const [type, rule] of Object.entries(composition.pathRules)) {
    if (rule.requiredParam && Object.hasOwn(call.params, rule.requiredParam) && !path.includes(type)) throw new TypeError(`Recipe parameter ${rule.requiredParam} requires path type ${type}`);
  }
  const suffix = structuredClone(composition.suffix);
  if (composition.optionalBefore && Object.hasOwn(call.params, composition.optionalBefore.param)) {
    const parent = suffix.find(node => node.id === composition.optionalBefore.parentId);
    const at = parent?.items?.findIndex(node => node.id === composition.optionalBefore.beforeId);
    if (!parent || at < 0) throw new TypeError('Invalid optional insertion declaration');
    parent.items.splice(at, 0, substitute(composition.optionalBefore.node, call.params));
  }
  return { op: 'create', layout: composition.rootLayout, items: [body, ...suffix] };
}
