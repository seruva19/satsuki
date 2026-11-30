export interface IndexedDbSavedSceneTransaction {
    read(): Promise<unknown | null>;
    stage(value: unknown): Promise<void>;
    swap(): Promise<void>;
    delete(): Promise<void>;
    quarantine(raw: unknown, metadata?: { readonly reason?: string; readonly timestamp?: string }): Promise<void>;
}
export interface IndexedDbSavedSceneAdapter {
    transaction<Result>(key: string, mode: 'readonly' | 'readwrite',
        callback: (transaction: IndexedDbSavedSceneTransaction) => Result | Promise<Result>,
        options?: { readonly signal?: AbortSignal }): Promise<Awaited<Result>>;
    close(): void;
}
export interface IndexedDbSavedSceneAdapterOptions {
    readonly indexedDB?: IDBFactory | null;
    readonly IDBKeyRange?: typeof globalThis.IDBKeyRange | null;
    readonly databaseName?: string;
    readonly maxQuarantineEntries?: number;
    readonly maxQuarantineRawBytes?: number;
}
export function createIndexedDbSavedSceneAdapter(options?: IndexedDbSavedSceneAdapterOptions): Readonly<IndexedDbSavedSceneAdapter>;
export const INDEXEDDB_SCENE_STORAGE_VERSION: 1;
export const INDEXEDDB_SCENE_STORES: Readonly<{ live: "live"; staging: "staging"; quarantine: "quarantine"; }>;

