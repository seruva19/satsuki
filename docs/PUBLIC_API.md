# Public API

This document describes supported entry points. API availability does not imply model, device, or release qualification.

## Entry points

| Import | Purpose |
| --- | --- |
| `satsuki-ui` | `createSatsuki()` facade and common UI/inference exports |
| `satsuki-ui/library` | Deterministic UI, built-in adapters, catalogs, themes, prompt kit |
| `satsuki-ui/ir` | Portable IR/contracts, saved-scene envelopes and storage-independent repository APIs |
| `satsuki-ui/persistence` | Saved-scene contracts plus the facade-owned browser IndexedDB adapter |
| `satsuki-ui/compiler` | Compiler and transaction APIs |
| `satsuki-ui/renderer` | Renderer/catalog APIs and adapter conformance |
| `satsuki-ui/inference` | Generic inference client |
| `satsuki-ui/styles/minimal.css` | Minimal component theme |

One `satsuki-ui` install contains the five runtime dependencies. It excludes playground code, training data, checkpoints, concrete model registries, and weights.

## `createSatsukiUi(options)`

Creates the deterministic UI runtime. Options include `target`, `data`, `state`, `actions`, `actionDescriptors`, `catalog`, `recipes`, `promptKit`, `resourcePolicy`, `theme`, and `palette`.

The result exposes `render()` / `update()`, `getSpec()`, `getState()`, `setState()`, `deleteState()`, `subscribe()`, `registerComponent()`, `getContext()`, `getRevisions()`, and final `destroy()`. Public spec, state, and subscriber values are detached.

## `createSatsuki(options)`

Composes `createSatsukiUi()` with `createSatsukiAiAdapter()`. It adds `load(modelKey)`, `generate(request, options)`, `update(request, options)`, `cancel()`, and `destroy()`, and exposes the composed `ui` and `adapter`. Hosts may inject preconfigured `{ ui, adapter }`.

`createSatsukiAiAdapter({ inference, requestPolicy })` accepts an optional synchronous host policy `(request, context) => ({ allowed, reason?, refusalMessage? })`. The default checks request shape without classifying domain words, so literal labels such as `payload` and `exploit` reach inference. A host refusal returns `status: 'unsupported'` with zero model attempts. Non-empty request validation and output/compiler/capability validation remain mandatory. Supply application-specific domain restrictions explicitly; they are host decisions, not model refusals. The optional legacy classifier is exported from `satsuki-ui/adapter/request-policy.js` as `checkUIRequest`.

Importing or constructing the facade does not fetch a model. Only validated successful outcomes commit. Stale, cancelled, unsupported, ambiguous, no-change, truncated, and invalid outcomes keep the prior scene. `createEidos()` is a deprecated alias.

## State, bindings, and actions

Bindings resolve through declared capability paths. Data is read-only; writable values resolve through host/local state. Descriptors define binding type and direction. `setState()` is a shallow top-level patch; `deleteState(path)` is the deletion operation.

Actions are host callbacks referenced by name. With a compatible descriptor, interactive adapters call `callback(frozenEventPayload, trustedHostContext)`. Callback-only actions use the legacy single-context bridge. Generated output cannot define callbacks, widen descriptors, or invoke undeclared actions.

## Custom catalogs

`ComponentCatalog` and `registerComponent()` require an adapter and descriptor. Descriptors own properties, bindings, events, child policy, generation permission, and limits. Compiler, renderer, inference constraints, and capability snapshots consume the same descriptor.

The default vocabulary belongs to `@satsuki/components`. Generic compiler, renderer, and inference layers do not import it. A custom catalog supplies its own recipes for Plan IR generation or advertises AST only. `assertAdapterConformance({ document })` checks lifecycle cleanup, rollback, URL policy, typed events, bindings, and limits; browser/device testing remains separate.

## Saved scenes

`satsuki-ui/ir` exports the portable saved-scene envelope and repository contracts. `satsuki-ui/persistence` re-exports those contracts together with the concrete browser IndexedDB adapter owned by the facade platform layer. Stores use optimistic revisions and atomic staged publication. Restores validate exact catalog and optional model identity. Migration is opt-in. The host owns recovery UI, retention, encryption, account authorization, and destructive confirmation.

## Inference assets and offline use

`satsuki-ui/inference` re-exports the generic inference client together with `validateReleaseAssetManifest()`, `verifyReleaseAssets()` and `createBrowserCacheStorageAdapter()`. Consumers therefore keep the one-install contract and do not declare an internal Satsuki package. The host/playground still owns concrete checkpoint URLs and licenses. There is no implicit cloud fallback. A cached shell does not establish cached model weights.

## Protocols

The public family includes `satsuki-ast/1`, `satsuki-ir/1`, `satsuki-edit/1`, `satsuki-response/1`, `satsuki-event/1`, and `satsuki-saved-scene/1`. Model-originated values remain untrusted until parsing, capability validation, resource checks, compilation, and transaction staging succeed.

## Qualification boundary

Installed-consumer tests use injected inference and do not prove neural quality or speed. As of 2026-10-13, the revised profile-bound real-model journey is **4/7** and the only valid desktop warm-create baseline is **5,674.8 ms**. No sub-second, real-time, representative-device, screen-reader, human-value, license, or publication claim is qualified.
## Host checkpoint prompt integrations

`createSatsuki` and `createSatsukiAiAdapter` accept `checkpointProfiles`, created with the public `createCheckpointPromptRegistry()` export. The default registry is empty. A model that declares an unknown compatibility profile fails before inference; the facade no longer installs a concrete V7 profile automatically.

Register each integration with `{ profile, buildMessages, validateCapabilities? }`. The registry validates the complete profile identity, exact create/edit context, output-route constraints and declared system-message SHA-256. A supplied capability validator must return `{ compatible: true }`. Builders may be asynchronous; cancellation or revision changes while awaiting a builder prevent inference and commit. Validated profiles and returned messages are immutable.

This API supports the existing compact JSON checkpoint profile contract. It does not add the experimental trained-line transport. The host-owned legacy example is `packages/playground/compatibility/legacy-v7.js`; its prompt bytes are checked against the preserved historical implementation. Keep application-specific checkpoint integrations outside generic compiler, renderer, inference and component behavior.

The high-level constructor also forwards `requestPolicy`. A host refusal returns zero model attempts and preserves the current scene. Generic non-empty validation remains mandatory.

