# Reproducing Satsuki Training & WebGPU Export

This guide reproduces the full Satsuki pipeline from scratch on a single CUDA GPU:

1. **Dataset generation** — 18,000 compiler-verified `satsuki-compact-plan/1` training examples + Holdouts A/B/C/D (or download the pre-built [AkaneTendo25/satsuki-dsl-v3](https://huggingface.co/datasets/AkaneTendo25/satsuki-dsl-v3) dataset).
2. **Stage 1 (SFT)** — Full fine-tuning of `Qwen/Qwen3-0.6B` (BF16/FP16 teacher).
3. **Stage 2 (KL-QAT)** — Straight-Through Estimator (STE) Quantization-Aware Training (`0.75 * KL + 0.25 * CE`) with `block_size=32` asymmetric `uint4`/`uint8` fake quantization matching `onnxruntime-genai`.
4. **Stage 3 (WebGPU INT4 ONNX)** — Mixed-precision INT4/INT8 ONNX export + Satsuki graph optimizations (`model_q4f16.onnx` + `model_hybrid_q4f16.onnx` sharing one `model_q4f16.onnx_data` weights file).

For a one-click cloud setup, use [notebooks/satsuki.ipynb](../notebooks/satsuki.ipynb) in Google Colab (`MODE = "train_and_export"`).

---

## Requirements

- **Node.js** `>= 22.12.0` (`npm ci` from repo root)
- **Python** `>= 3.10` with CUDA PyTorch (`pip install -r training/requirements.txt`)
- **GPU VRAM:**
  - Stage 1 (SFT): **~12 GB VRAM** (default `--batch-size 8 --grad-accum 2`; reduce `--batch-size 4 --grad-accum 4` for 8–10 GB GPUs).
  - Stage 2 (KL-QAT): **~16 GB VRAM** (holds BF16 teacher + student simultaneously; works on L4 / A100 / RTX 3090 / 4080 / 5090; on 12–16 GB GPUs use `--batch-size 1 --grad-accum 16`).
  - Stage 3 (ONNX export): CPU RAM **~8 GB** (no GPU required).

Base model used for the published release:
- `Qwen/Qwen3-0.6B` (revision `c1899de289a04d12100db370d81485cdf75e47ca`)

---

## Step 0: Install Dependencies

```bash
npm ci
pip install -r training/requirements.txt
```

---

## Step 1: Prepare Dataset

### Option A — Generate from scratch (deterministic, compiler-verified)

```bash
node training/data/diverse-generator.mjs \
  --out artifacts/datasets/satsuki-dsl/train.jsonl \
  --holdout artifacts/datasets/satsuki-dsl/holdout_a.jsonl \
  --count 18000 --holdout-count 800 --seed 424242

node training/data/build-holdout-b-natural.mjs --out artifacts/datasets/satsuki-dsl/holdout_b_natural.jsonl
node training/data/build-holdout-c-terse.mjs   --out artifacts/datasets/satsuki-dsl/holdout_c_terse.jsonl
node training/data/build-holdout-d-stress.mjs  --out artifacts/datasets/satsuki-dsl/holdout_d_stress.jsonl

# Verify 100% compiler validity on ground-truth targets
node training/benchmarks/eval-dsl.mjs artifacts/datasets/satsuki-dsl/holdout_a.jsonl --self-check
```

### Option B — Download the published `satsuki-dsl-v3` splits

```bash
hf download AkaneTendo25/satsuki-dsl-v3 --repo-type dataset --local-dir artifacts/datasets/satsuki-dsl
```

---

## Step 2: Stage 1 — BF16/FP16 Fine-Tuning (Teacher)

```bash
python training/train_satsuki.py \
  --model Qwen/Qwen3-0.6B \
  --revision c1899de289a04d12100db370d81485cdf75e47ca \
  --train artifacts/datasets/satsuki-dsl/train.jsonl \
  --eval artifacts/datasets/satsuki-dsl/holdout_a.jsonl \
  --out artifacts/runs/sft \
  --epochs 1 --lr 2e-5 --batch-size 8 --grad-accum 2 --seed 42 \
  --save-model

# Evaluate Stage 1 predictions on Holdout A
node training/benchmarks/eval-dsl.mjs \
  artifacts/datasets/satsuki-dsl/holdout_a.jsonl \
  artifacts/runs/sft/predictions.jsonl
```

The saved BF16 teacher checkpoint is written to `artifacts/runs/sft/model`.

---

## Step 3: Stage 2 — KL-Distillation STE QAT

```bash
python training/train_qat.py \
  --teacher artifacts/runs/sft/model \
  --train artifacts/datasets/satsuki-dsl/train.jsonl \
  --out artifacts/runs/qat-bf16 \
  --samples 12000 --max-len 768 --batch-size 2 --grad-accum 8 \
  --lr 1.5e-5 --kl-weight 0.75 --seed 42
```

*(You can also skip Steps 1–2 and start QAT directly from the published Stage 1 teacher with `--teacher AkaneTendo25/satsuki-qwen3-0.6b`.)*

---

## Step 4: Stage 3 — Export Browser WebGPU INT4 ONNX Package

```bash
python training/export_webgpu_onnx.py \
  --model artifacts/runs/qat-bf16 \
  --out artifacts/satsuki-qwen3-0.6b-webgpu
```

This builds `onnx/model_q4f16.onnx`, `onnx/model_hybrid_q4f16.onnx`, and `onnx/model_q4f16.onnx_data`, runs the graph audit (`scripts/audit-onnx-graph.mjs`), and packages `config.json` and tokenizer files directly where `showcase/` expects them.

### Optional: Rebuild DSL n-gram drafting table & run showcase

```bash
node scripts/build-dsl-ngram-table.mjs
npm run showcase
```

---

## Pretrained Checkpoints

All three stages are also published on Hugging Face at [AkaneTendo25/satsuki-qwen3-0.6b](https://huggingface.co/AkaneTendo25/satsuki-qwen3-0.6b):
- Root (`model.safetensors`): Stage 1 BF16 teacher
- `qat-bf16/`: Stage 2 KL-QAT BF16 weights
- `onnx/`: Stage 3 WebGPU QAT INT4 package
