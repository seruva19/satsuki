export function parseCreateRecipeCall(text: any): {
    version: string;
    recipe: string;
    params: any;
};
export function serializeCreateRecipeCall(call: any): string;
export function parseS0CreateRecipeCall(text: any): {
    version: string;
    recipe: any;
    params: {
        focus: any;
        literal?: any;
        label?: any;
        path: any;
    };
};
export function serializeS0CreateRecipeCall(call: any): string;
export function expandCreateRecipeCall(input: any, registry: any): any;
