// Holdout D: 40-case optimization-risk stress suite (rare OOD, symbols/Unicode/quotes/URLs, long-context edits, edit chains, unsupported, ambiguous).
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

function compileAndSerialize(context, plan) {
  const codec = makeCodec(context);
  const target = codec.serialize(plan);
  codec.parse(target);
  const compiled = codec.compile(target, {
    state: context.state ?? {},
    data: {},
    actions: Object.fromEntries((context.actions ?? []).map((a) => [a, () => {}])),
    ...(context.currentSpec ? { currentSpec: context.currentSpec } : {}),
  });
  return { target, compiled };
}

function makeCreateRow(id, category, spec) {
  const context = { state: spec.state, actions: [...spec.actions].sort() };
  const { target } = compileAndSerialize(context, spec.plan);
  return {
    id,
    kind: 'create',
    category,
    context,
    request: spec.req,
    target,
    messages: buildSatsukiMessages({ request: spec.req, state: context.state, actions: context.actions }),
  };
}

const RARE_CREATE_SPECS = [
  {
    req: 'Create a column with a "Kubernetes CronJob" heading, a "Schedule" input (placeholder "0 * * * *", bound to k8s.schedule), a "Concurrency" select with options Allow, Forbid, Replace bound to k8s.policy, a "Suspend Job" toggle bound to k8s.suspend, and a strong "Apply Manifest" button triggering applyManifest.',
    state: { k8s: { schedule: '*/5 * * * *', policy: 'Forbid', suspend: false } },
    actions: ['applyManifest'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Kubernetes CronJob' },
        { type: 'input', label: 'Schedule', placeholder: '0 * * * *', bind: 'k8s.schedule' },
        { type: 'select', label: 'Concurrency', bind: 'k8s.policy', options: ['Allow', 'Forbid', 'Replace'] },
        { type: 'toggle', label: 'Suspend Job', bind: 'k8s.suspend' },
        { type: 'button', label: 'Apply Manifest', action: 'applyManifest', variant: 'strong' },
      ],
    },
  },
  {
    req: 'Make a card titled "Biopsy Triage" containing a "Specimen ID" input bound to patho.specimen, an "Urgency" select (Routine, Urgent, Stat) bound to patho.urgency, a "Frozen Section" toggle bound to patho.frozen, and a "Route Sample" button triggering routeSample.',
    state: { patho: { specimen: '', urgency: 'Routine', frozen: false } },
    actions: ['routeSample'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'card',
      items: [
        { type: 'heading', text: 'Biopsy Triage' },
        { type: 'input', label: 'Specimen ID', bind: 'patho.specimen' },
        { type: 'select', label: 'Urgency', bind: 'patho.urgency', options: ['Routine', 'Urgent', 'Stat'] },
        { type: 'toggle', label: 'Frozen Section', bind: 'patho.frozen' },
        { type: 'button', label: 'Route Sample', action: 'routeSample' },
      ],
    },
  },
  {
    req: 'Build a grid with a "PostgreSQL VACUUM" heading, a "Target Table" input bound to pg.table, a "Cost Limit" slider from 100 to 2000 step 100 bound to pg.costLimit, an "Analyze" toggle bound to pg.analyze, and a "Run Vacuum" button triggering runVacuum.',
    state: { pg: { table: 'events', costLimit: 400, analyze: true } },
    actions: ['runVacuum'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'grid',
      items: [
        { type: 'heading', text: 'PostgreSQL VACUUM' },
        { type: 'input', label: 'Target Table', bind: 'pg.table' },
        { type: 'slider', label: 'Cost Limit', bind: 'pg.costLimit', min: 100, max: 2000, step: 100 },
        { type: 'toggle', label: 'Analyze', bind: 'pg.analyze' },
        { type: 'button', label: 'Run Vacuum', action: 'runVacuum' },
      ],
    },
  },
  {
    req: 'Create a dashboard with a "FPGA Bitstream" heading, a "Clock MHz" slider (50 to 450, step 25, bound to fpga.clockMhz), a "Timing Closure" toggle bound to fpga.timingClosure, and a strong "Synthesize" button triggering startSynthesis.',
    state: { fpga: { clockMhz: 200, timingClosure: true } },
    actions: ['startSynthesis'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'dashboard',
      items: [
        { type: 'heading', text: 'FPGA Bitstream' },
        { type: 'slider', label: 'Clock MHz', bind: 'fpga.clockMhz', min: 50, max: 450, step: 25 },
        { type: 'toggle', label: 'Timing Closure', bind: 'fpga.timingClosure' },
        { type: 'button', label: 'Synthesize', action: 'startSynthesis', variant: 'strong' },
      ],
    },
  },
  {
    req: 'Create a column with a "CRISPR Assay" heading, a "Guide RNA" input bound to crispr.grna, a "Nuclease" select with options Cas9, Cas12a, Cas13 bound to crispr.enzyme, and a "Queue Assay" button triggering queueAssay.',
    state: { crispr: { grna: '', enzyme: 'Cas9' } },
    actions: ['queueAssay'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'CRISPR Assay' },
        { type: 'input', label: 'Guide RNA', bind: 'crispr.grna' },
        { type: 'select', label: 'Nuclease', bind: 'crispr.enzyme', options: ['Cas9', 'Cas12a', 'Cas13'] },
        { type: 'button', label: 'Queue Assay', action: 'queueAssay' },
      ],
    },
  },
  {
    req: 'Make a row with an "OAuth2 PKCE" heading, a "Client ID" input bound to oauth.clientId, a "Method" select (S256, Plain) bound to oauth.method, and a "Rotate Secret" button triggering rotateSecret.',
    state: { oauth: { clientId: 'web-spa', method: 'S256' } },
    actions: ['rotateSecret'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'row',
      items: [
        { type: 'heading', text: 'OAuth2 PKCE' },
        { type: 'input', label: 'Client ID', bind: 'oauth.clientId' },
        { type: 'select', label: 'Method', bind: 'oauth.method', options: ['S256', 'Plain'] },
        { type: 'button', label: 'Rotate Secret', action: 'rotateSecret' },
      ],
    },
  },
  {
    req: 'Create a column with a "Terraform Drift" heading, a card titled "State Lock" holding a "Workspace" input bound to tf.workspace and an "Auto Refresh" toggle bound to tf.refresh, plus a quiet "Plan Only" button triggering runTfPlan.',
    state: { tf: { workspace: 'prod-eu', refresh: true } },
    actions: ['runTfPlan'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Terraform Drift' },
        {
          type: 'card', title: 'State Lock',
          items: [
            { type: 'input', label: 'Workspace', bind: 'tf.workspace' },
            { type: 'toggle', label: 'Auto Refresh', bind: 'tf.refresh' },
          ],
        },
        { type: 'button', label: 'Plan Only', action: 'runTfPlan', variant: 'quiet' },
      ],
    },
  },
  {
    req: 'Create a column with a "Shader Pipeline" heading, a "Workgroup Size" select (64, 128, 256) bound to wgsl.wgSize, a "Subgroups" toggle bound to wgsl.subgroups, and a "Recompile" button triggering recompileShaders.',
    state: { wgsl: { wgSize: '128', subgroups: true } },
    actions: ['recompileShaders'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Shader Pipeline' },
        { type: 'select', label: 'Workgroup Size', bind: 'wgsl.wgSize', options: ['64', '128', '256'] },
        { type: 'toggle', label: 'Subgroups', bind: 'wgsl.subgroups' },
        { type: 'button', label: 'Recompile', action: 'recompileShaders' },
      ],
    },
  },
  {
    req: 'Create a card with an "NVMe SMART" heading, a "Namespace" input bound to nvme.ns, a "Temp Alert" slider from 40 to 90 step 5 bound to nvme.tempAlert, and a "Poll Drive" button triggering pollNvme.',
    state: { nvme: { ns: '/dev/nvme0n1', tempAlert: 70 } },
    actions: ['pollNvme'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'card',
      items: [
        { type: 'heading', text: 'NVMe SMART' },
        { type: 'input', label: 'Namespace', bind: 'nvme.ns' },
        { type: 'slider', label: 'Temp Alert', bind: 'nvme.tempAlert', min: 40, max: 90, step: 5 },
        { type: 'button', label: 'Poll Drive', action: 'pollNvme' },
      ],
    },
  },
  {
    req: 'Build a column with an "MQTT Broker" heading, a "Topic Filter" input bound to mqtt.topic, a "QoS" select with options 0, 1, 2 bound to mqtt.qos, a "Retain" toggle bound to mqtt.retain, and a "Reconnect" button triggering reconnectMqtt.',
    state: { mqtt: { topic: 'sensors/#', qos: '1', retain: false } },
    actions: ['reconnectMqtt'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'MQTT Broker' },
        { type: 'input', label: 'Topic Filter', bind: 'mqtt.topic' },
        { type: 'select', label: 'QoS', bind: 'mqtt.qos', options: ['0', '1', '2'] },
        { type: 'toggle', label: 'Retain', bind: 'mqtt.retain' },
        { type: 'button', label: 'Reconnect', action: 'reconnectMqtt' },
      ],
    },
  },
];

