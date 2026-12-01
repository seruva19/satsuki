import { createSatsukiUi } from '../packages/facade/index.js';
import { buildCapabilitySnapshot, defaultCatalog, defaultPlanRecipes } from '../packages/facade/library/index.js';
import { createLineCodec } from '../packages/compiler/compiler/line-codec.js';
import { SATSUKI_QUALIFICATION, buildSatsukiMessages } from '../training/data/satsuki-vocab.mjs';

function makeCodecAndCompile(state, actions, currentSpec = undefined, plan = null) {
  const actionMap = Object.fromEntries((actions ?? []).map((a) => [a, () => {}]));
  const ctx = {
    state: structuredClone(state ?? {}),
    data: {},
    actions: actionMap,
    ...(currentSpec ? { currentSpec: structuredClone(currentSpec) } : {}),
  };
  const capabilities = buildCapabilitySnapshot({ ...ctx, catalog: defaultCatalog });
  const codec = createLineCodec({
    capabilities,
    recipes: defaultPlanRecipes,
    qualification: SATSUKI_QUALIFICATION,
  });
  if (!plan) return { ctx, codec };
  const source = codec.serialize(plan);
  const compiled = codec.compile(source, ctx);
  return { ctx, codec, compiled, source };
}

function walkNodes(node, out = []) {
  out.push(node);
  for (const ch of node.children ?? []) walkNodes(ch, out);
  return out;
}

