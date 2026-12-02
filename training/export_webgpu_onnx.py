"""Stage 3: Export a Satsuki BF16/QAT checkpoint to Browser WebGPU INT4 ONNX.

Builds the mixed-precision INT4/INT8 ONNX graph via onnxruntime-genai, patches
symbolic kv_cache_dim and external data locations, runs Satsuki's graph
optimizers (model_q4f16.onnx + model_hybrid_q4f16.onnx sharing one
model_q4f16.onnx_data weights file), audits both graphs, and packages
tokenizer/config files for @satsuki/inference and showcase/.
"""
import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

import onnx


def run_cmd(cmd: list[str], cwd: Path | None = None) -> None:
    print("$ " + " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True, cwd=str(cwd) if cwd else None)


def main():
    ap = argparse.ArgumentParser(description="Export Satsuki checkpoint to WebGPU INT4 ONNX package")
    ap.add_argument("--model", required=True, help="Input HF checkpoint directory (Stage 2 QAT or Stage 1 SFT)")
    ap.add_argument("--out", required=True, help="Output package directory (e.g. artifacts/satsuki-qwen3-0.6b-webgpu)")
    ap.add_argument("--raw-dir", default=None, help="Temporary directory for raw onnxruntime-genai builder output")
    ap.add_argument("--archive", default=None, help="Optional .tar archive path to bundle the exported package")
    ap.add_argument("--repo-root", default=None, help="Repository root containing scripts/ (default: parent of training/)")
    ap.add_argument("--keep-raw", action="store_true", help="Keep intermediate raw ONNX directory")
    args = ap.parse_args()

    model_dir = Path(args.model).resolve()
    pkg_dir = Path(args.out).resolve()
    repo_root = Path(args.repo_root).resolve() if args.repo_root else Path(__file__).resolve().parent.parent
    raw_dir = Path(args.raw_dir).resolve() if args.raw_dir else (pkg_dir.parent / f".{pkg_dir.name}_raw")

    cfg_path = model_dir / "config.json"
    if not cfg_path.exists():
        raise FileNotFoundError(f"config.json not found in {model_dir}")

    # Normalize config.json for onnxruntime-genai builder
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    cfg["rope_theta"] = cfg.get("rope_theta") or cfg.get("rope_parameters", {}).get("rope_theta") or 1000000
    cfg["use_cache"] = True
    cfg_path.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")

    shutil.rmtree(raw_dir, ignore_errors=True)
    shutil.rmtree(pkg_dir, ignore_errors=True)
    (pkg_dir / "onnx").mkdir(parents=True, exist_ok=True)

    run_cmd(
        [
            sys.executable,
            "-m",
            "onnxruntime_genai.models.builder",
            "-i",
            str(model_dir),
            "-o",
            str(raw_dir),
            "-p",
            "int4",
            "-e",
            "webgpu",
            "--extra_options",
            "use_webgpu_fp32=false",
            "is_symmetric=false",
            "matmul_mixed_precision=last_matmul:int8,mixed_layers:int8",
        ]
    )

    onnx_candidates = sorted(raw_dir.glob("*.onnx"))
    if not onnx_candidates:
        raise FileNotFoundError(f"No .onnx graph produced in {raw_dir}")
    src_graph = onnx_candidates[0]

    model_proto = onnx.load(str(src_graph), load_external_data=False)
    head_dim = int(cfg.get("head_dim") or (cfg["hidden_size"] // cfg["num_attention_heads"]))
    for coll in (model_proto.graph.input, model_proto.graph.output, model_proto.graph.value_info):
        for tensor in coll:
            if tensor.type.HasField("tensor_type") and tensor.type.tensor_type.HasField("shape"):
                for dim in tensor.type.tensor_type.shape.dim:
                    if dim.dim_param == "kv_cache_dim":
                        dim.ClearField("dim_param")
                        dim.dim_value = head_dim
    for t in model_proto.graph.initializer:
        for kv in t.external_data:
            if kv.key == "location":
                kv.value = "model_q4f16.onnx_data"

    raw_onnx_path = raw_dir / "model_q4f16.raw.onnx"
    onnx.save(model_proto, str(raw_onnx_path))

    data_files = sorted(raw_dir.glob("*.onnx.data")) + sorted(raw_dir.glob("*.onnx_data"))
    if not data_files:
        raise FileNotFoundError(f"No external weights file (.onnx.data / .onnx_data) found in {raw_dir}")
    shutil.copy2(data_files[0], pkg_dir / "onnx" / "model_q4f16.onnx_data")

    std_onnx = pkg_dir / "onnx" / "model_q4f16.onnx"
    hybrid_onnx = pkg_dir / "onnx" / "model_hybrid_q4f16.onnx"
    run_cmd(["node", "scripts/optimize-onnx-spec-logits.mjs", "--in", str(raw_onnx_path), "--out", str(std_onnx)], cwd=repo_root)
    run_cmd(["node", "scripts/optimize-onnx-hybrid-lmhead.mjs", "--in", str(raw_onnx_path), "--out", str(hybrid_onnx)], cwd=repo_root)
    run_cmd(["node", "scripts/audit-onnx-graph.mjs", "--model", str(std_onnx)], cwd=repo_root)
    run_cmd(["node", "scripts/audit-onnx-graph.mjs", "--model", str(hybrid_onnx)], cwd=repo_root)

    for fname in ["config.json", "generation_config.json", "tokenizer.json", "tokenizer_config.json", "chat_template.jinja"]:
        src = model_dir / fname
        if src.exists():
            shutil.copy2(src, pkg_dir / fname)

    pkg_cfg = json.loads((pkg_dir / "config.json").read_text(encoding="utf-8"))
    pkg_cfg["use_cache"] = True
    pkg_cfg["transformers.js_config"] = {
        "kv_cache_dtype": {"q4f16": "float16"},
        "use_external_data_format": {"model_q4f16.onnx": 1},
    }
    (pkg_dir / "config.json").write_text(json.dumps(pkg_cfg, indent=2) + "\n", encoding="utf-8")

    jinja_path = pkg_dir / "chat_template.jinja"
    tok_cfg_path = pkg_dir / "tokenizer_config.json"
    if jinja_path.exists() and tok_cfg_path.exists():
        tok_cfg = json.loads(tok_cfg_path.read_text(encoding="utf-8"))
        if not tok_cfg.get("chat_template"):
            tok_cfg["chat_template"] = jinja_path.read_text(encoding="utf-8")
            tok_cfg_path.write_text(json.dumps(tok_cfg, indent=2) + "\n", encoding="utf-8")

    if not args.keep_raw:
        shutil.rmtree(raw_dir, ignore_errors=True)

    if args.archive:
        archive_path = Path(args.archive).resolve()
        archive_path.parent.mkdir(parents=True, exist_ok=True)
        run_cmd(["tar", "-cf", str(archive_path), "-C", str(pkg_dir.parent), pkg_dir.name])
        print(
            f"[export] Packaged WebGPU QAT INT4 archive -> {archive_path} ({archive_path.stat().st_size / (1024 * 1024):.1f} MiB)",
            flush=True,
        )
    else:
        total_mib = sum(p.stat().st_size for p in pkg_dir.rglob("*") if p.is_file()) / (1024 * 1024)
        print(f"[export] Packaged WebGPU QAT INT4 model -> {pkg_dir} ({total_mib:.1f} MiB)", flush=True)


if __name__ == "__main__":
    main()
