import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  SatsukiCompiler,
  CompilerError,
  resolveSelector,
} from "../src/compiler/index.js";
import { defaultPlanRecipes } from "../src/ui/plan-recipes.js";
import { createDefaultCatalog } from "../src/ui/catalog.js";

const compiler = new SatsukiCompiler({
  recipes: defaultPlanRecipes,
  format: "legacy",
});
const scene = {
  version: "1",
  root: {
    id: "root",
    type: "column",
    children: [
      {
        id: "left",
        type: "card",
        children: [
          { id: "save-a", type: "button", label: "Save", action: "save" },
        ],
      },
      {
        id: "right",
        type: "card",
        children: [
          { id: "save-b", type: "button", label: "Save", action: "save" },
          {
            id: "level",
            type: "slider",
            label: "Level",
            bind: "uiLocal.level",
          },
        ],
      },
    ],
  },
};
const context = {
  currentSpec: scene,
  state: { uiLocal: { level: 73 } },
  data: {},
  actions: { save() {} },
};

test("selectors are exact, scoped, ordered and ambiguity preserving", () => {
  assert.deepEqual(
    resolveSelector(
      { type: "button", label: "Save", scopeId: "right", cardinality: "one" },
      scene,
    ).map((x) => x.node.id),
    ["save-b"],
  );
  assert.deepEqual(
    resolveSelector(
      { type: "button", cardinality: "index", index: 1 },
      scene,
    ).map((x) => x.node.id),
    ["save-b"],
  );
  assert.throws(
    () =>
      resolveSelector(
        { type: "button", label: "Save", cardinality: "one" },
        scene,
      ),
    (e) => {
      assert.equal(e instanceof CompilerError, true);
      assert.equal(e.code, "ambiguous_target");
      assert.deepEqual(e.candidates, ["save-a", "save-b"]);
      return true;
    },
  );
  assert.throws(
    () => resolveSelector("save", scene),
    (e) => e.code === "target_not_found",
  );
});

test("success and failure are mutation-free and actions see the staged tree", () => {
  const before = structuredClone({
    currentSpec: context.currentSpec,
    state: context.state,
    data: context.data,
  });
  const ir = {
      op: "edit",
      actions: [
        { action: "set", target: { id: "save-a" }, props: { label: "Stored" } },
        {
          action: "remove",
          target: { type: "button", label: "Stored", cardinality: "one" },
        },
      ],
    },
    copy = structuredClone(ir);
  const tx = compiler.compileTransaction(ir, context);
  assert.deepEqual(ir, copy);
  assert.deepEqual(
    {
      currentSpec: context.currentSpec,
      state: context.state,
      data: context.data,
    },
    before,
  );
  assert.equal(tx.spec.root.children[0].children.length, 0);
  assert.deepEqual(
    tx.operations.map((x) => x.op),
    ["set", "remove"],
  );
  assert.throws(
    () =>
      compiler.compileTransaction(
        {
          op: "edit",
          actions: [
            {
              action: "set",
              target: { id: "save-a" },
              props: { label: "Changed" },
            },
            { action: "remove", target: { id: "missing" } },
          ],
        },
        context,
      ),
    (e) => e.code === "target_not_found",
  );
  assert.deepEqual(context.currentSpec, scene);
});

test("add expands every node and transaction allocations remain distinct", () => {
  const tx = compiler.compileTransaction(
    {
      op: "edit",
      actions: [
        {
          action: "add",
          parent: { id: "right" },
          items: [{ type: "slider", repeat: 3, label: "Level" }],
        },
        {
          action: "add",
          parent: { id: "right" },
          items: [{ type: "slider", label: "Level" }],
        },
      ],
    },
    context,
  );
  const added = tx.spec.root.children[1].children.slice(2);
  assert.equal(added.length, 4);
  assert.equal(new Set(added.map((n) => n.id)).size, 4);
  assert.equal(new Set(added.map((n) => n.bind)).size, 4);
  assert.equal(tx.operations.filter((x) => x.op === "insert").length, 4);
  assert.equal(Object.keys(tx.localDefaults).length, 4);
});

