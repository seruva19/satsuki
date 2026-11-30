/** Source-neutral Plan IR shape checks. Component vocabulary is supplied. */
export function normalizeIRType(type, recipes) {
  if (typeof type !== "string") return type;
  const canonical = type.toLowerCase().trim();
  return recipes?.legacyAdapter?.typeAliases?.[canonical] ?? canonical;
}

function validateNode(node, path, errors, options) {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    errors.push(`${path} must be an object`);
    return;
  }
  const type = options.legacy
    ? normalizeIRType(node.type, options.recipes)
    : node.type;
  if (typeof type !== "string") {
    errors.push(`${path}.type must be a string`);
    return;
  }
  const descriptor = options.capabilities?.types?.[type];
  const recipe = options.recipes?.types?.[type];
  if ((!options.legacy && (!descriptor || descriptor.generation === false)) ||
      (options.legacy && !recipe)) {
    errors.push(`${path}.type is unsupported: ${JSON.stringify(type)}`);
    return;
  }
  const repeat = node.repeat ?? (options.legacy ? node.count : undefined);
  const limit = options.capabilities?.limits?.maxRepeat ?? 12;
  if (repeat !== undefined) {
    if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > limit)
      errors.push(`${path}.repeat must be an integer between 1 and ${limit}`);
    if ((descriptor && !descriptor.repeat) || (recipe && !recipe.repeat))
      errors.push(`${path}.repeat is unsupported for ${type}`);
  }
  const children = node.items ?? (options.legacy ? node.children : undefined);
  if (children !== undefined) {
    const ordered = descriptor?.children === "ordered" || recipe?.children === "ordered";
    if (!ordered || !Array.isArray(children))
      errors.push(`${path}.items is not valid for ${type}`);
    else children.forEach((child, index) =>
      validateNode(child, `${path}.items[${index}]`, errors, options));
  }
}

export function validateIR(ir, options = {}) {
  const errors = [];
  if (!ir || typeof ir !== "object" || Array.isArray(ir))
    return { valid: false, errors: ["Plan IR must be a non-null object"] };
  const legacy = options.format === "legacy";
  if (legacy && !options.recipes)
    return { valid: false, errors: ["Legacy format requires recipes"] };
  if (!legacy && !options.capabilities)
    return { valid: false, errors: ["Canonical format requires capabilities"] };
  const resolved = { ...options, legacy };
  if (ir.op === "create") {
    const layout = ir.layout ?? options.recipes?.defaultLayout;
    if (legacy && !options.recipes.layouts?.[layout])
      errors.push(`Unsupported layout: ${JSON.stringify(layout)}`);
    const items = ir.items ?? (legacy ? ir.children : undefined);
    if (!Array.isArray(items)) errors.push("items must be an array");
    else items.forEach((node, index) =>
      validateNode(node, `items[${index}]`, errors, resolved));
  } else if (ir.op === "edit") {
    if (!Array.isArray(ir.actions) || !ir.actions.length)
      errors.push("actions must be a non-empty array");
    else for (const [index, action] of ir.actions.entries()) {
      if (!action || typeof action !== "object" || Array.isArray(action)) {
        errors.push(`actions[${index}] must be an object`);
        continue;
      }
      if (!["set", "unset", "add", "remove", "move", "replace"].includes(action.action))
        errors.push(`actions[${index}].action is unsupported`);
      const items = action.items ?? (action.item ? [action.item] : []);
      items.forEach((node, itemIndex) =>
        validateNode(node, `actions[${index}].items[${itemIndex}]`, errors, resolved));
      if (["set", "unset", "remove", "move", "replace"].includes(action.action) && action.target === undefined)
        errors.push(`actions[${index}].target is required`);
      if (action.action === "move" && action.parent === undefined)
        errors.push(`actions[${index}].parent is required`);
    }
  } else errors.push('op must be "create" or "edit"');
  return { valid: errors.length === 0, errors };
}
