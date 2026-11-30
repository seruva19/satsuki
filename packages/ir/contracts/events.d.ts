export type JsonPrimitive = string | number | boolean | null;

export interface EventSource { readonly id: string; readonly type: string; }

export interface SatsukiEventPayload<Value extends JsonPrimitive = JsonPrimitive> {
  readonly version: 'satsuki-event/1';
  readonly event: string;
  readonly source: EventSource;
  readonly value: Value;
}

export interface TrustedActionContext<State = Record<string, unknown>, Data = unknown> {
  readonly state: State;
  readonly data: Data;
}

export type ActionCallback<Value extends JsonPrimitive = JsonPrimitive, State = Record<string, unknown>, Data = unknown, Result = unknown> =
  (payload: SatsukiEventPayload<Value>, context: TrustedActionContext<State, Data>) => Result;

export interface EventDescriptor {
  readonly event: string;
  readonly payloadType: Readonly<Record<string, unknown>>;
}

export const SATSUKI_EVENT_VERSION: 'satsuki-event/1';
export const SATSUKI_EVENT_PAYLOAD_SCHEMA: Readonly<Record<string, unknown>>;
export const LEGACY_ACTION_DESCRIPTOR: Readonly<EventDescriptor>;
export function eventDescriptorsCompatible(componentEvent: EventDescriptor | null | undefined, actionDescriptor: EventDescriptor | null | undefined): boolean;
export function createEventPayload<Value extends JsonPrimitive>({ event, source, value }: { event: string; source: EventSource; value: Value }, payloadType?: unknown): Readonly<SatsukiEventPayload<Value>>;