test("explicit candidate IDs are reserved before generated IDs", () => {
  const base = {
    version: "1",
    root: { id: "root", type: "column", children: [] },
  };
  const tx = compiler.compileTransaction(
    {
      op: "edit",
      actions: [
        {
          action: "add",
          parent: { id: "root" },
          items: [
            { type: "text", text: "Notice" },
            { id: "notice-text", type: "text", text: "Explicit" },
          ],
        },
      ],
    },
    { currentSpec: base, state: {}, data: {}, actions: {} },
  );
  assert.deepEqual(
    tx.spec.root.children.map((node) => node.id),
    ["notice-text-2", "notice-text"],
  );
});

test("same-type replace preserves ID/local binding and remove cleans last reference", () => {
  const tx = compiler.compileTransaction(
      {
        op: "edit",
        actions: [
          {
            action: "replace",
            target: { id: "level" },
            item: { type: "slider", label: "Gain" },
          },
        ],
      },
      context,
    ),
    node = tx.spec.root.children[1].children[1];
  assert.equal(node.id, "level");
  assert.equal(node.bind, "uiLocal.level");
  assert.deepEqual(tx.localRemovals, []);
  const removed = compiler.compileTransaction(
    { op: "edit", actions: [{ action: "remove", target: { id: "level" } }] },
    context,
  );
  assert.deepEqual(removed.localRemovals, ["uiLocal.level"]);
  assert.deepEqual(context.state, { uiLocal: { level: 73 } });
});

