// Domain vocabularies and natural English phrasing helpers for Satsuki.

export const SATSUKI_SYSTEM_PROMPT =
  'Translate the English request into exactly one canonical line Plan DSL Satsuki Compact Plan and no prose. ' +
  'Use only version satsuki-compact-plan/1. Outcomes: create,edit,ambiguous,unsupported. ' +
  'Layouts: card,column,row,grid,dashboard. ' +
  'Components: button,slider,input,select,toggle,text,heading,card,column,row,grid. ' +
  'Edit actions: set,unset,add,remove,move,replace. ' +
  'Use only bindings, actions, scene IDs and candidates supplied in Context.';

export const SATSUKI_QUALIFICATION = Object.freeze({
  types: ['button', 'slider', 'input', 'select', 'toggle', 'text', 'heading', 'card', 'column', 'row', 'grid'],
  layouts: ['card', 'column', 'row', 'grid', 'dashboard'],
});

export const SATSUKI_LEAF_TYPES = Object.freeze(['heading', 'text', 'input', 'select', 'toggle', 'slider', 'button']);
export const SATSUKI_CONTAINER_TYPES = Object.freeze(['card', 'column', 'row', 'grid']);
export const SATSUKI_VARIANTS = Object.freeze(['neutral', 'quiet', 'strong']);

export const DOMAINS = [
  {
    name: 'filters',
    headings: ['Filter Workspace', 'Search Filters', 'Catalog Filters', 'Issue Triage', 'Order Filters', 'Log Explorer', 'Dataset Filter', 'Inventory Search'],
    texts: ['Refine results below.', 'Changes apply immediately.', 'Select one or more criteria.', 'Showing active records.', 'Use sliders to narrow the range.', 'All filters are synced locally.'],
    cardTitles: ['Filters', 'Search Criteria', 'Price & Range', 'Quick Filters', 'Display Options', 'Refinements', 'Active Scope'],
    inputs: [
      { label: 'Search', placeholder: 'Type keywords...', bind: 'filters.query' },
      { label: 'Keyword', placeholder: 'Filter by name...', bind: 'filters.keyword' },
      { label: 'Owner', placeholder: 'Assignee email', bind: 'filters.owner' },
      { label: 'Tag', placeholder: 'e.g. urgent', bind: 'filters.tag' },
    ],
    selects: [
      { label: 'Status', options: ['All', 'Open', 'Pending', 'Closed'], bind: 'filters.status' },
      { label: 'Priority', options: ['Any', 'Low', 'Medium', 'High'], bind: 'filters.priority' },
      { label: 'Category', options: ['All', 'Hardware', 'Software', 'Services'], bind: 'filters.category' },
      { label: 'Sort By', options: ['Newest', 'Oldest', 'Score', 'Name'], bind: 'filters.sortBy' },
    ],
    toggles: [
      { label: 'In Stock Only', bind: 'filters.inStock' },
      { label: 'Include Archived', bind: 'filters.archived' },
      { label: 'Verified Only', bind: 'filters.verified' },
      { label: 'Compact View', bind: 'filters.compact' },
    ],
    sliders: [
      { label: 'Max Price', min: 0, max: 500, step: 10, value: 250, bind: 'filters.maxPrice' },
      { label: 'Min Score', min: 0, max: 100, step: 5, value: 70, bind: 'filters.minScore' },
      { label: 'Result Limit', min: 10, max: 200, step: 10, value: 50, bind: 'filters.limit' },
      { label: 'Min Rating', min: 1, max: 5, step: 1, value: 4, bind: 'filters.minRating' },
    ],
    buttons: [
      { label: 'Apply Filters', action: 'applyFilters' },
      { label: 'Reset', action: 'resetFilters' },
      { label: 'Export CSV', action: 'exportCsv' },
      { label: 'Save View', action: 'saveView' },
    ],
  },
  {
    name: 'settings',
    headings: ['Workspace Settings', 'Preferences', 'Account Controls', 'Notification Rules', 'Audio & Display', 'System Config', 'Editor Setup'],
    texts: ['Changes are saved to your profile.', 'Configure defaults for this device.', 'Adjust playback and alerts.', 'Restart not required.', 'Synced across browser tabs.'],
    cardTitles: ['General', 'Appearance', 'Notifications', 'Audio', 'Privacy', 'Performance', 'Defaults'],
    inputs: [
      { label: 'Display Name', placeholder: 'Enter your name', bind: 'settings.displayName' },
      { label: 'Email', placeholder: 'name@company.com', bind: 'settings.email' },
      { label: 'Webhook URL', placeholder: 'https://...', bind: 'settings.webhook' },
      { label: 'Workspace Slug', placeholder: 'my-team', bind: 'settings.slug' },
    ],
    selects: [
      { label: 'Theme', options: ['System', 'Light', 'Dark'], bind: 'settings.theme' },
      { label: 'Language', options: ['English', 'Spanish', 'German', 'Japanese'], bind: 'settings.language' },
      { label: 'Timezone', options: ['UTC', 'EST', 'PST', 'CET'], bind: 'settings.timezone' },
      { label: 'Density', options: ['Comfortable', 'Compact', 'Spacious'], bind: 'settings.density' },
    ],
    toggles: [
      { label: 'Dark Mode', bind: 'settings.darkMode' },
      { label: 'Email Alerts', bind: 'settings.emailAlerts' },
      { label: 'Auto Save', bind: 'settings.autoSave' },
      { label: 'Telemetry', bind: 'settings.telemetry' },
    ],
    sliders: [
      { label: 'Volume', min: 0, max: 100, step: 5, value: 65, bind: 'audio.volume' },
      { label: 'Font Size', min: 12, max: 24, step: 1, value: 16, bind: 'settings.fontSize' },
      { label: 'Cache MB', min: 64, max: 1024, step: 64, value: 256, bind: 'settings.cacheMb' },
      { label: 'Refresh Interval', min: 5, max: 60, step: 5, value: 15, bind: 'settings.refreshSec' },
    ],
    buttons: [
      { label: 'Save Settings', action: 'saveSettings' },
      { label: 'Restore Defaults', action: 'restoreDefaults' },
      { label: 'Test Alert', action: 'testAlert' },
      { label: 'Sync Now', action: 'syncNow' },
    ],
  },
  {
    name: 'analytics',
    headings: ['Metrics Overview', 'Traffic Controls', 'Pipeline Monitor', 'Model Telemetry', 'Experiment Panel', 'Release Health', 'Quota Control'],
    texts: ['Live metrics from the last 24 hours.', 'Adjust thresholds to inspect anomalies.', 'Select an environment to compare.', 'All counters are local snapshots.'],
    cardTitles: ['Controls', 'Thresholds', 'Query Scope', 'Alerts', 'Sampling', 'Export'],
    inputs: [
      { label: 'Metric Filter', placeholder: 'e.g. latency_p95', bind: 'metrics.filter' },
      { label: 'Service', placeholder: 'api-gateway', bind: 'metrics.service' },
      { label: 'Run ID', placeholder: 'run-2026-01', bind: 'metrics.runId' },
      { label: 'Annotation', placeholder: 'Add note...', bind: 'metrics.note' },
    ],
    selects: [
      { label: 'Window', options: ['15m', '1h', '24h', '7d'], bind: 'metrics.window' },
      { label: 'Environment', options: ['Prod', 'Staging', 'Dev'], bind: 'metrics.env' },
      { label: 'Aggregation', options: ['Mean', 'P50', 'P95', 'Max'], bind: 'metrics.agg' },
      { label: 'Region', options: ['US-East', 'EU-West', 'AP-South'], bind: 'metrics.region' },
    ],
    toggles: [
      { label: 'Live Stream', bind: 'metrics.live' },
      { label: 'Show Baseline', bind: 'metrics.baseline' },
      { label: 'Errors Only', bind: 'metrics.errorsOnly' },
      { label: 'Smooth Curve', bind: 'metrics.smooth' },
    ],
    sliders: [
      { label: 'Alert Threshold', min: 0, max: 100, step: 5, value: 80, bind: 'metrics.threshold' },
      { label: 'Sample Rate', min: 1, max: 100, step: 1, value: 25, bind: 'metrics.sampleRate' },
      { label: 'Concurrency', min: 1, max: 32, step: 1, value: 8, bind: 'metrics.concurrency' },
      { label: 'Timeout Sec', min: 5, max: 120, step: 5, value: 30, bind: 'metrics.timeout' },
    ],
    buttons: [
      { label: 'Refresh', action: 'refreshMetrics' },
      { label: 'Download JSON', action: 'downloadJson' },
      { label: 'Clear Alerts', action: 'clearAlerts' },
      { label: 'Run Check', action: 'runCheck' },
    ],
  },
];

