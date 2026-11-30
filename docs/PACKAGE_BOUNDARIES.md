# Package boundaries

Status: physical implementations extracted on 2026-10-11; final consumer and runtime qualification continues. Requested explicitly on 2026-10-11. Package directories/manifests are supported by import-isolation and installed-tarball checks; browser/neural/offline acceptance remains separate.

## Units and dependencies

| Package | Responsibility | Allowed dependencies |
| --- | --- | --- |
| `@satsuki/ir` | Versioned JSON/IR contracts, capability schemas, paths and strict parsing | No Satsuki runtime package, DOM, backend or demo |
| `@satsuki/compiler` | Build grounded requests/plans, resolve selectors, expand/compile operations purely | IR contracts; supplied descriptors and declarative lowering rules |
| `@satsuki/renderer` | DOM adapter lifecycle, reconciliation and reactive state | IR contracts; host-supplied adapter registry |
| `@satsuki/inference` | Model backend/worker, asset loading, raw generation and supplied output constraints | IR contracts and backend dependencies |
| `@satsuki/components` | Component descriptors, trusted DOM adapters, themes and kit-owned lowering metadata | IR contracts and renderer's public adapter interface |
| `satsuki-ui` | Explicit convenience facade coordinating snapshots, compile, inference and commit | Public exports of the packages above |
| `@satsuki/playground` | Showcase/reference consumer, example datasets/actions, development checkpoint selection | Public facade/package exports only |

The five functional units requested are compiler, renderer, inference, components and playground. Real implementations are in `packages/{compiler,renderer,inference,components,playground}`, with `packages/ir` and `packages/facade` for the shared contract and one-install SDK. `src/` keeps compatibility shims into explicit public exports. Package manifests, declared dependencies and package-owned public-entry tests exist. The consumer pack bundles the five dependent Satsuki packages while declaring backend/parser runtime dependencies; it excludes the playground, model weights and training artifacts. The shared IR contract avoids copying vocabularies between units.

The browser IndexedDB implementation is owned by `packages/facade/platform` and exported as `satsuki-ui/persistence`. `@satsuki/ir` retains only the saved-scene envelope, storage-independent transaction protocol and stable errors. The boundary checker rejects direct IndexedDB, Cache Storage, DOM or window backend ownership in the contracts layer, so a concrete browser backend cannot silently migrate back into IR.

## Stricter next-candidate ownership (2026-10-16)

The isolated `artifacts/package-architecture-next-v1` draft moves concrete historical checkpoint profiles, exact prompts and ABI matching out of components into playground. Generic component metadata remains kit-owned. This tightens the earlier compatibility exception below; it does not describe a completed migration of the live or frozen SDK. See [next-candidate evidence and integration gates](PACKAGE_ARCHITECTURE_NEXT.md). New static ownership/runtime checks pass on that draft; the live and frozen trees still report 17 known ownership findings. Installed consumer/type qualification and an inherited prompt-fingerprint test failure remain open.

## Configuration ownership

- Concrete checkpoint registries, local artifact paths, domain examples, suggested requests, display labels and default demo selection belong to playground/development configuration. A compatibility profile and the exact historical prompt bytes for a kit-trained checkpoint belong to that component kit; generic compiler, renderer, inference and IR packages may only consume supplied profile contracts.
- Inference accepts a supplied model/backend configuration and constraints. It does not choose a UI component kit or compile model text to a scene.
- Component types/properties/defaults/bindings/events/style tokens live in versioned kit descriptors. Compiler, renderer and decoder consume those descriptors instead of copying 24-type lists or inspecting a known demo domain.
- A catalog, its Plan IR recipes and its prompt fixtures form one explicit kit. The facade supplies default recipes only when it selected the default component kit. A caller-supplied catalog without recipes advertises `satsuki-ast/1` only; selecting Plan IR or the canonical plan response fails before inference instead of borrowing default component assumptions.
- Compiler structural IR syntax and JSON safety invariants remain explicit contracts. Mechanical repetition/ID allocation is generic. Type-specific recipes are supplied by the component library, not inferred from undocumented switches.
- Renderer receives adapters; importing a default kit into the renderer creates a forbidden reverse dependency. Default installation belongs to the facade/component-library convenience entry.
- Business behavior is registered by the host. No core module invents save/export/filter callbacks, data records or action permissions.
- Theme values belong to component CSS/configuration. They do not affect compilation/inference semantics or capability permissions.

## Verified source changes and remaining gate

On 2026-10-11 round 2, raw catalog/renderer require supplied adapters; pure shared validation lives in contracts. Kit descriptors, defaults, recipes and examples belong to components. Generic compiler prompts and inference constraints consume supplied snapshots. On 2026-10-13 the concrete curriculum-v7 identity and exact prompt fixtures were moved out of compiler ownership into the component kit; the boundary gate now rejects known checkpoint identities in contracts, compiler, renderer and inference. Generation orchestration and optional UI request policy live in the facade; concrete model configuration is explicitly injected into the inference client/worker. Playground no longer invents callbacks/state from generated fields. The legacy edit executor requires exact IDs and immediate-child anchors; it does not repair malformed JSON or discard forbidden properties.

