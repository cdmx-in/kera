"""The opt-in Unsloth training backend (KERA_TRAINER_BACKEND=unsloth), built by `sidecars/trainer/unsloth/Dockerfile`.

Not part of the published image: unsloth and unsloth_zoo are mostly AGPL-3.0 (see unsloth/README.md). Every import of them is
inside a function, so this module itself imports without them (the tests inject fake ones). The protocol, upload and cancel
handling are the same as the default backend's: only training, merging and saving differ."""
from __future__ import annotations

import os
import shutil
import sys

import train as base  # the default backend's helpers (sh, read_dataset, tar_dir, LLAMA); read at call time so tests can replace them
from protocol import Cancelled, Events, Heartbeat, log

# Switched off before Unsloth is imported (see configure_env). Unsloth's statistics ping (a TCP probe of 8.8.8.8:53 plus Hugging
# Face downloads that tell Unsloth the environment, GPU memory size and GPU count) is off by the PRESENCE of its variable.
# ponytail: the list is what unsloth 2026.12.3 / unsloth_zoo 2026.12.2 were read for; re-read them when the pins move.
NO_TELEMETRY = {
    "UNSLOTH_DISABLE_STATISTICS": "1",
    "UNSLOTH_DISABLE_LLM_COMPRESSOR_AUTOINSTALL": "1",  # a pip install at save time, only for the fp8/fp4 export we do not use
    "HF_HUB_DISABLE_TELEMETRY": "1",
    "DO_NOT_TRACK": "1",
}
LORA_MODULES = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]


def configure_env(env=os.environ) -> None:
    env.update(NO_TELEMETRY)


def pin_to_the_student_repo() -> None:
    """Keep Unsloth from swapping the student's repository for one of its own, and from fetching from GitHub.
    - `_get_new_mapper` GETs a mapper.py from raw.githubusercontent.com when a name is not in Unsloth's installed table (a
      merge looks the base name up again); the trainer talks only to Kera and Hugging Face, so it returns nothing.
    - `MAP_TO_UNSLOTH_16bit` maps e.g. Qwen/Qwen2.5-7B-Instruct to unsloth/Qwen2.5-7B-Instruct, and the merge resolves its 16-bit
      base through it: the weights merged would not be the repository that was trained. Cleared in place (the same dict object is
      held by unsloth.models.mapper), so the merge loads the repository the job names.
    An attribute missing at a new pin raises here, before any paid work, instead of silently merging into another repository."""
    from unsloth.models import loader_utils
    loader_utils._get_new_mapper = lambda: ({}, {}, {}, {}, {})
    loader_utils.MAP_TO_UNSLOTH_16bit.clear()


def load_kwargs(hf_id: str, preset: dict) -> dict:
    # use_exact_model_name: train the repository the student list names, not an Unsloth mirror picked by its name table
    return dict(model_name=hf_id, max_seq_length=preset["max_seq_len"], load_in_4bit=True, dtype=None, use_exact_model_name=True)


def lora_kwargs(preset: dict) -> dict:
    # lora_dropout 0 is the setting Unsloth's fast path is built for
    return dict(r=preset["rank"], lora_alpha=preset["alpha"], lora_dropout=0.0, bias="none", target_modules=LORA_MODULES,
                use_gradient_checkpointing="unsloth", random_state=3407)


def sft_kwargs(preset: dict, out: str, bf16: bool, has_val: bool) -> dict:
    return dict(
        output_dir=os.path.join(out, "run"), num_train_epochs=preset["epochs"], learning_rate=preset["lr"], max_length=preset["max_seq_len"],
        dataset_text_field="text", packing=False, dataset_num_proc=2,
        # ponytail: fixed effective batch of 16 (2 x 8); fits 24 GB at 2k tokens, scale by VRAM if smaller cards matter
        per_device_train_batch_size=2, gradient_accumulation_steps=8, optim="adamw_8bit", weight_decay=0.01,
        lr_scheduler_type="cosine", warmup_ratio=0.03, logging_steps=1, save_strategy="no", report_to="none", seed=3407,
        bf16=bf16, fp16=not bf16, eval_strategy="epoch" if has_val else "no")


def chat_rows(tokenizer, rows: list) -> list:
    """{"messages": [...]} -> {"text": ...} through the tokenizer's own chat template."""
    return [{"text": tokenizer.apply_chat_template(r["messages"], tokenize=False, add_generation_prompt=False)} for r in rows]


def make_report(cb_base, events: Events):
    """The TrainerCallback that posts progress. `cb_base` is transformers.TrainerCallback (imported lazily by the caller)."""
    import time

    class Report(cb_base):
        started = 0.0
        cancelled = False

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
    return Report()


