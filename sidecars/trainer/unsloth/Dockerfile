# The OPT-IN Unsloth variant of the fine-tuning trainer (see unsloth/README.md, including the licence note: building this downloads
# Unsloth, which is mostly AGPL-3.0). It is never built or published by Kera's CI or release. Build it yourself, context = sidecars/trainer:
#   docker build -f sidecars/trainer/unsloth/Dockerfile -t kera-trainer-unsloth sidecars/trainer     (amd64 only; the image is ~10 GB)
ARG LLAMA_CPP_TAG=b12997

# Stage 1: llama.cpp's quantizer (CPU only: quantizing needs no GPU).
FROM ubuntu:24.04 AS llama
ARG LLAMA_CPP_TAG
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch ${LLAMA_CPP_TAG} https://github.com/ggml-org/llama.cpp /src \
    && cd /src \
    && cmake -B build -DGGML_CUDA=OFF -DGGML_NATIVE=OFF -DBUILD_SHARED_LIBS=OFF -DLLAMA_CURL=OFF -DCMAKE_BUILD_TYPE=Release \
    && cmake --build build --target llama-quantize -j"$(nproc)" \
    # everything the converter imports at this tag: the script, its conversion/ package, gguf-py and the chat templates it reads
    && mkdir /opt/llama.cpp \
    && cp -r convert_hf_to_gguf.py conversion gguf-py /opt/llama.cpp/ && mkdir -p /opt/llama.cpp/models && cp -r models/templates /opt/llama.cpp/models/ \
    && cp build/bin/llama-quantize /opt/llama.cpp/llama-quantize

# Stage 2 (CI builds this target): the converter and quantizer on the runtime's distro, proven to start before any paid GPU run.
# CPU torch here is only for the smoke test; the final image has the CUDA torch.
FROM ubuntu:24.04 AS converter
ENV PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv libgomp1 \
    && rm -rf /var/lib/apt/lists/* && python3 -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
COPY --from=llama /opt/llama.cpp /opt/llama.cpp
COPY unsloth/requirements-convert.txt .
RUN pip install -r requirements-convert.txt /opt/llama.cpp/gguf-py
RUN python /opt/llama.cpp/convert_hf_to_gguf.py --help >/dev/null \
    && ! ldd /opt/llama.cpp/llama-quantize | grep 'not found' \
    && pip check

# Stage 3: the image people run. The CUDA torch wheel bundles cuDNN, cuBLAS and the rest of the CUDA libraries it needs, so the
# `runtime` base (CUDA runtime libraries, no cuDNN) is enough; the host supplies only the driver. Unsloth's Triton kernels compile
# a small C helper at run time, hence gcc and the Python headers (they are not in a `runtime` image).
FROM nvidia/cuda:12.6.3-runtime-ubuntu24.04
LABEL org.opencontainers.image.source="https://github.com/cdmx-in/kera" org.opencontainers.image.description="GPU trainer for Kera fine-tuning jobs"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HOME=/work HF_HOME=/work/hf KERA_WORK=/work LLAMA_CPP_DIR=/opt/llama.cpp \
    KERA_TRAINER_BACKEND=unsloth UNSLOTH_DISABLE_STATISTICS=1 UNSLOTH_DISABLE_LLM_COMPRESSOR_AUTOINSTALL=1 HF_HUB_DISABLE_TELEMETRY=1 DO_NOT_TRACK=1
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv python3-dev gcc libc6-dev libgomp1 ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* && python3 -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
WORKDIR /app
COPY unsloth/requirements.txt .
COPY --from=converter /opt/llama.cpp /opt/llama.cpp
RUN pip install --extra-index-url https://download.pytorch.org/whl/cu126 -r requirements.txt /opt/llama.cpp/gguf-py
# The same smoke test against the CUDA torch the job will use (no GPU is needed to import it), and pip check.
RUN python /opt/llama.cpp/convert_hf_to_gguf.py --help >/dev/null && ! ldd /opt/llama.cpp/llama-quantize | grep 'not found' && pip check
# `import unsloth` with no GPU: UNSLOTH_ALLOW_CPU=1 answers as if a CUDA device existed (unsloth_zoo/device_type.py), so the import
# chain is exercised at build time. Without it the import stops on a host without a usable GPU (or with a driver the container can see).
RUN cd /tmp && HOME=/tmp/smoke HF_HOME=/tmp/smoke/hf UNSLOTH_ALLOW_CPU=1 python -c "import unsloth" && rm -rf /tmp/smoke /tmp/unsloth_compiled_cache
COPY protocol.py train.py train_unsloth.py ./
# Not root, no Docker socket, no inbound port. /work holds the dataset, the Hugging Face cache and the result for one job.
# HOME is /work too: the Hugging Face, triton and torch caches under ~/.cache land in the one directory this user owns
RUN useradd --system --uid 10003 --home-dir /work --no-create-home trainer && mkdir -p /work && chown 10003 /work
USER 10003
WORKDIR /work
ENTRYPOINT ["/usr/bin/tini", "--", "python", "/app/train.py"]
