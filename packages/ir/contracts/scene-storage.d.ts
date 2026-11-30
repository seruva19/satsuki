import type {
  SavedSceneCatalogIdentity,
  SavedSceneEnvelope,
  SavedSceneModelIdentity,
  SavedSceneParseOptions,
} from './persistence.js';

export const SAVED_SCENE_RECORD_VERSION: "satsuki-scene-record/1";

export interface SavedSceneTransaction {
  read(): Promise<unknown | null>;
  stage(value: unknown): Promise<void>;
  swap(): Promise<void>;
  delete(): Promise<void>;
  quarantine(raw: unknown, metadata?: Readonly<{ reason?: string; timestamp?: string }>): Promise<void>;
}

export interface SavedSceneAdapter {
  transaction<Result>(
    key: string,
    mode: 'readonly' | 'readwrite',
    callback: (transaction: SavedSceneTransaction) => Result | Promise<Result>,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<Awaited<Result>>;
}

export interface SavedSceneMigration {
  readonly from: string;
  readonly to: 'satsuki-saved-scene/1';
  migrate(
    scene: unknown,
    context: Readonly<{ from: string; to: 'satsuki-saved-scene/1'; key: string }>,
  ): unknown | Promise<unknown>;
}

export interface SavedSceneStoreOptions {
  readonly adapter: SavedSceneAdapter;
  readonly catalog: SavedSceneCatalogIdentity;
  readonly model?: SavedSceneModelIdentity | null;
  readonly validationContext?: Readonly<Record<string, unknown>>;
  readonly limits?: Omit<SavedSceneParseOptions, 'catalog' | 'model' | 'validationContext'>;
  readonly migrations?: readonly SavedSceneMigration[];
  readonly corruptPolicy?: 'quarantine' | 'evict';
}

export interface SavedSceneStore {
  save<Spec = unknown, State = Record<string, unknown>>(
    key: string,
    scene: SavedSceneEnvelope<Spec, State>,
    options?: Readonly<{ signal?: AbortSignal; expectedRevision?: number }>,
  ): Promise<Readonly<{ key: string; revision: number }>>;
  load<Spec = unknown, State = Record<string, unknown>>(
    key: string,
    options?: Readonly<{ signal?: AbortSignal; migrate?: boolean }>,
  ): Promise<Readonly<{ scene: SavedSceneEnvelope<Spec, State>; revision: number; migrated: boolean }> | null>;
  delete(
    key: string,
    options?: Readonly<{ signal?: AbortSignal; expectedRevision?: number }>,
  ): Promise<boolean>;
}

export interface MemorySavedSceneAdapter extends SavedSceneAdapter {
  inspect(key: string): unknown | null;
  inspectQuarantine(key: string): readonly unknown[];
}

export function createSavedSceneStore(options: SavedSceneStoreOptions): Readonly<SavedSceneStore>;
export function createMemorySavedSceneAdapter(): Readonly<MemorySavedSceneAdapter>;

export class SavedSceneStorageError extends Error {
  constructor(code: string, message: string, options?: Readonly<{ key?: string | null; quarantined?: boolean; cause?: unknown }>);
  readonly code: string;
  readonly key: string | null;
  readonly quarantined: boolean;
}
