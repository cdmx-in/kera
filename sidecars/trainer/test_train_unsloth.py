"""Tests of the opt-in Unsloth backend (train_unsloth.py) and of the backend switch in train.py, against fake unsloth, trl,
datasets and transformers modules: no GPU, nothing but the standard library and pytest. Collected with the rest of the trainer tests."""
import json
import os
import sys
import tarfile
import types

import pytest

import protocol
import train
import train_unsloth as u
from protocol import Cancelled, Events
from test_trainer import CANCELLED, JOB, TOKEN, client, env, fake, fake_run  # noqa: F401 - `fake` is a fixture

HERE = os.path.dirname(__file__)


# ---- the Unsloth training step, against fake unsloth / trl / datasets / transformers modules ------------------------------------

PRESET = {"id": "balanced", "rank": 16, "alpha": 32, "epochs": 2, "lr": 2e-4, "max_seq_len": 2048}


class FakeTok:
    pad_token = None
    eos_token = "<eos>"

    def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=False):
        assert tokenize is False and add_generation_prompt is False
        return "|".join(f"{m['role']}:{m['content']}" for m in messages)

    def save_pretrained(self, d):
        open(os.path.join(d, "tokenizer.json"), "w").write("{}")


class FakeModel:
    def __init__(self, log):
        self.log = log

    def save_pretrained(self, d):
        os.makedirs(d, exist_ok=True)
        open(os.path.join(d, "adapter_config.json"), "w").write("{}")
        open(os.path.join(d, "adapter_model.safetensors"), "wb").write(b"st")
        self.log.append(("save_pretrained", d))

    def save_pretrained_merged(self, d, tok, **kw):
        os.makedirs(d, exist_ok=True)
        open(os.path.join(d, "model.safetensors"), "wb").write(b"w")
        self.log.append(("merged", d, kw))

    def save_pretrained_gguf(self, *a, **k):
        raise AssertionError("Unsloth's own GGUF export builds llama.cpp at run time; the trainer must not call it")


@pytest.fixture
def unsloth_stack(monkeypatch):
    """Fake unsloth, trl, datasets and transformers; `stack.log` records what the training function did."""
    stack = types.SimpleNamespace(log=[], env_at_import=None, trainer_kwargs=None, sft=None, responses_only_error=None)

    class FakeUnsloth(types.ModuleType):
        def __getattr__(self, name):  # runs at `from unsloth import ...`: what was the environment then?
            if name in ("FastLanguageModel", "is_bfloat16_supported"):
                stack.env_at_import = {k: os.environ.get(k) for k in u.NO_TELEMETRY}
                return getattr(self.real, name)
            raise AttributeError(name)

    class FLM:
        @staticmethod
        def from_pretrained(**kw):
            stack.log.append(("from_pretrained", kw))
            return FakeModel(stack.log), FakeTok()

        @staticmethod
        def get_peft_model(model, **kw):
            stack.log.append(("get_peft_model", kw))
            return model

    un = FakeUnsloth("unsloth")
    un.real = types.SimpleNamespace(FastLanguageModel=FLM, is_bfloat16_supported=lambda: True)
    models = types.ModuleType("unsloth.models")
    loader_utils = types.ModuleType("unsloth.models.loader_utils")
    loader_utils._get_new_mapper = lambda: pytest.fail("the GitHub mapper fetch must be replaced")
    loader_utils.MAP_TO_UNSLOTH_16bit = {"qwen/qwen2.5-7b-instruct": "unsloth/Qwen2.5-7B-Instruct"}
    mapper = types.ModuleType("unsloth.models.mapper")
    mapper.MAP_TO_UNSLOTH_16bit = loader_utils.MAP_TO_UNSLOTH_16bit  # the same dict object, as in the real package
    stack.mapper = mapper
    models.loader_utils = loader_utils
    templates = types.ModuleType("unsloth.chat_templates")

    def only_responses(trainer):
        if stack.responses_only_error:
            raise ValueError(stack.responses_only_error)
        stack.log.append(("responses_only",))
        return trainer
    templates.train_on_responses_only = only_responses

    ds = types.ModuleType("datasets")
    ds.Dataset = types.SimpleNamespace(from_list=lambda rows: ("dataset", rows))
    tf = types.ModuleType("transformers")
    tf.TrainerCallback = type("TrainerCallback", (), {})
    trl = types.ModuleType("trl")
    trl.SFTConfig = lambda **kw: setattr(stack, "sft", kw) or kw

    class SFTTrainer:
        def __init__(self, **kw):
            stack.trainer_kwargs = kw
            self.kw = kw

        def train(self):
            cb = self.kw["callbacks"][0]
            state = types.SimpleNamespace(global_step=1, max_steps=4)
            control = types.SimpleNamespace(should_training_stop=False)
            cb.on_train_begin(None, state, control)
            cb.on_log(None, state, control, {"loss": 1.5, "learning_rate": 1e-4, "epoch": 0.25})
            stack.control = control
            stack.log.append(("train",))
    trl.SFTTrainer = SFTTrainer
    for name, mod in [("unsloth", un), ("unsloth.models", models), ("unsloth.models.loader_utils", loader_utils),
                      ("unsloth.chat_templates", templates), ("datasets", ds), ("transformers", tf), ("trl", trl)]:
        monkeypatch.setitem(sys.modules, name, mod)
    for k in u.NO_TELEMETRY:
        monkeypatch.delenv(k, raising=False)
    stack.loader_utils = loader_utils
    return stack


