# Security, persistence, and concurrency contracts

This document records the CPU-tested F2 boundary and bounded native-browser evidence. It does not claim GPU hardware, representative-device, application-authorization, or release qualification.

## Untrusted generated data

Satsuki treats model output, saved scenes, host data, and state as untrusted JSON. Contract validation rejects accessors, class instances, cycles, decorated or sparse arrays, forbidden prototype keys, invalid binding paths, unknown properties, excessive AST depth/node count, strings longer than the capability limit, and property/binding collections larger than the node limit. Text adapters use text content rather than HTML insertion.

Resource-bearing properties use the `resource-url` schema format. The portable contract rejects `javascript:`, `data:`, `file:`, protocol-relative and control-character URLs. A host can additionally pass `resourcePolicy: { baseUrl, allowedOrigins, allowHttp }` to `createSatsukiUi`; validation occurs before a component adapter receives the value. HTTP is denied unless the host opts in. Custom components must declare every resource-bearing property with the same format or enforce an equally strict adapter validator.

Generated action names remain references only. They must match a host-registered callback and compatible typed event descriptor at validation time. A saved scene contains no callbacks or permissions, so restoring it cannot add an action.

## Saved scenes

`@satsuki/ir/contracts/persistence.js` owns the portable `satsuki-saved-scene/1` envelope. It binds a scene to an exact catalog ID/revision and optional model key/revision/manifest hash. Parsing rejects unknown fields, unsupported versions, identity drift, invalid scenes, oversized bytes, deep structures, huge item counts, and huge strings. There is no implicit migration: the host must perform a separately reviewed migration and then validate the new envelope.

`@satsuki/ir/contracts/scene-storage.js` adds a storage-independent repository around that envelope. Its injected adapter exposes an atomic transaction. Saves validate byte/depth/item/string limits before opening storage, then use `stage()` followed by `swap()`; optimistic `expectedRevision` checks prevent lost updates. Abort is checked before the transaction, before publication, and before adapter commit. Stable errors distinguish quota, unavailable storage, abort, conflict, corruption, and other storage faults.

`satsuki-ui/persistence` exposes the browser persistence adapter. Its concrete IndexedDB implementation belongs to the facade platform layer; the IR package owns only the portable envelope, repository protocol, and storage errors. The adapter accepts injected `indexedDB` and `IDBKeyRange` implementations, defaulting to the matching browser globals, and has no DOM or component dependency. Each adapter owns its connection; there is no process-global database singleton. Schema version 1 creates separate `live`, `staging`, and `quarantine` object stores. One repository callback maps to one IndexedDB transaction across all writable stores, including asynchronous migration callbacks. Stage-to-swap publication, delete, and corrupt-record quarantine therefore commit or roll back together. IndexedDB serializes overlapping read/write transactions from separate connections, preserving the repository's `expectedRevision` conflict check across adapter instances.

An abort signal calls the physical transaction's `abort()` and the returned promise settles once. `QuotaExceededError` maps to `quota_exceeded`; blocked upgrades, missing IndexedDB, `VersionError`, `InvalidStateError`, and missing stores map to `unavailable`; other failures map to `storage_error`. A connection closes on `versionchange` and reopens lazily on a later operation. Explicit `close()` permanently closes that adapter instance.

Quarantine retention defaults to five records per scene key. `maxQuarantineEntries` can lower or raise that bound. Reasons and timestamps are capped at 128 and 64 characters, and corrupt raw values are capped at 1,052,672 UTF-8 bytes by default through `maxQuarantineRawBytes`; a `rawTruncated` flag records truncation. These bounds keep corrupt physical records from causing unbounded quarantine growth.

Corrupt records are atomically removed and either quarantined (the default) or evicted. Catalog/model drift fails closed and is retained for an intentional host decision. Old scene versions are never migrated during an ordinary load. Migration requires both a unique direct registry entry targeting `satsuki-saved-scene/1` and `load(key, { migrate: true })`; its output passes the complete current parser before an atomic replacement. Chained, implicit, and downgrade migrations are unsupported. The included memory adapter is a CPU reference and test implementation, not a browser persistence claim.

The host still owns database naming, encryption, retention choices beyond the adapter bound, destructive confirmations, user/account authorization, and UI for inspecting or deleting quarantined data. Persisted action names do not carry callbacks or authority: restore validation still requires live host actions and descriptors.

