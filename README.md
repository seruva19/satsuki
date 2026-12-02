# Satsuki

Satsuki is a browser-local generative UI framework. A fine-tuned `Qwen3-0.6B` model runs on WebGPU and emits a declarative line DSL (`satsuki-compact-plan/1`); Satsuki validates, compiles, and renders it against host-owned state, bindings, and actions.

No generated HTML, CSS, or JavaScript is executed. Requests outside the registered component catalog or declared host capabilities return an explicit `unsupported` outcome while preserving the current scene and state.

> [!NOTE]
> **Early preview.** Satsuki will evolve. Stay tuned.

![Satsuki browser WebGPU demo](docs/assets/demo.gif)

## Install

Requirements: Node.js 22 or newer, and a WebGPU-capable browser (Chrome or Edge 121+) for neural inference.

```bash
git clone https://github.com/seruva19/satsuki.git
cd satsuki
npm ci
```

Model weights are loaded separately and are not bundled inside the repository.

## Showcase

Place the WebGPU weights (~466 MiB; `onnx/model_q4f16.onnx`, `onnx/model_hybrid_q4f16.onnx`, and shared `onnx/model_q4f16.onnx_data`) in `artifacts/satsuki-qwen3-0.6b-webgpu/` (downloaded from [AkaneTendo25/satsuki-qwen3-0.6b](https://huggingface.co/AkaneTendo25/satsuki-qwen3-0.6b) or exported via the notebook below), then start the local showcase:

```bash
npm run showcase
```

- `http://127.0.0.1:4179/?view=present` — presentation view (loads the model automatically and renders on prompt input or preset selection).
- `http://127.0.0.1:4179/` — inspector view (displays the generated DSL, bound state, and action events).

## Programmatic usage

Deterministic rendering does not require a model, worker, or WebGPU:

```js
import { createSatsukiUi } from 'satsuki-ui/library';
import 'satsuki-ui/styles/minimal.css';

const ui = createSatsukiUi({
  target: document.querySelector('#app'),
  state: { query: '' },
  actions: {
    applyFilters(ctx) {
      console.log(ctx.state.query);
    },
  },
});

ui.render({
  version: '1',
  root: {
    id: 'filters',
    type: 'card',
    children: [
      { id: 'query', type: 'input', label: 'Search', bind: 'query' },
      { id: 'apply', type: 'button', label: 'Apply', action: 'applyFilters' },
    ],
  },
});
```

## Current scope

- **Components:** `heading`, `text`, `input`, `select`, `toggle`, `slider`, `button`, `card`, `row`, `column`, `grid`.
- **Operations:** initial UI creation (`create`), incremental edits (`set`, `unset`, `add`, `remove`, `move`, `replace`), and explicit `unsupported` / `ambiguous` handling.
- **Language:** English prompts.

## Architecture

| Path | Role |
| --- | --- |
| `packages/ir` | Versioned contracts and IR schemas |
| `packages/compiler` | Line DSL parser, validator, semantic lowering, edit transactions |
| `packages/renderer` | Deterministic DOM lifecycle, reconciliation, and state bindings |
| `packages/components` | Component adapters, descriptors, recipes, and styles |
| `packages/inference` | Browser worker runtime and decoding utilities |
| `packages/facade` | Public entry points (`createSatsukiUi`, `createSatsuki`) |
| `showcase/` | Present and Inspect browser showcase |
| `training/` | Dataset generator, trainer, and evaluation scripts |

## Tests

```bash
npm test
```

## Roadmap

- Standalone `satsuki.js` browser library
- Faster WebGPU inference and streaming
- Richer composable UI component catalogs
- Declarative streaming 3D WebGL/Canvas renderer
- Live-editable interactive scenes

## Models and datasets

- Model weights (BF16 teacher, KL-QAT BF16, and WebGPU INT4): [AkaneTendo25/satsuki-qwen3-0.6b](https://huggingface.co/AkaneTendo25/satsuki-qwen3-0.6b)
- Training and evaluation dataset: [AkaneTendo25/satsuki-dsl-v3](https://huggingface.co/datasets/AkaneTendo25/satsuki-dsl-v3)
- Local training, KL-QAT, and WebGPU ONNX export guide: [training/README.md](training/README.md)

## Google Colab

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/seruva19/satsuki/blob/main/notebooks/satsuki.ipynb)
