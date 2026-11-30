/**
 * Derive syntax vocabulary and field schemas from host-qualified recipes.
 * The static field prefix is protocol compatibility; new descriptor fields are
 * sorted so semantically identical capability objects produce identical syntax.
 * @param {{capabilities:any,recipes:any,qualification?:{types:string[],layouts:string[]}}} options
 */
export function deriveLineSyntax({ capabilities, recipes, qualification }: {
    capabilities: any;
    recipes: any;
    qualification?: {
        types: string[];
        layouts: string[];
    };
}): {
    types: {
        [k: string]: {
            astType: any;
            fields: string[];
            fieldMetadata: {
                [k: string]: any;
            };
            repeat: any;
            children: any;
        };
    };
    layouts: {
        [k: string]: any;
    };
    fieldOrder: string[];
};
export const LINE_PLAN_VERSION: "satsuki-compact-plan/1";
export const LINE_CREATE_SETTING_FIELDS: readonly string[];
export const LINE_FIELD_ORDER: readonly string[];
export const LINE_TEXT_FIELDS: readonly string[];
export const LINE_EDIT_ACTIONS: readonly string[];
export const LINE_EDIT_COMMANDS: readonly string[];
export const LINE_GRAMMAR_LIMITS: Readonly<{
    maxDepth: 4;
    maxItems: 32;
    maxRepeat: 12;
    maxText: 80;
    maxOptions: 32;
    maxActions: 8;
    maxExpandedOperations: 32;
    maxProperties: 8;
    maxValueDepth: 4;
    maxArrayItems: 32;
    maxObjectProperties: 8;
}>;
