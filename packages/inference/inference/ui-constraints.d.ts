/** Create the plain-JSON contract sent to the inference worker. */
export function buildUIConstraints({ capabilities, format, currentSpec, recipes, legacy }?: {
    currentSpec?: any;
    recipes?: any;
    legacy?: boolean;
}): {
    version: string;
    format: any;
    capabilities: any;
    isEdit: boolean;
    sceneIds: any[];
    sceneIndex: any[];
    planProfile: {
        version: string;
        compatibility: string;
        recipes: any;
    };
};
