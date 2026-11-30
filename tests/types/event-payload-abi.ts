import type {
  ActionCallback,
  EventDescriptor,
  SatsukiEventPayload,
  TrustedActionContext,
} from 'satsuki-ui';
import type { RendererAdapterContext } from '@satsuki/renderer';

type State = { count: number };
type Data = { label: string };

const callback: ActionCallback<number, State, Data> = (payload, context) => {
  const version: 'satsuki-event/1' = payload.version;
  const value: number = payload.value;
  context.state.count += value;
  const label: string = context.data.label;
  // @ts-expect-error event payloads are readonly
  payload.value = 2;
  return { version, label };
};

const descriptor: EventDescriptor = {
  event: 'activate',
  payloadType: { type: 'object', properties: {}, additionalProperties: false },
};

declare const context: TrustedActionContext<State, Data>;
declare const adapterContext: RendererAdapterContext<State, Data>;
adapterContext.dispatchAction({ id: 'button', type: 'button' }, 'action', { event: 'activate', value: 1 });
// @ts-expect-error emitted values must be serializable ABI primitives
adapterContext.dispatchAction({ id: 'button', type: 'button' }, 'action', { event: 'activate', value: { unsafe: true } });

const payload: SatsukiEventPayload<boolean> = {
  version: 'satsuki-event/1', event: 'activate', source: { id: 'toggle', type: 'toggle' }, value: true,
};

void callback;
void descriptor;
void context;
void payload;
