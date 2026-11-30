# Plan and response contract (B0)

Status: normative boundary for B1-B5. The compiler implements exact selectors, mutation-free lowering, strict capability-driven nodes, explicit legacy recipes, response-byte checks and final AST depth/count checks. Canonical response orchestration and runtime commit remain adapter work. Existing direct AST V1 and `satsuki-edit/1` APIs remain compatibility paths.

## Formats and compatibility

Ingestion selects a format explicitly: `satsuki-response/1` (new generation protocol), `satsuki-ir/1` (legacy compact plans), `satsuki-ast/1` (AST wire version `"1"`), or `satsuki-edit/1` (existing exact-ID operations). Preserve fixtures for existing direct callers. Legacy aliases (children/items, count/repeat, type synonyms, split left/right) normalize only in an explicitly selected legacy adapter operating on a deep clone. Canonical response plans do not accept aliases. Never sanitize an invalid generation into successful UI. Existing permissive legacy helpers may remain public but the adapter generation path must use the strict boundary.

The default component kit exports `defaultPlanRecipes` from `src/ui/plan-recipes.js`. A legacy compiler caller supplies these recipes and `format:"legacy"` explicitly, either in the compiler constructor or transaction context. The compiler does not import the kit. Recipes declare layouts, legacy aliases, allowed legacy properties, structural lowering, defaults, implicit local bindings, repeat support and color-token mappings. The legacy edit adapter also maps add `to` to `parent`, wraps add `item` as `items`, and converts selector strings to exact ID selectors; replace `item` remains singular. When a capability snapshot is also supplied, the adapter normalizes aliases and repeat scaffolding first, then descriptor-driven lowering validates the canonical candidate. It never drops capabilities to obtain compatibility. Canonical `satsuki-ir/1` requires typed selector objects and does not accept legacy aliases.

## satsuki-response/1

Envelope common fields: `{version:"satsuki-response/1",kind,catalog:{id,revision}}`. `catalog` must match the request snapshot; revision is a safe integer. Create/edit additionally carry exactly `plan`; unsupported carries exactly `reason` (nonempty bounded text); ambiguous carries exactly `question` (nonempty bounded text) and `candidates` (array of unique existing scene IDs). Kinds are `create`, `edit`, `unsupported`, `ambiguous`. No UI candidate or state delta is accepted on refusal/clarification. Ambiguous may have an empty candidate list for missing semantic information; supplied IDs must belong to the request scene.

Callers opt in through `generate(request,{responseFormat:"satsuki-response/1"})` or the corresponding `update` option. Accepted create/edit envelopes return `status:"ready"`; refusal and clarification return `status:"unsupported"` or `status:"ambiguous"`; a semantically unchanged edit returns `status:"no_change"`. Only ready results are committed. All outcomes are rejected if their captured UI, state, or catalog revision became stale while inference was running.

Create plan is existing canonical IR `{op:"create",layout?,title?,columns?,ratio?,items:[...]}`; edit plan is `{op:"edit",actions:[...]}` with nonempty actions. Envelope kind must equal plan op. Plans deliberately retain their current unversioned wire shape; selected `satsuki-ir/1` format supplies version identity. Root layouts are card/column/row/grid/dashboard/split only when snapshot-qualified; columns integer 1..6, split ratio exactly two finite positive numbers and exactly two child regions. Detailed typed layout defaults/topology are frozen in B5; do not infer them from arbitrary style strings.

Canonical nodes have `type`, optional explicit `id`, descriptor-declared properties, optional `repeat`/`labels`, and `items` only for ordered-child types. Repeat is positive integer within snapshot limits and permitted only by descriptor; labels length must equal repeat. No node may combine literal bound value with bind, except an explicitly declared local initialization value. Defaults are deterministic descriptor values; no fabricated action or host/data path. Final AST has version `"1"`, unique nonempty IDs and supported renderer types.

## Selector and edits

Selector is either `{id}` or `{type,label?,text?,scopeId?,cardinality,index?}`. Unknown keys reject. Exact case-sensitive equality applies to IDs/type/label/text. Type required in the second form; multiple filters intersect. `scopeId` restricts to descendants of that existing node, excluding scope itself; absent scope means entire tree including root. Candidates use depth-first preorder before that action, after previous actions on the staged tree. `cardinality` is required and is `one`, `all`, or `index`; only index has a zero-based nonnegative integer `index`. One requires exactly one match; all requires at least one; index requires that position exist. Zero matches returns `target_not_found`; multiple one matches return clarification with ordered candidate IDs. No fuzzy, substring, case-insensitive or implicit-first resolution. Legacy target strings adapt to exact ID selectors, never labels.

Actions:

- `set`: `{action:"set",target,props}`. Nonempty declared properties; id/type/children/items forbidden. Updates all selected nodes atomically; mismatched type-property support rejects entire transaction.
- `remove`: `{action:"remove",target}`. Root removal rejects. Selecting ancestor and descendant together rejects overlapping selection.
- `add`: `{action:"add",parent,items,beforeId?,afterId?}`. Parent selector must resolve exactly one ordered container. Nonempty items are all expanded and inserted in order. At most one anchor, which must be an immediate child of parent; absence appends. No dropped additional expansion nodes.
- `replace`: `{action:"replace",target,item}`. Target must resolve one node, item must expand to exactly one node. Replacement occupies the same parent slot (or root). Same-type replacement keeps target ID and its surviving local binding identity; a different type receives a fresh ID. Supplied conflicting ID rejects. Descendant IDs are fresh unless explicit surviving identities are validated. Root replacement is supported only via this explicit action.

Existing `satsuki-edit/1` set/insert/remove/move retain exact-ID wire shape. Typed set cannot change identity or topology. Movement retains IDs; anchors require same parent and cycles reject. Strict compatibility adapter must reject redundant forbidden id/type props rather than silently strip them. Repeat/add-many lowers to multiple inserts before final replay/validation, respecting maxOperations.

An edit whose final scene and staged local state are semantically unchanged returns `no_change`, preserving UI/state/revisions. Failed intermediate edits cannot be rescued by later operations. Refusal/clarification, validation errors, stale rejection and no_change are distinct outcomes and never counted as successful create/edit.

## Parsing and limits

Strict JSON only: reject fences/trailing data/comments, duplicate keys at every depth, unknown fields, forbidden prototype keys, null/array where records required, nonfinite/unsafe numbers, unsupported versions, limit excess and truncated output. Object input must be plain JSON and validated equivalently (duplicate key detection necessarily occurs on raw text). Limit IR nesting before recursive expansion; enforce final AST depth/count and text/byte limits. Diagnostics identify stable code and path without modifying raw output.

See `tests/fixtures/contracts/responses.json`; executable tests must exercise valid outcomes and malformed/ambiguous cases. Fixture presence alone does not satisfy B0.
