# kera-trainer

The GPU side of Kera's fine-tuning: a container that trains a small student model (QLoRA) on the examples of a finished
distillation job and sends the result back to Kera. You start it yourself, on any machine with an NVIDIA GPU: a rented
pod, a cloud server, a workstation. Kera never starts it for you.

In Kera, open Admin, Fine-tuning, create a job, and copy the command it shows (once; "Show a new command" makes a fresh one):

```
docker run --rm --gpus all -e KERA_URL=https://kera.example.com -e KERA_JOB=<job id> -e KERA_TOKEN=<token> ghcr.io/cdmx-in/kera-trainer:<version>
```

Pod services such as RunPod or Vast.ai do not use `docker run`: they start an image with environment variables. In the pod
template set the image to `ghcr.io/cdmx-in/kera-trainer:<version>` (no start command; the image's entrypoint is the trainer),
pick a GPU, and add three environment variables: `KERA_URL`, `KERA_JOB` and `KERA_TOKEN` with the values from Kera's command.
`KERA_TOKEN` is a secret: put it in the provider's secret or environment field, never in a shared template, and stop the pod
when the job ends (the container exits by itself; the pod keeps billing until you stop it). Keep the `docker run` line for
machines you control.

`KERA_URL` must be reachable from the GPU machine. The token belongs to that one job and expires after 24 hours or when
the job ends. Treat the command like a password.

## What runs

1. Fetches the job (`GET /spec`) and the dataset (`GET /dataset`, one chat example per line) from Kera.
2. Detects the GPU (`nvidia-smi`) and reports its name and memory.
3. Downloads the student model from Hugging Face (ungated models only) and trains a 4-bit QLoRA adapter with TRL, PEFT and
   bitsandbytes, using the job's preset (rank, alpha, epochs, learning rate, maximum length). Examples are rendered with the
   tokenizer's chat template. Progress (step, loss, learning rate, ETA) goes to Kera at most every 2 seconds.
4. Saves the adapter (`adapter_model.safetensors` + `adapter_config.json`) as a tar and uploads it in chunks
   (32 MiB by default), each with its SHA-256, then asks Kera to verify the whole file. If the job asks for a full model
   instead, it merges the adapter, converts it with llama.cpp and quantizes to Q4_K_M, and uploads that GGUF file.
5. Any error is reported to Kera in a few words and the container exits non-zero. If you cancel the job in Kera, the
   trainer sees it on its next call and stops. During long silent steps (merge, convert, upload) it sends a heartbeat every 30 s.
   If Kera's disk is full it keeps waiting for space (retrying every 5 minutes) until you cancel the job, instead of failing. Network errors and server 5xx are retried with back-off; a chunk upload can
   be resumed.

## What leaves the machine

Nothing, except calls to `KERA_URL` and the download of the student model from Hugging Face. There is no telemetry.
The examples you chose to train on are sent to the GPU machine, so to whoever operates it. Kera blocks private datasets from remote trainers unless an admin
confirms it. The container runs as a non-root user, needs no Docker socket and listens on no port. The token is never printed.

## Requirements

- An NVIDIA GPU with enough free VRAM for the chosen student (about 16 to 24 GB for a 7B model, less for smaller ones; the
  Kera wizard lists each student's need), recent NVIDIA drivers and the NVIDIA Container Toolkit (`--gpus all`).
- Outbound HTTPS to `KERA_URL` and to huggingface.co. Several GB of free disk (the base model, plus about 3x its size
  more when a full GGUF is requested).
- amd64 only.

## Build and test

```
docker build -t kera-trainer sidecars/trainer     # several GB; the CI release job builds and pushes it
pip install -r requirements-dev.txt && python -m pytest -q
```

The tests cover the protocol (retry, cancel on 409, chunked upload with a resumed chunk, event throttle, `/fail`,
no token in logs) against a fake Kera, with the standard library and pytest only. A real GPU run is a separate smoke
test: `KERA_TRAINER_GPU_SMOKE=1 python -m pytest -k gpu_smoke` inside the image on a GPU machine.

`protocol.py` is the whole Kera protocol (standard library only); `train.py` holds the training code, which imports
torch and friends only when a job runs.
