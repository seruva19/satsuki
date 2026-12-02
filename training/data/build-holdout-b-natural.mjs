// Independent human-style natural English Holdout B (fresh domains, varied phrasing, ID-free edits).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createLineCodec } from '../../packages/compiler/compiler/line-codec.js';
import { buildCapabilitySnapshot, defaultCatalog, defaultPlanRecipes } from '../../packages/facade/library/index.js';
import { SATSUKI_QUALIFICATION, buildSatsukiMessages } from './satsuki-vocab.mjs';

function makeCodec(context) {
  const capabilities = buildCapabilitySnapshot({
    state: context.state ?? {},
    data: {},
    actions: Object.fromEntries((context.actions ?? []).map((a) => [a, () => {}])),
    ...(context.currentSpec ? { currentSpec: context.currentSpec } : {}),
    catalog: defaultCatalog,
  });
  return createLineCodec({ capabilities, recipes: defaultPlanRecipes, qualification: SATSUKI_QUALIFICATION });
}

const CREATE_SPECS = [
  {
    req: 'Make a simple column with a "Smart Home" heading, a "Living Room Lights" toggle bound to home.lights, and a "Brightness" slider from 0 to 100 step 10 bound to home.brightness.',
    state: { home: { lights: true, brightness: 70 } },
    actions: [],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Smart Home' },
        { type: 'toggle', label: 'Living Room Lights', bind: 'home.lights' },
        { type: 'slider', label: 'Brightness', bind: 'home.brightness', min: 0, max: 100, step: 10 },
      ],
    },
  },
  {
    req: 'I need a horizontal row with a "Query" input (placeholder "Search flights...", bound to flight.query), a "Cabin" dropdown with options Economy, Business, First bound to flight.cabin, and a "Find Flights" button that triggers searchFlights.',
    state: { flight: { query: '', cabin: 'Economy' } },
    actions: ['searchFlights'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'row',
      items: [
        { type: 'input', label: 'Query', placeholder: 'Search flights...', bind: 'flight.query' },
        { type: 'select', label: 'Cabin', bind: 'flight.cabin', options: ['Economy', 'Business', 'First'] },
        { type: 'button', label: 'Find Flights', action: 'searchFlights' },
      ],
    },
  },
  {
    req: 'Put together a card with a "Quick Deploy" heading, a "Branch" input bound to ci.branch, a "Run Tests" toggle bound to ci.runTests, and a strong "Deploy" button running deployNow.',
    state: { ci: { branch: 'main', runTests: true } },
    actions: ['deployNow'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'card',
      items: [
        { type: 'heading', text: 'Quick Deploy' },
        { type: 'input', label: 'Branch', bind: 'ci.branch' },
        { type: 'toggle', label: 'Run Tests', bind: 'ci.runTests' },
        { type: 'button', label: 'Deploy', action: 'deployNow', variant: 'strong' },
      ],
    },
  },
  {
    req: 'Build a column layout: first a "Music EQ" heading, then a card titled "Levels" with a "Bass" slider (0 to 10, bound to eq.bass) and a "Treble" slider (0 to 10, bound to eq.treble), and at the bottom a "Reset EQ" button triggering resetEq.',
    state: { eq: { bass: 5, treble: 6 } },
    actions: ['resetEq'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Music EQ' },
        {
          type: 'card', title: 'Levels',
          items: [
            { type: 'slider', label: 'Bass', bind: 'eq.bass', min: 0, max: 10 },
            { type: 'slider', label: 'Treble', bind: 'eq.treble', min: 0, max: 10 },
          ],
        },
        { type: 'button', label: 'Reset EQ', action: 'resetEq' },
      ],
    },
  },
  {
    req: 'Show a grid containing a "Customer" input (placeholder "Name or ID", bound to crm.customer), a "Stage" select with options Lead, Qualified, Won bound to crm.stage, a "VIP Only" toggle bound to crm.vip, and a "Filter" button triggering applyCrm.',
    state: { crm: { customer: '', stage: 'Lead', vip: false } },
    actions: ['applyCrm'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'grid',
      items: [
        { type: 'input', label: 'Customer', placeholder: 'Name or ID', bind: 'crm.customer' },
        { type: 'select', label: 'Stage', bind: 'crm.stage', options: ['Lead', 'Qualified', 'Won'] },
        { type: 'toggle', label: 'VIP Only', bind: 'crm.vip' },
        { type: 'button', label: 'Filter', action: 'applyCrm' },
      ],
    },
  },
  {
    req: 'Create a column with a "Photo Export" heading, a quiet text "Configure output quality.", a "Format" dropdown (options PNG, JPEG, WebP, bound to photo.format), a "Quality" slider (10 to 100, step 5, bound to photo.quality), and a row holding a "Cancel" button (action cancelExport) and an "Export" button (action startExport, variant strong).',
    state: { photo: { format: 'PNG', quality: 85 } },
    actions: ['cancelExport', 'startExport'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Photo Export' },
        { type: 'text', text: 'Configure output quality.', variant: 'quiet' },
        { type: 'select', label: 'Format', bind: 'photo.format', options: ['PNG', 'JPEG', 'WebP'] },
        { type: 'slider', label: 'Quality', bind: 'photo.quality', min: 10, max: 100, step: 5 },
        {
          type: 'row',
          items: [
            { type: 'button', label: 'Cancel', action: 'cancelExport' },
            { type: 'button', label: 'Export', action: 'startExport', variant: 'strong' },
          ],
        },
      ],
    },
  },
  {
    req: 'Column view with two cards: first card titled "Alert Rule" having a "Metric" input bound to alert.metric and a "Threshold" slider from 1 to 100 bound to alert.threshold; second card titled "Delivery" having a "Channel" select with options Slack, Email, PagerDuty bound to alert.channel and a "Save Rule" button triggering saveAlert.',
    state: { alert: { metric: 'cpu', threshold: 80, channel: 'Slack' } },
    actions: ['saveAlert'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        {
          type: 'card', title: 'Alert Rule',
          items: [
            { type: 'input', label: 'Metric', bind: 'alert.metric' },
            { type: 'slider', label: 'Threshold', bind: 'alert.threshold', min: 1, max: 100 },
          ],
        },
        {
          type: 'card', title: 'Delivery',
          items: [
            { type: 'select', label: 'Channel', bind: 'alert.channel', options: ['Slack', 'Email', 'PagerDuty'] },
            { type: 'button', label: 'Save Rule', action: 'saveAlert' },
          ],
        },
      ],
    },
  },
  {
    req: 'Set up a compact card with a "Budget Cap" heading, a "Monthly Limit" slider (100 to 5000, step 100, bound to budget.cap), a "Hard Stop" toggle bound to budget.hardStop, and a "Update Cap" button triggering updateBudget.',
    state: { budget: { cap: 1000, hardStop: false } },
    actions: ['updateBudget'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'card',
      items: [
        { type: 'heading', text: 'Budget Cap' },
        { type: 'slider', label: 'Monthly Limit', bind: 'budget.cap', min: 100, max: 5000, step: 100 },
        { type: 'toggle', label: 'Hard Stop', bind: 'budget.hardStop' },
        { type: 'button', label: 'Update Cap', action: 'updateBudget' },
      ],
    },
  },
];

