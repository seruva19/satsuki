/** Declarative Plan IR compatibility recipes owned by the default component kit. */
const properties = {
  column: ["variant", "tone", "size"],
  row: ["variant", "tone", "size"],
  grid: ["columns", "variant"],
  card: ["variant", "tone", "size"],
  accordion: ["title", "open", "variant"],
  heading: ["text", "bind", "variant"],
  text: ["text", "bind", "variant"],
  button: ["label", "text", "action", "variant", "tone", "size", "color"],
  input: ["label", "bind", "value", "initial", "inputType", "placeholder", "variant"],
  slider: ["label", "bind", "value", "initial", "min", "max", "step", "variant"],
  toggle: ["label", "bind", "value", "initial", "variant"],
  select: ["label", "bind", "value", "initial", "options", "variant"],
  tabs: ["label", "bind", "value", "initial", "items", "variant"],
  metric: ["label", "value", "bind", "unit", "trend", "sparkline", "variant"],
  badge: ["text", "bind", "variant"],
  callout: ["title", "text", "bind", "variant"],
  progress: ["label", "value", "bind", "max", "variant"],
  table: ["bind", "columns", "variant"],
  list: ["bind", "variant"],
  timeline: ["bind", "variant"],
  chart: ["label", "title", "data", "bind", "chartType", "variant"],
  avatar: ["name", "src", "status", "size", "variant"],
  divider: ["label", "text", "variant"],
  code: ["code", "language", "bind", "variant"],
};

const types = Object.fromEntries(
  Object.entries(properties).map(([name, allowedProperties]) => [
    name,
    { astType: name, properties: allowedProperties },
  ]),
);

for (const name of ["card", "column", "row", "grid", "accordion", "split"])
  types[name] = {
    ...(types[name] ?? { astType: name, properties: [] }),
    children: "ordered",
  };

Object.assign(types, {
  card: { ...types.card, titleChild: { type: "heading", property: "text" } },
  split: {
    astType: "row",
    properties: [],
    children: "ordered",
    output: { variant: "split" },
  },
  grid: { ...types.grid, defaults: { columns: 2 } },
  accordion: {
    ...types.accordion,
    defaults: { title: "Section", open: true },
  },
  slider: {
    ...types.slider,
    label: true,
    repeat: true,
    defaults: { min: 0, max: 100, step: 1 },
    binding: { property: "bind", defaultValue: 50 },
  },
  toggle: {
    ...types.toggle,
    label: true,
    repeat: true,
    binding: { property: "bind", defaultValue: false },
  },
  input: {
    ...types.input,
    label: true,
    repeat: true,
    binding: { property: "bind", defaultValue: "" },
  },
  select: {
    ...types.select,
    label: true,
    defaults: { options: ["Option 1", "Option 2"] },
    binding: { property: "bind", defaultFrom: "options", defaultIndex: 0 },
  },
  tabs: {
    ...types.tabs,
    defaults: { items: ["Overview", "Details"] },
    binding: { property: "bind", defaultFrom: "items", defaultIndex: 0 },
  },
  button: { ...types.button, label: true, repeat: true, event: "action" },
  metric: { ...types.metric, repeat: true },
  table: { ...types.table, bindingRequired: true },
  list: { ...types.list, bindingRequired: true },
  timeline: { ...types.timeline, bindingRequired: true },
  progress: { ...types.progress, defaults: { value: 50, max: 100 } },
});

export const defaultPlanRecipes = Object.freeze({
  version: "satsuki-plan-recipes/2",
  defaultLayout: "card",
  layouts: {
    card: { rootType: "card", titleChild: { type: "heading", property: "text" } },
    column: { rootType: "column", titleChild: { type: "heading", property: "text" } },
    row: { rootType: "row", titleChild: { type: "heading", property: "text" } },
    grid: { rootType: "grid", titleChild: { type: "heading", property: "text" }, columnsProperty: "columns", defaultColumns: 2 },
    dashboard: { rootType: "column", titleChild: { type: "heading", property: "text" } },
    split: { rootType: "row", titleChild: { type: "heading", property: "text" }, output: { variant: "split" }, arity: 2, ratioProperty: "flex", legacyItemFields: ["left", "right"] },
  },
  types,
  legacyAdapter: {
    typeAliases: {
      buttons: "button", btn: "button", btns: "button",
      sliders: "slider", toggles: "toggle", switch: "toggle", switches: "toggle",
      inputs: "input", metrics: "metric", cards: "card", columns: "column",
      rows: "row", grids: "grid", headings: "heading", header: "heading",
      paragraph: "text", badges: "badge", tables: "table", lists: "list",
      charts: "chart", graph: "chart", graphs: "chart", timelines: "timeline",
      accordions: "accordion", avatars: "avatar", dividers: "divider",
      codes: "code", snippet: "code", snippets: "code", progresses: "progress",
      progressbar: "progress", callouts: "callout", selects: "select", dropdown: "select",
    },
    fieldAliases: { children: "items", count: "repeat" },
    editAliases: {
      add: {
        to: { field: "parent" },
        item: { field: "items", wrap: "array" },
      },
    },
  },
  colorTokens: {
    red: { variant: "danger", tone: "critical" },
    danger: { variant: "danger", tone: "critical" },
    critical: { variant: "danger", tone: "critical" },
    green: { tone: "success" },
    success: { tone: "success" },
    blue: { variant: "primary" },
    primary: { variant: "primary" },
  },
});

export function legacyPlanContext(context = {}) {
  return { ...context, recipes: defaultPlanRecipes, format: "legacy" };
}