## Generation and diagnostics

The inference client accepts one operation at a time and has no unbounded queue. Generation messages and constraints must be plain JSON, use known chat roles, and fit `maxInputBytes` (256 KiB by default). Output tokens remain capped at 4096. Validated generation allows zero through three retries. A newer adapter request supersedes the active one; cancellation settles pending work.

Inference clients own their worker, pending requests, callbacks, load identity, and lifecycle listener independently. Disposal is final and ignores late worker events. Host progress/token callback exceptions cannot strand a request.

Validation-attempt diagnostics are redacted by default: they retain byte count, metrics, and validation errors, while excluding prompts, correction messages, constraints, and raw model output. `diagnostics: 'local-full'` is an explicit local debugging mode that exposes those values to the caller. Satsuki does not transmit diagnostics or telemetry itself.

## Third-party adapter conformance

`@satsuki/renderer/core/adapter-conformance.js` exports `runAdapterConformance()` and `assertAdapterConformance()`. The harness requires a DOM `document`, imports no adapters or descriptors from `@satsuki/components`, and returns an immutable `satsuki-adapter-conformance/1` report.

Its adversarial fixtures cover successful mount/update/unmount, repeated destroy and post-destroy calls; listener, subscription and cleanup ownership across mount/update/unmount exceptions; transaction rollback; resource-policy enforcement before adapter execution; typed event isolation and action authorization; capability-scoped binding validation and explicitly narrowed child contexts; and catalog limits before adapter execution.

```js
import { assertAdapterConformance } from 'satsuki-ui/renderer';

assertAdapterConformance({ document });
```

An adapter must route listeners through `context.listen`, subscriptions through `context.subscribeKey`, and other owned resources through `context.onCleanup` for automatic reclamation. The host must still validate candidate scenes against its frozen capability snapshot before commit. Native-browser and device stress gates remain separate release checks.

## Native-browser isolation evidence

`scripts/native-browser-full-kit-smoke.mjs` runs the built SDK and production minimal CSS in installed Chrome under a restrictive self-only CSP. Its hash-bound `satsuki-native-browser-full-kit/1` receipt proves two live UI instances maintain independent bound state and custom-adapter activation counts; destroying one removes its DOM and runs exactly its cleanup while the other remains live. Destroying the second also cleans it exactly once. The same gate records zero application-origin external requests, CSP violations, console errors, and page errors.

The gate also injects a browser `Worker` error into the production inference client after a successful mock load. The client rejects the pending generation, clears its loaded identity, terminates the failed worker, creates a distinct worker on reload, and leaves committed host UI state intact. This is an explicit control-flow simulation. It is not a real `GPUDevice.lost` event, driver reset, WebGPU backend run, or representative device-pressure result.

The separate native preservation gate covers focused-node identity, selection/scroll retention, wrapper/reorder behavior, adapter-exception rollback, owned listener/cleanup disposal, repeated lifecycle, and cancellation. The release-asset gate covers browser Cache Storage integrity, abort, corruption repair, immutable revision isolation and zero-network warm reads. The IndexedDB gate covers native multi-connection conflicts, version changes and transaction behavior. These receipts remain bounded to their declared fixtures.

Run the new gate and its fail-closed contract checks with:

```text
node scripts/build-sdk.mjs
node scripts/native-browser-full-kit-smoke.mjs
node --test tests/native-browser-full-kit-smoke.test.js
```

The current receipt is [`artifacts/packages/native-browser-full-kit-smoke.json`](../artifacts/packages/native-browser-full-kit-smoke.json): Chrome 155.0.8059.40 passes all 9 required rows.

## Remaining F2 evidence

- Real browser quota exhaustion/eviction behavior and user-facing quarantine/deletion controls. Native IndexedDB covers multi-connection optimistic conflicts, transaction rollback and version-change reopening; deterministic injected-fake tests cover quota and availability classification but are not physical quota evidence.
- Stress evidence for worst-case valid renderer/decoder workloads and worker cancellation races on supported devices.
- Actual WebGPU device loss, unload/reload, memory pressure and full-checkpoint recovery on supported hardware. The browser Worker-error row only proves the client recovery control path.
- Application-level payload validation, authorization, destructive confirmation, telemetry policy, and business-network controls. These remain host responsibilities and need evidence in the release application.
