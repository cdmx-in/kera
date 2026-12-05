-- +goose Up
-- Admin > Fine-tuning: a small model is trained (LoRA) on the kept examples of a finished distillation job, by a
-- trainer container the admin starts on any GPU machine with one pasted command. The trainer authenticates with a
-- per-job token (only its sha256 is stored) and uploads the result in chunks; Kera registers it in Ollama as a hidden
-- model, evaluates it on the test split of an eval set and an admin deploys it.
CREATE TABLE finetune_job (
    id                   text             PRIMARY KEY,
    name                 text             NOT NULL,
    status               text             NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'training', 'uploading', 'registering', 'evaluating', 'ready', 'deployed', 'failed', 'cancelled')),
    phase                text             NOT NULL DEFAULT '' CHECK (phase IN ('', 'prepare', 'train', 'merge', 'export', 'upload', 'register', 'evaluate')),
    message              text             NOT NULL DEFAULT '', -- what Kera or the trainer is doing, e.g. "pulling base model"
    distill_job_id       text             NOT NULL DEFAULT '', -- no foreign key: the job is only read while a fine-tune is open, and its name is kept below
    distill_job_name     text             NOT NULL DEFAULT '',
    student              text             NOT NULL,
    preset               text             NOT NULL,
    location             text             NOT NULL DEFAULT 'remote' CHECK (location IN ('remote')), -- 'host' is coming next
    locality             text             NOT NULL CHECK (locality IN ('private', 'public')), -- inherited from the distillation job
    private_override     boolean          NOT NULL DEFAULT false,
    n_train              integer          NOT NULL DEFAULT 0,
    n_val                integer          NOT NULL DEFAULT 0,
    blocked              integer          NOT NULL DEFAULT 0,
    assistant_id         text             NOT NULL,
    eval_set_id          text             REFERENCES eval_set (id) ON DELETE SET NULL,
    judge_model          text             NOT NULL DEFAULT '',
    -- the trainer's token: only the hash is kept
    token_hash           text             NOT NULL,
    token_expires_at     timestamptz      NOT NULL,
    trainer_gpu          text             NOT NULL DEFAULT '',
    trainer_vram_gb      double precision NOT NULL DEFAULT 0,
    trainer_seen_at      timestamptz,
    step                 integer          NOT NULL DEFAULT 0,
    total_steps          integer          NOT NULL DEFAULT 0,
    loss                 double precision,
    eta_seconds          integer,
    event_seq            integer          NOT NULL DEFAULT 0,
    -- the artifact the trainer uploads
    adapter_only         boolean          NOT NULL DEFAULT false,
    artifact_kind        text             NOT NULL DEFAULT '' CHECK (artifact_kind IN ('', 'adapter', 'gguf')),
    artifact_chunks      integer          NOT NULL DEFAULT 0, -- total chunks the trainer announced
    artifact_sha256      text             NOT NULL DEFAULT '',
    artifact_gen         integer          NOT NULL DEFAULT 0, -- bumped when a restarted trainer's request wipes the chunks: a late chunk of the old run is refused
    model_name           text             NOT NULL DEFAULT '', -- the Ollama name once chosen
    model_id             text             NOT NULL DEFAULT '', -- the registry id of its hidden row, as written
    verdict              text             NOT NULL DEFAULT '' CHECK (verdict IN ('', 'better', 'worse', 'cant_tell')),
    scores               jsonb            NOT NULL DEFAULT '{}',
    eval_run_base        text             REFERENCES eval_run (id) ON DELETE SET NULL,
    eval_run_tuned       text             REFERENCES eval_run (id) ON DELETE SET NULL,
    error                text             NOT NULL DEFAULT '',
    created_by           text             REFERENCES "user" (id) ON DELETE SET NULL,
    created_at           timestamptz      NOT NULL DEFAULT now(),
    updated_at           timestamptz      NOT NULL DEFAULT now(),
    finished_at          timestamptz
);
-- one open job at a time, for the whole install
CREATE UNIQUE INDEX finetune_job_one_open ON finetune_job ((true)) WHERE status IN ('waiting', 'training', 'uploading', 'registering', 'evaluating');
-- a model name is used by one job
CREATE UNIQUE INDEX finetune_job_model_name ON finetune_job (model_name) WHERE model_name <> '';
CREATE INDEX finetune_job_created ON finetune_job (created_at DESC);
CREATE INDEX finetune_job_distill ON finetune_job (distill_job_id);

-- metrics the trainer posts, for the loss curve
CREATE TABLE finetune_event (
    job_id      text             NOT NULL REFERENCES finetune_job (id) ON DELETE CASCADE,
    n           integer          NOT NULL,
    at          timestamptz      NOT NULL DEFAULT now(),
    phase       text             NOT NULL DEFAULT '',
    step        integer          NOT NULL DEFAULT 0,
    total_steps integer          NOT NULL DEFAULT 0,
    loss        double precision,
    lr          double precision,
    message     text             NOT NULL DEFAULT '',
    PRIMARY KEY (job_id, n)
);

-- chunks of the artifact received so far (a chunk sent again replaces its row)
CREATE TABLE finetune_chunk (
    job_id text    NOT NULL REFERENCES finetune_job (id) ON DELETE CASCADE,
    idx    integer NOT NULL CHECK (idx >= 0),
    size   bigint  NOT NULL CHECK (size > 0),
    sha256 text    NOT NULL,
    PRIMARY KEY (job_id, idx)
);

-- +goose Down
DROP TABLE finetune_chunk;
DROP TABLE finetune_event;
DROP TABLE finetune_job;