export const UNSUPPORTED_REQUESTS = [
  { req: 'Embed a live WebRTC video conference call inside the panel.', reason: 'Live video conferencing is not supported by the available UI components.' },
  { req: 'Add an interactive 3D WebGL map with satellite tiles.', reason: '3D map rendering is not supported by the available UI components.' },
  { req: 'Process a Stripe credit card payment directly in this form.', reason: 'Payment processing is not available in the supplied actions or components.' },
  { req: 'Add a drag-and-drop file uploader for 4K video editing.', reason: 'File upload and video editing components are not supported.' },
  { req: 'Connect to my Gmail inbox and send an email automatically.', reason: 'External email messaging is not available in the supplied actions.' },
  { req: 'Draw a real-time candlestick stock chart with WebSocket streaming.', reason: 'Real-time candlestick chart streaming is not supported.' },
  { req: 'Add a rich WYSIWYG code editor with syntax highlighting and terminal.', reason: 'Code editor and terminal components are not supported.' },
  { req: 'Book a flight and charge my saved card.', reason: 'External booking and payment actions are not available.' },
  { req: 'Open a camera scanner to read QR codes.', reason: 'Camera and QR scanner capabilities are not supported.' },
  { req: 'Create a collaborative whiteboard with freehand drawing.', reason: 'Freehand drawing canvas is not supported by the available components.' },
];

export function sortedCompactJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(sortedCompactJson).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + sortedCompactJson(v[k])).join(',') + '}';
}

export function buildSatsukiMessages({ request, state, actions, candidateIds, currentSpec }) {
  const ctx = {};
  if (state !== undefined) ctx.state = state;
  if (actions !== undefined) ctx.actions = actions;
  if (candidateIds !== undefined) ctx.candidateIds = candidateIds;
  if (currentSpec) ctx.scene = currentSpec;
  return [
    { role: 'system', content: SATSUKI_SYSTEM_PROMPT },
    { role: 'user', content: `Context: ${sortedCompactJson(ctx)}\nRequest: ${request}` },
  ];
}