def dataset_file(tmp_path, with_val=True):
    p = tmp_path / "d.jsonl"
    rows = [{"messages": [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}], "split": "train"}]
    if with_val:
        rows.append({"messages": [{"role": "user", "content": "q2"}, {"role": "assistant", "content": "a2"}], "split": "val"})
    p.write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    return str(p)


def events_for(fake):
    return Events(client(fake))


def spec_for(**kw):
    return {"student": {"hf_id": "Qwen/Qwen2.5-1.5B-Instruct", "name": "Q"}, "preset": PRESET, "adapter_only": True, **kw}


def test_telemetry_is_off_before_unsloth_is_imported(fake, unsloth_stack, tmp_path):
    u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), events_for(fake))
    assert unsloth_stack.env_at_import == u.NO_TELEMETRY  # every switch was already set when `from unsloth import` ran
    assert u.NO_TELEMETRY["UNSLOTH_DISABLE_STATISTICS"] == "1"
    assert "HF_HUB_DISABLE_TELEMETRY" in u.NO_TELEMETRY


def test_telemetry_switches_are_in_the_variant_dockerfile():
    dockerfile = open(os.path.join(HERE, "unsloth", "Dockerfile")).read()
    for key, value in u.NO_TELEMETRY.items():
        assert f"{key}={value}" in dockerfile, key
    assert "KERA_TRAINER_BACKEND=unsloth" in dockerfile and "train_unsloth.py" in dockerfile


def test_the_remote_mapper_fetch_is_replaced(fake, unsloth_stack, tmp_path):
    u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), events_for(fake))
    assert unsloth_stack.loader_utils._get_new_mapper() == ({}, {}, {}, {}, {})


def test_the_merge_loads_the_repository_that_was_trained(fake, unsloth_stack, tmp_path):
    # Unsloth's table would send the merge to unsloth/Qwen2.5-7B-Instruct, not the Qwen/Qwen2.5-7B-Instruct that was trained
    shared = unsloth_stack.mapper.MAP_TO_UNSLOTH_16bit
    assert shared
    u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), events_for(fake))
    assert unsloth_stack.loader_utils.MAP_TO_UNSLOTH_16bit == {} and shared == {}  # emptied in place, so every holder sees it


def test_a_missing_mapper_attribute_fails_before_any_work(fake, unsloth_stack, tmp_path):
    del unsloth_stack.loader_utils.MAP_TO_UNSLOTH_16bit
    with pytest.raises(AttributeError):
        u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), events_for(fake))
    assert [e[0] for e in unsloth_stack.log] == []  # nothing was loaded or trained


@pytest.mark.parametrize("preset", [
    {"rank": 8, "alpha": 16, "epochs": 1, "lr": 2e-4, "max_seq_len": 1024},
    {"rank": 32, "alpha": 64, "epochs": 3, "lr": 1e-4, "max_seq_len": 2048}])
def test_preset_becomes_unsloth_and_trl_arguments(preset):
    assert u.load_kwargs("x/y", preset) == {"model_name": "x/y", "max_seq_length": preset["max_seq_len"], "load_in_4bit": True,
                                                "dtype": None, "use_exact_model_name": True}
    lora = u.lora_kwargs(preset)
    assert lora["r"] == preset["rank"] and lora["lora_alpha"] == preset["alpha"] and lora["use_gradient_checkpointing"] == "unsloth"
    assert set(lora["target_modules"]) == {"q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"}
    sft = u.sft_kwargs(preset, "/o", True, True)
    assert (sft["num_train_epochs"], sft["learning_rate"], sft["max_length"]) == (preset["epochs"], preset["lr"], preset["max_seq_len"])
    assert sft["bf16"] and not sft["fp16"] and sft["eval_strategy"] == "epoch" and sft["dataset_text_field"] == "text"
    sft = u.sft_kwargs(preset, "/o", False, False)
    assert sft["fp16"] and not sft["bf16"] and sft["eval_strategy"] == "no" and sft["report_to"] == "none" and sft["save_strategy"] == "no"


