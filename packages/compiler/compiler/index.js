/** Pure Plan IR compiler. Built-in recipes are an isolated legacy bridge. */
import { IdAllocator } from "./allocator.js";
import {
  assertJsonData,
  resolveCapabilityBinding,
  validateBindingValue,
  validateCapabilitySnapshot,
  validatePropertyValue,
} from "@satsuki/ir/contracts/capabilities.js";
import { createTopologyReplay, indexSceneTopology } from "@satsuki/ir/contracts/replay.js";
import { resolveLayoutTitleChild, validatePlanRecipes } from "@satsuki/ir/contracts/recipes.js";
import { parseTree } from "jsonc-parser";

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const forbidden = new Set(["__proto__", "prototype", "constructor"]);

export class CompilerError extends Error {
  constructor(code, message, path, candidates) {
    super(message);
    this.name = "CompilerError";
    this.code = code;
    if (path) this.path = path;
    if (candidates) this.candidates = candidates;
  }
}
const fail = (code, message, path, candidates) => {
  throw new CompilerError(code, message, path, candidates);
};
function clone(v, label = "value") {
  if (v === undefined) return undefined;
  try {
    assertJsonData(v, label);
  } catch (e) {
    fail("invalid_json", e.message, label);
  }
  return structuredClone(v);
}
function parse(v) {
  if (typeof v !== "string") return clone(v, "IR");
  let s = v.trim();
  if (s.startsWith("```"))
    s = s
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
  try {
    return JSON.parse(s);
  } catch (e) {
    throw new SyntaxError(`Malformed Plan IR JSON: ${e.message}`);
  }
}
function rejectDuplicateKeys(text) {
  const tree = parseTree(text);
  const visit = (node, path = "$") => {
    if (node?.type === "object") {
      const seen = new Set();
      for (const property of node.children ?? []) {
        const [key, value] = property.children ?? [];
        if (seen.has(key.value))
          fail(
            "duplicate_key",
            `${path}.${key.value}: duplicate key`,
            `${path}.${key.value}`,
          );
        seen.add(key.value);
        visit(value, `${path}.${key.value}`);
      }
    } else if (node?.type === "array")
      for (const [index, child] of (node.children ?? []).entries())
        visit(child, `${path}[${index}]`);
  };
  visit(tree);
}
function walk(node, parent = null, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push({ node, parent });
  for (const c of node.children ?? []) walk(c, node, out);
  return out;
}
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon)}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)}}`;
  return JSON.stringify(v);
}
const capsOf = (c) => c.capabilities ?? c.catalog?.capabilities ?? null;
const recipesOf = (c, options) => c.recipes ?? options.recipes ?? null;
const limitsOf = (c, m) => ({
  maxDepth: 32,
  maxNodes: 500,
  maxOperations: 32,
  maxRepeat: m,
  maxStringLength: 4096,
  ...(capsOf(c)?.limits ?? {}),
});
function descriptor(type, c, path, requireGeneration = true) {
  const d = capsOf(c)?.types?.[type] ?? c.catalog?.get?.(type)?.descriptor;
  if (!d || (requireGeneration && d.generation === false))
    fail("unsupported_type", `Unsupported type "${type}"`, path);
  return d;
}
function requireEditable(node, context, path) {
  if (!capsOf(context)) {
    if (!context.recipes?.types?.[node.type])
      fail("unsupported_type", `Unsupported type "${node.type}"`, `${path}.type`);
    return;
  }
  descriptor(node.type, context, `${path}.type`, true);
}
function requireEditableSubtree(node, context, path) {
  requireEditable(node, context, path);
  for (const child of node.children ?? [])
    requireEditableSubtree(child, context, path);
}
function checkValue(v, s, path) {
  const errors = validatePropertyValue(v, s, path);
  if (errors.length) fail("invalid_property", errors.join("; "), path);
}
function binding(path, c, direction = "read") {
  const caps = capsOf(c);
  const hit = resolveCapabilityBinding(caps, path, direction);
  if (hit) return hit;
  if (path?.startsWith("uiLocal."))
    return { namespace: "local", writable: true };
  // A supplied snapshot is authoritative; runtime values cannot add declarations.
  if (caps) return null;
  const sources = direction === "readWrite" ? [["host", c.state]] : [["data", c.data], ["host", c.state]];
  for (const [namespace, source] of sources) {
    if (pathValue(source ?? {}, path).found)
      return { namespace, writable: namespace !== "data" };
  }
  return null;
}
function pathValue(root, path) {
  let value = root;
  for (const part of path.split(".")) {
    if (!value || typeof value !== "object" || !own(value, part))
      return { found: false };
    value = value[part];
  }
  return { found: true, value };
}
function compatibleBindingType(expected, declared) {
  if (expected === "scalar")
    return ["scalar", "string", "number", "integer", "boolean", "null"].includes(
      declared,
    );
  if (expected === "number" && declared === "integer") return true;
  return expected === declared;
}
function validateBinding(path, rule, c, at, valueSchema, stagedDefaults) {
  let declared = binding(path, c, rule.direction);
  if (!declared) fail("unknown_binding", `Unknown binding "${path}"`, at);
  const stagedLocal =
    declared.namespace === "local" && own(stagedDefaults ?? {}, path);
  if (stagedLocal && !declared.type)
    declared = { ...declared, type: rule.type, writable: true };
  if (rule.type && !compatibleBindingType(rule.type, declared.type))
    fail(
      "binding_type_mismatch",
      `${at} expects ${rule.type}, but ${path} is ${declared.type ?? "untyped"}`,
      at,
    );
  if (rule.direction === "readWrite" && !declared.writable)
    fail("readonly_binding", `Binding "${path}" is read-only`, at);
  const source =
    declared.namespace === "data"
      ? c.data
      : declared.namespace === "local"
        ? c.state
        : c.state;
  const runtime = stagedLocal
    ? { found: true, value: stagedDefaults[path] }
    : pathValue(source ?? {}, path);
  if (runtime.found && rule.type) {
    const errors = validateBindingValue(runtime.value, rule.type, at);
    if (errors.length) fail("invalid_binding_value", errors.join("; "), at);
  }
  if (runtime.found && valueSchema) checkValue(runtime.value, valueSchema, at);
  return declared;
}
function localAllocator(c) {
  const seen = new Set(
    (capsOf(c)?.bindings ?? [])
      .filter((x) => x.namespace === "local")
      .map((x) => x.path),
  );
  for (const k of Object.keys(c.state?.uiLocal ?? {})) seen.add(`uiLocal.${k}`);
  return (base) => {
    let slug =
        String(base || "control")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "control",
      p = `uiLocal.${slug}`,
      n = 2;
    while (seen.has(p)) p = `uiLocal.${slug}-${n++}`;
    seen.add(p);
    return p;
  };
}
function action(name, event, c, path) {
  if (!name) return;
  const declared = capsOf(c)?.actions?.[name];
  if (capsOf(c)) {
    if (
      !event ||
      !declared ||
      declared.event !== event.event ||
      typeof c.actions?.[name] !== "function"
    )
      fail("unknown_action", `Unknown action "${name}"`, path);
  } else if (typeof c.actions?.[name] !== "function")
    fail("unknown_action", `Unknown action "${name}"`, path);
}
function normalize(n, recipes) {
  const x = clone(n),
    a = recipes.legacyAdapter?.typeAliases ?? {};
  x.type = a[String(x.type).toLowerCase()] ?? String(x.type).toLowerCase();
  for (const [from, to] of Object.entries(
    recipes.legacyAdapter?.fieldAliases ?? {},
  ))
    if (x[from] !== undefined) {
      if (x[to] === undefined) x[to] = x[from];
      delete x[from];
    }
  return x;
}

function lowerer(
  context,
  ids,
  local,
  defaults,
  options,
  pendingIds = new Set(),
) {
  const strict = !!capsOf(context),
    recipes = recipesOf(context, options),
    limits = limitsOf(context, options.maxRepeat);
  if (!recipes)
    fail(
      "missing_recipes",
      "Compilation requires supplied plan recipes",
      "recipes",
    );
  const recipeValidation = validatePlanRecipes(recipes);
  if (!recipeValidation.valid)
    fail("invalid_recipes", recipeValidation.errors.join("; "), "recipes");
  if (!strict && context.format !== "legacy")
    fail(
      "format_required",
      'Recipe compatibility input requires format "legacy"',
      "format",
    );
  const one = (raw, path) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      fail("invalid_ir", `${path} must be an object`, path);
    const legacy = context.format === "legacy",
      n = legacy ? normalize(raw, recipes) : clone(raw);
    if (typeof n.type !== "string")
      fail("invalid_ir", `${path}.type must be a string`, `${path}.type`);
    const d = strict ? descriptor(n.type, context, `${path}.type`) : null,
      recipe = strict ? null : recipes.types?.[n.type];
    if (!strict && !recipe)
      fail("unsupported_type", `Unsupported type "${n.type}"`, `${path}.type`);
    if (own(n, "id") && (typeof n.id !== "string" || !n.id))
      fail("invalid_id", `${path}.id must be a non-empty string`, `${path}.id`);
    if (strict) {
      const allowed = new Set([
        "type",
        "id",
        "repeat",
        "labels",
        ...Object.keys(d.properties ?? {}),
        ...Object.keys(d.bindings ?? {}),
        ...Object.keys(d.events ?? {}),
      ]);
      if (
        legacy &&
        Object.values(d.bindings ?? {}).some((rule) => rule.valueProperty)
      )
        allowed.add("initial");
      if (legacy && own(n, "repeat"))
        for (const key of [
          "prefix",
          "binds",
          "actions",
          "bindPrefix",
          "actionPrefix",
        ])
          allowed.add(key);
      if (d.children === "ordered") allowed.add("items");
      for (const k of Object.keys(n))
        if (forbidden.has(k) || !allowed.has(k))
          fail(
            "unknown_property",
            `${path}.${k}: unknown property`,
            `${path}.${k}`,
          );
    }
    let id;
    if (n.id) {
      if (pendingIds.has(n.id)) {
        pendingIds.delete(n.id);
        id = n.id;
      } else {
        if (ids.has(n.id))
          fail("duplicate_id", `Duplicate id "${n.id}"`, `${path}.id`);
        ids.record(n.id);
        id = n.id;
      }
    } else id = ids.allocate(n.label ?? n.text ?? n.title ?? n.type, n.type);
    const out = { id, type: n.type };
    if (strict) {
      for (const [k, s] of Object.entries(d.properties ?? {})) {
        const v = own(n, k)
          ? n[k]
          : own(s, "default")
            ? clone(s.default)
            : undefined;
        if (v === undefined) {
          if (s.required)
            fail(
              "missing_property",
              `${path}.${k} is required`,
              `${path}.${k}`,
            );
          continue;
        }
        checkValue(v, s, `${path}.${k}`);
        out[k] = clone(v);
      }
      for (const [k, b] of Object.entries(d.bindings ?? {})) {
        if (
          legacy &&
          own(n, "initial") &&
          b.valueProperty &&
          !own(n, b.valueProperty)
        )
          out[b.valueProperty] = clone(n.initial);
        if (own(n, k)) {
          if (typeof n[k] !== "string")
            fail("unknown_binding", `${path}.${k} must be a path`, `${path}.${k}`);
          validateBinding(
            n[k],
            b,
            context,
            `${path}.${k}`,
            b.valueProperty ? d.properties?.[b.valueProperty] : undefined,
            defaults,
          );
          if (own(n, b.valueProperty) || (legacy && own(n, "initial")))
            fail(
              "binding_conflict",
              `${path} combines binding and literal value`,
              `${path}.${k}`,
            );
          out[k] = n[k];
          if (b.valueProperty) delete out[b.valueProperty];
        } else if (b.direction === "readWrite") {
          const localPath = local(`${n.label ?? n.type}-${n.type}`),
            value =
              out[b.valueProperty] ?? d.properties?.[b.valueProperty]?.default;
          if (value === undefined)
            fail(
              "missing_property",
              `${path}.${b.valueProperty} needs a default`,
              `${path}.${b.valueProperty}`,
            );
          out[k] = localPath;
          defaults[localPath] = clone(value);
          delete out[b.valueProperty];
        }
      }
      for (const k of Object.keys(d.events ?? {}))
        if (own(n, k)) {
          action(n[k], d.events[k], context, `${path}.${k}`);
          out[k] = n[k];
        }
      if (d.children === "ordered")
        out.children = (n.items ?? []).flatMap((x, i) =>
          many(x, `${path}.items[${i}]`),
        );
      return out;
    }
    const label =
      n.label ??
      n.text ??
      n.title ??
      `${n.type[0].toUpperCase()}${n.type.slice(1)}`;
    out.type = recipe.astType ?? n.type;
    if (recipe.children === "ordered") {
      out.children = [];
      if (recipe.titleChild && n.title)
        out.children.push({
          id: ids.allocate(n.title, recipe.titleChild.type),
          type: recipe.titleChild.type,
          [recipe.titleChild.property]: n.title,
        });
      for (const [i, x] of (n.items ?? []).entries())
        out.children.push(...many(x, `${path}.items[${i}]`));
      Object.assign(out, clone(recipe.defaults ?? {}), clone(recipe.output ?? {}));
      for (const k of recipe.properties ?? [])
        if (own(n, k) && !["initial", "color"].includes(k)) out[k] = clone(n[k]);
    } else {
      Object.assign(out, clone(recipe.defaults ?? {}), clone(recipe.output ?? {}));
      for (const k of recipe.properties ?? [])
        if (own(n, k) && !["initial", "color"].includes(k))
          out[k] = clone(n[k]);
      if (recipe.label) out.label = label;
      if (recipe.event) action(out[recipe.event], null, context, `${path}.${recipe.event}`);
      if (recipe.binding && !out[recipe.binding.property]) {
        out[recipe.binding.property] = local(`${label}-${n.type}`);
        const initial = n.initial ?? n.value;
        const derived = recipe.binding.defaultFrom
          ? out[recipe.binding.defaultFrom]?.[recipe.binding.defaultIndex ?? 0]
          : recipe.binding.defaultValue;
        defaults[out[recipe.binding.property]] = clone(initial ?? derived);
      } else if (out.bind && !binding(out.bind, context))
        fail("unknown_binding", `Unknown binding "${out.bind}"`, `${path}.bind`);
      if (recipe.bindingRequired && !out.bind)
        fail("unknown_binding", `${path}.bind is required`, `${path}.bind`);
      if (n.color) {
        const token = recipes.colorTokens?.[String(n.color).toLowerCase()];
        if (token) Object.assign(out, clone(token));
      }
    }
    return out;
  };
  const many = (n, path) => {
    const normalized = context.format === "legacy" ? normalize(n, recipes) : n,
      count = normalized?.repeat;
    if (count === undefined) return [one(normalized, path)];
    if (!Number.isSafeInteger(count) || count < 1 || count > limits.maxRepeat)
      fail("resource_limit", `${path}.repeat is invalid`, `${path}.repeat`);
    const d = strict
        ? descriptor(normalized.type, context, `${path}.type`)
        : null,
      recipe = strict ? null : recipes.types?.[normalized.type];
    if ((d && !d.repeat) || (recipe && !recipe.repeat))
      fail("invalid_repeat", `${path}.repeat is unsupported`, `${path}.repeat`);
    if (
      normalized.labels &&
      (!Array.isArray(normalized.labels) || normalized.labels.length !== count)
    )
      fail(
        "invalid_repeat",
        `${path}.labels must match repeat`,
        `${path}.labels`,
      );
    const out = [];
    for (let i = 0; i < count; i++) {
      const x = clone(normalized);
      delete x.repeat;
      delete x.count;
      delete x.labels;
      delete x.prefix;
      delete x.binds;
      delete x.actions;
      delete x.bindPrefix;
      delete x.actionPrefix;
      x.label =
        normalized.labels?.[i] ??
        (normalized.prefix
          ? `${normalized.prefix}${i + 1}`
          : normalized.label
            ? `${normalized.label} ${i + 1}`
            : `${normalized.type[0].toUpperCase()}${normalized.type.slice(1)} ${i + 1}`);
      if (normalized.binds) x.bind = normalized.binds[i];
      else if (normalized.bindPrefix)
        x.bind = `${normalized.bindPrefix}_${i + 1}`;
      if (normalized.actions) x.action = normalized.actions[i];
      else if (normalized.actionPrefix)
        x.action = `${normalized.actionPrefix}_${i + 1}`;
      out.push(one(x, `${path}[${i}]`));
    }
    return out;
  };
  return many;
}

export function resolveSelector(selector, spec, path = "target") {
  if (typeof selector === "string") selector = { id: selector };
  if (!selector || typeof selector !== "object" || Array.isArray(selector))
    fail("invalid_selector", `${path} must be a selector`, path);
  const idForm = own(selector, "id"),
    allowed = idForm
      ? new Set(["id"])
      : new Set(["type", "label", "text", "scopeId", "cardinality", "index"]);
  for (const k of Object.keys(selector))
    if (!allowed.has(k))
      fail(
        "invalid_selector",
        `${path}.${k}: unknown property`,
        `${path}.${k}`,
      );
  const all = walk(spec.root);
  if (idForm) {
    const hit = all.find((e) => e.node.id === selector.id);
    if (!hit)
      fail("target_not_found", `Target "${selector.id}" was not found`, path);
    return [hit];
  }
  if (
    typeof selector.type !== "string" ||
    !["one", "all", "index"].includes(selector.cardinality)
  )
    fail("invalid_selector", `${path} requires type and cardinality`, path);
  let pool = all;
  if (selector.scopeId) {
    const scope = all.find((e) => e.node.id === selector.scopeId);
    if (!scope)
      fail(
        "target_not_found",
        `Scope "${selector.scopeId}" was not found`,
        `${path}.scopeId`,
      );
    pool = walk(scope.node).slice(1);
  }
  const hits = pool.filter(
    (e) =>
      e.node.type === selector.type &&
      (!own(selector, "label") || e.node.label === selector.label) &&
      (!own(selector, "text") || e.node.text === selector.text),
  );
  if (!hits.length) fail("target_not_found", `${path} matched no nodes`, path);
  if (selector.cardinality === "one") {
    if (hits.length > 1)
      fail(
        "ambiguous_target",
        `${path} matched multiple nodes`,
        path,
        hits.map((e) => e.node.id),
      );
    return hits;
  }
  if (selector.cardinality === "index") {
    if (!Number.isSafeInteger(selector.index) || selector.index < 0)
      fail("invalid_selector", `${path}.index is invalid`, `${path}.index`);
    if (!hits[selector.index])
      fail(
        "target_not_found",
        `${path}.index is out of range`,
        `${path}.index`,
      );
    return [hits[selector.index]];
  }
  if (own(selector, "index"))
    fail(
      "invalid_selector",
      `${path}.index requires index cardinality`,
      `${path}.index`,
    );
  return hits;
}
const localRefs = (s) =>
  new Set(
    walk(s.root)
      .map((e) => e.node.bind)
      .filter((x) => typeof x === "string" && x.startsWith("uiLocal.")),
  );
function enforce(spec, l) {
  let n = 0;
  const visit = (x, d) => {
    if (++n > l.maxNodes) fail("resource_limit", "Node limit exceeded");
    if (d > l.maxDepth) fail("resource_limit", "Depth limit exceeded");
    for (const v of Object.values(x))
      if (typeof v === "string" && v.length > l.maxStringLength)
        fail("resource_limit", "String limit exceeded");
    for (const c of x.children ?? []) visit(c, d + 1);
  };
  visit(spec.root, 1);
}
function validateSet(node, props, c, path, stagedDefaults = {}) {
  if (capsOf(c)) {
    const d = descriptor(node.type, c, path);
    for (const [k, v] of Object.entries(props)) {
      const s = d.properties?.[k],
        bindingRule = d.bindings?.[k],
        eventRule = d.events?.[k];
      if (bindingRule) {
        if (typeof v !== "string")
          fail("unknown_binding", `${path}.${k} must be a path`, `${path}.${k}`);
        validateBinding(
          v,
          bindingRule,
          c,
          `${path}.${k}`,
          bindingRule.valueProperty
            ? d.properties?.[bindingRule.valueProperty]
            : undefined,
          stagedDefaults,
        );
        if (
          bindingRule.valueProperty &&
          (own(node, bindingRule.valueProperty) ||
            own(props, bindingRule.valueProperty))
        )
          fail(
            "binding_conflict",
            `${path} combines binding and literal value`,
            `${path}.${k}`,
          );
      } else if (eventRule)
        action(v, eventRule, c, `${path}.${k}`);
      else if (s) checkValue(v, s, `${path}.${k}`);
      else
        fail(
          "unknown_property",
          `${path}.${k}: unknown property`,
          `${path}.${k}`,
        );
    }
  } else {
    const recipe = c.recipes?.types?.[node.type];
    if (!recipe)
      fail("unsupported_type", `Unsupported type "${node.type}"`, path);
    const a = new Set(recipe.properties ?? []);
    for (const k of Object.keys(props))
      if (!a.has(k))
        fail(
          "unknown_property",
          `${path}.${k}: unknown property`,
          `${path}.${k}`,
        );
  }
}
function validateUnset(node, properties, c, path) {
  if (!Array.isArray(properties) || properties.length === 0)
    fail("invalid_ir", `${path} must be a non-empty array`, path);
  if (new Set(properties).size !== properties.length)
    fail("invalid_ir", `${path} must not contain duplicates`, path);
  const d = capsOf(c) ? descriptor(node.type, c, path) : null;
  const recipeProperties = new Set(c.recipes?.types?.[node.type]?.properties ?? []);
  for (const [index, key] of properties.entries()) {
    const propertyPath = `${path}[${index}]`;
    if (typeof key !== "string" || !key || forbidden.has(key) || ["id", "type", "children", "items"].includes(key))
      fail("forbidden_property", `${propertyPath} is forbidden`, propertyPath);
    if (!own(node, key)) fail("missing_property", `${propertyPath}: property is not present`, propertyPath);
    if (d) {
      const schema = d.properties?.[key];
      if (!schema && !d.bindings?.[key] && !d.events?.[key])
        fail("unknown_property", `${propertyPath}: unknown property`, propertyPath);
      if (schema?.required)
        fail("required_property", `${propertyPath}: required property cannot be removed`, propertyPath);
    } else if (!recipeProperties.has(key)) {
      fail("unknown_property", `${propertyPath}: unknown property`, propertyPath);
    }
  }
}
function validateFinal(spec, context, stagedDefaults = {}) {
  if (!capsOf(context)) return;
  const seen = new Set();
  const visit = (node, path) => {
    const d = descriptor(node.type, context, `${path}.type`, false);
    if (typeof node.id !== "string" || !node.id)
      fail("invalid_spec", `${path}.id is required`, `${path}.id`);
    if (seen.has(node.id))
      fail("duplicate_id", `${path}.id is duplicated`, `${path}.id`);
    seen.add(node.id);
    const allowed = new Set([
      "id",
      "type",
      ...Object.keys(d.properties ?? {}),
      ...Object.keys(d.bindings ?? {}),
      ...Object.keys(d.events ?? {}),
    ]);
    if (d.children === "ordered") allowed.add("children");
    for (const key of Object.keys(node))
      if (!allowed.has(key))
        fail(
          "unknown_property",
          `${path}.${key}: unknown property`,
          `${path}.${key}`,
        );
    for (const [k, s] of Object.entries(d.properties ?? {})) {
      if (own(node, k)) checkValue(node[k], s, `${path}.${k}`);
      else if (s.required)
        fail("missing_property", `${path}.${k} is required`, `${path}.${k}`);
    }
    for (const [k, b] of Object.entries(d.bindings ?? {}))
      if (own(node, k)) {
        validateBinding(
          node[k],
          b,
          context,
          `${path}.${k}`,
          b.valueProperty ? d.properties?.[b.valueProperty] : undefined,
          stagedDefaults,
        );
        if (own(node, b.valueProperty))
          fail(
            "binding_conflict",
            `${path} combines binding and literal value`,
            `${path}.${k}`,
          );
      }
    for (const k of Object.keys(d.events ?? {}))
      if (own(node, k)) action(node[k], d.events[k], context, `${path}.${k}`);
    if (d.children === "ordered") {
      if (!Array.isArray(node.children))
        fail(
          "invalid_spec",
          `${path}.children must be an array`,
          `${path}.children`,
        );
      node.children.forEach((child, index) =>
        visit(child, `${path}.children[${index}]`),
      );
    }
  };
  visit(spec.root, "spec.root");
}

export class SatsukiCompiler {
  constructor(o = {}) {
    this.maxRepeat = o.maxRepeat ?? 12;
    this.defaultColumns = o.defaultColumns;
    this.recipes = o.recipes ?? null;
    this.format = o.format ?? null;
  }
  parseIR(x) {
    return parse(x);
  }
  compileTransaction(input, context = {}) {
    context = {
      ...context,
      recipes: context.recipes ?? this.recipes,
      format: context.format ?? this.format,
    };
    if (capsOf(context) && typeof input === "string") {
      if (new TextEncoder().encode(input).byteLength > limitsOf(context, this.maxRepeat).maxResponseBytes)
        fail("resource_limit", "Response byte limit exceeded", "response");
      if (input.trim().startsWith("```"))
        fail("invalid_json", "Strict IR cannot use markdown fences");
      rejectDuplicateKeys(input);
    }
    const ir = parse(input);
    if (!ir || typeof ir !== "object" || Array.isArray(ir))
      throw new TypeError("Plan IR must be a non-null object");
    if (context.format === "legacy") {
      const recipes = recipesOf(context, this);
      if (!recipes) fail("missing_recipes", "Legacy format requires recipes", "recipes");
      if (!ir.items && Array.isArray(ir.children)) ir.items = ir.children;
      delete ir.children;
      const legacyItemFields = recipes.layouts?.[ir.layout ?? recipes.defaultLayout]?.legacyItemFields ?? [];
      if (!ir.items && legacyItemFields.length && legacyItemFields.every((field) => own(ir, field)))
        ir.items = legacyItemFields.map((field) => ir[field]);
      for (const field of legacyItemFields) delete ir[field];
      for (const actionItem of ir.actions ?? []) {
        const aliases =
          recipes.legacyAdapter?.editAliases?.[actionItem.action] ?? {};
        for (const [from, rule] of Object.entries(aliases))
          if (own(actionItem, from)) {
            if (!own(actionItem, rule.field))
              actionItem[rule.field] =
                rule.wrap === "array" ? [actionItem[from]] : actionItem[from];
            delete actionItem[from];
          }
        for (const key of ["target", "parent"])
          if (typeof actionItem[key] === "string")
            actionItem[key] = { id: actionItem[key] };
      }
    }
    if (capsOf(context)) {
      const checked = validateCapabilitySnapshot(capsOf(context));
      if (!checked.valid)
        fail("invalid_capabilities", checked.errors.join("; "), "capabilities");
      const allowed =
        ir.op === "create"
          ? new Set(["op", "layout", "title", "columns", "ratio", "items"])
          : new Set(["op", "actions"]);
      for (const key of Object.keys(ir))
        if (!allowed.has(key))
          fail("unknown_property", `${key}: unknown plan property`, key);
    }
    const lim = limitsOf(context, this.maxRepeat),
      current = context.currentSpec ? clone(context.currentSpec) : null,
      existing = new Set(
        current ? walk(current.root).map((e) => e.node.id) : [],
      ),
      ids = new IdAllocator(existing),
      pendingIds = new Set(),
      reserve = (node, allowExisting = false) => {
        if (!node || typeof node !== "object") return;
        if (node.id) {
          if (
            pendingIds.has(node.id) ||
            (!allowExisting && existing.has(node.id))
          )
            fail("duplicate_id", `Duplicate id "${node.id}"`);
          if (!existing.has(node.id)) {
            pendingIds.add(node.id);
            ids.record(node.id);
          }
        }
        for (const child of node.items ?? node.children ?? []) reserve(child);
      };
    if (ir.op === "create")
      for (const node of ir.items ?? ir.children ?? []) reserve(node);
    else
      for (const actionItem of ir.actions ?? []) {
        if (actionItem.item)
          reserve(actionItem.item, actionItem.action === "replace");
        for (const node of actionItem.items ?? []) reserve(node);
      }
    const defaults = {},
      lower = lowerer(
        context,
        ids,
        localAllocator(context),
        defaults,
        this,
        pendingIds,
      );
    if (ir.op === "create") {
      if (!Array.isArray(ir.items))
        fail("invalid_ir", "items must be an array", "items");
      const layout = ir.layout ?? context.recipes.defaultLayout;
      const layoutRecipe = context.recipes?.layouts?.[layout];
      if (!layoutRecipe)
        fail("unsupported_layout", `Unsupported layout "${layout}"`, "layout");
      if (
        layoutRecipe.arity &&
        (!Array.isArray(ir.ratio) ||
          ir.ratio.length !== layoutRecipe.arity ||
          ir.ratio.some(
            (x) => typeof x !== "number" || !Number.isFinite(x) || x <= 0,
          ) ||
          ir.items.length !== layoutRecipe.arity)
      )
        fail(
          "invalid_ir",
          `${layout} requires ${layoutRecipe.arity} items and ${layoutRecipe.arity} positive finite ratios`,
          "ratio",
        );
      const root = {
        type: layoutRecipe.rootType,
        items: ir.items,
        ...(clone(layoutRecipe.output ?? {})),
      };
      const titleChild = resolveLayoutTitleChild(context.recipes.version, layoutRecipe);
      if (own(ir, "title")) {
        if (typeof ir.title !== "string")
          fail("invalid_property", "title must be a string", "title");
        if (!titleChild)
          fail("unsupported_title", `Layout "${layout}" does not support title`, "title");
        root.items = [{ type: titleChild.type, [titleChild.property]: ir.title }, ...root.items];
      }
      if (layoutRecipe.columnsProperty)
        root[layoutRecipe.columnsProperty] =
          ir.columns ?? layoutRecipe.defaultColumns ?? this.defaultColumns;
      const roots = lower(root, "root");
      if (roots.length !== 1) fail("invalid_ir", "Root must expand once");
      if (layoutRecipe.ratioProperty)
        roots[0].children.forEach((child, index) => {
          child[layoutRecipe.ratioProperty] = ir.ratio[index];
        });
      const spec = { version: "1", root: roots[0] };
      enforce(spec, lim);
      validateFinal(spec, context, defaults);
      return {
        spec,
        operations: [],
        localDefaults: clone(defaults),
        localRemovals: [],
      };
    }
    if (ir.op !== "edit") fail("invalid_ir", "op must be create or edit", "op");
    if (!current) fail("missing_current_spec", "Edit requires currentSpec");
    if (!Array.isArray(ir.actions) || !ir.actions.length)
      fail("invalid_ir", "actions must be non-empty", "actions");
    if (ir.actions.length > lim.maxOperations)
      fail("resource_limit", "Too many actions", "actions");
    const before = localRefs(current),
      spec = clone(current),
      ops = [];
    let topology = createTopologyReplay(indexSceneTopology(spec));
    let rootReplaced = false;
    for (const [i, a] of ir.actions.entries()) {
      const p = `actions[${i}]`;
      const operationStart = ops.length;
      if (
        capsOf(context) &&
        context.format !== "legacy" &&
        (typeof a.target === "string" || typeof a.parent === "string")
      )
        fail(
          "invalid_selector",
          `${p} selectors must be typed objects in canonical IR`,
          p,
        );
      if (capsOf(context)) {
        const allowed =
          {
            set: ["action", "target", "props"],
            unset: ["action", "target", "properties"],
            remove: ["action", "target"],
            add: ["action", "parent", "items", "beforeId", "afterId"],
            move: ["action", "target", "parent", "beforeId", "afterId"],
            replace: ["action", "target", "item"],
          }[a.action] ?? [];
        for (const key of Object.keys(a))
          if (!allowed.includes(key))
            fail(
              "unknown_property",
              `${p}.${key}: unknown property`,
              `${p}.${key}`,
            );
      }
      if (a.action === "set") {
        if (!a.props || Array.isArray(a.props) || !Object.keys(a.props).length)
          fail("invalid_ir", `${p}.props must be non-empty`, `${p}.props`);
        for (const k of Object.keys(a.props))
          if (
            ["id", "type", "children", "items"].includes(k) ||
            forbidden.has(k)
          )
            fail(
              "forbidden_property",
              `${p}.props.${k} is forbidden`,
              `${p}.props.${k}`,
            );
        for (const { node } of resolveSelector(a.target, spec, `${p}.target`)) {
          requireEditable(node, context, p);
          validateSet(node, a.props, context, `${p}.props`, defaults);
          Object.assign(node, clone(a.props));
          ops.push({ op: "set", id: node.id, props: clone(a.props) });
        }
      } else if (a.action === "unset") {
        if (!a.target || Object.keys(a.target).length !== 1 || typeof a.target.id !== "string")
          fail("invalid_selector", `${p}.target must be an exact id selector`, `${p}.target`);
        const hits = resolveSelector(a.target, spec, `${p}.target`);
        if (hits.length !== 1) fail("ambiguous_target", "Unset must resolve once", `${p}.target`);
        const node = hits[0].node;
        requireEditable(node, context, p);
        validateUnset(node, a.properties, context, `${p}.properties`);
        for (const key of a.properties) delete node[key];
        ops.push({ op: "unset", id: node.id, properties: a.properties.slice() });
      } else if (a.action === "remove") {
        const hits = resolveSelector(a.target, spec, `${p}.target`),
          selected = new Set(hits.map((x) => x.node));
        for (const e of hits) {
          requireEditableSubtree(e.node, context, p);
          if (!e.parent) fail("root_removal", "Root cannot be removed", p);
          if (
            walk(e.node)
              .slice(1)
              .some((x) => selected.has(x.node))
          )
            fail("overlapping_selection", "Selection overlaps", p);
        }
        for (const e of hits) {
          e.parent.children.splice(e.parent.children.indexOf(e.node), 1);
          ops.push({ op: "remove", id: e.node.id });
        }
      } else if (a.action === "add") {
        const [pe, ...more] = resolveSelector(
          a.parent ?? a.to ?? { id: spec.root.id },
          spec,
          `${p}.parent`,
        );
        if (more.length) fail("ambiguous_target", "Parent must resolve once");
        requireEditable(pe.node, context, p);
        if (!Array.isArray(pe.node.children))
          fail("invalid_parent", "Parent is not ordered");
        const inputs = a.items ?? (a.item ? [a.item] : null);
        if (!inputs?.length) fail("invalid_ir", `${p}.items must be non-empty`);
        if (a.beforeId && a.afterId)
          fail("invalid_anchor", "Only one anchor is allowed");
        let at = pe.node.children.length,
          anchor = a.beforeId ?? a.afterId;
        if (anchor) {
          const x = pe.node.children.findIndex((n) => n.id === anchor);
          if (x < 0) fail("invalid_anchor", "Anchor is not an immediate child");
          at = x + (a.afterId ? 1 : 0);
        }
        const nodes = inputs.flatMap((x, j) => lower(x, `${p}.items[${j}]`));
        pe.node.children.splice(at, 0, ...nodes);
        let after = a.afterId;
        for (const n of nodes) {
          const op = { op: "insert", parentId: pe.node.id, node: clone(n) };
          if (a.beforeId) op.beforeId = a.beforeId;
          if (after) {
            op.afterId = after;
            after = n.id;
          }
          ops.push(op);
        }
      } else if (a.action === "move") {
        if (!a.target || Object.keys(a.target).length !== 1 || typeof a.target.id !== "string")
          fail("invalid_selector", `${p}.target must be an exact id selector`, `${p}.target`);
        if (!a.parent || Object.keys(a.parent).length !== 1 || typeof a.parent.id !== "string")
          fail("invalid_selector", `${p}.parent must be an exact id selector`, `${p}.parent`);
        if (a.beforeId !== undefined && a.afterId !== undefined)
          fail("invalid_anchor", "Only one anchor is allowed", p);
        const [entry] = resolveSelector(a.target, spec, `${p}.target`);
        const [destination] = resolveSelector(a.parent, spec, `${p}.parent`);
        if (!entry.parent) fail("root_operation", "Root cannot be moved", p);
        requireEditableSubtree(entry.node, context, p);
        requireEditable(destination.node, context, p);
        if (!Array.isArray(destination.node.children))
          fail("invalid_parent", "Parent is not ordered", `${p}.parent`);
        const candidate = createTopologyReplay(topology.snapshot());
        try {
          candidate.apply({ op: "move", id: entry.node.id, parentId: destination.node.id,
            ...(a.beforeId !== undefined ? { beforeId: a.beforeId } : {}),
            ...(a.afterId !== undefined ? { afterId: a.afterId } : {}) });
        } catch (error) {
          fail(error.code ?? "invalid_ir", error.message, p);
        }
        entry.parent.children.splice(entry.parent.children.indexOf(entry.node), 1);
        let at = destination.node.children.length;
        const anchor = a.beforeId ?? a.afterId;
        if (anchor !== undefined) {
          const anchorIndex = destination.node.children.findIndex((node) => node.id === anchor);
          if (anchorIndex < 0) fail("invalid_anchor", "Anchor is not an immediate child", p);
          at = anchorIndex + (a.afterId !== undefined ? 1 : 0);
        }
        destination.node.children.splice(at, 0, entry.node);
        ops.push({ op: "move", id: entry.node.id, parentId: destination.node.id,
          ...(a.beforeId !== undefined ? { beforeId: a.beforeId } : {}),
          ...(a.afterId !== undefined ? { afterId: a.afterId } : {}) });
      } else if (a.action === "replace") {
        const hits = resolveSelector(a.target, spec, `${p}.target`);
        if (hits.length !== 1)
          fail("ambiguous_target", "Replace must resolve once");
        const e = hits[0],
          item = clone(a.item);
        requireEditableSubtree(e.node, context, p);
        if (item?.id === e.node.id) delete item.id;
        const nodes = lower(item, `${p}.item`);
        if (nodes.length !== 1)
          fail("invalid_replace", "Replacement must expand once");
        const n = nodes[0];
        if (n.type === e.node.type) {
          if (a.item.id && a.item.id !== e.node.id)
            fail("duplicate_id", "Same type replacement cannot change id");
          n.id = e.node.id;
          if (!own(a.item, "bind") && e.node.bind) {
            if (n.bind && n.bind !== e.node.bind) delete defaults[n.bind];
            n.bind = e.node.bind;
          }
        }
        if (!e.parent) {
          spec.root = n;
          rootReplaced = true;
          topology = createTopologyReplay(indexSceneTopology(spec));
        }
        else {
          const at = e.parent.children.indexOf(e.node),
            next = e.parent.children[at + 1];
          e.parent.children.splice(at, 1, n);
          ops.push({ op: "remove", id: e.node.id });
          const insert = {
            op: "insert",
            parentId: e.parent.id,
            node: clone(n),
          };
          if (next) insert.beforeId = next.id;
          ops.push(insert);
        }
      } else fail("invalid_ir", `${p}.action is unsupported`, `${p}.action`);
      if (!rootReplaced || operationStart < ops.length) {
        for (const operation of ops.slice(operationStart)) {
          if (operation.op === "insert") topology.apply({
            op: "insert",
            parentId: operation.parentId,
            nodes: indexSceneTopology({ version: "1", root: operation.node }),
            ...(operation.beforeId !== undefined ? { beforeId: operation.beforeId } : {}),
            ...(operation.afterId !== undefined ? { afterId: operation.afterId } : {}),
          });
          else topology.apply({
            op: operation.op === "unset" ? "set" : operation.op,
            id: operation.id,
            ...(operation.parentId !== undefined ? { parentId: operation.parentId } : {}),
            ...(operation.beforeId !== undefined ? { beforeId: operation.beforeId } : {}),
            ...(operation.afterId !== undefined ? { afterId: operation.afterId } : {}),
          });
        }
      }
      if (ops.length > lim.maxOperations)
        fail("resource_limit", "Expanded operations exceed maximum", "actions");
      enforce(spec, lim);
    }
    validateFinal(spec, context, defaults);
    const after = localRefs(spec);
    return {
      spec,
      operations: ops,
      execution: rootReplaced
        ? { kind: "replace-root", spec: clone(spec) }
        : { kind: "operations", operations: clone(ops) },
      localDefaults: clone(defaults),
      localRemovals: [...before].filter((x) => !after.has(x)),
    };
  }
  compile(input, c = {}) {
    const ir = parse(input),
      tx = this.compileTransaction(ir, c);
    if (ir.op === "edit" && tx.execution?.kind !== "operations")
      fail(
        "unrepresentable_legacy_edit",
        "satsuki-edit/1 cannot represent root replacement; execute the transaction",
      );
    return ir.op === "edit"
      ? { version: "satsuki-edit/1", ops: tx.operations }
      : tx.spec;
  }
  compileEdit(input, c = {}) {
    const ir = parse(input);
    if (ir.op !== "edit") fail("invalid_ir", "compileEdit requires edit IR");
    const tx = this.compileTransaction(ir, c);
    if (tx.execution?.kind !== "operations")
      fail(
        "unrepresentable_legacy_edit",
        "satsuki-edit/1 cannot represent root replacement; execute the transaction",
      );
    return { version: "satsuki-edit/1", ops: tx.operations };
  }
}
export function resolveTargetId(target, spec) {
  return resolveSelector(
    typeof target === "string" ? { id: target } : target,
    spec,
  )[0].node.id;
}
