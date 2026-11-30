import {
  validateReleaseAssetManifest,
  verifyReleaseAssets,
  type ReleaseAssetManifest,
  type ReleaseAssetProgress,
} from '@satsuki/inference/inference/release-assets.js';
import { createBrowserCacheStorageAdapter } from '@satsuki/inference/inference/browser-cache-storage.js';
import { createIndexedDbSavedSceneAdapter } from 'satsuki-ui/persistence';

const manifest = validateReleaseAssetManifest({
  version: 'satsuki-release-assets/1',
  releaseId: 'fixture',
  revision: 'revision-1',
  contracts: { ir: 'satsuki-ir/1', prompt: 'satsuki-prompt/1', decoder: 'satsuki-decoder/1', runtime: 'satsuki-inference/1' },
  licenses: [{ id: 'MIT', appliesTo: 'fixture' }],
  assets: [{ path: 'model.bin', size: 1, sha256: '0'.repeat(64), license: 'MIT' }],
}, { manifestSha256: '0'.repeat(64) });

const typed: Readonly<ReleaseAssetManifest> = manifest;
void verifyReleaseAssets(typed, {
  baseUrl: '/models/',
  maxInMemoryAssetBytes: 1024,
  onProgress(progress: Readonly<ReleaseAssetProgress>) {
    const source: 'cache' | 'network' = progress.source;
    void source;
    // @ts-expect-error Progress receipts are immutable.
    progress.index = 3;
  },
});

// @ts-expect-error Only validateReleaseAssetManifest can produce the branded manifest.
const forged: ReleaseAssetManifest = {
  version: 'satsuki-release-assets/1', releaseId: 'x', revision: 'revision-1', manifestSha256: '0'.repeat(64),
  contracts: { ir: 'x', prompt: 'x', decoder: 'x', runtime: 'x' }, licenses: [], assets: [],
};
void forged;

// @ts-expect-error baseUrl is required.
void verifyReleaseAssets(manifest, {});

const browserCache = createBrowserCacheStorageAdapter({
  scopeUrl: 'https://app.test/.satsuki/', expectedOrigin: 'https://app.test',
  writeFailurePolicy: 'fail-closed',
});
void verifyReleaseAssets(typed, { baseUrl: '/models/', cache: browserCache, maxInMemoryAssetBytes: 1024 });

const sceneStorage = createIndexedDbSavedSceneAdapter({ databaseName: 'typed-scenes', maxQuarantineEntries: 3 });
sceneStorage.transaction('main', 'readonly', transaction => Promise.resolve(transaction.read()));
sceneStorage.close();