const SYMBOL_CREATE_SPECS = [
  {
    req: 'Create a column with a "€49.99 / mo" heading, a quiet text "VAT included for EU billing.", and a strong "Subscribe" button triggering startBilling.',
    state: {},
    actions: ['startBilling'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: '€49.99 / mo' },
        { type: 'text', text: 'VAT included for EU billing.', variant: 'quiet' },
        { type: 'button', label: 'Subscribe', action: 'startBilling', variant: 'strong' },
      ],
    },
  },
  {
    req: 'Create a card with a "Temp (°C)" heading, a "Target °C" slider from -20 to 40 step 2 bound to hvac.targetC, and an "Eco Mode" toggle bound to hvac.eco.',
    state: { hvac: { targetC: 21, eco: true } },
    actions: [],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'card',
      items: [
        { type: 'heading', text: 'Temp (°C)' },
        { type: 'slider', label: 'Target °C', bind: 'hvac.targetC', min: -20, max: 40, step: 2 },
        { type: 'toggle', label: 'Eco Mode', bind: 'hvac.eco' },
      ],
    },
  },
  {
    req: 'Make a column with an "SLA 99.95%" heading, a "Ratio 16:9" select (16:9, 4:3, 21:9) bound to stream.ratio, and a "Latency <= 12ms" toggle bound to stream.lowLatency.',
    state: { stream: { ratio: '16:9', lowLatency: true } },
    actions: [],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'SLA 99.95%' },
        { type: 'select', label: 'Ratio 16:9', bind: 'stream.ratio', options: ['16:9', '4:3', '21:9'] },
        { type: 'toggle', label: 'Latency <= 12ms', bind: 'stream.lowLatency' },
      ],
    },
  },
  {
    req: 'Create a column with a "Confirmation" heading, a text showing Click "Confirm" to apply changes., and a "Confirm" button triggering confirmChange.',
    state: {},
    actions: ['confirmChange'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Confirmation' },
        { type: 'text', text: 'Click "Confirm" to apply changes.' },
        { type: 'button', label: 'Confirm', action: 'confirmChange' },
      ],
    },
  },
  {
    req: 'Create a column with a "Webhook Target" heading, an "Endpoint URL" input (placeholder "https://api.example.com/v2/hooks?env=prod", bound to hook.url), and a "Test Hook" button triggering testHook.',
    state: { hook: { url: '' } },
    actions: ['testHook'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Webhook Target' },
        { type: 'input', label: 'Endpoint URL', placeholder: 'https://api.example.com/v2/hooks?env=prod', bind: 'hook.url' },
        { type: 'button', label: 'Test Hook', action: 'testHook' },
      ],
    },
  },
  {
    req: 'Make a card with an "Account #9048172635" heading, a "Trace ID" input (placeholder "9048172635-0042", bound to acct.trace), and a "Verify" button triggering verifyAcct.',
    state: { acct: { trace: '' } },
    actions: ['verifyAcct'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'card',
      items: [
        { type: 'heading', text: 'Account #9048172635' },
        { type: 'input', label: 'Trace ID', placeholder: '9048172635-0042', bind: 'acct.trace' },
        { type: 'button', label: 'Verify', action: 'verifyAcct' },
      ],
    },
  },
  {
    req: 'Create a column with a "Café Résumé" heading, a text "Status ✓ Ready", and a "Naïve Bayes" toggle bound to ml.naiveBayes.',
    state: { ml: { naiveBayes: false } },
    actions: [],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Café Résumé' },
        { type: 'text', text: 'Status ✓ Ready' },
        { type: 'toggle', label: 'Naïve Bayes', bind: 'ml.naiveBayes' },
      ],
    },
  },
  {
    req: 'Create a row with an "Alerts 🔔" heading, a "Mute All" toggle bound to notify.mute, and a "Ping" button triggering sendPing.',
    state: { notify: { mute: false } },
    actions: ['sendPing'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'row',
      items: [
        { type: 'heading', text: 'Alerts 🔔' },
        { type: 'toggle', label: 'Mute All', bind: 'notify.mute' },
        { type: 'button', label: 'Ping', action: 'sendPing' },
      ],
    },
  },
];

