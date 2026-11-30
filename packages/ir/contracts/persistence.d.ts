export const SAVED_SCENE_VERSION: "satsuki-saved-scene/1";

export interface SavedSceneCatalogIdentity {
  readonly id: string;
  readonly revision: number;
}

export interface SavedSceneModelIdentity {
  readonly key: string;
  readonly revision: string;
  readonly manifestSha256: string;
}

export interface SavedSceneEnvelope<Spec = unknown, State = Record<string, unknown>> {
  readonly version: typeof SAVED_SCENE_VERSION;
  readonly catalog: SavedSceneCatalogIdentity;
  readonly model: SavedSceneModelIdentity | null;
  readonly scene: Readonly<{ spec: Spec; state: State }>;
}

export interface SavedSceneParseOptions {
  readonly catalog: SavedSceneCatalogIdentity;
  readonly model?: SavedSceneModelIdentity | null;
  readonly validationContext?: Readonly<Record<string, unknown>>;
  readonly maxBytes?: number;
  readonly maxItems?: number;
  readonly maxDepth?: number;
  readonly maxStringLength?: number;
}

export class SavedSceneError extends TypeError {
  constructor(code: string, message: string, path?: string);
  readonly code: string;
  readonly path: string;
}

export function parseSavedScene<Spec = unknown, State = Record<string, unknown>>(
  input: unknown,
  options: SavedSceneParseOptions,
): SavedSceneEnvelope<Spec, State>;

export function createSavedScene<Spec = unknown, State = Record<string, unknown>>(
  value: Readonly<{
    spec: Spec;
    state?: State;
    catalog: SavedSceneCatalogIdentity;
    model?: SavedSceneModelIdentity | null;
  }>,
  options?: Omit<SavedSceneParseOptions, 'catalog' | 'model'>,
): SavedSceneEnvelope<Spec, State>;
