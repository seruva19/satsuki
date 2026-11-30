import { assertJsonData } from './capabilities.js';

const RECIPE_VERSIONS = new Set(['satsuki-plan-recipes/1', 'satsuki-plan-recipes/2']);

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function acceptsString(schema) {
  const types = Array.isArray(schema?.type) ? schema.type : [schema?.type];
  return types.includes('string');
}

export function resolveLayoutTitleChild(version, layout) {
  if (!plainObject(layout)) return null;
  if (version === 'satsuki-plan-recipes/2') return layout.titleChild ?? null;
  if (version === 'satsuki-plan-recipes/1' && typeof layout.titleType === 'string') {
    return { type: layout.titleType, property: layout.titleProperty ?? 'text' };
  }
  return null;
}

export function validatePlanRecipes(recipes, capabilities = null) {
  const errors = [];
  try { assertJsonData(recipes, 'recipes'); } catch (error) { return { valid: false, errors: [error.message] }; }
  if (!plainObject(recipes)) return { valid: false, errors: ['recipes: expected object'] };
  if (!RECIPE_VERSIONS.has(recipes.version)) errors.push('recipes.version: unsupported plan recipe version');
  if (typeof recipes.defaultLayout !== 'string' || !recipes.defaultLayout) errors.push('recipes.defaultLayout: nonempty string required');
  if (!plainObject(recipes.layouts)) errors.push('recipes.layouts: expected object');
  else {
    if (!Object.hasOwn(recipes.layouts, recipes.defaultLayout)) errors.push('recipes.defaultLayout: unknown layout');
    for (const [name, layout] of Object.entries(recipes.layouts)) {
      const path = `recipes.layouts.${name}`;
      if (!name || !plainObject(layout)) { errors.push(`${path}: expected named object`); continue; }
      if (typeof layout.rootType !== 'string' || !layout.rootType) errors.push(`${path}.rootType: nonempty string required`);
      const rootDescriptor = capabilities?.types?.[layout.rootType];
      if (capabilities && !rootDescriptor?.generation) errors.push(`${path}.rootType: unavailable generation type`);

      if (recipes.version === 'satsuki-plan-recipes/2'
          && (Object.hasOwn(layout, 'titleType') || Object.hasOwn(layout, 'titleProperty'))) {
        errors.push(`${path}: v2 title metadata must use titleChild`);
      }
      const titleChild = resolveLayoutTitleChild(recipes.version, layout);
      if (titleChild !== null) {
        if (!plainObject(titleChild)
            || Object.keys(titleChild).some((key) => !['type', 'property'].includes(key))
            || typeof titleChild.type !== 'string' || !titleChild.type
            || typeof titleChild.property !== 'string' || !titleChild.property) {
          errors.push(`${path}.titleChild: expected {type, property}`);
        } else if (capabilities) {
          const titleDescriptor = capabilities.types?.[titleChild.type];
          if (!titleDescriptor?.generation) errors.push(`${path}.titleChild.type: unavailable generation type`);
          else if (!acceptsString(titleDescriptor.properties?.[titleChild.property])) {
            errors.push(`${path}.titleChild.property: must name a declared string property`);
          }
        }
      }
      if (layout.columnsProperty !== undefined && (typeof layout.columnsProperty !== 'string' || !layout.columnsProperty)) {
        errors.push(`${path}.columnsProperty: nonempty string required`);
      } else if (capabilities && layout.columnsProperty && !rootDescriptor?.properties?.[layout.columnsProperty]) {
        errors.push(`${path}.columnsProperty: undeclared root property`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
