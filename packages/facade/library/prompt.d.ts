export function buildMessages({ strategy, format, capabilities, recipes, examples, promptKit, ...context }?: {
    strategy?: string;
}): {
    role: string;
    content: any;
}[];
import { parseModelOutput } from '@satsuki/compiler/compiler/prompt.js';
import { buildMessages as buildCapabilityMessages } from '@satsuki/compiler/compiler/prompt.js';
export { parseModelOutput, buildCapabilityMessages };
