export { createCheckpointPromptRegistry } from './checkpoint-prompt-registry.js';
export function createInferenceClient(options?: {}): {
    load: (modelKey?: string) => Promise<{
        model: any;
        loadMs: any;
    }>;
    generate: (messages: any[], { maxNewTokens, uiConstraints, outputProtocol }?: {
        maxNewTokens?: number;
        uiConstraints?: any;
        outputProtocol?: string;
    }) => Promise<{
        text: any;
        metrics: any;
    }>;
    cancel: () => void;
    dispose: () => Promise<void>;
    interruptGeneration: () => boolean;
};
/**
 * Creates a generative AI adapter that converts natural language intent into valid Satsuki UI specs.
 */
export function createSatsukiAiAdapter({ inference, model, modelRegistry, defaultModelKey, promptStrategy, requestPolicy, checkpointProfiles, onProgress, onToken, }?: {
    promptStrategy?: string;
    inference?: {
        generate: (messages: any[], options?: any) => Promise<{ text: any; metrics?: any }>;
        load?: (modelKey?: string) => Promise<any>;
        interruptGeneration?: () => boolean;
        cancel?: () => void;
        dispose?: () => Promise<void>;
        getLoadedIdentity?: () => any;
        getLoadedProtocol?: () => any;
    };
    model?: string;
    modelRegistry?: unknown;
    defaultModelKey?: string;
    requestPolicy?: import('./generation.js').RequestPolicy;
    checkpointProfiles?: import('./checkpoint-prompt-registry.js').CheckpointPromptRegistry;
    onProgress?: (...args: any[]) => void;
    onToken?: (...args: any[]) => void;
}): {
    readonly client: any;
    load: (modelKey?: any) => Promise<any>;
    generate: (request: any, { ui, data, state, actions, actionDescriptors, maxNewTokens, update, maxRetries, strategy, responseFormat, promptKit, diagnostics, }?: {
        ui?: any;
        data?: {};
        state?: {};
        actions?: import('../library/capabilities.js').ActionMap;
        actionDescriptors?: Readonly<Record<string, import('@satsuki/ir/contracts/events.js').EventDescriptor>>;
        maxNewTokens?: number;
        update?: boolean;
        maxRetries?: number;
        strategy?: string;
        responseFormat?: 'satsuki-model/0' | 'satsuki-response/1' | 'satsuki-ir/1' | 'satsuki-edit/1' | 'satsuki-ast/1';
        promptKit?: unknown;
        diagnostics?: 'redacted' | 'local-full';
    }) => Promise<any>;
    update(request: any, options?: {}): Promise<any>;
    cancel(): void;
    dispose(): Promise<void>;
    isReady(): boolean;
    getLoadedKey(): any;
};
import { createModelResolver } from '@satsuki/inference/inference/model-request.js';
import { buildMessages } from '../library/prompt.js';
import { parseModelOutput } from '../library/prompt.js';
import { generateValidated } from './generation.js';
import { parseResponseEnvelope } from '@satsuki/ir/contracts/response.js';
import { validateResponseEnvelope } from '@satsuki/ir/contracts/response.js';
import { ResponseProtocolError } from '@satsuki/ir/contracts/response.js';
export { createModelResolver, buildMessages, parseModelOutput, generateValidated, parseResponseEnvelope, validateResponseEnvelope, ResponseProtocolError };
