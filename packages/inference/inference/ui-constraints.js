import { assertJsonData, validateCapabilitySnapshot } from '@satsuki/ir/contracts/capabilities.js';
import { validatePlanRecipes } from '@satsuki/ir/contracts/recipes.js';

const MODEL_IR_FORMAT = 'satsuki-model/0';
const FORMATS = new Set(['satsuki-response/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-ast/1', MODEL_IR_FORMAT]);

function collectSceneIndex(spec) {
  const index = [];
  const visit = (node, parentId = null) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (typeof node.id !== 'string' || !node.id || typeof node.type !== 'string') return;
    const childIds = Array.isArray(node.children)
      ? node.children.map((child) => child?.id).filter((id) => typeof id === 'string') : [];
    index.push({ id: node.id, type: node.type, parentId, childIds,
      propertyKeys: Object.keys(node).filter((key) => !['id', 'type', 'children'].includes(key)),
      ...(typeof node.label === 'string' ? { label: node.label } : {}),
      ...(typeof node.text === 'string' ? { text: node.text } : {}) });
    if (Array.isArray(node.children)) node.children.forEach((child) => visit(child, node.id));
  };
  visit(spec?.root);
  return index;
}

/** Create the plain-JSON contract sent to the inference worker. */
export function buildUIConstraints({ capabilities, format, currentSpec = null, recipes = null, legacy = false } = {}) {
  const checked = validateCapabilitySnapshot(capabilities);
  if (!checked.valid) {
    throw new TypeError(`Valid capabilities are required for constrained inference: ${checked.errors.join('; ')}`);
  }

  const selectedFormat = format ?? (currentSpec ? 'satsuki-response/1' : capabilities.formats[0]);
  if (!FORMATS.has(selectedFormat)
      || (![MODEL_IR_FORMAT, 'satsuki-response/1'].includes(selectedFormat) && !capabilities.formats.includes(selectedFormat))) {
    throw new TypeError(`Unsupported inference format: ${selectedFormat}`);
  }
  let planProfile = null;
  if (selectedFormat === 'satsuki-ir/1' || selectedFormat === 'satsuki-response/1' || selectedFormat === MODEL_IR_FORMAT) {
    if (!recipes) throw new TypeError(`Plan recipes are required for ${selectedFormat} decoding`);
    const recipeValidation = validatePlanRecipes(recipes, capabilities);
    if (!recipeValidation.valid) throw new TypeError(`Invalid plan recipes: ${recipeValidation.errors.join('; ')}`);
    planProfile = {
      version: 'satsuki-plan-decoding/1',
      compatibility: selectedFormat === MODEL_IR_FORMAT ? 'canonical' : (legacy ? 'legacy' : 'canonical'),
      recipes: structuredClone(recipes),
    };
  }

  const sceneIndex = currentSpec ? collectSceneIndex(currentSpec) : [];
  const constraints = {
    version: 'satsuki-decoding-constraints/1',
    format: selectedFormat,
    capabilities: structuredClone(capabilities),
    isEdit: Boolean(currentSpec),
    sceneIds: sceneIndex.map(({ id }) => id),
    sceneIndex,
    planProfile,
  };
  assertJsonData(constraints);
  return constraints;
}