function walkNodes(node, parentId = null, out = []) {
  out.push({ node, parentId });
  for (const child of node.children ?? []) {
    walkNodes(child, node.id, out);
  }
  return out;
}

function makeEditRow({ id, category, editOp, context, request, plan }) {
  const { target, compiled } = compileAndSerialize(context, plan);
  return {
    row: {
      id,
      kind: 'edit',
      category,
      editOp,
      context,
      request,
      target,
      messages: buildSatsukiMessages({
        request,
        state: context.state,
        actions: context.actions,
        currentSpec: context.currentSpec,
      }),
    },
    nextScene: compiled.transaction.spec,
  };
}

function buildLongContextEditRows() {
  const rows = [];

  // Scene A: 14 nodes (2 cards + nested row)
  const ctxA = {
    state: {
      cluster: { region: 'eu-central-1', maxPods: 32, autoscale: true, imageTag: 'v4.2.1' },
      deploy: { strategy: 'Canary', canaryPct: 20, dryRun: false },
    },
    actions: ['applyCluster', 'rollbackRelease', 'runPreflight'],
  };
  const sceneAPlan = {
    version: 'satsuki-compact-plan/1',
    outcome: 'create',
    layout: 'column',
    items: [
      { type: 'heading', text: 'Cluster Control Plane' },
      { type: 'text', text: 'Manage regional compute and rollout policies.', variant: 'quiet' },
      {
        type: 'card',
        title: 'Capacity & Scaling',
        items: [
          { type: 'select', label: 'Region', bind: 'cluster.region', options: ['us-east-1', 'eu-central-1', 'ap-northeast-1'] },
          { type: 'slider', label: 'Max Pods', bind: 'cluster.maxPods', min: 4, max: 128, step: 4 },
          { type: 'toggle', label: 'Autoscale', bind: 'cluster.autoscale' },
          { type: 'input', label: 'Image Tag', placeholder: 'v4.x.y', bind: 'cluster.imageTag' },
        ],
      },
      {
        type: 'card',
        title: 'Rollout Guardrails',
        items: [
          { type: 'select', label: 'Strategy', bind: 'deploy.strategy', options: ['Rolling', 'Canary', 'BlueGreen'] },
          { type: 'slider', label: 'Canary %', bind: 'deploy.canaryPct', min: 5, max: 100, step: 5 },
          { type: 'toggle', label: 'Dry Run', bind: 'deploy.dryRun' },
          {
            type: 'row',
            items: [
              { type: 'button', label: 'Preflight', action: 'runPreflight', variant: 'quiet' },
              { type: 'button', label: 'Rollback', action: 'rollbackRelease' },
              { type: 'button', label: 'Apply Cluster', action: 'applyCluster', variant: 'strong' },
            ],
          },
        ],
      },
    ],
  };
  const sceneA = compileAndSerialize(ctxA, sceneAPlan).compiled.transaction.spec;
  const nodesA = walkNodes(sceneA.root);
  const byLabelA = (lbl) => nodesA.find((x) => (x.node.label ?? x.node.text ?? x.node.title) === lbl);

  // 0: set heading
  rows.push(makeEditRow({
    id: 'hd-edit-0',
    category: 'long_context_edit',
    editOp: 'set',
    context: { ...structuredClone(ctxA), currentSpec: sceneA },
    request: 'Change the heading "Cluster Control Plane" to "Production Control Plane".',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'set', target: { id: byLabelA('Cluster Control Plane').node.id }, props: { text: 'Production Control Plane' } }],
    },
  }).row);

  // 1: set slider max & step
  rows.push(makeEditRow({
    id: 'hd-edit-1',
    category: 'long_context_edit',
    editOp: 'set',
    context: { ...structuredClone(ctxA), currentSpec: sceneA },
    request: 'Update the "Max Pods" slider so max is 256 and step is 8.',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'set', target: { id: byLabelA('Max Pods').node.id }, props: { max: 256, step: 8 } }],
    },
  }).row);

  // 2: unset placeholder
  rows.push(makeEditRow({
    id: 'hd-edit-2',
    category: 'long_context_edit',
    editOp: 'unset',
    context: { ...structuredClone(ctxA), currentSpec: sceneA },
    request: 'Remove the placeholder from the "Image Tag" input.',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'unset', target: { id: byLabelA('Image Tag').node.id }, properties: ['placeholder'] }],
    },
  }).row);

  // 3: add button with afterId inside nested row
  const rowNodeA = nodesA.find((x) => x.node.type === 'row').node;
  const preflightBtn = byLabelA('Preflight').node;
  rows.push(makeEditRow({
    id: 'hd-edit-3',
    category: 'long_context_edit',
    editOp: 'add',
    context: { state: structuredClone(ctxA.state), actions: [...ctxA.actions, 'pauseRollout'].sort(), currentSpec: sceneA },
    request: `Add a "Pause" button (action pauseRollout) after ${preflightBtn.id} inside ${rowNodeA.id}.`,
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'add', parent: { id: rowNodeA.id }, afterId: preflightBtn.id, items: [{ type: 'button', label: 'Pause', action: 'pauseRollout' }] }],
    },
  }).row);

  // 4: remove nested button
  rows.push(makeEditRow({
    id: 'hd-edit-4',
    category: 'long_context_edit',
    editOp: 'remove',
    context: { ...structuredClone(ctxA), currentSpec: sceneA },
    request: 'Remove the "Rollback" button and keep everything else unchanged.',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'remove', target: { id: byLabelA('Rollback').node.id } }],
    },
  }).row);

  // Scene B: 14 nodes (observability & alert workbench)
  const ctxB = {
    state: {
      obs: { service: 'checkout-api', window: '1h', p99Budget: 120, dedup: true },
      alert: { channel: 'PagerDuty', minSeverity: 'High', muteNonProd: true },
    },
    actions: ['saveAlertPolicy', 'testWebhook', 'resetThresholds'],
  };
  const sceneBPlan = {
    version: 'satsuki-compact-plan/1',
    outcome: 'create',
    layout: 'column',
    items: [
      { type: 'heading', text: 'SLO Alert Workbench' },
      {
        type: 'card',
        title: 'Latency Budget',
        items: [
          { type: 'input', label: 'Service Name', placeholder: 'service-slug', bind: 'obs.service' },
          { type: 'select', label: 'Window', bind: 'obs.window', options: ['15m', '1h', '6h', '24h'] },
          { type: 'slider', label: 'P99 Budget ms', bind: 'obs.p99Budget', min: 20, max: 500, step: 10 },
          { type: 'toggle', label: 'Deduplicate', bind: 'obs.dedup' },
        ],
      },
      {
        type: 'card',
        title: 'Routing Policy',
        items: [
          { type: 'select', label: 'Channel', bind: 'alert.channel', options: ['Slack', 'PagerDuty', 'Opsgenie'] },
          { type: 'select', label: 'Min Severity', bind: 'alert.minSeverity', options: ['Low', 'Medium', 'High', 'Critical'] },
          { type: 'toggle', label: 'Mute Non-Prod', bind: 'alert.muteNonProd' },
          { type: 'button', label: 'Test Webhook', action: 'testWebhook', variant: 'quiet' },
          { type: 'button', label: 'Reset Thresholds', action: 'resetThresholds' },
          { type: 'button', label: 'Save Policy', action: 'saveAlertPolicy', variant: 'strong' },
        ],
      },
    ],
  };
  const sceneB = compileAndSerialize(ctxB, sceneBPlan).compiled.transaction.spec;
  const nodesB = walkNodes(sceneB.root);
  const byLabelB = (lbl) => nodesB.find((x) => (x.node.label ?? x.node.text ?? x.node.title) === lbl);
  const [cardLatency, cardRouting] = nodesB.filter((x) => x.node.type === 'card').map((x) => x.node);

  // 5: move control within card
  const dedupNode = byLabelB('Deduplicate').node;
  const serviceNode = byLabelB('Service Name').node;
  rows.push(makeEditRow({
    id: 'hd-edit-5',
    category: 'long_context_edit',
    editOp: 'move',
    context: { ...structuredClone(ctxB), currentSpec: sceneB },
    request: `Move the "Deduplicate" toggle before ${serviceNode.id} in ${cardLatency.id}.`,
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'move', target: { id: dedupNode.id }, parent: { id: cardLatency.id }, beforeId: serviceNode.id }],
    },
  }).row);

  // 6: replace control
  const muteNode = byLabelB('Mute Non-Prod').node;
  rows.push(makeEditRow({
    id: 'hd-edit-6',
    category: 'long_context_edit',
    editOp: 'replace',
    context: { state: { ...structuredClone(ctxB.state), alert: { ...ctxB.state.alert, quietHours: false } }, actions: [...ctxB.actions], currentSpec: sceneB },
    request: `Replace the "Mute Non-Prod" toggle with a "Quiet Hours" toggle bound to alert.quietHours.`,
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'replace', target: { id: muteNode.id }, item: { type: 'toggle', label: 'Quiet Hours', bind: 'alert.quietHours' } }],
    },
  }).row);

  // 7: unset variant on button
  rows.push(makeEditRow({
    id: 'hd-edit-7',
    category: 'long_context_edit',
    editOp: 'unset',
    context: { ...structuredClone(ctxB), currentSpec: sceneB },
    request: 'Remove the variant from the "Test Webhook" button.',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'unset', target: { id: byLabelB('Test Webhook').node.id }, properties: ['variant'] }],
    },
  }).row);

  // 8: add slider inside Routing Policy card
  rows.push(makeEditRow({
    id: 'hd-edit-8',
    category: 'long_context_edit',
    editOp: 'add',
    context: { state: { ...structuredClone(ctxB.state), alert: { ...ctxB.state.alert, cooldownMin: 15 } }, actions: [...ctxB.actions], currentSpec: sceneB },
    request: `Add a "Cooldown Min" slider from 5 to 60 step 5 bound to alert.cooldownMin inside ${cardRouting.id}.`,
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'add', parent: { id: cardRouting.id }, items: [{ type: 'slider', label: 'Cooldown Min', bind: 'alert.cooldownMin', min: 5, max: 60, step: 5 }] }],
    },
  }).row);

  // 9: set button label & variant
  rows.push(makeEditRow({
    id: 'hd-edit-9',
    category: 'long_context_edit',
    editOp: 'set',
    context: { ...structuredClone(ctxB), currentSpec: sceneB },
    request: 'Rename the "Save Policy" button to "Publish Policy".',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'set', target: { id: byLabelB('Save Policy').node.id }, props: { label: 'Publish Policy' } }],
    },
  }).row);

  return rows;
}

