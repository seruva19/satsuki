import { createSatsukiUi } from '../packages/facade/index.js';
import { buildCapabilitySnapshot, defaultCatalog, defaultPlanRecipes } from '../packages/facade/library/index.js';
import { createLineCodec } from '../packages/compiler/compiler/line-codec.js';
import { SATSUKI_QUALIFICATION, buildSatsukiMessages } from '../training/data/satsuki-vocab.mjs';

const $ = (id) => document.getElementById(id);

const INITIAL_STATE = {
  filters: { query: '', status: 'All', minScore: 70, inStock: true },
  home: { lights: true, brightness: 75 },
  eq: { bass: 5, treble: 6 },
  ci: { branch: 'main', runTests: true },
  settings: { darkMode: false, volume: 65, theme: 'System' },
};

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffleArr = (arr) => {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const NUM_WORDS = { 1: ['one', 'a'], 2: ['two', '2'], 3: ['three', '3'], 4: ['four', '4'] };

function buildDynamicCreatePresets() {
  const presets = [];

  // 1. Dynamic structured workspace with random title, controls, and 1..3 buttons
  const wsTitle = pick(['Filter Workspace', 'Catalog Search', 'Issue Triage', 'Order Filters', 'Log Explorer']);
  const wsBtns = shuffleArr([
    'a strong "Apply Filters" button (action applyFilters)',
    'a "Reset" button (action resetFilters)',
    'an "Export CSV" button (action exportCsv)',
  ]).slice(0, 1 + Math.floor(Math.random() * 3));
  const wsStep = pick([5, 10]);
  presets.push({
    label: wsTitle,
    prompt: `Create a column UI with heading "${wsTitle}", a "Search" text input (placeholder "Type keywords...", bound to filters.query), a "Status" dropdown (options All, Open, Pending, Closed, bound to filters.status), a "Min Score" slider (range 0 to 100 step ${wsStep}, bound to filters.minScore), and a row holding ${wsBtns.join(' and ')}.`,
  });

  // 2. Dynamic smart/settings card with randomized layout & controls
  const cardTitle = pick(['Smart Home', 'Room Controls', 'Studio Panel', 'Quick Settings', 'Device Deck']);
  const layout2 = pick(['column', 'card']);
  const brightStep = pick([5, 10]);
  const extraToggle = Math.random() < 0.5 ? ', a "Dark Mode" toggle bound to settings.darkMode' : '';
  presets.push({
    label: cardTitle,
    prompt: `Make a ${layout2} with a "${cardTitle}" heading, a "Living Room Lights" toggle bound to home.lights${extraToggle}, a "Brightness" slider from 0 to 100 step ${brightStep} bound to home.brightness, and a strong "Save" button (action saveSettings).`,
  });

  // 3. Dynamic terse sketch #1 (random counts & controls — proves non-hardcoded live synthesis)
  const bCount1 = 1 + Math.floor(Math.random() * 4);
  const sCount1 = 1 + Math.floor(Math.random() * 2);
  const bw1 = pick(NUM_WORDS[bCount1]);
  const sw1 = pick(NUM_WORDS[sCount1]);
  const terse1 = `${bw1} ${bCount1 === 1 ? 'button' : 'buttons'} and ${sw1} ${sCount1 === 1 ? 'slider' : 'sliders'}`;
  presets.push({
    label: `${bCount1} btn + ${sCount1} slider`,
    prompt: terse1,
  });

  // 4. Dynamic terse sketch #2 (random layout + random control pair)
  const lay4 = pick(['row', 'card', 'column', 'grid']);
  const cA = 1 + Math.floor(Math.random() * 3);
  const cB = 1 + Math.floor(Math.random() * 2);
  const pair = pick([
    ['toggle', 'toggles', 'button', 'buttons'],
    ['input', 'inputs', 'button', 'buttons'],
    ['slider', 'sliders', 'toggle', 'toggles'],
  ]);
  const terse2 = `${lay4} with ${pick(NUM_WORDS[cA])} ${cA === 1 ? pair[0] : pair[1]} and ${pick(NUM_WORDS[cB])} ${cB === 1 ? pair[2] : pair[3]}`;
  presets.push({
    label: `${lay4}: ${cA} ${pair[0]} + ${cB} ${pair[2]}`,
    prompt: terse2,
  });

  // 5. Dynamic EQ or Deploy card
  if (Math.random() < 0.5) {
    const eqTitle = pick(['Audio EQ', 'Sound Mixer', 'Tone Deck']);
    presets.push({
      label: eqTitle,
      prompt: `Build a column layout: first a "${eqTitle}" heading, then a card titled "Levels" with a "Bass" slider (0 to 10, bound to eq.bass) and a "Treble" slider (0 to 10, bound to eq.treble), and at the bottom a "Reset EQ" button triggering resetEq.`,
    });
  } else {
    const depTitle = pick(['Quick Deploy', 'Release Trigger', 'CI Pipeline']);
    presets.push({
      label: depTitle,
      prompt: `Put together a card with a "${depTitle}" heading, a "Branch" input bound to ci.branch, a "Run Tests" toggle bound to ci.runTests, and a strong "Deploy" button running deployNow.`,
    });
  }

  return presets;
}

function firstNodeByType(node, type) {
  if (!node) return null;
  if (node.type === type) return node;
  if (Array.isArray(node.children)) {
    for (const c of node.children) {
      const found = firstNodeByType(c, type);
      if (found) return found;
    }
  }
  return null;
}

function buildDynamicEditPresets() {
  const newTitle = pick(['Release Panel', 'Control Deck', 'Live Console', 'Studio View', 'Ops Board']);
  const addSpec = pick([
    { label: 'Export CSV', action: 'exportCsv' },
    { label: 'Save Settings', action: 'saveSettings' },
    { label: 'Deploy Now', action: 'deployNow' },
  ]);
  const unsupSpec = pick([
    { label: 'Video call (unsupported)', prompt: 'Embed a live WebRTC video conference call inside the panel.' },
    { label: '3D globe (unsupported)', prompt: 'Add a real-time 3D globe showing server latency.' },
    { label: 'Barcode scan (unsupported)', prompt: 'Open the webcam and scan a barcode.' },
  ]);

  return [
    {
      label: `Rename → ${newTitle}`,
      mode: 'edit',
      buildPrompt: () => {
        const h = firstNodeByType(currentSpec?.root, 'heading');
        if (h?.text) {
          return `Change the text of the "${h.text}" heading to "${newTitle}".`;
        }
        const b = firstNodeByType(currentSpec?.root, 'button');
        if (b?.label) {
          return `Change the label of the "${b.label}" button to "${newTitle}".`;
        }
        const rootId = currentSpec?.root?.id ?? 'column';
        return `Add heading "${newTitle}" to ${rootId}.`;
      },
    },
    {
      label: `Add "${addSpec.label}"`,
      mode: 'edit',
      buildPrompt: () => {
        const rootId = currentSpec?.root?.id ?? 'column';
        return `Add button "${addSpec.label}" (action ${addSpec.action}, variant strong) to ${rootId}.`;
      },
    },
    {
      label: 'Remove a control',
      mode: 'edit',
      buildPrompt: () => {
        const btns = [];
        const controls = [];
        const walk = (n) => {
          if (!n) return;
          if (n.type === 'button') btns.push(n);
          if (['button', 'slider', 'toggle', 'input', 'select'].includes(n.type)) controls.push(n);
          if (Array.isArray(n.children)) n.children.forEach(walk);
        };
        walk(currentSpec?.root);
        const target = btns.length ? pick(btns) : (controls.length ? pick(controls) : null);
        if (!target) return 'Remove the "Reset" button.';
        return `Remove the "${target.label ?? target.id}" ${target.type}.`;
      },
    },
    {
      label: unsupSpec.label,
      mode: 'create',
      buildPrompt: () => unsupSpec.prompt,
    },
  ];
}

const PRESET_DEBOUNCE_MS = 280;
const TYPING_DEBOUNCE_MS = 650;
const actionHistory = [];
let ui = null;
let currentSpec = null;
let ready = false;
let loadingModel = false;
let busy = false;
let reqSeq = 0;
let renderCount = 0;
let viewMode = 'inspect';
let debounceTimer = null;
let queuedRun = null;
let toastTimer = null;
let lastSubmittedKey = '';
let activeGenId = null;
let previewUi = null;
const streamedPreviewIds = new Set();
const pending = new Map();

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
worker.onmessage = (event) => {
  const { id, type, payload } = event.data;
  if (type === 'progress') {
    if (typeof payload?.progress === 'number') {
      const pct = Math.min(100, Math.round(payload.progress));
      $('progress-track').hidden = false;
      $('progress-fill').style.width = `${pct}%`;
      setPill('busy', `Loading ${pct}%`);
    } else if (payload?.status) {
      setPill('busy', payload.status);
    }
    return;
  }
  const entry = pending.get(id);
  if (!entry) return;
  if (type === 'chunk') {
    entry.onChunk?.(payload);
    return;
  }
  pending.delete(id);
  if (type === 'aborted') entry.resolve({ aborted: true, ...payload });
  else if (type === 'error') entry.reject(new Error(payload.message));
  else entry.resolve(payload);
};

function callWorker(type, payload, { onChunk, onStart } = {}) {
  const id = ++reqSeq;
  onStart?.(id);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onChunk });
    worker.postMessage({ id, type, payload });
  });
}

