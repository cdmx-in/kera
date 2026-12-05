# kera-trainer, Unsloth variant (opt-in, built by you)

The default trainer image (`ghcr.io/cdmx-in/kera-trainer`, see `../README.md`) trains with TRL, PEFT and bitsandbytes. This
variant trains with [Unsloth](https://github.com/unslothai/unsloth) instead: its 4-bit LoRA and gradient checkpointing on top
of the TRL trainer, and a 16-bit merge on the GPU for the GGUF fallback. The protocol, upload, cancel and heartbeat code is the
same (`protocol.py`); only `train_unsloth.py` differs. **Kera does not build, publish or distribute this image.**

## Licence: read this before you build or share it

Building this image downloads `unsloth` and `unsloth_zoo` from PyPI. Their package metadata says Apache-2.0 (unsloth) and
LGPL-3.0-or-later (unsloth_zoo), but both wheels ship an AGPL-3.0 `COPYING` file and most of the source files carry an
`SPDX-License-Identifier: AGPL-3.0-only` header: 240 of 319 `.py` files in `unsloth/` and 176 of 344 in `unsloth_zoo/` (2026.12.3
and 2026.12.2). The modules `train_unsloth.py` calls import them on every run. Kera is Apache-2.0 and does not distribute
Unsloth; whoever builds the image owns the decision about its licence terms. Do not push an image built from this to a public
registry without checking them. This is a statement of what the packages contain, not legal advice.

## Build and run

```
docker build -f sidecars/trainer/unsloth/Dockerfile -t kera-trainer-unsloth sidecars/trainer      # amd64, about 10 GB
docker run --rm --gpus all -e KERA_URL=... -e KERA_JOB=... -e KERA_TOKEN=... kera-trainer-unsloth
```

Use the command Kera shows in the Fine-tuning wizard but replace the image name with yours. The image sets
`KERA_TRAINER_BACKEND=unsloth`; the default image does not contain `train_unsloth.py` and, if told to use the Unsloth backend,
stops with a message that points here.

## What differs from the default trainer

- **Pins** (`requirements.in`, locked in `requirements.txt`; the converter stage uses `requirements-convert.txt`): unsloth
  2026.12.3, unsloth_zoo 2026.12.2, torch 2.14.0+cu126, xformers 0.0.35, trl 1.15.0, peft 0.22.0, transformers 4.57.6 (the
  version llama.cpp's converter is tested with). Compiled with `uv pip compile` for Python 3.12, linux x86_64.
- **Same repository for training and merging.** Unsloth keeps a table that maps e.g. `Qwen/Qwen2.5-7B-Instruct` to its own
  mirror `unsloth/Qwen2.5-7B-Instruct`, and the merge for a GGUF job resolves its 16-bit base through it. The trainer loads the
  repository the job names (`use_exact_model_name`) and empties that table, so the merge loads the same repository that was
  trained. If you change the pins, check that again.
- **Network.** Left to itself Unsloth probes 8.8.8.8:53, downloads small "statistics" repositories from Hugging Face (they tell
  it your GPU memory size and GPU count) and fetches a model-name table from raw.githubusercontent.com. The image switches
  these off (`UNSLOTH_DISABLE_STATISTICS`, `HF_HUB_DISABLE_TELEMETRY`, and the table fetch is replaced in `train_unsloth.py`),
  so as with the default image only `KERA_URL` and Hugging Face are contacted. That is read from the pinned sources; re-read
  them when the pins move.
- **Loss on the answers only**, markers read off the chat template (all tokens when the template cannot be read).
- **Merge on the GPU** (`save_pretrained_merged`, 16-bit), then the same llama.cpp convert and `Q4_K_M` quantize as the default
  trainer. Unsloth's own GGUF export is not used: it builds llama.cpp when it runs.
- gcc and the Python headers are in the image because Unsloth's Triton kernels compile a small helper at run time.

## GPU

An NVIDIA GPU with enough free VRAM for the student, a driver that supports CUDA 12.6 and the NVIDIA Container Toolkit. The
image's PyTorch is a CUDA 12.6 build whose compiled architectures are `sm_50` to `sm_90` (checked with
`torch.cuda.get_arch_list()`). A card newer than that list (the
RTX 50 series, Blackwell) needs a newer CUDA build of PyTorch, which this variant does not provide. Unsloth switches
`torch.compile` off for cards below compute capability 7.0; nothing here was run on a GPU of any kind.

## Build-time checks, and what is not proven

The Dockerfile smoke steps run `convert_hf_to_gguf.py --help`, `ldd llama-quantize` (no missing libraries), `pip check`, and
`UNSLOTH_ALLOW_CPU=1 python -c "import unsloth"` (the import chain loads without a GPU when that variable is set; at this pin the
plain import is refused on a host where the container can see an NVIDIA driver but no usable device). All four passed in a local
build of this directory.

Not run: training, the GPU merge, the GGUF export, anything on a GPU. The tests (`../test_train_unsloth.py`, run by the CI
`trainer` step with the rest) use fake `unsloth`, `trl`, `datasets` and `transformers` modules.
