import { assertCheckpointProfileMatch, validateCheckpointProfile, validateCheckpointRouteRequest } from '@satsuki/ir/contracts/checkpoint-profile.js';

async function systemDigest(text) {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
}

/** Host-owned integrations for the existing compact-json-v1 checkpoint contract.
 * No registration means no checkpoint override; callers retain their generic path.
 * Builders and validators are trusted host code, never model-supplied callbacks.
 */
export function createCheckpointPromptRegistry() {
  const entries = new Map();
  return Object.freeze({
    register({ profile, buildMessages, validateCapabilities } = {}) {
      const checked = validateCheckpointProfile(profile);
      if (entries.has(checked.id)) throw new Error(`Duplicate checkpoint profile: ${checked.id}`);
      if (typeof buildMessages !== 'function') throw new TypeError('buildMessages must be a function');
      if (validateCapabilities !== undefined && typeof validateCapabilities !== 'function') throw new TypeError('validateCapabilities must be a function');
      entries.set(checked.id, { profile: checked, buildMessages, validateCapabilities });
      return checked;
    },
    resolve(profile) {
      if (profile == null) return null;
      const checked = validateCheckpointProfile(profile);
      const entry = entries.get(checked.id);
      if (!entry) throw new Error(`Unknown checkpoint profile: ${checked.id}`);
      assertCheckpointProfileMatch(entry.profile, checked);
      return Object.freeze({
        profile: entry.profile,
        async buildMessages(context, { capabilities, uiConstraints } = {}) {
          if (entry.validateCapabilities) {
            const result = await entry.validateCapabilities(structuredClone(capabilities), entry.profile);
            if (result?.compatible !== true) throw new Error('Checkpoint capability validation failed');
          }
          if (typeof context?.request !== 'string' || !context.request.trim()) throw new TypeError('request must be non-empty text');
          const route = context.currentSpec == null ? 'create' : 'edit';
          const expected = { request: context.request.trim(), data: context.data ?? {}, actions: context.actions ?? [], state: context.state ?? {} };
          if (route === 'edit') expected.currentSpec = context.currentSpec;
          const expectedText = JSON.stringify(expected);
          // Isolate caller context from mutation by an integration callback.
          const messages = structuredClone(await entry.buildMessages(structuredClone(context)));
          validateCheckpointRouteRequest(entry.profile, route, messages, uiConstraints);
          if (messages[1].content !== expectedText) throw new Error('Checkpoint builder changed request context');
          if (await systemDigest(messages[0].content) !== entry.profile.prompt.routes[route].systemSha256) throw new Error('Checkpoint builder system prompt hash mismatch');
          return Object.freeze(messages.map(message => Object.freeze({ role: message.role, content: message.content })));
        },
      });
    },
  });
}
