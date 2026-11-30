export function buildMessages({ request, data, state, currentSpec, capabilities, format, recipes, examples, promptProfile, capabilityTypes }?: {}): {
    role: string;
    content: any;
}[];
export function parseModelOutput(output: any): any;
