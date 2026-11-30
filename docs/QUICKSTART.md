# Satsuki quickstart

Satsuki is one consumer install with explicit model assets. The package is not on a registry yet; these imports are exercised from workspace and packed-tarball installs.

## Deterministic UI

```js
import { createSatsukiUi } from 'satsuki-ui/library';
import 'satsuki-ui/styles/minimal.css';

const ui = createSatsukiUi({
  target: document.querySelector('#app'),
  data: { results: [{ name: 'Akari' }, { name: 'Mio' }] },
  state: { query: '' },
  actions: {
    search(context) {
      console.log(context.state.query);
    },
  },
});

ui.render({
  version: '1',
  root: {
    id: 'search-card', type: 'card',
    children: [
      { id: 'query', type: 'input', label: 'Search', bind: 'query' },
      { id: 'search', type: 'button', label: 'Search', action: 'search' },
      { id: 'results', type: 'list', bind: 'results' },
    ],
  },
});
```

`data` is read-only application input. `state` is mutable host state. Bindings must be declared by one of those objects and compatible with the component descriptor. Actions must be registered callbacks; generated data cannot introduce executable code.

`setState(patch)` applies a shallow top-level patch. Arrays and objects replace their current values. A functional updater receives a detached snapshot. Use `deleteState(path)` for deletion; `null` and `undefined` are values.

## Typed actions

Register the same name in `actions` and `actionDescriptors` for the stable event ABI:

```js
import { SATSUKI_EVENT_PAYLOAD_SCHEMA, createSatsukiUi } from 'satsuki-ui/library';

let ui;
ui = createSatsukiUi({
  target: document.querySelector('#app'),
  state: { enabled: false },
  actions: {
    toggle(payload, trusted) {
      console.log(trusted.data);
      ui.setState({ enabled: Boolean(payload.value) });
    },
  },
  actionDescriptors: {
    toggle: { event: 'activate', payloadType: SATSUKI_EVENT_PAYLOAD_SCHEMA },
  },
});
```

The first value is a frozen, detached `satsuki-event/1` payload. The second is trusted host context. Without a descriptor, the callback receives the legacy context as its only argument.

## Neural generation

```js
import { createSatsuki } from 'satsuki-ui';

const app = createSatsuki({
  target: document.querySelector('#app'),
  data: { results: [] },
  state: { query: '' },
  modelRegistry: [{
    key: 'local-ui-model', repo: 'organization/model',
    revision: '<immutable revision>', dtype: 'q4f16', device: 'webgpu',
    webgpuRequiredFeatures: ['shader-f16'],
  }],
  defaultModelKey: 'local-ui-model',
});

await app.load('local-ui-model');
const result = await app.generate('Create a searchable result list.');
if (!result.ok) console.warn(result.outcome, result.error);
```

The registry belongs to the host or playground. The generic inference package contains no concrete model identity and has no implicit cloud fallback. Pin immutable revisions and verify release assets before relying on offline behavior. The historical checkpoint still fails the qualified model journey: its revised profile-bound route reaches 4/7, so this example documents integration rather than promised quality.

## Persistence

```js
import {
  createIndexedDbSavedSceneAdapter,
  createSavedScene,
  createSavedSceneStore,
} from 'satsuki-ui/persistence';

const adapter = createIndexedDbSavedSceneAdapter({ databaseName: 'my-app-satsuki' });
const scenes = createSavedSceneStore({
  adapter,
  catalog: { id: ui.catalog.catalogId, revision: ui.catalog.revision },
  validationContext: ui.getContext(),
});
const saved = createSavedScene({
  spec: ui.getSpec(),
  state: ui.getState(),
  catalog: { id: ui.catalog.catalogId, revision: ui.catalog.revision },
}, { validationContext: ui.getContext() });
await scenes.save('workspace', saved);
const restored = await scenes.load('workspace');
```

Saved scenes bind exact catalog and optional model identity. Corruption, conflict, quota, unavailable storage, and migration are explicit outcomes. A host should show them and retain a deterministic fallback. Persisted action names never persist callbacks or authority. Verify exact constructor shapes in [Public API](PUBLIC_API.md) and [Security and persistence](SECURITY_AND_PERSISTENCE.md); the filter-workspace is the authoritative end-to-end example.

## Custom components

```js
import { ComponentCatalog } from 'satsuki-ui/renderer';
import { createSatsukiUi } from 'satsuki-ui/library';

const catalog = new ComponentCatalog({ catalogId: 'my-kit', revision: '1' });
catalog.register('status-light', {
  mount(node, context) {
    const element = context.document.createElement('span');
    element.textContent = node.label;
    return element;
  },
  update(element, node) { element.textContent = node.label; },
}, {
  version: 1,
  description: 'A compact status label',
  generation: true,
  lowering: 'identity',
  children: 'none',
  properties: { label: { type: 'string', required: true } },
  bindings: {}, events: {}, repeat: false,
});

const ui = createSatsukiUi({ target: document.querySelector('#app'), catalog });
```

A custom catalog without explicit Plan IR recipes advertises AST generation only. Run `assertAdapterConformance({ document })` from `satsuki-ui/renderer` against third-party adapters and declare resource-bearing properties with the shared `resource-url` format.

## Offline and lifecycle

The application shell and model assets are separate caches. The host service worker caches the content-addressed shell. `verifyReleaseAssets()` and `createBrowserCacheStorageAdapter()` from `satsuki-ui/inference` verify model assets by size and SHA-256 without adding an internal package dependency. A cached shell alone does not establish offline generation. Warm offline model generation remains unqualified.

Call `cancel()` to abort active generation and `destroy()` when the host unmounts:

```js
app.cancel();
await app.destroy();
```

A destroyed instance cannot be reused. See [Public API](PUBLIC_API.md) for the entry points and qualification boundary.