function buildEditChainRows() {
  const rows = [];
  const baseState = { release: { version: '2.4.0', canary: true, trafficPct: 25 } };
  const baseActions = ['dryRunRelease', 'approveRollout', 'abortRollout'];

  // Step 0: create
  const step0Spec = {
    req: 'Create a column with a "Release Gate" heading, a "Version" input bound to release.version, a "Canary" toggle bound to release.canary, a "Traffic %" slider from 0 to 100 step 5 bound to release.trafficPct, and buttons "Dry Run" (action dryRunRelease) and "Abort" (action abortRollout).',
    state: structuredClone(baseState),
    actions: ['dryRunRelease', 'abortRollout'],
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
      items: [
        { type: 'heading', text: 'Release Gate' },
        { type: 'input', label: 'Version', bind: 'release.version' },
        { type: 'toggle', label: 'Canary', bind: 'release.canary' },
        { type: 'slider', label: 'Traffic %', bind: 'release.trafficPct', min: 0, max: 100, step: 5 },
        { type: 'button', label: 'Dry Run', action: 'dryRunRelease' },
        { type: 'button', label: 'Abort', action: 'abortRollout' },
      ],
    },
  };
  const step0Row = makeCreateRow('hd-chain-0', 'edit_chain', step0Spec);
  rows.push(step0Row);

  let curScene = compileAndSerialize(step0Row.context, step0Spec.plan).compiled.transaction.spec;
  const findByLabel = (scene, text) => walkNodes(scene.root).find((x) => (x.node.label ?? x.node.text) === text)?.node;

  // Step 1: rename heading on step 0 scene
  const step1 = makeEditRow({
    id: 'hd-chain-1',
    category: 'edit_chain',
    editOp: 'set',
    context: { state: structuredClone(baseState), actions: [...step0Row.context.actions], currentSpec: curScene },
    request: 'Change the heading "Release Gate" to "Release Gate v2".',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'set', target: { id: findByLabel(curScene, 'Release Gate').id }, props: { text: 'Release Gate v2' } }],
    },
  });
  rows.push(step1.row);
  curScene = step1.nextScene;

  // Step 2: add strong button on step 1 scene
  const step2 = makeEditRow({
    id: 'hd-chain-2',
    category: 'edit_chain',
    editOp: 'add',
    context: { state: structuredClone(baseState), actions: [...baseActions].sort(), currentSpec: curScene },
    request: `Add a strong "Approve Rollout" button (action approveRollout) to ${curScene.root.id}.`,
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'add', parent: { id: curScene.root.id }, items: [{ type: 'button', label: 'Approve Rollout', action: 'approveRollout', variant: 'strong' }] }],
    },
  });
  rows.push(step2.row);
  curScene = step2.nextScene;

  // Step 3: remove Abort button on step 2 scene
  const step3 = makeEditRow({
    id: 'hd-chain-3',
    category: 'edit_chain',
    editOp: 'remove',
    context: { state: structuredClone(baseState), actions: [...baseActions].sort(), currentSpec: curScene },
    request: 'Remove the "Abort" button.',
    plan: {
      version: 'satsuki-compact-plan/1', outcome: 'edit',
      actions: [{ action: 'remove', target: { id: findByLabel(curScene, 'Abort').id } }],
    },
  });
  rows.push(step3.row);
  return rows;
}