function buildFixtures() {
  const shortState = { filters: { query: '', status: 'All', minScore: 70, inStock: true } };
  const shortActions = ['applyFilters', 'resetFilters'];
  const shortScene = makeCodecAndCompile(shortState, shortActions, undefined, {
    version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
    items: [
      { type: 'heading', text: 'Filter Workspace' },
      { type: 'input', label: 'Search', placeholder: 'Type keywords...', bind: 'filters.query' },
      { type: 'slider', label: 'Min Score', bind: 'filters.minScore', min: 0, max: 100, step: 5 },
      { type: 'button', label: 'Reset', action: 'resetFilters' },
    ],
  }).compiled.transaction.spec;

  const logState = { ci: { branch: 'main', runTests: true } };
  const logActions = ['deployNow', 'resetFilters'];
  const logScene = makeCodecAndCompile(logState, logActions, undefined, {
    version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
    items: [
      { type: 'heading', text: 'Log Explorer' },
      { type: 'input', label: 'Branch', bind: 'ci.branch' },
      { type: 'toggle', label: 'Run Tests', bind: 'ci.runTests' },
    ],
  }).compiled.transaction.spec;

  const longState = {
    cluster: { region: 'eu-central-1', maxPods: 32, autoscale: true, imageTag: 'v4.2.1' },
    deploy: { strategy: 'Canary', canaryPct: 20, dryRun: false },
  };
  const longActions = ['applyCluster', 'rollbackRelease', 'runPreflight'];
  const longScene = makeCodecAndCompile(longState, longActions, undefined, {
    version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'column',
    items: [
      { type: 'heading', text: 'Cluster Control Plane' },
      { type: 'text', text: 'Manage regional compute and rollout policies.', variant: 'quiet' },
      {
        type: 'card', title: 'Capacity & Scaling',
        items: [
          { type: 'select', label: 'Region', bind: 'cluster.region', options: ['us-east-1', 'eu-central-1', 'ap-northeast-1'] },
          { type: 'slider', label: 'Max Pods', bind: 'cluster.maxPods', min: 4, max: 128, step: 4 },
          { type: 'toggle', label: 'Autoscale', bind: 'cluster.autoscale' },
          { type: 'input', label: 'Image Tag', placeholder: 'v4.x.y', bind: 'cluster.imageTag' },
        ],
      },
      {
        type: 'card', title: 'Rollout Guardrails',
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
  }).compiled.transaction.spec;

  const dupState = {};
  const dupActions = ['applyPrimary', 'applySecondary'];
  const dupScene = makeCodecAndCompile(dupState, dupActions, undefined, {
    version: 'satsuki-compact-plan/1', outcome: 'create', layout: 'row',
    items: [
      { type: 'button', label: 'Apply', action: 'applyPrimary' },
      { type: 'button', label: 'Apply', action: 'applySecondary' },
    ],
  }).compiled.transaction.spec;
  const dupIds = walkNodes(dupScene.root).filter((n) => n.type === 'button').map((n) => n.id);

  return {
    shortState, shortActions, shortScene,
    logState, logActions, logScene,
    longState, longActions, longScene,
    dupState, dupActions, dupScene, dupIds,
  };
}

const FIX = buildFixtures();

export const BENCH_CASES = [
  {
    id: 'create_long',
    group: 'create',
    prefillBucket: 'short',
    request: 'Create a column UI with a "Filter Workspace" heading, a "Search" text input (placeholder "Type keywords...", bound to filters.query), a "Status" dropdown (options All, Open, Pending, Closed, bound to filters.status), a "Min Score" slider (0 to 100, step 5, bound to filters.minScore), an "In Stock Only" toggle (bound to filters.inStock), a strong "Apply Filters" button (action applyFilters), and a "Reset" button (action resetFilters).',
    state: FIX.shortState,
    actions: FIX.shortActions,
  },
  {
    id: 'create_nested',
    group: 'create',
    prefillBucket: 'short',
    request: 'Create a column with a "Music EQ" heading, a card titled "Levels" containing a "Bass" slider (0 to 10, bound to eq.bass) and a "Treble" slider (0 to 10, bound to eq.treble), and a "Reset EQ" button triggering resetEq.',
    state: { eq: { bass: 5, treble: 6 } },
    actions: ['resetEq'],
  },
  {
    id: 'create_terse',
    group: 'create',
    prefillBucket: 'short',
    request: 'three buttons and one slider',
    state: FIX.shortState,
    actions: ['applyFilters', 'resetFilters', 'exportCsv'],
  },
  {
    id: 'create_rare_unicode',
    group: 'create',
    prefillBucket: 'short',
    request: 'Create a column with a "Kubernetes CronJob" heading, a text "SLA 99.95% · Café Résumé", an "Endpoint URL" input (placeholder "https://api.example.com/v2/hooks", bound to k8s.url), and a strong "Apply Manifest" button triggering applyManifest.',
    state: { k8s: { url: '' } },
    actions: ['applyManifest'],
  },
  {
    id: 'edit_short_set',
    group: 'edit',
    prefillBucket: 'short',
    request: 'Change the heading "Filter Workspace" to "Catalog Search".',
    state: FIX.shortState,
    actions: FIX.shortActions,
    currentSpec: FIX.shortScene,
  },
  {
    id: 'edit_short_remove',
    group: 'edit',
    prefillBucket: 'short',
    request: 'Remove the "Reset" button.',
    state: FIX.shortState,
    actions: FIX.shortActions,
    currentSpec: FIX.shortScene,
  },
  {
    id: 'edit_short_add_canary',
    group: 'edit',
    prefillBucket: 'short',
    request: 'Add a strong "Deploy Now" button (action deployNow) to the Log Explorer UI.',
    state: FIX.logState,
    actions: FIX.logActions,
    currentSpec: FIX.logScene,
  },
  {
    id: 'edit_long_ctx_set',
    group: 'edit',
    prefillBucket: 'long',
    request: 'Change the heading "Cluster Control Plane" to "Production Control Plane".',
    state: FIX.longState,
    actions: FIX.longActions,
    currentSpec: FIX.longScene,
  },
  {
    id: 'edit_long_ctx_remove',
    group: 'edit',
    prefillBucket: 'long',
    request: 'Remove the "Rollback" button and keep everything else unchanged.',
    state: FIX.longState,
    actions: FIX.longActions,
    currentSpec: FIX.longScene,
  },
  {
    id: 'unsupported_stop',
    group: 'unsupported',
    prefillBucket: 'short',
    request: 'Process a Stripe credit card payment directly in this form.',
    state: FIX.shortState,
    actions: FIX.shortActions,
  },
  {
    id: 'ambiguous_dup',
    group: 'ambiguous',
    prefillBucket: 'short',
    request: 'Rename the Apply button to Submit.',
    state: FIX.dupState,
    actions: FIX.dupActions,
    candidateIds: FIX.dupIds,
    currentSpec: FIX.dupScene,
  },
];

function createWorkerClient(workerUrl) {
  const worker = new Worker(workerUrl, { type: 'module' });
  let seq = 0;
  const pending = new Map();
  worker.onmessage = (event) => {
    const { id, type, payload } = event.data;
    if (type === 'progress' || type === 'chunk') return;
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (type === 'error') entry.reject(new Error(payload.message));
    else entry.resolve(payload);
  };
  worker.onerror = (err) => {
    for (const entry of pending.values()) entry.reject(new Error(err.message || 'Worker error'));
    pending.clear();
  };
  return {
    call: (type, payload) => {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, type, payload });
      });
    },
    terminate: () => worker.terminate(),
  };
}

