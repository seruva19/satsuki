"""Batched full fine-tuning and greedy evaluation for Satsuki."""
import argparse
import json
import math
import os
import time
from pathlib import Path

import torch
from torch.utils.data import DataLoader, Dataset
from transformers import AutoModelForCausalLM, AutoTokenizer, get_cosine_schedule_with_warmup


class SatsukiChatDataset(Dataset):
    def __init__(self, rows, tokenizer, max_len=1024):
        self.samples = []
        eos_id = tokenizer.eos_token_id
        for r in rows:
            prompt_text = tokenizer.apply_chat_template(
                r["messages"],
                tokenize=False,
                add_generation_prompt=True,
                enable_thinking=False,
            )
            prompt_ids = tokenizer(prompt_text, add_special_tokens=False)["input_ids"]
            target_ids = tokenizer(r["target"], add_special_tokens=False)["input_ids"] + [eos_id]
            input_ids = prompt_ids + target_ids
            if len(input_ids) > max_len:
                continue
            labels = [-100] * len(prompt_ids) + target_ids
            self.samples.append((input_ids, labels))

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx):
        return self.samples[idx]


class CollateFn:
    def __init__(self, pad_id):
        self.pad_id = pad_id

    def __call__(self, batch):
        max_len = max(len(x[0]) for x in batch)
        # Pad to multiple of 8 for Tensor Core efficiency
        max_len = ((max_len + 7) // 8) * 8
        input_ids, attention_mask, labels = [], [], []
        for ids, lbls in batch:
            pad = max_len - len(ids)
            input_ids.append(ids + [self.pad_id] * pad)
            attention_mask.append([1] * len(ids) + [0] * pad)
            labels.append(lbls + [-100] * pad)
        return {
            "input_ids": torch.tensor(input_ids, dtype=torch.long),
            "attention_mask": torch.tensor(attention_mask, dtype=torch.long),
            "labels": torch.tensor(labels, dtype=torch.long),
        }


def make_collate(pad_id):
    return CollateFn(pad_id)


@torch.no_grad()
def run_eval_generation(model, tokenizer, eval_rows, out_path, batch_size=32, max_new_tokens=256):
    model.eval()
    tokenizer.padding_side = "left"
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token_id = tokenizer.eos_token_id

    prompts = [
        tokenizer.apply_chat_template(
            r["messages"], tokenize=False, add_generation_prompt=True, enable_thinking=False
        )
        for r in eval_rows
    ]
    results = []
    t0 = time.time()
    for i in range(0, len(prompts), batch_size):
        batch_prompts = prompts[i : i + batch_size]
        batch_rows = eval_rows[i : i + batch_size]
        enc = tokenizer(batch_prompts, return_tensors="pt", padding=True, truncation=True, max_length=1024).to(model.device)
        gen = model.generate(
            **enc,
            max_new_tokens=max_new_tokens,
            do_sample=False,
            use_cache=True,
            pad_token_id=tokenizer.pad_token_id,
            eos_token_id=tokenizer.eos_token_id,
        )
        prompt_len = enc["input_ids"].shape[1]
        for row, seq in zip(batch_rows, gen):
            text = tokenizer.decode(seq[prompt_len:], skip_special_tokens=True).strip()
            results.append({"id": row["id"], "kind": row["kind"], "prediction": text})
    elapsed = time.time() - t0
    with open(out_path, "w", encoding="utf-8") as f:
        for r in results:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"[eval] Generated {len(results)} predictions in {elapsed:.1f}s -> {out_path}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="Qwen/Qwen3-0.6B")
    ap.add_argument("--revision", default=None, help="Optional Hugging Face model revision/commit hash")
    ap.add_argument("--train", required=True)
    ap.add_argument("--eval", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--batch-size", type=int, default=8)
    ap.add_argument("--grad-accum", type=int, default=2)
    ap.add_argument("--lr", type=float, default=2e-5)
    ap.add_argument("--epochs", type=int, default=1)
    ap.add_argument("--max-len", type=int, default=1024)
    ap.add_argument("--eval-batch-size", type=int, default=32)
    ap.add_argument("--save-model", action="store_true")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    torch.backends.cuda.matmul.allow_tf32 = True
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"[init] GPU: {torch.cuda.get_device_name(0)} | model: {args.model}", flush=True)
    hf_kwargs = {"revision": args.revision} if args.revision else {}
    tokenizer = AutoTokenizer.from_pretrained(args.model, **hf_kwargs)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token_id = tokenizer.eos_token_id

    train_rows = [json.loads(line) for line in open(args.train, encoding="utf-8") if line.strip()]
    eval_rows = [json.loads(line) for line in open(args.eval, encoding="utf-8") if line.strip()]
    ds = SatsukiChatDataset(train_rows, tokenizer, max_len=args.max_len)
    print(f"[data] Train rows: {len(train_rows)} (kept {len(ds)} <= {args.max_len} tok) | Eval rows: {len(eval_rows)}", flush=True)

    loader = DataLoader(
        ds,
        batch_size=args.batch_size,
        shuffle=True,
        collate_fn=make_collate(tokenizer.pad_token_id),
        num_workers=2,
        pin_memory=True,
    )

    use_bf16 = torch.cuda.is_bf16_supported()
    amp_dtype = torch.bfloat16 if use_bf16 else torch.float16
    print(f"[init] Precision: {'bf16' if use_bf16 else 'fp16 (GradScaler)'}", flush=True)

    model = AutoModelForCausalLM.from_pretrained(
        args.model,
        dtype=amp_dtype,
        attn_implementation="sdpa",
        **hf_kwargs,
    ).cuda()
    model.config.use_cache = False
    model.gradient_checkpointing_enable()

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    scaler = torch.amp.GradScaler("cuda", enabled=(not use_bf16))
    total_steps = math.ceil(len(loader) / args.grad_accum) * args.epochs
    warmup_steps = max(1, int(total_steps * 0.05))
    scheduler = get_cosine_schedule_with_warmup(optimizer, warmup_steps, total_steps)

    model.train()
    t0 = time.time()
    opt_step = 0
    running_loss = 0.0
    optimizer.zero_grad(set_to_none=True)

    for epoch in range(args.epochs):
        for step, batch in enumerate(loader, 1):
            batch = {k: v.cuda(non_blocking=True) for k, v in batch.items()}
            with torch.amp.autocast("cuda", dtype=amp_dtype):
                loss = model(**batch).loss / args.grad_accum
            scaler.scale(loss).backward()
            running_loss += loss.item()
            if step % args.grad_accum == 0 or step == len(loader):
                scaler.unscale_(optimizer)
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                scaler.step(optimizer)
                scaler.update()
                scheduler.step()
                optimizer.zero_grad(set_to_none=True)
                opt_step += 1
                if opt_step % max(1, total_steps // 10) == 0 or opt_step == total_steps:
                    elapsed = time.time() - t0
                    print(
                        f"[train] step {opt_step}/{total_steps} | loss={running_loss:.4f} | lr={scheduler.get_last_lr()[0]:.2e} | {elapsed:.1f}s",
                        flush=True,
                    )
                running_loss = 0.0

    train_sec = time.time() - t0
    print(f"[train] Done in {train_sec:.1f}s ({len(ds) * args.epochs / train_sec:.1f} rows/s)", flush=True)

    model.gradient_checkpointing_disable()
    model.config.use_cache = True
    if args.save_model:
        model_dir = out_dir / "model"
        model.save_pretrained(model_dir)
        tokenizer.save_pretrained(model_dir)
        print(f"[save] Saved model -> {model_dir}", flush=True)

    run_eval_generation(
        model,
        tokenizer,
        eval_rows,
        out_dir / "predictions.jsonl",
        batch_size=args.eval_batch_size,
    )

    manifest = {
        "model": args.model,
        "train_rows": len(ds),
        "eval_rows": len(eval_rows),
        "lr": args.lr,
        "batch_size": args.batch_size,
        "grad_accum": args.grad_accum,
        "epochs": args.epochs,
        "train_seconds": round(train_sec, 1),
    }
    (out_dir / "run_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
