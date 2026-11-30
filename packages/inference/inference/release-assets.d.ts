declare const validatedReleaseAssetManifest: unique symbol;

export interface ReleaseAssetLicense { readonly id: string; readonly appliesTo: string; }
export interface ReleaseAssetEntry { readonly path: string; readonly size: number; readonly sha256: string; readonly license: string; }
export interface ReleaseAssetContracts { readonly ir: string; readonly prompt: string; readonly decoder: string; readonly runtime: string; }

/** A manifest that has passed the runtime validator. */
export interface ReleaseAssetManifest {
    readonly version: typeof RELEASE_ASSET_MANIFEST_VERSION;
    readonly releaseId: string;
    readonly revision: string;
    readonly manifestSha256: string;
    readonly contracts: Readonly<ReleaseAssetContracts>;
    readonly licenses: readonly Readonly<ReleaseAssetLicense>[];
    readonly assets: readonly Readonly<ReleaseAssetEntry>[];
    readonly [validatedReleaseAssetManifest]: true;
}
export interface ReleaseAssetProgress {
    readonly index: number; readonly total: number; readonly path: string;
    readonly source: 'cache' | 'network';
}
export interface ReleaseAssetCacheAdapter {
    get(key: string, options?: { readonly signal?: AbortSignal }): Promise<ArrayBuffer | Uint8Array | null> | ArrayBuffer | Uint8Array | null;
    getStream?(key: string, options?: { readonly signal?: AbortSignal }): Promise<{ readonly body: ReadableStream<Uint8Array> } | null> | { readonly body: ReadableStream<Uint8Array> } | null;
    put?(key: string, bytes: Uint8Array, metadata?: Readonly<Record<string, unknown>>): Promise<void | boolean> | void | boolean;
    putStream?(key: string, body: ReadableStream<Uint8Array>, metadata?: Readonly<Record<string, unknown>>): Promise<void | boolean> | void | boolean;
    delete?(key: string): Promise<void | boolean> | void | boolean;
}
export interface VerifiedReleaseAsset {
    readonly path: string; readonly size: number; readonly sha256: string;
    readonly source: 'cache' | 'network'; readonly verification: 'stream' | 'buffer';
}
export interface ReleaseAssetVerificationReceipt {
    readonly version: typeof RELEASE_ASSET_MANIFEST_VERSION;
    readonly releaseId: string; readonly revision: string; readonly manifestSha256: string;
    readonly downloadedBytes: number; readonly assets: readonly Readonly<VerifiedReleaseAsset>[];
}
export function validateReleaseAssetManifest(value: unknown, options: {
    readonly manifestSha256: string;
    readonly expected?: Partial<ReleaseAssetContracts>;
}): Readonly<ReleaseAssetManifest>;
export function verifyReleaseAssets(manifest: Readonly<ReleaseAssetManifest>, options: {
    readonly baseUrl: string;
    readonly fetchImpl?: typeof fetch;
    readonly cache?: ReleaseAssetCacheAdapter | null;
    readonly signal?: AbortSignal;
    readonly maxInMemoryAssetBytes?: number;
    readonly maxStreamingAssetBytes?: number;
    readonly onProgress?: (progress: Readonly<ReleaseAssetProgress>) => void;
}): Promise<Readonly<ReleaseAssetVerificationReceipt>>;
export const RELEASE_ASSET_MANIFEST_VERSION: "satsuki-release-assets/1";
export const INFERENCE_RUNTIME_VERSION: "satsuki-inference/1";
export const IR_PROTOCOL_VERSION: "satsuki-ir/1";