async function sha256Hex(str) {
  const buf = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function statsFor(values) {
  const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!valid.length) return { count: 0, mean: null, p50: null, p95: null };
  const sorted = [...valid].sort((a, b) => a - b);
  const mean = +(valid.reduce((s, x) => s + x, 0) / valid.length).toFixed(2);
  const p = (q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((q / 100) * sorted.length) - 1))];
  return { count: valid.length, mean, p50: +p(50).toFixed(2), p95: +p(95).toFixed(2) };
}

function checkExtraTextAfterEnd(rawText) {
  const lines = rawText.trim().split(/\r?\n/);
  const endIdx = lines.indexOf('end');
  if (endIdx < 0) return true;
  return lines.slice(endIdx + 1).some((l) => l.trim().length > 0);
}

async function compileAndMeasure(text, { state, actions, currentSpec, ui = null }) {
  const normalized = text
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .join('\n');
  const extraTextAfterEnd = checkExtraTextAfterEnd(text);
  const c0 = performance.now();
  const actionMap = Object.fromEntries((actions ?? []).map((a) => [a, () => {}]));
  const ctx = {
    state: structuredClone(state ?? {}),
    data: {},
    actions: actionMap,
    ...(currentSpec ? { currentSpec: structuredClone(currentSpec) } : {}),
  };
  let parsed = null;
  let compiled = null;
  let compileError = null;
  let compileMs = 0;
  let commitMs = 0;
  try {
    const capabilities = buildCapabilitySnapshot({ ...ctx, catalog: defaultCatalog });
    const codec = createLineCodec({
      capabilities,
      recipes: defaultPlanRecipes,
      qualification: SATSUKI_QUALIFICATION,
    });
    parsed = codec.parse(normalized);
    compiled = codec.compile(normalized, ctx);
    compileMs = +(performance.now() - c0).toFixed(2);
    if (ui && compiled?.transaction) {
      const m0 = performance.now();
      ui.commitPrepared(compiled.transaction, ui.getRevisions());
      commitMs = +(performance.now() - m0).toFixed(2);
    }
  } catch (err) {
    compileMs = +(performance.now() - c0).toFixed(2);
    compileError = err?.message ?? String(err);
  }
  const irJson = compiled?.transaction?.spec ? JSON.stringify(compiled.transaction.spec) : JSON.stringify(parsed ?? normalized);
  const irHash = await sha256Hex(irJson);
  return {
    normalizedText: normalized,
    outcome: parsed?.outcome ?? null,
    compileOk: !compileError,
    compileError,
    extraTextAfterEnd,
    compileMs,
    commitMs,
    irHash,
    compiledSpec: compiled?.transaction?.spec ?? null,
  };
}

async function runChainCase(workerClient) {
  const targetEl = document.getElementById('bench-canvas');
  targetEl.innerHTML = '';
  const initialState = { release: { version: '2.4.0', canary: true, trafficPct: 25 } };
  const actions = ['dryRunRelease', 'approveRollout'];
  const actionMap = Object.fromEntries(actions.map((a) => [a, () => {}]));
  const chainUi = createSatsukiUi({
    target: targetEl,
    state: structuredClone(initialState),
    actions: actionMap,
  });

  const steps = [];
  let curSpec = null;

  const s0Req = 'Create a column with a "Release Gate" heading, a "Version" input bound to release.version, a "Canary" toggle bound to release.canary, a "Traffic %" slider (0 to 100, step 5, bound to release.trafficPct), and a "Dry Run" button (action dryRunRelease).';
  const r0 = await workerClient.call('generate', {
    messages: buildSatsukiMessages({ request: s0Req, state: chainUi.getState(), actions }),
    maxNewTokens: 256,
  });
  const c0 = await compileAndMeasure(r0.text, { state: chainUi.getState(), actions, ui: chainUi });
  curSpec = c0.compiledSpec;
  steps.push({ step: 'chain_0_create', ...r0, ...c0, compiledSpec: undefined, timeToValidUiMs: +(r0.totalGenMs + c0.compileMs + c0.commitMs).toFixed(2) });

  // Mutate bound state + verify preservation across next edits
  chainUi.setState({ release: { ...chainUi.getState().release, trafficPct: 42, version: '2.5.0-rc1' } });

  const s1Req = 'Change the heading "Release Gate" to "Release Gate v2".';
  const r1 = await workerClient.call('generate', {
    messages: buildSatsukiMessages({ request: s1Req, state: chainUi.getState(), actions, currentSpec: curSpec }),
    maxNewTokens: 256,
  });
  const c1 = await compileAndMeasure(r1.text, { state: chainUi.getState(), actions, currentSpec: curSpec, ui: chainUi });
  if (c1.compiledSpec) curSpec = c1.compiledSpec;
  const afterStep1 = chainUi.getState();
  steps.push({ step: 'chain_1_set', ...r1, ...c1, compiledSpec: undefined, timeToValidUiMs: +(r1.totalGenMs + c1.compileMs + c1.commitMs).toFixed(2) });

  const s2Req = `Add a strong "Approve Rollout" button (action approveRollout) to ${curSpec?.root?.id ?? 'column'}.`;
  const r2 = await workerClient.call('generate', {
    messages: buildSatsukiMessages({ request: s2Req, state: chainUi.getState(), actions, currentSpec: curSpec }),
    maxNewTokens: 256,
  });
  const c2 = await compileAndMeasure(r2.text, { state: chainUi.getState(), actions, currentSpec: curSpec, ui: chainUi });
  if (c2.compiledSpec) curSpec = c2.compiledSpec;
  const afterStep2 = chainUi.getState();
  steps.push({ step: 'chain_2_add', ...r2, ...c2, compiledSpec: undefined, timeToValidUiMs: +(r2.totalGenMs + c2.compileMs + c2.commitMs).toFixed(2) });

  const statePreserved =
    afterStep1.release?.trafficPct === 42 &&
    afterStep1.release?.version === '2.5.0-rc1' &&
    afterStep2.release?.trafficPct === 42 &&
    afterStep2.release?.version === '2.5.0-rc1';

  return {
    id: 'chain_edit_state',
    group: 'chain',
    prefillBucket: 'mixed',
    compileOk: steps.every((s) => s.compileOk),
    statePreserved,
    steps,
  };
}