async function main() {
  const outDir = resolve('artifacts/datasets/satsuki-dsl');
  await mkdir(outDir, { recursive: true });
  const rows = [];

  // Create cases
  CREATE_SPECS.forEach((spec, idx) => {
    const context = { state: spec.state, actions: [...spec.actions].sort() };
    const codec = makeCodec(context);
    const target = codec.serialize(spec.plan);
    codec.parse(target);
    const compiled = codec.compile(target, {
      state: context.state,
      data: {},
      actions: Object.fromEntries(context.actions.map((a) => [a, () => {}])),
    });
    rows.push({
      id: `hb-cr-${idx}`,
      kind: 'create',
      context,
      request: spec.req,
      target,
      messages: buildSatsukiMessages({ request: spec.req, state: context.state, actions: context.actions }),
    });

    // Also derive 2 natural ID-free edit cases from each compiled scene!
    const scene = compiled.transaction.spec;
    const children = scene.root.children ?? [];
    const heading = children.find((c) => c.type === 'heading');
    if (heading) {
      const editCtx = { state: structuredClone(context.state), actions: [...context.actions], currentSpec: scene };
      const editCodec = makeCodec(editCtx);
      const nextTitle = `${heading.text} Pro`;
      const editPlan = {
        version: 'satsuki-compact-plan/1',
        outcome: 'edit',
        actions: [{ action: 'set', target: { id: heading.id }, props: { text: nextTitle } }],
      };
      const editTarget = editCodec.serialize(editPlan);
      editCodec.compile(editTarget, {
        state: editCtx.state,
        data: {},
        actions: Object.fromEntries(editCtx.actions.map((a) => [a, () => {}])),
        currentSpec: scene,
      });
      const editReq = `Change the heading "${heading.text}" to "${nextTitle}".`;
      rows.push({
        id: `hb-ed-set-${idx}`,
        kind: 'edit',
        editOp: 'set',
        context: editCtx,
        request: editReq,
        target: editTarget,
        messages: buildSatsukiMessages({ request: editReq, state: editCtx.state, actions: editCtx.actions, currentSpec: scene }),
      });
    }

    const lastBtn = [...children].reverse().find((c) => c.type === 'button');
    if (lastBtn && children.length > 1) {
      const editCtx = { state: structuredClone(context.state), actions: [...context.actions], currentSpec: scene };
      const editCodec = makeCodec(editCtx);
      const editPlan = {
        version: 'satsuki-compact-plan/1',
        outcome: 'edit',
        actions: [{ action: 'remove', target: { id: lastBtn.id } }],
      };
      const editTarget = editCodec.serialize(editPlan);
      editCodec.compile(editTarget, {
        state: editCtx.state,
        data: {},
        actions: Object.fromEntries(editCtx.actions.map((a) => [a, () => {}])),
        currentSpec: scene,
      });
      const editReq = `Remove the "${lastBtn.label}" button.`;
      rows.push({
        id: `hb-ed-rem-${idx}`,
        kind: 'edit',
        editOp: 'remove',
        context: editCtx,
        request: editReq,
        target: editTarget,
        messages: buildSatsukiMessages({ request: editReq, state: editCtx.state, actions: editCtx.actions, currentSpec: scene }),
      });
    }
  });

  // Add 4 natural unsupported requests
  const unsup = [
    'Embed a YouTube video player right below the heading.',
    'Connect my Apple Pay wallet and charge $29.',
    'Add a real-time 3D globe showing server latency.',
    'Open the webcam and scan a barcode.',
  ];
  unsup.forEach((req, idx) => {
    const context = { state: {}, actions: [] };
    const codec = makeCodec(context);
    const target = codec.serialize({ version: 'satsuki-compact-plan/1', outcome: 'unsupported', reason: 'Requested capability is not supported.' });
    rows.push({
      id: `hb-un-${idx}`,
      kind: 'unsupported',
      context,
      request: req,
      target,
      messages: buildSatsukiMessages({ request: req, state: context.state, actions: context.actions }),
    });
  });

  const argv = process.argv.slice(2);
  let customOut = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && i + 1 < argv.length) customOut = argv[++i];
    else if (argv[i].startsWith('--out=')) customOut = argv[i].slice('--out='.length);
    else if (!argv[i].startsWith('-') && !customOut) customOut = argv[i];
  }
  const outPath = customOut ? resolve(customOut) : resolve(outDir, 'holdout_b_natural.jsonl');
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  console.log(`Wrote ${rows.length} natural out-of-distribution cases -> ${outPath}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