test("custom gauge identity lowering is descriptor driven and strict", async () => {
  const capabilities = JSON.parse(
      await readFile(
        new URL(
          "./fixtures/contracts/capabilities-gauge.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
    ctx = {
      capabilities,
      state: {},
      data: { metrics: { load: 9 } },
      actions: {},
    };
  const tx = compiler.compileTransaction(
    {
      op: "create",
      layout: "column",
      items: [{ type: "gauge", label: "Load", value: 42 }],
    },
    ctx,
  );
  assert.equal(tx.spec.root.children[0].type, "gauge");
  assert.equal(tx.spec.root.children[0].max, 100);
  assert.deepEqual(tx.localDefaults, {});
  assert.deepEqual(ctx.state, {});
  assert.throws(
    () =>
      compiler.compileTransaction(
        { op: "create", layout: "column", items: [{ type: "gauge", wat: 1 }] },
        ctx,
      ),
    (e) => e.code === "unknown_property",
  );
  assert.throws(
    () =>
      compiler.compileTransaction(
        {
          op: "create",
          layout: "column",
          items: [{ type: "gauge", bind: "metrics.load", value: 1 }],
        },
        ctx,
      ),
    (e) => e.code === "binding_conflict",
  );
  assert.throws(
    () => compiler.compileTransaction(
      {
        op: "create",
        layout: "column",
        items: [{ id: "", type: "gauge", value: 1 }],
      },
      ctx,
    ),
    (e) => e.code === "invalid_id",
  );
});

test("typed set applies all matches atomically and rejects mismatched properties", () => {
  const tx = compiler.compileTransaction(
    {
      op: "edit",
      actions: [
        {
          action: "set",
          target: { type: "button", cardinality: "all" },
          props: { label: "Done" },
        },
      ],
    },
    context,
  );
  assert.deepEqual(
    tx.spec.root.children
      .flatMap((n) => n.children)
      .filter((n) => n.type === "button")
      .map((n) => n.label),
    ["Done", "Done"],
  );
  assert.throws(
    () =>
      compiler.compileTransaction(
        {
          op: "edit",
          actions: [
            {
              action: "set",
              target: { type: "button", cardinality: "all" },
              props: { min: 0 },
            },
          ],
        },
        context,
      ),
    (e) => e.code === "unknown_property",
  );
});

test("root replacement is an explicit transaction and cannot become fake legacy ops", () => {
  const ir = {
    op: "edit",
    actions: [
      {
        action: "replace",
        target: { id: "root" },
        item: { type: "column", items: [{ type: "text", text: "New" }] },
      },
    ],
  };
  const tx = compiler.compileTransaction(ir, context);
  assert.equal(tx.execution.kind, "replace-root");
  assert.deepEqual(tx.execution.spec, tx.spec);
  assert.deepEqual(tx.operations, []);
  assert.throws(
    () => compiler.compileEdit(ir, context),
    (error) => error.code === "unrepresentable_legacy_edit",
  );
});

test("strict compilation enforces response bytes and binding type/runtime values", async () => {
  const capabilities = JSON.parse(
    await readFile(
      new URL("./fixtures/contracts/capabilities-gauge.json", import.meta.url),
      "utf8",
    ),
  );
  const tooSmall = structuredClone(capabilities);
  tooSmall.limits.maxResponseBytes = 8;
  assert.throws(
    () => compiler.compileTransaction('{"op":"create","items":[]}', { capabilities: tooSmall }),
    (error) => error.code === "resource_limit",
  );
  assert.throws(
    () => compiler.compileTransaction(
      {
        op: "create",
        layout: "column",
        items: [{ type: "gauge", bind: "metrics.load" }],
      },
      { capabilities, data: { metrics: { load: "high" } }, state: {} },
    ),
    (error) => error.code === "invalid_binding_value",
  );
  const mismatched = structuredClone(capabilities);
  mismatched.bindings[0].type = "string";
  assert.throws(
    () => compiler.compileTransaction(
      {
        op: "create",
        layout: "column",
        items: [{ type: "gauge", bind: "metrics.load" }],
      },
      { capabilities: mismatched, data: { metrics: { load: "high" } }, state: {} },
    ),
    (error) => error.code === "binding_type_mismatch",
  );
  const bounded = structuredClone(capabilities);
  bounded.types.gauge.properties.value.minimum = 0;
  assert.throws(
    () => compiler.compileTransaction(
      {
        op: "create",
        layout: "column",
        items: [{ type: "gauge", bind: "metrics.load" }],
      },
      { capabilities: bounded, data: { metrics: { load: -1 } }, state: {} },
    ),
    (error) => error.code === "invalid_property",
  );
});

test("explicit legacy adapter normalizes repeat fields before strict descriptor lowering", () => {
  const catalog = createDefaultCatalog(),
    payloadType = catalog.getDescriptor("button").events.action.payloadType,
    capabilities = catalog.snapshot({
      formats: ["satsuki-ir/1", "satsuki-ast/1", "satsuki-edit/1"],
      actions: {
        save_1: { event: "activate", payloadType },
        save_2: { event: "activate", payloadType },
      },
    }),
    strictLegacy = new SatsukiCompiler({
      recipes: defaultPlanRecipes,
      format: "legacy",
    }),
    plan = {
      op: "create",
      layout: "column",
      children: [
        { type: "sliders", count: 2, prefix: "Gain ", initial: 7 },
        { type: "buttons", count: 2, prefix: "Save ", actionPrefix: "save" },
      ],
    },
    before = structuredClone(plan),
    tx = strictLegacy.compileTransaction(plan, {
      capabilities,
      state: {},
      data: {},
      actions: { save_1() {}, save_2() {} },
    });
  assert.deepEqual(plan, before);
  assert.deepEqual(
    tx.spec.root.children.map((node) => node.type),
    ["slider", "slider", "button", "button"],
  );
  assert.deepEqual(Object.values(tx.localDefaults), [7, 7]);
  assert.deepEqual(
    tx.spec.root.children.slice(2).map((node) => node.action),
    ["save_1", "save_2"],
  );
  assert.throws(
    () => strictLegacy.compileTransaction(plan, {
      capabilities,
      state: {},
      data: {},
      actions: {},
    }),
    (error) => error.code === "unknown_action",
  );
});

test("legacy edit aliases to/item and exact-ID strings before strict validation", () => {
  const catalog = createDefaultCatalog(),
    capabilities = catalog.snapshot({
      formats: ["satsuki-ir/1", "satsuki-ast/1", "satsuki-edit/1"],
    }),
    currentSpec = {
      version: "1",
      root: { id: "root", type: "column", children: [] },
    },
    legacy = new SatsukiCompiler({
      recipes: defaultPlanRecipes,
      format: "legacy",
    }),
    tx = legacy.compileTransaction(
      {
        op: "edit",
        actions: [
          {
            action: "add",
            to: "root",
            item: { type: "sliders", count: 2, prefix: "Level " },
          },
        ],
      },
      { capabilities, currentSpec, state: {}, data: {}, actions: {} },
    );
  assert.equal(tx.operations.length, 2);
  assert.deepEqual(
    tx.spec.root.children.map((node) => node.label),
    ["Level 1", "Level 2"],
  );
  const canonical = new SatsukiCompiler({ recipes: defaultPlanRecipes });
  assert.throws(
    () => canonical.compileTransaction(
      {
        op: "edit",
        actions: [{ action: "remove", target: "root" }],
      },
      { capabilities, currentSpec, state: {}, data: {}, actions: {} },
    ),
    (error) => error.code === "invalid_selector",
  );
});

test("final validation preserves registered manual nodes without authorizing edits to them", () => {
  const catalog = createDefaultCatalog(),
    capabilities = catalog.snapshot({
      formats: ["satsuki-ir/1", "satsuki-ast/1", "satsuki-edit/1"],
    }),
    currentSpec = {
      version: "1",
      root: {
        id: "root",
        type: "column",
        children: [
          {
            id: "manual-section",
            type: "accordion",
            title: "Manual",
            open: true,
            children: [{ id: "manual-copy", type: "text", text: "Keep" }],
          },
          { id: "qualified", type: "button", label: "Before" },
        ],
      },
    },
    canonical = new SatsukiCompiler({ recipes: defaultPlanRecipes }),
    tx = canonical.compileTransaction(
      {
        op: "edit",
        actions: [
          {
            action: "set",
            target: { id: "qualified" },
            props: { label: "After" },
          },
        ],
      },
      { capabilities, currentSpec, state: {}, data: {}, actions: {} },
    );
  assert.deepEqual(tx.spec.root.children[0], currentSpec.root.children[0]);
  assert.equal(tx.spec.root.children[1].label, "After");
  assert.throws(
    () => canonical.compileTransaction(
      {
        op: "edit",
        actions: [
          { action: "remove", target: { id: "manual-section" } },
        ],
      },
      { capabilities, currentSpec, state: {}, data: {}, actions: {} },
    ),
    (error) => error.code === "unsupported_type",
  );
  assert.throws(
    () => canonical.compileTransaction(
      {
        op: "edit",
        actions: [
          {
            action: "add",
            parent: { id: "manual-section" },
            items: [{ type: "text", text: "Unauthorized" }],
          },
        ],
      },
      { capabilities, currentSpec, state: {}, data: {}, actions: {} },
    ),
    (error) => error.code === "unsupported_type",
  );
  assert.throws(
    () => canonical.compileTransaction(
      {
        op: "edit",
        actions: [
          {
            action: "replace",
            target: { id: "root" },
            item: { type: "column", items: [] },
          },
        ],
      },
      { capabilities, currentSpec, state: {}, data: {}, actions: {} },
    ),
    (error) => error.code === "unsupported_type",
  );
});

test("layout defaults and arity diagnostics come from supplied recipes", () => {
  const catalog = createDefaultCatalog(),
    capabilities = catalog.snapshot({
      formats: ["satsuki-ir/1", "satsuki-ast/1"],
    }),
    recipes = structuredClone(defaultPlanRecipes);
  recipes.defaultLayout = "grid";
  recipes.layouts.grid.defaultColumns = 4;
  recipes.layouts.triple = {
    rootType: "row",
    arity: 3,
    ratioProperty: "flex",
  };
  const compilerWithRecipes = new SatsukiCompiler({ recipes });
  const tx = compilerWithRecipes.compileTransaction(
    { op: "create", items: [] },
    { capabilities, state: {}, data: {}, actions: {} },
  );
  assert.equal(tx.spec.root.type, "grid");
  assert.equal(tx.spec.root.columns, 4);
  assert.throws(
    () => compilerWithRecipes.compileTransaction(
      {
        op: "create",
        layout: "triple",
        ratio: [1, 1],
        items: [{ type: "text" }, { type: "text" }],
      },
      { capabilities, state: {}, data: {}, actions: {} },
    ),
    /triple requires 3 items and 3 positive finite ratios/,
  );
});
