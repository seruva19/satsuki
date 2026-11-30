import { applyEditOperations as applyRawOperations } from '@satsuki/compiler/experimental/edit-operations.js';
import { defaultCatalog } from '@satsuki/components/ui/catalog.js';
export { parseEditOperations } from '@satsuki/compiler/experimental/edit-operations.js';
export function applyEditOperations(spec, operations, context = {}) {
  return applyRawOperations(spec, operations, { ...context, catalog: context.catalog ?? (context.capabilities ? undefined : defaultCatalog) });
}
