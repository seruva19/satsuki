export function validateCreateRecipeRegistry(registry: any): {
    valid: boolean;
    errors: any[];
};
export function validateCreateRecipeCall(call: any, registry: any): {
    valid: boolean;
    errors: any[];
};
export const CREATE_RECIPE_CALL_VERSION: "satsuki-create-recipe/1";
export const CREATE_RECIPE_REGISTRY_VERSION: "satsuki-create-recipes/1";
