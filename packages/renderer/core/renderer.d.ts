export type SatsukiEventValue = string | number | boolean | null;

export interface RendererNodeRef { id: string; type: string; [key: string]: unknown; }

export interface RendererAdapterContext<State extends Record<string, unknown> = Record<string, unknown>, Data = unknown> {
  data: Data;
  state: State;
  actions: Record<string, (...args: any[]) => unknown>;
  actionDescriptors: Record<string, unknown>;
  catalog: unknown;
  document: Document;
  dispatchAction(node: RendererNodeRef, eventProperty: string, detail: { event: string; value?: SatsukiEventValue; legacy?: Record<string, unknown> }): unknown;
  notifyKey(key: string, value: unknown): void;
  subscribeKey(key: string, callback: (value: unknown, key: string) => void): () => void;
  onCleanup(callback: () => void): () => void;
  listen(target: EventTarget, type: string, callback: EventListenerOrEventListenerObject, options?: AddEventListenerOptions | boolean): () => void;
  disposeOwnedChildren(): void;
}

export interface ComponentAdapter<Node extends RendererNodeRef = RendererNodeRef> {
  isContainer?: boolean;
  mount(node: Node, context: RendererAdapterContext, visitChild: (child: RendererNodeRef, context?: RendererAdapterContext) => Element): Element;
  update?(element: Element, node: Node, context: RendererAdapterContext, visitChild: (child: RendererNodeRef, context?: RendererAdapterContext) => Element): void;
  unmount?(element: Element): void;
  getChildrenContainer?(element: Element): Element;
}

export interface RendererOptions<State extends Record<string, unknown> = Record<string, unknown>, Data = unknown> {
  catalog: unknown;
  data?: Data;
  state?: State;
  actions?: Record<string, (...args: any[]) => unknown>;
  actionDescriptors?: Record<string, unknown>;
  resourcePolicy?: { baseUrl?: string; allowedOrigins?: string[]; allowHttp?: boolean };
  onStateChange?: (key: string, value: unknown, state: State) => void;
}

export interface Renderer<State extends Record<string, unknown> = Record<string, unknown>> {
  render(spec: unknown): Element;
  update(spec: unknown): Element;
  updateTransaction(spec: unknown, options?: { localDefaults?: Record<string, unknown>; localRemovals?: string[] }): { element: Element; stateChanged: boolean };
  getState(): State;
  setState(patch: Partial<State>): void;
  setState(key: string, value: unknown): void;
  deleteState(path: string): boolean;
  notifyState(key: string, value: unknown): void;
  readonly catalog: unknown;
  destroy(): void;
}

export function createRenderer<State extends Record<string, unknown> = Record<string, unknown>, Data = unknown>(target: Element, options: RendererOptions<State, Data>): Renderer<State>;