def test_chat_rows_use_the_tokenizer_template():
    rows = [{"messages": [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]}]
    assert u.chat_rows(FakeTok(), rows) == [{"text": "user:q|assistant:a"}]


def test_train_adapter_flow(fake, unsloth_stack, tmp_path):
    ev = Events(client(fake), interval=0)
    model, tok, adapter = u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), ev)
    names = [e[0] for e in unsloth_stack.log]
    assert names == ["from_pretrained", "get_peft_model", "responses_only", "train", "save_pretrained"]
    load = dict(unsloth_stack.log[0][1])
    assert load["model_name"] == "Qwen/Qwen2.5-1.5B-Instruct" and load["use_exact_model_name"] and load["load_in_4bit"]
    assert unsloth_stack.log[1][1]["r"] == 16 and unsloth_stack.log[1][1]["lora_alpha"] == 32
    assert tok.pad_token == "<eos>"
    kw = unsloth_stack.trainer_kwargs
    assert kw["train_dataset"] == ("dataset", [{"text": "user:q|assistant:a"}]) and kw["eval_dataset"] == ("dataset", [{"text": "user:q2|assistant:a2"}])
    assert unsloth_stack.sft["max_length"] == 2048 and unsloth_stack.sft["eval_strategy"] == "epoch"
    assert sorted(os.listdir(adapter)) == ["adapter_config.json", "adapter_model.safetensors", "tokenizer.json"]
    trains = [e for e in fake.events if e["phase"] == "train" and e.get("loss") == 1.5]
    assert trains and trains[0]["step"] == 1 and trains[0]["total_steps"] == 4 and trains[0]["lr"] == 1e-4


def test_no_validation_split_means_no_eval_dataset(fake, unsloth_stack, tmp_path):
    u.train_adapter(spec_for(), dataset_file(tmp_path, with_val=False), str(tmp_path), events_for(fake))
    assert unsloth_stack.trainer_kwargs["eval_dataset"] is None and unsloth_stack.sft["eval_strategy"] == "no"


def test_unreadable_chat_template_trains_on_all_tokens(fake, unsloth_stack, tmp_path, capsys):
    unsloth_stack.responses_only_error = "No chat_template to auto-detect from"
    u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), events_for(fake))
    assert "responses_only" not in [e[0] for e in unsloth_stack.log] and "train" in [e[0] for e in unsloth_stack.log]
    assert "all tokens" in capsys.readouterr().err


def test_cancel_in_the_progress_callback_stops_training(fake, unsloth_stack, tmp_path):
    fake.plan["POST /events"] = [204, 204, CANCELLED]  # loading, training started, then the first loss line
    ev = Events(client(fake), interval=0)
    with pytest.raises(Cancelled):
        u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), ev)
    assert unsloth_stack.control.should_training_stop is True
    assert "save_pretrained" not in [e[0] for e in unsloth_stack.log]


def test_run_adapter_only_uploads_the_adapter_tar(fake, unsloth_stack, tmp_path):
    (kind, path), = u.run(spec_for(), dataset_file(tmp_path), str(tmp_path), events_for(fake))
    assert kind == "adapter"
    names = tarfile.open(path).getnames()
    assert "adapter_config.json" in names and "adapter_model.safetensors" in names
    assert "merged" not in [e[0] for e in unsloth_stack.log]


