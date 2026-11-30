import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildMessages } from "../packages/compiler/compiler/prompt.js";
import { SatsukiCompiler } from "../packages/compiler/compiler/index.js";
import { createDefaultCatalog } from "../packages/components/ui/catalog.js";
import { defaultPlanRecipes } from "../packages/components/ui/plan-recipes.js";

test("canonical response prompt describes complete generic plan and edit syntax", async () => {
  const capabilities = JSON.parse(
    await readFile(
      new URL("./fixtures/contracts/capabilities-gauge.json", import.meta.url),
      "utf8",
    ),
  );
  capabilities.formats.push("satsuki-response/1");
  const recipes = {
    version: "satsuki-plan-recipes/1",
    defaultLayout: "column",
    layouts: { column: { rootType: "column" } },
  };
  const [system] = buildMessages({
    request: "Update the load view",
    currentSpec: {
      version: "1",
      root: { id: "root", type: "column", children: [] },
    },
    capabilities,
    recipes,
    format: "satsuki-response/1",
  });
  for (const required of [
    '"op":"create"',
    '"op":"edit"',
    '"cardinality":"one"|"all"|"index"',
    '"action":"set"',
    '"action":"remove"',
    '"action":"add"',
    '"action":"replace"',
    "beforeId",
    "afterId",
    "legacy aliases",
  ])
    assert.match(system.content, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("canonical set validates descriptor bindings and events with runtime permissions", () => {
  const catalog = createDefaultCatalog(),
    payloadType = catalog.getDescriptor("button").events.action.payloadType,
    capabilities = catalog.snapshot({
      formats: ["satsuki-ir/1", "satsuki-ast/1", "satsuki-edit/1"],
      bindings: [
        { path: "a", namespace: "host", type: "string", writable: true },
        { path: "b", namespace: "host", type: "string", writable: true },
      ],
      actions: {
        save1: { event: "activate", payloadType },
        save2: { event: "activate", payloadType },
      },
    }),
    currentSpec = {
      version: "1",
      root: {
        id: "root",
        type: "column",
        children: [
          { id: "field", type: "input", label: "Field", bind: "a" },
          { id: "save", type: "button", label: "Save", action: "save1" },
        ],
      },
    },
    compiler = new SatsukiCompiler({ recipes: defaultPlanRecipes }),
    context = {
      capabilities,
      currentSpec,
      state: { a: "one", b: "two" },
      data: {},
      actions: { save1() {}, save2() {} },
    },
    tx = compiler.compileTransaction(
      {
        op: "edit",
        actions: [
          { action: "set", target: { id: "field" }, props: { bind: "b" } },
          { action: "set", target: { id: "save" }, props: { action: "save2" } },
        ],
      },
      context,
    );
  assert.equal(tx.spec.root.children[0].bind, "b");
  assert.equal(tx.spec.root.children[1].action, "save2");
  const created = compiler.compileTransaction(
    {
      op: "create",
      layout: "column",
      items: [{ type: "input", label: "Bound", bind: "b" }],
    },
    { ...context, currentSpec: undefined },
  );
  assert.equal(created.spec.root.children[0].bind, "b");
  assert.equal("value" in created.spec.root.children[0], false);
  assert.throws(
    () => compiler.compileTransaction(
      {
        op: "edit",
        actions: [
          { action: "set", target: { id: "save" }, props: { action: "save2" } },
        ],
      },
      { ...context, actions: { save1() {} } },
    ),
    (error) => error.code === "unknown_action",
  );
});
