import type { ReleaseAssetManifest, ReleaseAssetVerificationReceipt } from './release-assets.js';
export interface VerifiedTransformersAssetSession {
  readonly receipt: Readonly<ReleaseAssetVerificationReceipt>;
  readonly logicalRepo: string;
  readonly runtimeModelId: string;
  readonly localModelPath: string;
  readonly modelRootUrl: string;
  readonly cache: Readonly<{ match(request: string | URL | Request): Promise<Response | undefined>; put(): Promise<never> }>;
  readonly fetch: typeof fetch;
}
export function prepareVerifiedTransformersAssets(options: {
  manifest: Readonly<ReleaseAssetManifest>; baseUrl: string;
  cache: { getStream?(key: string, options?: { signal?: AbortSignal }): Promise<{ body: ReadableStream<Uint8Array> } | null>; get?(key: string, options?: { signal?: AbortSignal }): Promise<ArrayBuffer | Uint8Array | null>; delete(key: string): Promise<unknown> | unknown; put?: Function; putStream?: Function };
  fetchImpl?: typeof fetch; responseCtor?: typeof Response; signal?: AbortSignal; logicalRepo?: string; runtimeBaseUrl?: string;
  onProgress?: (progress: { index: number; total: number; path: string; source: string }) => void;
  maxInMemoryAssetBytes?: number; maxStreamingAssetBytes?: number;
}): Promise<Readonly<VerifiedTransformersAssetSession>>;
export function createVerifiedModelFetch(options: { runtimeModelId: string; baseUrl: string; fetchImpl?: typeof fetch; responseCtor?: typeof Response }): typeof fetch;
