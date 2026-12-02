"""Stage 2: KL-Distillation Straight-Through Estimator (STE) QAT for Satsuki.

Trains a student copy of the Stage 1 BF16 teacher with exact block_size=32
asymmetric uint4/uint8 fake quantization matching onnxruntime-genai's
mixed-precision WebGPU INT4 export:
  - Mixed INT8: q_proj, k_proj, v_proj, down_proj in first/last eighth of
    layers and every 3rd layer (idx % 3 == 0).
  - INT4: all remaining transformer linear layers.
  - Frozen: embed_tokens and lm_head.
"""
import argparse
import json
import math
import shutil
import time
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer, get_cosine_schedule_with_warmup


def fake_quant_uint_block(w: torch.Tensor, bits: int, block_size: int) -> torch.Tensor:
    qmax = float((1 << bits) - 1)
    orig_dtype = w.dtype
    wf = w.float()
    out_f, in_f = wf.shape
    w_g = wf.reshape(out_f, in_f // block_size, block_size)
    w_min = w_g.amin(dim=-1, keepdim=True).clamp(max=0.0)
    w_max = w_g.amax(dim=-1, keepdim=True).clamp(min=0.0)
    scale = (w_max - w_min).clamp(min=1e-7) / qmax
    zp = (-w_min / scale).round().clamp(0.0, qmax)
    q = (w_g / scale + zp).round().clamp(0.0, qmax)
    w_q = ((q - zp) * scale).reshape(out_f, in_f).to(orig_dtype)
    return w + (w_q - w).detach()


class QATLinear(nn.Module):
    def __init__(self, linear: nn.Linear, bits: int, block_size: int):
        super().__init__()
        self.in_features = linear.in_features
        self.out_features = linear.out_features
        self.bits = bits
        self.block_size = block_size
        self.weight = linear.weight
        self.bias = linear.bias

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return F.linear(x, fake_quant_uint_block(self.weight, self.bits, self.block_size), self.bias)


def is_mixed_int8(idx: int, num_layers: int, name: str) -> bool:
    eighth = max(1, num_layers // 8)
    if name in ("q_proj", "k_proj", "v_proj", "down_proj"):
        if idx < eighth or idx >= num_layers - eighth or idx % 3 == 0:
            return True
    return False


def main():
    ap = argparse.ArgumentParser(description="Stage 2 KL-Distillation STE QAT for Satsuki")
    ap.add_argument("--teacher", required=True, help="Path or HF repo id of Stage 1 BF16 teacher checkpoint")
    ap.add_argument("--train", required=True, help="Path to train.jsonl")
    ap.add_argument("--out", required=True, help="Output directory for QAT BF16 checkpoint")
    ap.add_argument("--samples", type=int, default=12000, help="Number of evenly strided train rows to use")
    ap.add_argument("--max-len", type=int, default=768)
    ap.add_argument("--batch-size", type=int, default=2)
    ap.add_argument("--grad-accum", type=int, default=8)
    ap.add_argument("--lr", type=float, default=1.5e-5)
    ap.add_argument("--weight-decay", type=float, default=0.01)
    ap.add_argument("--kl-weight", type=float, default=0.75)
    ap.add_argument("--block-size", type=int, default=32)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU is required for KL-QAT training.")

    torch.manual_seed(args.seed)
    torch.cuda.manual_seed_all(args.seed)
    torch.backends.cuda.matmul.allow_tf32 = True

    out_dir = Path(args.out)
    print(f"[qat:init] GPU: {torch.cuda.get_device_name(0)} | teacher: {args.teacher}", flush=True)

    tok = AutoTokenizer.from_pretrained(args.teacher)
    pad_id = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id

    rows = [json.loads(line) for line in Path(args.train).read_text(encoding="utf-8").splitlines() if line.strip()]
    n_take = min(args.samples, len(rows))
    if n_take == 0:
        raise ValueError(f"No rows found in {args.train}")
    step = len(rows) / n_take
    sub_rows = [rows[int(i * step)] for i in range(n_take)]

    items = []
    for r in sub_rows:
        raw_msgs = r["messages"]
        msgs = raw_msgs[:3] if len(raw_msgs) >= 3 else raw_msgs[:2] + [{"role": "assistant", "content": r["target"]}]
        full_ids = tok.encode(
            tok.apply_chat_template(msgs, tokenize=False, add_generation_prompt=False, enable_thinking=False),
            add_special_tokens=False,
        )[: args.max_len]
        prompt_len = len(
            tok.encode(
                tok.apply_chat_template(msgs[:2], tokenize=False, add_generation_prompt=True, enable_thinking=False),
                add_special_tokens=False,
            )
        )
        if prompt_len < len(full_ids):
            items.append((full_ids, [-100] * prompt_len + full_ids[prompt_len:]))

    print(f"[qat:data] Loaded {len(items)}/{n_take} sequences (max_len={args.max_len})", flush=True)

    use_bf16 = torch.cuda.is_bf16_supported()
    dtype = torch.bfloat16 if use_bf16 else torch.float16
    print(f"[qat:init] Precision: {'bf16' if use_bf16 else 'fp16 (GradScaler)'}", flush=True)

    teacher = AutoModelForCausalLM.from_pretrained(args.teacher, dtype=dtype, device_map="cuda").eval()
    for p in teacher.parameters():
        p.requires_grad_(False)

    student = AutoModelForCausalLM.from_pretrained(args.teacher, dtype=dtype, device_map="cuda")
    student.config.use_cache = False
    student.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    for n, p in student.named_parameters():
        if "embed_tokens" in n or "lm_head" in n:
            p.requires_grad_(False)

    n_layers = len(student.model.layers)
    n_int4, n_int8 = 0, 0
    for idx, layer in enumerate(student.model.layers):
        for pname in ("self_attn", "mlp"):
            parent = getattr(layer, pname)
            for cname, child in list(parent.named_children()):
                if isinstance(child, nn.Linear) and child.in_features % args.block_size == 0:
                    bits = 8 if is_mixed_int8(idx, n_layers, cname) else 4
                    setattr(parent, cname, QATLinear(child, bits, args.block_size))
                    if bits == 8:
                        n_int8 += 1
                    else:
                        n_int4 += 1
    print(f"[qat:wrap] Wrapped {n_int4} INT4 + {n_int8} INT8 linear layers (block_size={args.block_size})", flush=True)

    trainable = [p for p in student.parameters() if p.requires_grad]
    opt = torch.optim.AdamW(trainable, lr=args.lr, weight_decay=args.weight_decay)
    scaler = torch.amp.GradScaler("cuda", enabled=(not use_bf16))
    bs, ga = args.batch_size, args.grad_accum
    total_steps = math.ceil(len(items) / (bs * ga))
    sched = get_cosine_schedule_with_warmup(opt, max(1, int(total_steps * 0.05)), total_steps)
    ce_weight = 1.0 - args.kl_weight

    student.train()
    opt.zero_grad(set_to_none=True)
    t0 = time.time()
    opt_step = 0
    running_loss = 0.0

    for s_idx in range(0, len(items), bs):
        batch = items[s_idx : s_idx + bs]
        ml = max(len(x[0]) for x in batch)
        inp = torch.tensor([x[0] + [pad_id] * (ml - len(x[0])) for x in batch], device="cuda")
        msk = torch.tensor([[1] * len(x[0]) + [0] * (ml - len(x[0])) for x in batch], device="cuda")
        lab = torch.tensor([x[1] + [-100] * (ml - len(x[1])) for x in batch], device="cuda")
        sl = lab[:, 1:]
        rm = sl != -100
        if not rm.any():
            continue
        with torch.no_grad():
            t_probs = F.softmax(
                teacher(input_ids=inp, attention_mask=msk, use_cache=False).logits[:, :-1, :][rm].float(),
                dim=-1,
            )
        s_logits = student(input_ids=inp, attention_mask=msk, use_cache=False).logits[:, :-1, :][rm].float()
        loss = (
            ce_weight * F.cross_entropy(s_logits, sl[rm])
            + args.kl_weight * F.kl_div(F.log_softmax(s_logits, dim=-1), t_probs, reduction="batchmean")
        ) / ga
        scaler.scale(loss).backward()
        running_loss += loss.item()
        if ((s_idx // bs) + 1) % ga == 0 or s_idx + bs >= len(items):
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(trainable, 1.0)
            scaler.step(opt)
            scaler.update()
            sched.step()
            opt.zero_grad(set_to_none=True)
            opt_step += 1
            if opt_step % max(1, total_steps // 10) == 0 or opt_step == total_steps:
                elapsed = time.time() - t0
                print(
                    f"[qat] step {opt_step}/{total_steps} | loss={running_loss:.4f} | lr={sched.get_last_lr()[0]:.2e} | {elapsed:.1f}s",
                    flush=True,
                )
            running_loss = 0.0

    # Unwrap QATLinear back to standard nn.Linear before saving
    for layer in student.model.layers:
        for pname in ("self_attn", "mlp"):
            parent = getattr(layer, pname)
            for cname, child in list(parent.named_children()):
                if isinstance(child, QATLinear):
                    lin = nn.Linear(
                        child.in_features,
                        child.out_features,
                        bias=(child.bias is not None),
                        dtype=child.weight.dtype,
                        device=child.weight.device,
                    )
                    lin.weight = child.weight
                    lin.bias = child.bias
                    setattr(parent, cname, lin)

    student.gradient_checkpointing_disable()
    student.config.use_cache = True
    shutil.rmtree(out_dir, ignore_errors=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    student.save_pretrained(str(out_dir))
    tok.save_pretrained(str(out_dir))

    elapsed = time.time() - t0
    manifest = {
        "teacher": args.teacher,
        "train_samples": len(items),
        "max_len": args.max_len,
        "batch_size": bs,
        "grad_accum": ga,
        "lr": args.lr,
        "kl_weight": args.kl_weight,
        "block_size": args.block_size,
        "seed": args.seed,
        "wrapped_int4": n_int4,
        "wrapped_int8": n_int8,
        "train_seconds": round(elapsed, 1),
    }
    (out_dir / "qat_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"[qat:save] Saved KL-QAT checkpoint in {elapsed:.1f}s -> {out_dir}", flush=True)


if __name__ == "__main__":
    main()