def train_adapter(spec: dict, data: str, out: str, events: Events):
    """QLoRA with Unsloth (4-bit base, LoRA, its gradient checkpointing) and the TRL SFTTrainer it patches.
    Returns (model, tokenizer, adapter directory); the model stays loaded for the merge when a GGUF is wanted."""
    configure_env()
    try:
        # unsloth first: it patches transformers, trl and peft when imported, so nothing of them may be imported before it
        from unsloth import FastLanguageModel, is_bfloat16_supported
    except ImportError as e:
        raise RuntimeError("KERA_TRAINER_BACKEND=unsloth needs the Unsloth variant of the trainer image; build it with "
                           "`docker build -f sidecars/trainer/unsloth/Dockerfile -t kera-trainer-unsloth sidecars/trainer` "
                           "(see sidecars/trainer/unsloth/README.md)") from e
    pin_to_the_student_repo()
    from datasets import Dataset
    from transformers import TrainerCallback
    from trl import SFTConfig, SFTTrainer

    p, hf_id = spec["preset"], spec["student"]["hf_id"]
    train, val = base.read_dataset(data)
    if not train:
        raise RuntimeError("the dataset has no training examples")
    events.send("prepare", message=f"loading {hf_id}", force=True)
    with Heartbeat(events.client, "prepare", f"downloading and loading {hf_id}"):  # a first download is many GB
        model, tok = FastLanguageModel.from_pretrained(**load_kwargs(hf_id, p))
        if tok.pad_token is None:
            tok.pad_token = tok.eos_token
        model = FastLanguageModel.get_peft_model(model, **lora_kwargs(p))
    report = make_report(TrainerCallback, events)
    trainer = SFTTrainer(
        model=model, processing_class=tok, callbacks=[report],
        args=SFTConfig(**sft_kwargs(p, out, is_bfloat16_supported(), bool(val))),
        train_dataset=Dataset.from_list(chat_rows(tok, train)), eval_dataset=Dataset.from_list(chat_rows(tok, val)) if val else None)
    try:  # loss on the assistant turns only; the markers are read off the tokenizer's chat template
        from unsloth.chat_templates import train_on_responses_only
        trainer = train_on_responses_only(trainer)
    except Exception as e:  # noqa: BLE001 - a template it cannot read still trains, on every token
        log("training on all tokens, not only the answers:", e)
    events.send("train", 0, 0, message="training started", force=True)
    trainer.train()
    if report.cancelled:
        raise Cancelled("cancelled by Kera")
    adapter = os.path.join(out, "adapter")
    model.save_pretrained(adapter)  # adapter_model.safetensors + adapter_config.json
    tok.save_pretrained(adapter)
    return model, tok, adapter


def export_gguf(model, tok, out: str, events: Events) -> str:
    """Merge the adapter into 16-bit weights on the GPU (Unsloth), convert with llama.cpp, quantize to Q4_K_M.
    Unsloth's own GGUF export is not used: it builds llama.cpp when it runs."""
    f16, q4 = os.path.join(out, "model-f16.gguf"), os.path.join(out, "model-Q4_K_M.gguf")
    mdir = os.path.join(out, "merged")
    events.send("merge", message="merging the adapter into the base model", force=True)
    with Heartbeat(events.client, "merge", "merging the adapter into the base model") as hb:  # minutes with no metrics
        model.save_pretrained_merged(mdir, tok, save_method="merged_16bit", install_missing_dependencies=False)
        hb.check()
        events.send("export", message="converting to GGUF", force=True)
        hb.set("export", "converting to GGUF")
        base.sh([sys.executable, os.path.join(base.LLAMA, "convert_hf_to_gguf.py"), mdir, "--outfile", f16, "--outtype", "f16"], hb)
        events.send("export", message="quantizing to Q4_K_M", force=True)
        hb.set("export", "quantizing to Q4_K_M")
        base.sh([os.path.join(base.LLAMA, "llama-quantize"), f16, q4, "Q4_K_M"], hb)
    shutil.rmtree(mdir)
    os.remove(f16)
    return q4


def run(spec: dict, data: str, out: str, events: Events) -> list[tuple[str, str]]:
    """The heavy part: [(kind, file)] to upload."""
    model, tok, adapter = train_adapter(spec, data, out, events)
    if spec.get("adapter_only"):
        return [("adapter", base.tar_dir(adapter, os.path.join(out, "adapter.tar")))]
    return [("gguf", export_gguf(model, tok, out, events))]
