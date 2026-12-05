"""Kera fine-tuning trainer: pulls its job from Kera, runs QLoRA, uploads the result.

Env: KERA_URL, KERA_JOB, KERA_TOKEN. The protocol lives in protocol.py (standard library only); torch, transformers, trl,
peft and bitsandbytes are imported inside the training functions, so everything else runs and tests without a GPU."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tarfile
import time

from protocol import Cancelled, Client, Events, Heartbeat, Unauthorized, log

WORK = os.environ.get("KERA_WORK", "/work")
LLAMA = os.environ.get("LLAMA_CPP_DIR", "/opt/llama.cpp")


def detect_gpu() -> dict | None:
    """{name, vram_gb} of the first NVIDIA GPU, or None. nvidia-smi first (no torch needed)."""
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=20, check=True).stdout.splitlines()[0]
        name, mib = [x.strip() for x in out.rsplit(",", 1)]
        return {"name": name, "vram_gb": round(float(mib) / 1024, 1)}
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


def tar_dir(src: str, dest: str) -> str:
    with tarfile.open(dest, "w") as t:  # plain tar: safetensors do not compress
        for name in sorted(os.listdir(src)):
            t.add(os.path.join(src, name), arcname=name)
    return dest


def sh(cmd: list, hb: Heartbeat) -> None:
    """Run a long command; stop it if the heartbeat learns the job was cancelled."""
    proc = subprocess.Popen(cmd)
    while True:
        try:
            if proc.wait(timeout=1) != 0:
                raise subprocess.CalledProcessError(proc.returncode, cmd[:2])
            return
        except subprocess.TimeoutExpired:
            if hb.cancelled.is_set():
                proc.terminate()
                proc.wait()
                hb.check()


def read_dataset(path: str) -> tuple[list, list]:
    train, val = [], []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                row = json.loads(line)
                (val if row.get("split") == "val" else train).append({"messages": row["messages"]})
    return train, val


def train_adapter(spec: dict, data: str, out: str, events: Events) -> str:
    """QLoRA with TRL + PEFT + bitsandbytes (4-bit NF4). Returns the adapter directory."""
    import torch
    from datasets import Dataset
    from peft import LoraConfig
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, TrainerCallback
    from trl import SFTConfig, SFTTrainer

    p, hf_id = spec["preset"], spec["student"]["hf_id"]
    train, val = read_dataset(data)
    if not train:
        raise RuntimeError("the dataset has no training examples")
    events.send("prepare", message=f"loading {hf_id}", force=True)
    dtype = torch.bfloat16 if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else torch.float16
    with Heartbeat(events.client, "prepare", f"downloading and loading {hf_id}"):  # a first download is many GB
        tok = AutoTokenizer.from_pretrained(hf_id)
        if tok.pad_token is None:
            tok.pad_token = tok.eos_token
        model = AutoModelForCausalLM.from_pretrained(
            hf_id, device_map={"": 0}, torch_dtype=dtype,
            quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=dtype))

    class Report(TrainerCallback):
        started = 0.0

        def on_train_begin(self, args, state, control, **kw):
            self.started = time.monotonic()

        def on_log(self, args, state, control, logs=None, **kw):
            logs = logs or {}
            if "loss" not in logs and "eval_loss" not in logs:
                return
            step, total = state.global_step, state.max_steps
            eta = (time.monotonic() - self.started) / step * (total - step) if step else None
            try:
                events.send("train", step, total, logs.get("loss"), logs.get("learning_rate"), eta, f"epoch {logs.get('epoch', 0):.2f}")
            except Cancelled:
                control.should_training_stop = True
                self.cancelled = True

    report = Report()
    cfg = SFTConfig(
        output_dir=os.path.join(out, "run"), num_train_epochs=p["epochs"], learning_rate=p["lr"], max_length=p["max_seq_len"],
        # ponytail: fixed effective batch of 16 (2 x 8); fits 24 GB at 2k tokens, scale by VRAM if smaller cards matter
        per_device_train_batch_size=2, gradient_accumulation_steps=8, gradient_checkpointing=True, optim="paged_adamw_8bit",
        lr_scheduler_type="cosine", warmup_ratio=0.03, logging_steps=1, save_strategy="no", report_to="none",
        bf16=dtype == torch.bfloat16, fp16=dtype == torch.float16,
        eval_strategy="epoch" if val else "no")
    trainer = SFTTrainer(
        model=model, args=cfg, train_dataset=Dataset.from_list(train), eval_dataset=Dataset.from_list(val) if val else None,
        processing_class=tok, callbacks=[report],  # the "messages" column is rendered with the tokenizer's chat template
        peft_config=LoraConfig(r=p["rank"], lora_alpha=p["alpha"], lora_dropout=0.05, target_modules="all-linear", task_type="CAUSAL_LM"))
    events.send("train", 0, 0, message="training started", force=True)
    trainer.train()
    if getattr(report, "cancelled", False):
        raise Cancelled("cancelled by Kera")
    adapter = os.path.join(out, "adapter")
    trainer.model.save_pretrained(adapter, safe_serialization=True)
    tok.save_pretrained(adapter)
    return adapter


def export_gguf(spec: dict, adapter: str, out: str, events: Events) -> str:
    """Merge the adapter into the full-precision student, convert with llama.cpp, quantize to Q4_K_M."""
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    hf_id = spec["student"]["hf_id"]
    events.send("merge", message="merging the adapter into the base model", force=True)
    f16, q4 = os.path.join(out, "model-f16.gguf"), os.path.join(out, "model-Q4_K_M.gguf")
    mdir = os.path.join(out, "merged")
    with Heartbeat(events.client, "merge", "merging the adapter into the base model") as hb:  # minutes with no metrics
        base = AutoModelForCausalLM.from_pretrained(hf_id, torch_dtype=torch.bfloat16, device_map={"": "cpu"})  # ponytail: CPU merge, slow but never out of VRAM
        merged = PeftModel.from_pretrained(base, adapter).merge_and_unload()
        merged.save_pretrained(mdir, safe_serialization=True)
        AutoTokenizer.from_pretrained(hf_id).save_pretrained(mdir)
        del base, merged
        hb.check()
        events.send("export", message="converting to GGUF", force=True)
        hb.set("export", "converting to GGUF")
        sh([sys.executable, os.path.join(LLAMA, "convert_hf_to_gguf.py"), mdir, "--outfile", f16, "--outtype", "f16"], hb)
        events.send("export", message="quantizing to Q4_K_M", force=True)
        hb.set("export", "quantizing to Q4_K_M")
        sh([os.path.join(LLAMA, "llama-quantize"), f16, q4, "Q4_K_M"], hb)
    shutil.rmtree(mdir)
    os.remove(f16)
    return q4


def run(spec: dict, data: str, out: str, events: Events) -> list[tuple[str, str]]:
    """The heavy part: [(kind, file)] to upload. KERA_TRAINER_BACKEND picks the training code: `trl` (default, this file) or
    `unsloth` (train_unsloth.py, present only in the opt-in variant image)."""
    backend = os.environ.get("KERA_TRAINER_BACKEND", "trl")
    if backend == "unsloth":
        sys.modules.setdefault("train", sys.modules[__name__])  # started as a script this module is __main__: let train_unsloth import it, not a copy
        try:
            import train_unsloth
        except ImportError as e:
            raise RuntimeError("KERA_TRAINER_BACKEND=unsloth needs the Unsloth variant of the trainer image; build it with "
                               "`docker build -f sidecars/trainer/unsloth/Dockerfile -t kera-trainer-unsloth sidecars/trainer` "
                               "(see sidecars/trainer/unsloth/README.md)") from e
        return train_unsloth.run(spec, data, out, events)
    if backend != "trl":
        raise RuntimeError(f"unknown KERA_TRAINER_BACKEND {backend!r} (use trl or unsloth)")
    adapter = train_adapter(spec, data, out, events)
    if spec.get("adapter_only"):
        return [("adapter", tar_dir(adapter, os.path.join(out, "adapter.tar")))]
    return [("gguf", export_gguf(spec, adapter, out, events))]


def main(env=os.environ, trainer=run, sleep=time.sleep) -> int:
    try:
        url, job, token = env["KERA_URL"], env["KERA_JOB"], env["KERA_TOKEN"]
    except KeyError as e:
        print(f"set KERA_URL, KERA_JOB and KERA_TOKEN ({e.args[0]} is missing)", file=sys.stderr)
        return 2
    client = Client(url, job, token, sleep=sleep)
    events = Events(client)
    try:
        spec = client.spec()
        os.makedirs(WORK, exist_ok=True)
        out = os.path.join(WORK, job)
        os.makedirs(out, exist_ok=True)
        data = os.path.join(out, "dataset.jsonl")
        n = client.dataset(data)
        gpu = detect_gpu()
        events.send("prepare", message=f"got {n} examples" + ("" if gpu else "; no NVIDIA GPU found"), gpu=gpu, force=True)
        if gpu is None:
            raise RuntimeError("no NVIDIA GPU is visible in the container (start it with --gpus all)")
        for kind, path in trainer(spec, data, out, events):
            events.send("upload", message=f"uploading the {kind}", force=True)
            with Heartbeat(client, "upload", f"uploading the {kind}") as hb:  # /artifact/complete alone can take minutes
                client.upload(kind, path, spec["chunk_bytes"],
                              lambda i, total: (hb.check(), events.send("upload", message=f"chunk {i} of {total}")),
                              on_verified=hb.finish)  # a heartbeat after this would only hit a job that has moved on
        log("uploaded, Kera is registering the model")
        return 0
    except Cancelled:
        log("the job was cancelled in Kera; stopping")
        return 0
    except Unauthorized as e:
        log(e)
        return 1
    except BaseException as e:  # noqa: BLE001 - whatever went wrong, tell Kera in a few words
        log("failed:", repr(e))
        client.fail(f"{type(e).__name__}: {e}"[:500])
        return 1


if __name__ == "__main__":
    sys.exit(main())