def test_run_gguf_merges_on_the_gpu_then_converts_and_quantizes(fake, unsloth_stack, tmp_path, monkeypatch):
    cmds = []

    def fake_sh(cmd, hb):
        cmds.append(cmd)
        target = cmd[cmd.index("--outfile") + 1] if "--outfile" in cmd else cmd[2]
        open(target, "wb").write(b"gguf")
    monkeypatch.setattr(train, "sh", fake_sh)
    monkeypatch.setattr(train, "LLAMA", "/opt/llama.cpp")
    (kind, path), = u.run(spec_for(adapter_only=False), dataset_file(tmp_path), str(tmp_path), events_for(fake))
    assert kind == "gguf" and path.endswith("model-Q4_K_M.gguf") and os.path.exists(path)
    merged = [e for e in unsloth_stack.log if e[0] == "merged"][0]
    assert merged[2] == {"save_method": "merged_16bit", "install_missing_dependencies": False}
    assert cmds[0][1] == "/opt/llama.cpp/convert_hf_to_gguf.py" and cmds[0][3:5] == ["--outfile", str(tmp_path / "model-f16.gguf")]
    assert cmds[1] == ["/opt/llama.cpp/llama-quantize", str(tmp_path / "model-f16.gguf"), path, "Q4_K_M"]
    assert not os.path.exists(tmp_path / "model-f16.gguf") and not os.path.exists(tmp_path / "merged")  # big intermediates removed
    assert [e["phase"] for e in fake.events if e["phase"] in ("merge", "export")][:3] == ["merge", "export", "export"]


@pytest.mark.parametrize("name", ["train.py", "train_unsloth.py"])
def test_no_heavy_import_at_module_level(name):
    src = open(os.path.join(HERE, name)).read()
    top = [l for l in src.splitlines() if l.startswith(("import ", "from "))]
    assert not [l for l in top if any(x in l for x in ("unsloth", "torch", "trl", "transformers", "datasets", "peft", "bitsandbytes"))
                and l != "import train as base  # the default backend's helpers (sh, read_dataset, tar_dir, LLAMA); read at call time so tests can replace them"]


# ---- the backend switch in train.py, and what the default image must not contain --------------------------------------------

def test_default_backend_is_trl(monkeypatch):
    monkeypatch.delenv("KERA_TRAINER_BACKEND", raising=False)
    monkeypatch.setattr(train, "train_adapter", lambda *a: "/adapter")
    monkeypatch.setattr(train, "tar_dir", lambda src, dest: dest)
    assert train.run({"adapter_only": True}, "d", "/o", None) == [("adapter", "/o/adapter.tar")]
    monkeypatch.setitem(sys.modules, "train_unsloth", None)  # importing it would now fail: the default path never tries
    assert train.run({"adapter_only": True}, "d", "/o", None) == [("adapter", "/o/adapter.tar")]


def test_unsloth_backend_is_chosen_by_env(monkeypatch):
    monkeypatch.setenv("KERA_TRAINER_BACKEND", "unsloth")
    monkeypatch.setattr(u, "run", lambda spec, data, out, events: [("adapter", "from-unsloth")])
    assert train.run({}, "d", "/o", None) == [("adapter", "from-unsloth")]


def test_unsloth_backend_without_the_module_says_how_to_build_the_variant(monkeypatch):
    monkeypatch.setenv("KERA_TRAINER_BACKEND", "unsloth")
    monkeypatch.setitem(sys.modules, "train_unsloth", None)  # as in the default image, where the file is not copied
    with pytest.raises(RuntimeError, match=r"docker build -f sidecars/trainer/unsloth/Dockerfile"):
        train.run({}, "d", "/o", None)


def test_unsloth_backend_without_the_package_says_how_to_build_the_variant(fake, monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "unsloth", None)  # `from unsloth import ...` raises ImportError
    with pytest.raises(RuntimeError, match="variant"):
        u.train_adapter(spec_for(), dataset_file(tmp_path), str(tmp_path), events_for(fake))


def test_unknown_backend_is_an_error(monkeypatch):
    monkeypatch.setenv("KERA_TRAINER_BACKEND", "vllm")
    with pytest.raises(RuntimeError, match="unknown KERA_TRAINER_BACKEND"):
        train.run({}, "d", "/o", None)


def test_the_default_image_has_no_unsloth_in_it():
    for name in ("Dockerfile", "requirements.txt", "requirements-dev.txt", ".dockerignore"):
        text = open(os.path.join(HERE, name)).read().lower()
        assert "unsloth" not in text, name  # nothing installed, copied or pinned
    assert "KERA_TRAINER_BACKEND" not in open(os.path.join(HERE, "Dockerfile")).read()
    release = open(os.path.join(HERE, "..", "..", ".github", "workflows", "release.yml")).read()
    assert "unsloth" not in release.lower()  # the variant is never built or published by Kera


def test_the_variant_has_its_own_files():
    for name in ("Dockerfile", "requirements.in", "requirements.txt", "requirements-convert.txt", "README.md"):
        assert os.path.exists(os.path.join(HERE, "unsloth", name)), name
    pins = open(os.path.join(HERE, "unsloth", "requirements.txt")).read()
    assert "unsloth==" in pins and "unsloth-zoo==" in pins and "torch==" in pins
