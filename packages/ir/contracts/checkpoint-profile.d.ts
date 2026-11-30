export function validateComponentAbi(value: any, path?: string): any;
export function validateCheckpointProfile(value: any, path?: string): any;
export function assertCheckpointProfileMatch(expected: any, actual: any, path?: string): any;
export function validateCheckpointRouteRequest(profile: any, route: any, messages: any, uiConstraints: any, path?: string): Readonly<{
    route: any;
    format: any;
    context: any;
}>;
export const CHECKPOINT_PROFILE_VERSION: "satsuki-checkpoint-profile/1";
export const COMPONENT_ABI_VERSION: "satsuki-component-abi/1";
