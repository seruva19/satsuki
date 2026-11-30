"""Test fine-tuned Satsuki V2 Qwen3-0.6B model on Benchmark Battery V3."""

import json
import sys
from pathlib import Path
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

MODEL_PATH = "artifacts/qwen3-06b-v9-ir-full/best"
IR_SYSTEM_PROMPT = (
  'Return exactly one compact JSON object representing a Satsuki UI Plan and no prose or markdown. '
  'The schema is {"op":"create","layout":Layout,"title":string,"items":Array} or {"op":"edit","actions":Array}. '
  'Allowed layout values: card, column, row, grid, dashboard, split. '
  'Split layouts can define ratio: [number, number] and left/right container objects or items array. '
  'Items can be controls, metrics, collections, or containers. '
  'Controls support repeat: integer (1..12) for discrete component quantities. '
  'repeat control fields: type ("button"|"slider"|"toggle"|"input"), repeat (count), prefix (string), labels (array), bindPrefix, actionPrefix, variant, tone, size. '
  'Single control fields: type, label, bind, action, value, min, max, step, options, items, variant, tone, size. '
  'Metric fields: type ("metric"), label, bind, unit, trend, sparkline (boolean). '
  'Collection fields: type ("table"|"list"|"timeline"), bind, columns, title. '
  'Display fields: type ("heading"|"text"|"badge"|"callout"|"progress"|"avatar"|"divider"|"code"|"chart"), variant, tone. '
  'Container fields: type ("card"|"column"|"row"|"grid"|"accordion"|"split"), title, columns, items, variant. '
  'Edit plan format: {"op":"edit","actions":[{"action":"set"|"add"|"remove"|"replace",target:string,...}]}. '
  'In edit plans, target can be an exact element ID, semantic component type (e.g. "slider"), or label.'
)

def main():
    print(f"Loading model from {MODEL_PATH}...", flush=True)
    tokenizer = AutoTokenizer.from_pretrained(MODEL_PATH)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"Running on device: {device}", flush=True)
    model = AutoModelForCausalLM.from_pretrained(
        MODEL_PATH,
        torch_dtype=torch.bfloat16 if device == "cuda" else torch.float32,
        device_map=device
    )
    model.eval()

    battery_file = Path("artifacts/benchmarks/benchmark_battery_v3.jsonl")
    tasks = []
    if battery_file.exists():
        with open(battery_file, "r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    tasks.append(json.loads(line))
    print(f"Loaded {len(tasks)} tasks from {battery_file}", flush=True)

    outputs = {}

    for idx, item in enumerate(tasks):
        qid = item["benchmark_id"]
        req = item["request"]
        kind = item.get("kind", "creation")
        
        # Guardrail tasks are intercepted client-side
        if kind == "guardrail":
            continue

        context = {
            "request": req,
            "data": item.get("data", {}),
            "state": item.get("state", {}),
            "actions": item.get("actions", [])
        }
        if kind == "edit" and "currentSpec" in item:
            context["currentSpec"] = item["currentSpec"]

        user_json = json.dumps(context, ensure_ascii=False)
        messages = [
            {"role": "system", "content": IR_SYSTEM_PROMPT},
            {"role": "user", "content": user_json}
        ]
        prompt_text = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
            enable_thinking=False
        )
        inputs = tokenizer(prompt_text, return_tensors="pt").to(device)

        with torch.no_grad():
            gen_ids = model.generate(
                **inputs,
                max_new_tokens=128,
                do_sample=False,
                pad_token_id=tokenizer.eos_token_id
            )
        new_ids = gen_ids[0][inputs["input_ids"].shape[1]:]
        gen_text = tokenizer.decode(new_ids, skip_special_tokens=True).strip()

        # Extract JSON from potential code fences or trailing content
        clean_text = gen_text
        if "```json" in clean_text:
            clean_text = clean_text.split("```json")[1].split("```")[0].strip()
        elif "```" in clean_text:
            clean_text = clean_text.split("```")[1].split("```")[0].strip()

        print(f"[{idx+1}/{len(tasks)}] {qid} | Req: {req[:40]} -> {clean_text[:60]}...", flush=True)
        outputs[qid] = clean_text

    out_file = Path("artifacts/benchmarks/neural_model_outputs.json")
    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(json.dumps(outputs, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nSaved {len(outputs)} neural model outputs to {out_file}", flush=True)

if __name__ == "__main__":
    main()
