import type { ActionCallback, EventDescriptor, JsonPrimitive } from '@satsuki/ir/contracts/events.js';
import type { CapabilitySnapshot } from '@satsuki/ir/contracts/capabilities.js';

export type ActionMap<TState extends object = Record<string, unknown>, TData extends object = Record<string, unknown>> =
  Record<string, ActionCallback<JsonPrimitive, TState, TData> | ((legacyPayload: unknown) => unknown)>;

export interface CapabilitySnapshotOptions<TState extends object = Record<string, unknown>, TData extends object = Record<string, unknown>> {
  catalog: { snapshot(options?: unknown): CapabilitySnapshot };
  data?: TData;
  state?: TState;
  actions?: ActionMap<TState, TData>;
  actionDescriptors?: Readonly<Record<string, EventDescriptor>>;
  formats?: string[];
}

export function buildCapabilitySnapshot<TState extends object = Record<string, unknown>, TData extends object = Record<string, unknown>>(
  options: CapabilitySnapshotOptions<TState, TData>,
): Readonly<CapabilitySnapshot>;
