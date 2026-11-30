import { canonicalJson, validatePropertyValue } from './capabilities.js';

export const SATSUKI_EVENT_VERSION = 'satsuki-event/1';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const SATSUKI_EVENT_PAYLOAD_SCHEMA = deepFreeze({
  type: 'object',
  required: false,
  properties: {
    version: { type: 'string', required: true, enum: [SATSUKI_EVENT_VERSION] },
    event: { type: 'string', required: true, enum: ['activate'] },
    source: {
      type: 'object',
      required: true,
      properties: {
        id: { type: 'string', required: true },
        type: { type: 'string', required: true },
      },
      additionalProperties: false,
    },
    value: { type: ['string', 'number', 'boolean', 'null'], required: true },
  },
  additionalProperties: false,
});

export const LEGACY_ACTION_DESCRIPTOR = deepFreeze({
  event: 'activate',
  payloadType: SATSUKI_EVENT_PAYLOAD_SCHEMA,
});

export function eventDescriptorsCompatible(componentEvent, actionDescriptor) {
  return Boolean(componentEvent && actionDescriptor
    && componentEvent.event === actionDescriptor.event
    && canonicalJson(componentEvent.payloadType) === canonicalJson(actionDescriptor.payloadType));
}

export function createEventPayload({ event, source, value }, payloadType = SATSUKI_EVENT_PAYLOAD_SCHEMA) {
  const payload = structuredClone({
    version: SATSUKI_EVENT_VERSION,
    event,
    source: { id: source?.id, type: source?.type },
    value,
  });
  const errors = validatePropertyValue(payload, payloadType, 'eventPayload');
  if (errors.length > 0) throw new TypeError(`Invalid Satsuki event payload: ${errors.join('; ')}`);
  return deepFreeze(payload);
}
