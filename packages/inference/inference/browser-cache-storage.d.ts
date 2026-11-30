import type { ReleaseAssetCacheAdapter } from './release-assets.js';
export interface BrowserCacheStorageOptions {
    readonly cacheStorage?: CacheStorage;
    readonly responseCtor?: typeof Response;
    readonly cacheName?: string;
    readonly scopeUrl: string;
    readonly expectedOrigin?: string;
    readonly writeFailurePolicy?: 'fail-closed' | 'network-only';
    /** Payloads above this bound are committed as independently bounded Cache Storage chunks. */
    readonly maxSingleEntryBytes?: number;
    /** Maximum in-memory chunk body used for a chunked Cache Storage commit. */
    readonly chunkBytes?: number;
}
export interface BrowserCacheStorageAdapter extends ReleaseAssetCacheAdapter {
    get(key: string, options?: { readonly signal?: AbortSignal }): Promise<Uint8Array | null>;
    getStream(key: string, options?: { readonly signal?: AbortSignal }): Promise<Readonly<{ body: ReadableStream<Uint8Array> }> | null>;
    put(key: string, bytes: Uint8Array, metadata?: Readonly<Record<string, unknown>>): Promise<boolean>;
    putStream(key: string, body: ReadableStream<Uint8Array>, metadata?: {
        readonly signal?: AbortSignal; readonly releaseId?: string; readonly revision?: string;
        readonly sha256?: string; readonly size?: number;
    }): Promise<boolean>;
    delete(key: string): Promise<boolean>;
}
export function createBrowserCacheStorageAdapter(options: BrowserCacheStorageOptions): Readonly<BrowserCacheStorageAdapter>;

