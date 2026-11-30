/** Host-owned integrations for the existing compact-json-v1 checkpoint contract.
 * No registration means no checkpoint override; callers retain their generic path.
 * Builders and validators are trusted host code, never model-supplied callbacks.
 */
export function createCheckpointPromptRegistry(): Readonly<{
    register({ profile, buildMessages, validateCapabilities }?: {}): any;
    resolve(profile: any): Readonly<{
        profile: any;
        buildMessages(context: any, { capabilities, uiConstraints }?: {}): Promise<any>;
    }>;
}>;