function abortActiveGeneration(reason = 'superseded') {
  if (activeGenId === null) return;
  worker.postMessage({
    id: ++reqSeq,
    type: 'abort',
    payload: { requestId: activeGenId, reason },
  });
}

function logAction(name, detail = '') {
  const ts = new Date().toLocaleTimeString('en-GB', { hour12: false });
  actionHistory.unshift(`[${ts}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (actionHistory.length > 12) actionHistory.pop();
  $('action-log').textContent = actionHistory.join('\n');
  const toast = $('action-toast');
  if (toast) {
    toast.textContent = `Action: ${name}${detail ? `  ${detail}` : ''}`;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 3500);
  }
}

function makeActions() {
  return {
    applyFilters: () => logAction('applyFilters', JSON.stringify(ui.getState().filters)),
    resetFilters: () => {
      ui.setState({ filters: structuredClone(INITIAL_STATE.filters) });
      logAction('resetFilters', 'state reset to defaults');
    },
    exportCsv: () => logAction('exportCsv', 'exported current filter view'),
    resetEq: () => {
      ui.setState({ eq: { bass: 5, treble: 5 } });
      logAction('resetEq', 'bass=5, treble=5');
    },
    deployNow: () => logAction('deployNow', JSON.stringify(ui.getState().ci)),
    saveSettings: () => logAction('saveSettings', JSON.stringify(ui.getState().settings)),
  };
}

const actions = makeActions();
const actionNames = Object.keys(actions).sort();

ui = createSatsukiUi({
  target: $('canvas'),
  state: structuredClone(INITIAL_STATE),
  actions,
});
ui.subscribe(() => {
  $('state-out').textContent = JSON.stringify(ui.getState(), null, 2);
});
$('state-out').textContent = JSON.stringify(ui.getState(), null, 2);

function setPill(kind, text) {
  const el = $('status-pill');
  el.className = `pill pill-${kind}`;
  el.textContent = text;
}

function showBanner(text, isError = false) {
  const el = $('banner');
  if (!text) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.className = isError ? 'banner error' : 'banner';
  el.textContent = text;
}

function getMode() {
  return new FormData($('prompt-form')).get('mode');
}

function setMode(mode) {
  const input = document.querySelector(`input[name="mode"][value="${mode}"]`);
  if (input) input.checked = true;
  $('run-btn').textContent = mode === 'edit' ? 'Apply Edit' : 'Generate UI';
}

function syncControls() {
  const promptLocked = loadingModel || (viewMode === 'present' && !ready);
  $('load-btn').disabled = ready || busy;
  $('run-btn').disabled = !ready || busy;
  $('reset-btn').disabled = busy;
  $('prompt-input').disabled = promptLocked;
  $('prompt-input').placeholder = loadingModel
    ? 'Loading local WebGPU model…'
    : 'Describe a UI to build, or click a preset below...';
  document.querySelectorAll('.chip').forEach((chip) => {
    chip.disabled = loadingModel;
  });
}

function updateMetrics({ ms, tokens, compileMs } = {}) {
  if (typeof ms === 'number') {
    const sec = ms / 1000;
    const tps = tokens > 0 && sec > 0 ? (tokens / sec).toFixed(1) : '0.0';
    $('m-latency').textContent = `${sec.toFixed(2)}s`;
    $('m-tps').textContent = `${tps} tok/s`;
    $('m-tokens').textContent = `${tokens} tok`;
    $('latency').textContent = `${sec.toFixed(2)}s · ${tokens} tok (${tps} tok/s)`;
  }
  if (typeof compileMs === 'number') {
    $('m-compile').textContent = `${compileMs.toFixed(1)} ms`;
  }
  $('m-runs').textContent = String(renderCount);
  $('m-trigger').textContent = viewMode === 'present' ? `Live · ${TYPING_DEBOUNCE_MS}ms` : 'Manual';
}

function setViewMode(nextMode, { updateUrl = true } = {}) {
  viewMode = nextMode === 'present' ? 'present' : 'inspect';
  document.body.classList.toggle('mode-present', viewMode === 'present');
  const radio = document.querySelector(`input[name="view"][value="${viewMode}"]`);
  if (radio) radio.checked = true;
  $('prompt-input').rows = viewMode === 'present' ? 5 : 4;
  updateMetrics();
  syncControls();
  if (updateUrl) {
    const url = new URL(window.location.href);
    if (viewMode === 'present') url.searchParams.set('view', 'present');
    else url.searchParams.delete('view');
    url.searchParams.delete('present');
    window.history.replaceState({}, '', url);
  }
  if (viewMode === 'present' && !ready && !loadingModel) {
    loadModel();
  }
}

document.querySelectorAll('input[name="view"]').forEach((el) => {
  el.addEventListener('change', () => setViewMode(el.value));
});

document.querySelectorAll('input[name="mode"]').forEach((el) => {
  el.addEventListener('change', () => setMode(getMode()));
});

function renderChips(containerId, items, mode) {
  const root = $(containerId);
  root.innerHTML = '';
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = item.label;
    btn.disabled = loadingModel;
    btn.addEventListener('click', () => {
      const targetMode = item.mode ?? mode;
      const nextPrompt = item.buildPrompt ? item.buildPrompt() : item.prompt;
      setMode(targetMode);
      $('prompt-input').value = nextPrompt;
      if (viewMode === 'present' && ready) {
        scheduleRun({ request: nextPrompt, mode: targetMode, delayMs: PRESET_DEBOUNCE_MS, force: true });
      } else {
        $('prompt-input').focus();
      }
    });
    root.appendChild(btn);
  }
}

function refreshPresets() {
  renderChips('create-presets', buildDynamicCreatePresets(), 'create');
  renderChips('edit-presets', buildDynamicEditPresets(), 'edit');
}
refreshPresets();
$('shuffle-btn').addEventListener('click', () => refreshPresets());

function detectGpuName(gpuInfo) {
  const clean = (raw) => {
    if (!raw) return '';
    let s = String(raw).trim();
    const angleMatch = s.match(/^ANGLE\s*\([^,]+,\s*([^,()]+)/i);
    if (angleMatch) s = angleMatch[1].trim();
    s = s.replace(/\s+(?:Direct3D\d+|OpenGL|Vulkan|Metal|D3D\d+|vs_\d+_\d+|ps_\d+_\d+).*$/i, '').trim();
    s = s.replace(/\s*\(0x[0-9a-f]+\)\s*$/i, '').trim();
    return s;
  };
  if (gpuInfo?.description) return clean(gpuInfo.description);
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl && ext) {
      const renderer = clean(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
      if (renderer) return renderer;
    }
  } catch { /* ignore */ }
  const fallback = [gpuInfo?.vendor, gpuInfo?.architecture].filter(Boolean).join(' ').trim();
  return fallback || 'WebGPU';
}

function updateGpuLabel(gpuInfo) {
  const el = $('m-gpu');
  if (el) el.textContent = detectGpuName(gpuInfo);
}
updateGpuLabel(null);

async function loadModel() {
  if (ready || loadingModel) return;
  loadingModel = true;
  busy = true;
  syncControls();
  showBanner('');
  setPill('busy', 'Loading…');
  try {
    const res = await callWorker('load', { modelId: 'satsuki-qwen3-0.6b-webgpu' });
    updateGpuLabel(res?.gpuInfo);
    ready = true;
    $('progress-track').hidden = true;
    setPill('ready', 'Ready');
    $('load-btn').textContent = 'Loaded';
  } catch (err) {
    $('progress-track').hidden = true;
    setPill('error', 'Load failed');
    showBanner(err.message, true);
  } finally {
    loadingModel = false;
    busy = false;
    syncControls();
  }
}

$('load-btn').addEventListener('click', () => loadModel());

{
  const params = new URLSearchParams(window.location.search);
  const initialView = params.get('view') === 'present' || params.get('present') === '1' ? 'present' : 'inspect';
  setViewMode(initialView, { updateUrl: false });
}

$('reset-btn').addEventListener('click', () => {
  clearTimeout(debounceTimer);
  debounceTimer = null;
  queuedRun = null;
  lastSubmittedKey = '';
  abortActiveGeneration('reset');
  currentSpec = null;
  clearPreview();
  $('canvas').innerHTML = '';
  $('canvas').hidden = true;
  $('dsl-out').textContent = '—';
  $('latency').textContent = '';
  renderCount = 0;
  $('m-runs').textContent = '0';
  $('m-latency').textContent = '—';
  $('m-tps').textContent = '—';
  $('m-tokens').textContent = '—';
  $('m-compile').textContent = '—';
  $('action-toast').hidden = true;
  showBanner('');
  setMode('create');
});

$('prompt-input').addEventListener('input', () => {
  if (viewMode !== 'present' || !ready) return;
  const val = $('prompt-input').value.trim();
  if (val.length < 8) return;
  scheduleRun({ request: val, mode: getMode(), delayMs: TYPING_DEBOUNCE_MS });
});

$('prompt-input').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    $('prompt-form').requestSubmit();
  }
});

const ANIM_CLASSES = ['satsuki-anim-materialize', 'satsuki-anim-edit-add', 'satsuki-anim-edit-update'];

function snapshotControlSignatures(spec) {
  const map = new Map();
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.id) {
      map.set(node.id, JSON.stringify({ ...node, children: undefined }));
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  }
  walk(spec?.root);
  return map;
}

function getControlElementMap(rootEl) {
  const map = new Map();
  if (!rootEl) return map;
  const rootChild = rootEl.firstElementChild;
  for (const node of rootEl.querySelectorAll('[data-satsuki-id]')) {
    const id = node.getAttribute('data-satsuki-id');
    if (!id) continue;
    const target = node.closest(`[data-satsuki-wrapper-id="${id}"]`) ?? node;
    if (target === rootChild) continue;
    if (
      target.classList.contains('satsuki-column') ||
      target.classList.contains('satsuki-row') ||
      target.classList.contains('satsuki-grid')
    ) {
      continue;
    }
    map.set(id, target);
  }
  return map;
}

function applyOneShotAnim(el, className, delayMs = 0) {
  if (!el) return;
  el.classList.remove(...ANIM_CLASSES);
  el.style.setProperty('--satsuki-stagger', `${delayMs}ms`);
  void el.offsetWidth;
  el.classList.add(className);
  const cleanup = () => {
    el.classList.remove(className);
    el.style.removeProperty('--satsuki-stagger');
  };
  el.addEventListener('animationend', cleanup, { once: true });
  setTimeout(cleanup, 1200 + delayMs);
}

function clearPreview() {
  streamedPreviewIds.clear();
  const previewEl = $('canvas-preview');
  if (previewEl) {
    previewEl.hidden = true;
    previewEl.innerHTML = '';
  }
  if (currentSpec) $('canvas').hidden = false;
}

function renderStreamingPreview(textSoFar, stateSnapshot) {
  const previewEl = $('canvas-preview');
  if (!previewEl) return;
  const trimmed = textSoFar.trim();
  if (!trimmed.startsWith('satsuki-compact-plan/1 create ')) return;
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return;
  const previewSource = `${lines.join('\n')}\nend`;
  try {
    const previewActions = Object.fromEntries(actionNames.map((a) => [a, () => {}]));
    const previewCtx = { state: structuredClone(stateSnapshot), data: {}, actions: previewActions };
    const capabilities = buildCapabilitySnapshot({ ...previewCtx, catalog: defaultCatalog });
    const codec = createLineCodec({
      capabilities,
      recipes: defaultPlanRecipes,
      qualification: SATSUKI_QUALIFICATION,
    });
    const compiled = codec.compile(previewSource, previewCtx);
    if (!compiled?.transaction) return;
    if (!previewUi) {
      previewUi = createSatsukiUi({
        target: previewEl,
        state: structuredClone(stateSnapshot),
        actions: previewActions,
      });
    } else {
      previewUi.setState(structuredClone(stateSnapshot));
    }
    previewUi.commitPrepared(compiled.transaction, previewUi.getRevisions());
    $('canvas').hidden = true;
    previewEl.hidden = false;
    for (const [id, el] of getControlElementMap(previewEl)) {
      if (!streamedPreviewIds.has(id)) {
        streamedPreviewIds.add(id);
        applyOneShotAnim(el, 'satsuki-anim-materialize', 0);
      }
    }
  } catch {
    // Ignore incomplete/uncompilable partial chunks during streaming
  }
}

function scheduleRun({ request, mode, delayMs = 0, force = false }) {
  if (!ready) return;
  const trimmed = request.trim();
  if (!trimmed) return;
  const key = `${mode}::${trimmed}`;
  if (!force && key === lastSubmittedKey) return;

  clearTimeout(debounceTimer);
  debounceTimer = null;

  if (busy) {
    queuedRun = { request: trimmed, mode };
    abortActiveGeneration('superseded');
    setPill('busy', 'Rendering (next queued)…');
    return;
  }

  if (delayMs <= 0) {
    executeRun({ request: trimmed, mode });
    return;
  }

  setPill('busy', 'Typing…');
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    executeRun({ request: trimmed, mode });
  }, delayMs);
}

async function executeRun({ request, mode }) {
  if (!ready || busy) return;
  if (mode === 'edit' && !currentSpec) {
    showBanner('Create an interface first before applying an edit.');
    setPill('ready', 'Ready');
    return;
  }

  lastSubmittedKey = `${mode}::${request}`;
  busy = true;
  streamedPreviewIds.clear();
  syncControls();
  showBanner('');
  setPill('busy', 'Rendering…');
  const canvasEl = $('canvas');
  canvasEl.classList.add('is-updating');
  canvasEl.classList.remove('just-rendered');

  try {
    const state = ui.getState();
    const messages = buildSatsukiMessages({
      request,
      state,
      actions: actionNames,
      ...(mode === 'edit' ? { currentSpec } : {}),
    });
    let lastPreviewLines = 0;
    const gen = await callWorker(
      'generate',
      { messages, maxNewTokens: 256 },
      {
        onStart: (id) => { activeGenId = id; },
        onChunk: (chunk) => {
          $('dsl-out').textContent = chunk.textSoFar;
          if (mode === 'create' && chunk.linesCount !== lastPreviewLines) {
            lastPreviewLines = chunk.linesCount;
            renderStreamingPreview(chunk.textSoFar, state);
          }
        },
      },
    );
    activeGenId = null;
    if (gen?.aborted) {
      clearPreview();
      return;
    }
    const { text, tokens, ms } = gen;
    const normalizedText = text
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .join('\n');
    $('dsl-out').textContent = text;

    const c0 = performance.now();
    const ctx = {
      state,
      data: {},
      actions,
      ...(mode === 'edit' ? { currentSpec } : {}),
    };
    const capabilities = buildCapabilitySnapshot({ ...ctx, catalog: defaultCatalog });
    const codec = createLineCodec({
      capabilities,
      recipes: defaultPlanRecipes,
      qualification: SATSUKI_QUALIFICATION,
    });
    if (normalizedText.trim() === 'satsuki-compact-plan/1 unsupported') {
      clearPreview();
      updateMetrics({ ms, tokens, compileMs: performance.now() - c0 });
      showBanner('Unsupported request: this capability is not available in the current UI catalog.');
      setPill('ready', 'Ready');
      return;
    }

    const parsed = codec.parse(normalizedText);
    const compiled = codec.compile(normalizedText, ctx);
    const compileMs = performance.now() - c0;

    if (parsed.outcome === 'unsupported') {
      clearPreview();
      updateMetrics({ ms, tokens, compileMs });
      showBanner(`Unsupported request: ${parsed.reason}`);
    } else if (parsed.outcome === 'ambiguous') {
      clearPreview();
      updateMetrics({ ms, tokens, compileMs });
      showBanner(`Clarification needed: ${parsed.question} (${parsed.candidates.join(', ')})`);
    } else {
      const prevSigs = mode === 'edit' ? snapshotControlSignatures(currentSpec) : null;
      const seenInPreview = new Set(streamedPreviewIds);
      currentSpec = compiled.transaction.spec;
      renderCount += 1;
      clearPreview();
      ui.commitPrepared(compiled.transaction, ui.getRevisions());
      canvasEl.hidden = false;
      void canvasEl.offsetWidth;
      canvasEl.classList.add('just-rendered');

      const nextMap = getControlElementMap(canvasEl);
      if (mode === 'create') {
        if (seenInPreview.size > 0) {
          let extraIdx = 0;
          for (const [id, el] of nextMap) {
            if (!seenInPreview.has(id)) {
              applyOneShotAnim(el, 'satsuki-anim-materialize', extraIdx * 35);
              extraIdx += 1;
            }
          }
        } else {
          let idx = 0;
          for (const el of nextMap.values()) {
            applyOneShotAnim(el, 'satsuki-anim-materialize', idx * 40);
            idx += 1;
          }
        }
      } else if (mode === 'edit' && prevSigs) {
        const nextSigs = snapshotControlSignatures(currentSpec);
        for (const [id, el] of nextMap) {
          if (!prevSigs.has(id)) {
            applyOneShotAnim(el, 'satsuki-anim-edit-add', 0);
          } else if (prevSigs.get(id) !== nextSigs.get(id)) {
            applyOneShotAnim(el, 'satsuki-anim-edit-update', 0);
          }
        }
      }

      updateMetrics({ ms, tokens, compileMs });
      if (mode === 'create') setMode('edit');
    }
    setPill('ready', 'Ready');
  } catch (err) {
    clearPreview();
    setPill('ready', 'Ready');
    const hint = viewMode === 'present'
      ? ` (${err.message}). Try adding labels/bindings/actions, or switch to Inspect to see the raw DSL.`
      : `: ${err.message}`;
    showBanner(`Could not compile UI${hint}`, true);
  } finally {
    activeGenId = null;
    clearPreview();
    canvasEl.classList.remove('is-updating');
    busy = false;
    syncControls();
    if (queuedRun) {
      const next = queuedRun;
      queuedRun = null;
      executeRun(next);
    }
  }
}

$('prompt-form').addEventListener('submit', (e) => {
  e.preventDefault();
  scheduleRun({
    request: $('prompt-input').value,
    mode: getMode(),
    delayMs: 0,
    force: true,
  });
});
