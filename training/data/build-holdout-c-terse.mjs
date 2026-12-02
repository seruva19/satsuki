// Terse / casual free-form English Holdout C (tests compile validity on short prompts without explicit bindings).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildSatsukiMessages } from './satsuki-vocab.mjs';

const TERSE_PROMPTS = [
  'three buttons and one slider',
  'two sliders and a button',
  'a search input and two buttons',
  'one heading, two toggles, and a submit button',
  'row with 3 buttons',
  'card with two sliders and a toggle',
  'make a dropdown and a button',
  'simple UI with 2 inputs and 1 button',
  'four buttons in a row',
  'a toggle, a slider, and a text note',
  'create a grid with 3 buttons and 2 toggles',
  'two text inputs, a dropdown, and a button',
  'heading and three sliders',
  'panel with one input and one toggle',
  'card with a heading, a slider, and two buttons',
  '1 slider and 2 buttons',
];

const SHOWCASE_STATE = {
  filters: { query: '', status: 'All', minScore: 70, inStock: true },
  home: { lights: true, brightness: 75 },
  eq: { bass: 5, treble: 6 },
  ci: { branch: 'main', runTests: true },
  settings: { darkMode: false, volume: 65, theme: 'System' },
};
const SHOWCASE_ACTIONS = ['applyFilters', 'deployNow', 'exportCsv', 'resetEq', 'resetFilters', 'saveSettings'];

async function main() {
  const argv = process.argv.slice(2);
  let customOut = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && i + 1 < argv.length) customOut = argv[++i];
    else if (argv[i].startsWith('--out=')) customOut = argv[i].slice('--out='.length);
    else if (!argv[i].startsWith('-') && !customOut) customOut = argv[i];
  }
  const outPath = customOut ? resolve(customOut) : resolve('artifacts/datasets/satsuki-dsl', 'holdout_c_terse.jsonl');
  await mkdir(dirname(outPath), { recursive: true });
  const rows = TERSE_PROMPTS.map((req, idx) => ({
    id: `hc-ts-${idx}`,
    kind: 'terse',
    context: { state: SHOWCASE_STATE, actions: SHOWCASE_ACTIONS },
    request: req,
    target: 'satsuki-compact-plan/1 create column\nbutton label="Ok"\nend',
    messages: buildSatsukiMessages({ request: req, state: SHOWCASE_STATE, actions: SHOWCASE_ACTIONS }),
  }));
  await writeFile(outPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  console.log(`Wrote ${rows.length} terse free-form cases -> ${outPath}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