export async function runSatsukiBench({ paritySampleCount = 4 } = {}) {
  const statusEl = document.getElementById('bench-status');
  const outEl = document.getElementById('bench-out');
  const setStatus = (msg) => {
    if (statusEl) statusEl.textContent = msg;
  };

  setStatus('Loading profiled worker...');
  const profClient = createWorkerClient(new URL('./bench-profile-worker.js', import.meta.url));
  const coldLoad = await profClient.call('load', { modelId: 'satsuki-qwen3-0.6b-webgpu' });

  // Cold 1st run (shader compilation penalty)
  setStatus('Running cold 1st inference...');
  const coldCase = BENCH_CASES.find((c) => c.id === 'create_terse');
  const coldRaw = await profClient.call('generate', {
    messages: buildSatsukiMessages(coldCase),
    maxNewTokens: 256,
  });
  const coldEval = await compileAndMeasure(coldRaw.text, coldCase);
  const coldFirstRun = {
    id: coldCase.id,
    ...coldRaw,
    ...coldEval,
    compiledSpec: undefined,
    timeToValidUiMs: +(coldRaw.totalGenMs + coldEval.compileMs).toFixed(2),
  };

  // Steady-state 11 single-shot cases
  const canvasEl = document.getElementById('bench-canvas');
  const results = [];
  for (let i = 0; i < BENCH_CASES.length; i += 1) {
    const c = BENCH_CASES[i];
    setStatus(`Steady case ${i + 1}/${BENCH_CASES.length}: ${c.id}...`);
    const gen = await profClient.call('generate', {
      messages: buildSatsukiMessages(c),
      maxNewTokens: 256,
    });
    const ui = c.group === 'create'
      ? createSatsukiUi({
          target: canvasEl,
          state: structuredClone(c.state ?? {}),
          actions: Object.fromEntries((c.actions ?? []).map((a) => [a, () => {}])),
        })
      : null;
    const ev = await compileAndMeasure(gen.text, { ...c, ui });
    results.push({
      id: c.id,
      group: c.group,
      prefillBucket: c.prefillBucket,
      ...gen,
      ...ev,
      compiledSpec: undefined,
      timeToValidUiMs: +(gen.totalGenMs + ev.compileMs + ev.commitMs).toFixed(2),
    });
  }

  // 12th case: multi-turn live state-preserving edit chain
  setStatus('Running chain_edit_state...');
  const chainResult = await runChainCase(profClient);
  profClient.terminate();

  // Production worker parity check (untouched showcase/worker.js)
  setStatus('Loading production worker.js for parity check...');
  const prodClient = createWorkerClient(new URL('./worker.js', import.meta.url));
  const prodLoadT0 = performance.now();
  const prodLoad = await prodClient.call('load', { modelId: 'satsuki-qwen3-0.6b-webgpu' });
  const prodWorkerLoadMs = +(performance.now() - prodLoadT0).toFixed(2);

  const parityIds = ['create_long', 'edit_short_add_canary', 'edit_long_ctx_set', 'unsupported_stop'].slice(0, paritySampleCount);
  const parityCases = [];
  for (const pid of parityIds) {
    setStatus(`Parity check: ${pid}...`);
    const c = BENCH_CASES.find((x) => x.id === pid);
    const profRef = results.find((x) => x.id === pid);
    const prodGen = await prodClient.call('generate', {
      messages: buildSatsukiMessages(c),
      maxNewTokens: 256,
    });
    parityCases.push({
      id: pid,
      textMatch: prodGen.text === profRef.text,
      tokensMatch: prodGen.tokens === profRef.tokens,
      prodWorkerMs: +prodGen.ms.toFixed(2),
      profiledMs: profRef.totalGenMs,
      prodTokens: prodGen.tokens,
      profiledTokens: profRef.tokens,
    });
  }
  prodClient.terminate();

  const shortCases = results.filter((r) => r.prefillBucket === 'short');
  const longCases = results.filter((r) => r.prefillBucket === 'long');
  const summary = {
    casesTotal: results.length + 1,
    singleShotCompileOk: results.filter((r) => r.compileOk).length,
    singleShotTotal: results.length,
    chainCompileOk: chainResult.compileOk,
    chainStatePreserved: chainResult.statePreserved,
    extraTextAfterEndCount: results.filter((r) => r.extraTextAfterEnd).length,
    ttftMs: statsFor(results.map((r) => r.ttftMs)),
    shortPrefillTtftMs: statsFor(shortCases.map((r) => r.ttftMs)),
    longPrefillTtftMs: statsFor(longCases.map((r) => r.ttftMs)),
    decodeTps: statsFor(results.map((r) => r.decodeTps)),
    totalGenMs: statsFor(results.map((r) => r.totalGenMs)),
    firstLineMs: statsFor(results.map((r) => r.firstLineMs).filter((v) => typeof v === 'number')),
    decodeSteps: statsFor(results.map((r) => r.decodeSteps).filter((v) => typeof v === 'number')),
    processorTotalMs: statsFor(results.map((r) => r.processorTotalMs)),
    stoppingCriteriaTotalMs: statsFor(results.map((r) => r.stoppingCriteriaTotalMs).filter((v) => typeof v === 'number')),
    specTokensPerStep: statsFor(results.map((r) => r.specTokensPerStep).filter((v) => typeof v === 'number')),
    specCropTotalMs: statsFor(results.map((r) => r.specCropTotalMs).filter((v) => typeof v === 'number')),
    specAcceptedTokensTotal: results.reduce((sum, r) => sum + (r.specAcceptedTokens ?? 0), 0),
    specDraftedTokensTotal: results.reduce((sum, r) => sum + (r.specDraftedTokens ?? 0), 0),
    specForwardStepsTotal: results.reduce((sum, r) => sum + (r.specForwardSteps ?? 0), 0),
    specCropCountTotal: results.reduce((sum, r) => sum + (r.specCropCount ?? 0), 0),
    activeVocabSize: statsFor(results.map((r) => r.activeVocabSize).filter((v) => typeof v === 'number')),
    timeToValidUiMs: statsFor(results.map((r) => r.timeToValidUiMs)),
    prodParity: {
      allMatch: parityCases.every((p) => p.textMatch && p.tokensMatch),
      prodWorkerLoadMs,
      prodWorkerModelVariant: prodLoad?.modelVariant ?? null,
      cases: parityCases,
    },
  };

  const payload = {
    schemaVersion: 'satsuki-webgpu-bench/1',
    timestamp: new Date().toISOString(),
    userAgent: navigator.userAgent,
    coldLoad,
    coldFirstRun,
    summary,
    results,
    chainResult,
  };

  window.__SATSUKI_BENCH_RESULT__ = payload;
  window.__SATSUKI_BENCH_DONE__ = true;
  if (outEl) outEl.textContent = JSON.stringify(payload, null, 2);
  setStatus('Done');
  return payload;
}

window.runSatsukiBench = runSatsukiBench;
document.getElementById('run-bench-btn')?.addEventListener('click', () => {
  runSatsukiBench().catch((err) => {
    const outEl = document.getElementById('bench-out');
    if (outEl) outEl.textContent = err?.stack ?? String(err);
    const statusEl = document.getElementById('bench-status');
    if (statusEl) statusEl.textContent = `Error: ${err?.message ?? err}`;
  });
});