function buildUnsupportedRows() {
  const cases = [
    { req: 'Render a WebGL shader graph with a "Bloom" post-processing pass.', reason: 'WebGL shader graph rendering is not supported by the available components.' },
    { req: 'Charge €199.00 via SEPA Direct Debit and emit a PDF receipt.', reason: 'Payment charging and PDF generation are not available in the supplied actions.' },
    { req: 'Stream live RTSP drone telemetry video inside a card.', reason: 'Live RTSP video streaming is not supported by the available components.' },
    { req: 'Open a local SSH terminal to run kubectl logs.', reason: 'Interactive SSH terminal execution is not supported.' },
  ];
  return cases.map((c, idx) => {
    const context = { state: { 'filters.query': '' }, actions: ['applyFilters'] };
    const { target } = compileAndSerialize(context, { version: 'satsuki-compact-plan/1', outcome: 'unsupported', reason: c.reason });
    return {
      id: `hd-un-${idx}`,
      kind: 'unsupported',
      category: 'tricky_unsupported',
      context,
      request: c.req,
      target,
      messages: buildSatsukiMessages({ request: c.req, state: context.state, actions: context.actions }),
    };
  });
}

function buildAmbiguousRows() {
  const specs = [
    {
      pairPlan: {
        version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'row',
        items: [
          { type: 'button', label: 'Apply', action: 'applyPrimary' },
          { type: 'button', label: 'Apply', action: 'applySecondary' },
        ],
      },
      state: {},
      actions: ['applyPrimary', 'applySecondary'],
      req: 'Rename the Apply button to Submit.',
      itemLabel: 'Apply button',
    },
    {
      pairPlan: {
        version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
        items: [
          { type: 'slider', label: 'Threshold', bind: 'a.threshold', min: 0, max: 100 },
          { type: 'slider', label: 'Threshold', bind: 'b.threshold', min: 0, max: 100 },
        ],
      },
      state: { a: { threshold: 20 }, b: { threshold: 80 } },
      actions: [],
      req: 'Remove the Threshold slider.',
      itemLabel: 'Threshold slider',
    },
    {
      pairPlan: {
        version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
        items: [
          { type: 'input', label: 'Token', bind: 'auth.primary' },
          { type: 'input', label: 'Token', bind: 'auth.backup' },
        ],
      },
      state: { auth: { primary: '', backup: '' } },
      actions: [],
      req: 'Rename the Token input to "API Key".',
      itemLabel: 'Token input',
    },
    {
      pairPlan: {
        version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
        items: [
          { type: 'toggle', label: 'Enabled', bind: 'svc.a' },
          { type: 'toggle', label: 'Enabled', bind: 'svc.b' },
          { type: 'toggle', label: 'Enabled', bind: 'svc.c' },
        ],
      },
      state: { svc: { a: true, b: false, c: true } },
      actions: [],
      req: 'Change the Enabled toggle label to "Active".',
      itemLabel: 'Enabled toggle',
    },
  ];

  return specs.map((s, idx) => {
    const baseCtx = { state: s.state, actions: [...s.actions].sort() };
    const scene = compileAndSerialize(baseCtx, s.pairPlan).compiled.transaction.spec;
    const ids = scene.root.children.map((c) => c.id);
    const context = { state: s.state, actions: [...s.actions].sort(), candidateIds: ids, currentSpec: scene };
    const question = `Which ${s.itemLabel} should I update?`;
    const { target } = compileAndSerialize(context, {
      version: 'satsuki-compact-plan/1',
      outcome: 'ambiguous',
      question,
      candidates: ids,
    });
    return {
      id: `hd-am-${idx}`,
      kind: 'ambiguous',
      category: 'ambiguous_dup',
      context,
      request: s.req,
      target,
      messages: buildSatsukiMessages({
        request: s.req,
        state: context.state,
        actions: context.actions,
        candidateIds: ids,
        currentSpec: scene,
      }),
    };
  });
}

async function main() {
  const argv = process.argv.slice(2);
  let customOut = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && i + 1 < argv.length) customOut = argv[++i];
    else if (argv[i].startsWith('--out=')) customOut = argv[i].slice('--out='.length);
    else if (!argv[i].startsWith('-') && !customOut) customOut = argv[i];
  }
  const outPath = customOut ? resolve(customOut) : resolve('artifacts/datasets/satsuki-dsl', 'holdout_d_stress.jsonl');
  await mkdir(dirname(outPath), { recursive: true });
  const rows = [
    ...RARE_CREATE_SPECS.map((s, i) => makeCreateRow(`hd-rare-${i}`, 'rare_domain', s)),
    ...SYMBOL_CREATE_SPECS.map((s, i) => makeCreateRow(`hd-sym-${i}`, 'symbols_unicode_quotes', s)),
    ...buildLongContextEditRows(),
    ...buildEditChainRows(),
    ...buildUnsupportedRows(),
    ...buildAmbiguousRows(),
  ];
  await writeFile(outPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  console.log(`Wrote ${rows.length} Holdout D stress cases -> ${outPath}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
