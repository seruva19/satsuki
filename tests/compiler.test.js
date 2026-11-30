import test from "node:test";
import assert from "node:assert/strict";
import { SatsukiCompiler, CompilerError } from "../src/compiler/index.js";
import { defaultPlanRecipes } from "../src/ui/plan-recipes.js";

const legacyCompiler = () =>
  new SatsukiCompiler({ recipes: defaultPlanRecipes, format: "legacy" });

test("legacy compile is a pure return-shape adapter over compileTransaction", () => {
  const compiler = legacyCompiler();
  const context = { state: {}, data: {}, actions: { save() {} } };
  const ir = {
    op: "create",
    layout: "card",
    title: "Panel",
    items: [
      { type: "slider", label: "Volume" },
      { type: "button", label: "Save", action: "save" },
    ],
  };
  const before = structuredClone(ir);
  const transaction = compiler.compileTransaction(ir, context);
  assert.deepEqual(ir, before);
  assert.deepEqual(context.state, {});
  assert.deepEqual(context.data, {});
  assert.deepEqual(compiler.compile(ir, context), transaction.spec);
  assert.equal(transaction.operations.length, 0);
  assert.equal(
    transaction.spec.root.children[1].bind.startsWith("uiLocal."),
    true,
  );
  assert.equal(
    transaction.localDefaults[transaction.spec.root.children[1].bind],
    50,
  );
});

test("legacy lowering expands repeats without fabricating actions", () => {
  const actions = Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => [`save_${i + 1}`, () => {}]),
  );
  const compiler = legacyCompiler();
  const tx = compiler.compileTransaction(
    {
      op: "create",
      layout: "column",
      items: [
        {
          type: "button",
          repeat: 6,
          prefix: "Save ",
          actions: Object.keys(actions),
        },
      ],
    },
    { actions, state: {}, data: {} },
  );
  assert.equal(tx.spec.root.children.length, 6);
  assert.equal(new Set(tx.spec.root.children.map((n) => n.id)).size, 6);
  assert.deepEqual(
    tx.spec.root.children.map((n) => n.action),
    Object.keys(actions),
  );
  const unbound = compiler.compile(
    { op: "create", items: [{ type: "button", label: "Missing" }] },
    { actions: {} },
  );
  assert.equal("action" in unbound.root.children[0], false);
  assert.throws(
    () =>
      compiler.compile(
        {
          op: "create",
          items: [{ type: "button", label: "Missing", action: "missing" }],
        },
        { actions: {} },
      ),
    (error) =>
      error instanceof CompilerError && error.code === "unknown_action",
  );
});

test("legacy aliases normalize on a clone", () => {
  const compiler = legacyCompiler(),
    ir = {
      op: "create",
      layout: "card",
      children: [{ type: "sliders", count: 2 }],
    },
    before = structuredClone(ir);
  const tx = compiler.compileTransaction(ir, {
    state: {},
    data: {},
    actions: {},
  });
  assert.deepEqual(ir, before);
  assert.deepEqual(
    tx.spec.root.children.map((n) => n.type),
    ["slider", "slider"],
  );
  assert.equal(Object.keys(tx.localDefaults).length, 2);
});

test("compileEdit retains the legacy envelope shape but requires a staged scene", () => {
  const compiler = legacyCompiler(),
    currentSpec = {
      version: "1",
      root: {
        id: "root",
        type: "column",
        children: [{ id: "title", type: "heading", text: "Old" }],
      },
    };
  assert.deepEqual(
    compiler.compileEdit(
      {
        op: "edit",
        actions: [{ action: "set", target: "title", props: { text: "New" } }],
      },
      { currentSpec },
    ),
    {
      version: "satsuki-edit/1",
      ops: [{ op: "set", id: "title", props: { text: "New" } }],
    },
  );
});

test("malformed and invalid inputs fail without changing caller values", () => {
  const compiler = legacyCompiler();
  assert.throws(() => compiler.compile(null), TypeError);
  assert.throws(() => compiler.compile("not json"), SyntaxError);
  const context = { state: { kept: 1 }, data: { items: [] }, actions: {} },
    before = structuredClone({ state: context.state, data: context.data });
  assert.throws(
    () => compiler.compile({ op: "nope" }, context),
    /op must be create or edit/,
  );
  assert.deepEqual({ state: context.state, data: context.data }, before);
});