The source graph reports zero forbidden edges. Physical-package checks parse JavaScript, TypeScript, declarations and CommonJS `require()` calls with the TypeScript syntax tree, recognize CSS imports and local URLs, resolve exact and wildcard package aliases, validate every supported conditional manifest branch and unused export target, enforce package confinement and reject missing/remote source dependencies. Qualified or aliased `Worker`, `SharedWorker` and `URL` construction must still resolve to a statically checkable confined asset; unsupported bases and computed paths fail closed. Runtime sources may not depend only on `devDependencies`; manifest entry targets must exist; authored runtime files excluded by a package's `files` inventory are rejected. Executable and scriptless HTML local assets are inventoried for existence and confinement.

Executable HTML is inventoried separately: inline scripts and unowned root entry points are rejected, script modules must remain inside their playground package or checked example consumer, and local stylesheet/image references may not escape that owner. Known concrete checkpoint registries and showcase business actions are accepted only in playground/consumer ownership. The declaration build deletes its previous output before emission, so a declaration for a removed or relocated source cannot reappear from stale artifacts. The old root inline showcase was removed; `packages/playground/index.html` is the sole executable showcase, while the root `index.html` is a static compatibility link. The clean consumer checks exercise custom rendering, compilation, lazy inference imports, Vite and TypeScript entry points. IR/compiler/renderer/inference imports are tested with forbidden dependencies actively blocked. Native browser ESM, actual model inference, CSP/offline and product outcomes are separate checks; consult `artifacts/packages/boundary-receipt.json` for the current audited file digest, edge count and exact enabled checks.

No requirement is considered complete merely because compatibility wrappers hide these imports. Old import paths may remain shims into public packages, but the package implementations must obey the dependency table.

The gate is supplemented by semantic custom-kit probes. Versioned recipes declare the generated title child type and property. Component descriptors declare collection source/template properties, item aliases and condition-path formatting. Shared IR, compiler, inference and renderer consume that metadata and contain no default-kit names such as `itemTemplate`, `bind`, `item`, `value` or `showIf` as privileged behavior.

## Executable acceptance

1. Build/install/test each package independently using its declared dependency graph; compiler and IR tests run without DOM or model backend.
2. A static dependency check walks all imports/re-exports/dynamic imports and rejects forbidden edges, undeclared dependencies and private cross-package relative paths. Check transitive imports, not only top-level entries.
3. A renderer-only consumer renders a host-defined component without loading compiler/inference/default components. An inference-only consumer generates text without importing UI/compiler code.
4. A custom descriptor/adapter works from public registration through request vocabulary, serialized worker constraints, compilation, validation and rendering; removing a capability rejects it everywhere.
5. Playground and reference application use the packed public package interfaces in clean consumers, without repository source/artifact paths.
6. Search results for domain/action/checkpoint constants are classified by ownership. Allowed schema syntax, version strings and documented kit defaults are not arbitrary hidden application assumptions.
7. Full regression suite, packed-consumer checks and boundary checks all pass. Record unused/legacy adapters and remove unsafe default paths rather than relying on compatibility to waive the new contract.

The prohibition on hardcoding means lower layers cannot contain component-kit vocabularies, concrete checkpoints, demo actions, domain records, implicit recipes or private imports. It does not prohibit explicit versioned protocol constants, generic resource limits, safe defaults owned by the component kit, or playground/host fixtures in their owning package.

### Installed-tarball acceptance receipt — 2026-10-11

`scripts/pack-consumer.mjs` now fails closed on the exact `npm pack --json` file inventory. It rejects training/corpus/checkpoint/artifact directories, playground/example code, environment or credential files, concrete `config/models*` registries and model-weight extensions. The current 135-file facade archive contains none of them; in particular, `config/models.js` is absent. An obsolete generated `packages/facade/config/models.d.ts` registry was also removed from the worktree, and clean declaration emission can no longer restore it. The machine-readable evidence is `artifacts/packages/pack-receipt.json`.

The same receipt separates unpacked distribution bytes by loading responsibility. Runtime-only files measure **657,180 bytes** against a **1,000,000-byte** regression budget. Lazy inference files—the browser worker/WASM plus the inference package—measure **27,573,985 bytes** against **30,000,000 bytes**. The complete unpacked archive measures **28,231,165 bytes** against **31,000,000 bytes**. These caps preserve measured headroom for ordinary build-hash variation while making a new large dependency or accidental asset inclusion fail packaging; they are distribution regression limits, not download, memory or device-performance claims.

`scripts/consumer-smoke.mjs` is executed twice from a clean install: once through normal installed package exports and once through the built `dist/sdk` ESM entries. Both paths render manually, run canonical create and edit through injected synthetic inference, prove cancelled output cannot commit, and prove a superseding request is the only committed result. `scripts/verify-package-consumers.mjs` also retains the clean Vite build, TypeScript import, five independent package graph/test and forbidden-import isolation checks. Exact results and stated limits are in `artifacts/packages/clean-consumers.json` and `.log`. This evidence does not replace actual-browser, neural, CSP or offline qualification.

B0/B1 establish contracts and injection; B2-B5 repair behavior; F0 completes physical package extraction and clean-consumer verification. These dependencies may overlap, but separation remains an independent gate throughout implementation.
