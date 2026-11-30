import { assertJsonData } from './capabilities.js';

export const CREATE_RECIPE_CALL_VERSION = 'satsuki-create-recipe/1';
export const CREATE_RECIPE_REGISTRY_VERSION = 'satsuki-create-recipes/1';

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validName = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const validRecipeName = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}(?:\/[1-9][0-9]*)?$/.test(value);

export function validateCreateRecipeRegistry(registry) {
  const errors = [];
  try { assertJsonData(registry, 'createRecipes'); } catch (error) { return { valid: false, errors: [error.message] }; }
  if (!plain(registry)) return { valid: false, errors: ['createRecipes: expected object'] };
  if (registry.version !== CREATE_RECIPE_REGISTRY_VERSION) errors.push('createRecipes.version: unsupported version');
  if (!plain(registry.recipes) || !Object.keys(registry.recipes).length) errors.push('createRecipes.recipes: nonempty object required');
  for (const [name, recipe] of Object.entries(registry.recipes ?? {})) {
    const at = `createRecipes.recipes.${name}`;
    if (!validRecipeName(name)) errors.push(`${at}: invalid recipe name`);
    if (!plain(recipe)) { errors.push(`${at}: expected object`); continue; }
    if (!plain(recipe.params)) errors.push(`${at}.params: expected object`);
    for (const [param, schema] of Object.entries(recipe.params ?? {})) {
      if (!validName(param)) errors.push(`${at}.params.${param}: invalid parameter name`);
      if (!plain(schema) || !['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(schema.type)) errors.push(`${at}.params.${param}: unsupported schema`);
    }
    const staticPlan = plain(recipe.plan) && recipe.plan.op === 'create' && Array.isArray(recipe.plan.items);
    const composition = plain(recipe.composition) && typeof recipe.composition.rootLayout === 'string'
      && typeof recipe.composition.pathParam === 'string' && typeof recipe.composition.bodyParam === 'string'
      && plain(recipe.composition.pathRules) && Array.isArray(recipe.composition.suffix);
    if (!staticPlan && !composition) errors.push(`${at}: static plan or composition required`);
  }
  return { valid: errors.length === 0, errors };
}

export function validateCreateRecipeCall(call, registry) {
  const errors = [];
  try { assertJsonData(call, 'recipeCall'); } catch (error) { return { valid: false, errors: [error.message] }; }
  const checked = validateCreateRecipeRegistry(registry);
  if (!checked.valid) return checked;
  if (!plain(call)) return { valid: false, errors: ['recipeCall: expected object'] };
  for (const key of Object.keys(call)) if (!['version', 'recipe', 'params'].includes(key)) errors.push(`recipeCall.${key}: unknown property`);
  if (call.version !== CREATE_RECIPE_CALL_VERSION) errors.push('recipeCall.version: unsupported version');
  const recipe = registry.recipes[call.recipe];
  if (!recipe) errors.push('recipeCall.recipe: unknown recipe');
  if (!plain(call.params)) errors.push('recipeCall.params: expected object');
  if (recipe && plain(call.params)) {
    for (const key of Object.keys(call.params)) if (!Object.hasOwn(recipe.params, key)) errors.push(`recipeCall.params.${key}: unknown parameter`);
    for (const [key, schema] of Object.entries(recipe.params)) {
      const value = call.params[key];
      if (value === undefined) { if (schema.required) errors.push(`recipeCall.params.${key}: required`); continue; }
      const matches = schema.type === 'integer' ? Number.isSafeInteger(value)
        : schema.type === 'array' ? Array.isArray(value)
          : schema.type === 'object' ? plain(value) : typeof value === schema.type;
      if (!matches) errors.push(`recipeCall.params.${key}: expected ${schema.type}`);
      if (typeof value === 'string' && (value.length === 0 || value.length > (schema.maxLength ?? 256))) errors.push(`recipeCall.params.${key}: invalid length`);
      if (schema.enum && !schema.enum.includes(value)) errors.push(`recipeCall.params.${key}: unsupported value`);
    }
  }
  return { valid: errors.length === 0, errors };
}
