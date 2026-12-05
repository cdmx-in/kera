// Admin > Fine-tuning > one job. While it is open the page asks the server every 1.5 s and stops when the job ends:
// the command and a picture of the wait, then the phase timeline, the live loss curve and, when the test is done,
// the result with a Deploy button. The status sentence is an aria-live region, so a screen reader hears each change.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from 'react-router'
import { ArrowDown, ArrowUp, Check, CircleX, Cpu, HardDrive, Info, Minus, RefreshCw, Rocket, ShieldAlert, Square, Trash2, WifiOff, type LucideIcon } from 'lucide-react'
import { api } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Pill } from '@/features/cowork/wizard/ui'
import { toast } from '@/stores/toast'
import { enc } from '../api'
import { LocalityPill } from '../distill/DistillRun'
import { useCountUp } from '../distill/Flow'
import { modelName } from '../ImproveFields'
import { attempt, Btn, Card, Confirm, Loading, Page } from '../ui'
import { StatusPill } from './Finetune'
import { CommandBox } from './CommandBox'
import {
  agoText, asSentence, barPct, BASE, canCancel, canDelete, canDeploy, canReevaluate, canRotate, deleteNote, deployWarning, diskMessage, etaSeconds, etaText, eventsKey, failureHints, fetchEvents, gain, connectedText, isOpen, JOBS, lossText, makeGuard, num, PAGE_PATH, phaseMessage, pollMs, takeCommand,
  rangeText, scoreText, silentSeconds, splitProblem, untested, statusSentence, stepPct, VERDICT_WORD, verdictText,
  type Deleted, type Events, type Job, type NewInfo, type Secret, type Verdict,
} from './finetune'
import { COST_HINT, DELETE_BODY, LEAVES_NOTE, SAFE_NOTE } from './help'
import { LossCurve } from './LossCurve'
import { Wire } from './Picture'
import { Timeline } from './Timeline'

export function FinetuneRun({ id }: { id: string }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  // the command comes from the wizard, once: it is held in memory only, and removed from the history entry after the
  // first render, so a reload does not show it again ("Show a new command" makes another)
  const loc = useLocation()
  const [command, setCommand] = useState<string | undefined>(() => takeCommand(loc.state))
  useEffect(() => {
    if (takeCommand(loc.state)) nav(`${loc.pathname}${loc.search}`, { replace: true, state: null })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const models = useModels()
  const job = useQuery({ queryKey: [...JOBS, id], queryFn: () => api<Job>(`${BASE}/jobs/${enc(id)}`), refetchInterval: (q) => pollMs(q.state.data?.status) })
  const info = useQuery({ queryKey: [...JOBS, 'new'], queryFn: () => api<NewInfo>(`${BASE}/new`) })
  const j = job.data
  const ev = useQuery({
    queryKey: eventsKey(id),
    // incremental while live; a finished job with more than a page of events is read page by page
    queryFn: () => fetchEvents((after) => api<Events>(`${BASE}/jobs/${enc(id)}/events?after=${after}`), qc.getQueryData<Events>(eventsKey(id))),
    enabled: !!j && j.status !== 'waiting',
    refetchInterval: pollMs(j?.status),
  })
  // the last events of a job that just ended are fetched once more
  const was = useRef(j?.status)
  useEffect(() => {
    if (was.current !== j?.status && was.current) void qc.invalidateQueries({ queryKey: eventsKey(id) })
    was.current = j?.status
  }, [j?.status, qc, id])

  const once = useRef(makeGuard()).current
  const title = useRef<HTMLHeadingElement>(null)
  const loaded = !!j
  useEffect(() => {
    if (loaded) title.current?.focus({ preventScroll: true })
  }, [loaded])
  // a job that went back from uploading to training: the trainer was started again and its earlier result is gone
  const prevStatus = useRef(j?.status)
  const [restarted, setRestarted] = useState(false)
  useEffect(() => {
    if (prevStatus.current === 'uploading' && j?.status === 'training') setRestarted(true)
    if (j?.status === 'ready' || j?.status === 'deployed') setRestarted(false)
    prevStatus.current = j?.status
  }, [j?.status])
  const [asking, setAsking] = useState<'cancel' | 'deploy' | 'delete' | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: JOBS })
  const [reevalError, setReevalError] = useState('')
  // the server's own words when the test cannot run (for example, the eval set has no test split any more)
  const reevaluate = () =>
    once(async () => {
      setReevalError('')
      try {
        await api(`${BASE}/jobs/${enc(id)}/evaluate`, { method: 'POST' })
        toast('Testing the model again.')
        await refresh()
      } catch (e) {
        setReevalError((e as Error).message || 'The test could not be started.')
      }
    })
  // a second click, or a job deployed from another tab: the server says why, and the page shows the real state afterwards
  const deploy = () =>
    once(async () => {
      try {
        await api(`${BASE}/jobs/${enc(id)}/deploy`, { method: 'POST' })
        toast('Deployed.')
      } catch (e) {
        toast(asSentence((e as Error).message) || 'The model could not be deployed.', 'error')
      } finally {
        await refresh()
      }
    })
  const post = (path: string, ok?: string) => once(() => attempt(async () => { await api(`${BASE}/jobs/${enc(id)}/${path}`, { method: 'POST' }) }, ok).then(refresh))
  const rotate = () =>
    once(() =>
      attempt(async () => {
        const s = await api<Secret>(`${BASE}/jobs/${enc(id)}/token`, { method: 'POST' })
        setCommand(s.command)
        await refresh()
      }, 'A new command is ready. The old one no longer works.'),
    )

  if (!j)
    return (
      <Page title="Fine-tuning">
        <Link to={PAGE_PATH} className="-mt-3 text-sm text-muted hover:text-fg">
          ← All fine-tunes
        </Link>
        <Loading q={job} />
      </Page>
    )
  const events = ev.data?.items ?? []
  const student = info.data?.students.find((s) => s.id === j.student)
  const message = phaseMessage(j, events)
  const silent = silentSeconds(j)
  return (
    <Page>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        {/* focus lands here when the page opens (after Create too), so a screen reader starts at the job */}
        <h2 ref={title} tabIndex={-1} data-job-title className="min-w-0 text-lg font-semibold outline-none [overflow-wrap:anywhere] lg:flex-1">
          {j.name}
        </h2>
        <div className="flex flex-wrap items-center gap-2" data-testid="actions">
          {canCancel(j.status) && (
            <Btn onClick={() => setAsking('cancel')} data-testid="cancel-job">
              <Square size={15} aria-hidden /> Cancel
            </Btn>
          )}
          {canReevaluate(j) && (
            <Btn variant={untested(j) ? 'primary' : 'secondary'} onClick={() => void reevaluate()} data-testid="reevaluate-job">
              <RefreshCw size={15} aria-hidden /> Re-evaluate
            </Btn>
          )}
          {canDeploy(j) && (
            <Btn variant="primary" onClick={() => setAsking('deploy')} data-testid="deploy-job">
              <Rocket size={15} aria-hidden /> Deploy
            </Btn>
          )}
          {canDelete(j.status) && (
            <Btn variant="ghost" onClick={() => setAsking('delete')} aria-label="Delete job" data-testid="delete-job">
              <Trash2 size={15} aria-hidden />
            </Btn>
          )}
        </div>
      </div>
      <Link to={PAGE_PATH} className="-mt-3 text-sm text-muted hover:text-fg">
        ← All fine-tunes
      </Link>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted" data-testid="job-meta">
        <StatusPill job={j} />
        <LocalityPill locality={j.locality} />
        <TrainerBadge job={j} />
        <span>Student: {student?.name ?? j.student}</span>
        <span>
          Data:{' '}
          <Link to={`/admin/distillation/${j.distill_job_id}`} className="underline">
            {j.distill_job_name || 'distillation job'}
          </Link>
        </span>
        <span>Test: {modelName(models.data, j.assistant_id)}</span>
        <time dateTime={j.created_at}>{new Date(j.created_at).toLocaleString()}</time>
      </div>

      {/* said aloud as the job moves on */}
      <div role="status" aria-live="polite" className="space-y-0.5 text-sm" data-testid="status-text">
        <p className="font-medium">{statusSentence(j)}</p>
        {!!message && !diskMessage(message) && <p className="text-xs text-muted" data-testid="phase-message">{asSentence(message)}</p>}
      </div>
      {!!message && diskMessage(message) && (
        <p role="alert" className="flex gap-2 rounded-xl border border-amber-400 bg-warn-soft p-3 text-sm font-medium text-warn-ink" data-testid="disk-note">
          <HardDrive size={18} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <b>Waiting for disk space.</b> {asSentence(message)} The trainer keeps trying for a while: free some space and it carries on.
          </span>
        </p>
      )}

      {silent > 0 && (
        <p role="alert" className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="silent-note">
          <WifiOff size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            The trainer has not been heard from for {agoText(j.trainer.last_seen).replace(' ago', '')}. Its machine may have lost its network or been stopped. Check it: a rented machine keeps billing while it sits idle.
          </span>
        </p>
      )}
      {restarted && j.status === 'training' && (
        <p role="status" className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="restarted-note">
          <Info size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>The trainer started again, so training starts over: the result it had sent before was discarded. The curve below shows only the new run.</span>
        </p>
      )}
      {!!reevalError && (
        <p role="alert" className="flex gap-2 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300" data-testid="reeval-error">
          <CircleX size={16} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {asSentence(reevalError)}
            {splitProblem(reevalError) && (
              <>
                {' '}
                Give the eval set held-out questions in <Link to="/admin/evals" className="underline">Evals</Link>, then press Re-evaluate.
              </>
            )}
          </span>
        </p>
      )}
      {j.status === 'failed' && <FailedPanel job={j} />}
      {j.status === 'cancelled' && (
        <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="cancelled-note">
          <Info size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>You cancelled this job. The trainer stops the next time it calls Kera. If its machine is rented, check that it has stopped: it bills until it is shut down.</span>
        </p>
      )}
      {j.blocked > 0 && (
        <p role="note" className="flex gap-2 rounded-xl bg-surface-2 p-3 text-sm" data-testid="blocked-note">
          <ShieldAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {num(j.blocked)} kept question{j.blocked === 1 ? ' was' : 's were'} left out because {j.blocked === 1 ? 'it' : 'they'} now match{j.blocked === 1 ? 'es' : ''} a test question, which must stay unseen.
          </span>
        </p>
      )}

      {j.status === 'waiting' && <Waiting job={j} command={command} onRotate={rotate} />}

      <Card title="Where it is" hint="The model is added and tested by Kera after the training. Nothing goes live before the test and your click.">
        <div className="p-4">
          <Timeline job={j} />
        </div>
      </Card>

      {j.status !== 'waiting' && <Training job={j} events={events} />}
      {(j.status === 'ready' || j.status === 'deployed') && <Result job={j} onDeploy={canDeploy(j) ? () => setAsking('deploy') : undefined} />}

      <Privacy job={j} />

      <Confirm
        open={asking === 'cancel'}
        title="Cancel this job?"
        confirmLabel="Cancel the job"
        body="The trainer stops, and what it has done so far is lost. Another job can then be started. A rented machine keeps billing until you shut it down."
        onClose={() => setAsking(null)}
        onConfirm={() => void post('cancel')}
      />
      <Confirm
        open={asking === 'deploy'}
        title="Deploy the tuned model?"
        confirmLabel="Deploy"
        body={
          <div className="space-y-2">
            <p>
              <b>{j.model_name}</b> becomes available to admins and runs only on your own model server. Give people or groups access to let others use it.
            </p>
            <p>{deployWarning(j.verdict)}</p>
          </div>
        }
        onClose={() => setAsking(null)}
        onConfirm={() => void deploy()}
      />
      <Confirm
        open={asking === 'delete'}
        title="Delete this job?"
        body={DELETE_BODY}
        onClose={() => setAsking(null)}
        onConfirm={async () => {
          const r = await api<Deleted | undefined>(`${BASE}/jobs/${enc(id)}`, { method: 'DELETE' })
          // the job is gone either way; when the model server could not be reached the model stays there and the admin must hear it
          const note = deleteNote(r)
          if (note) toast(note, 'error')
          await refresh()
          nav(PAGE_PATH)
        }}
      />
    </Page>
  )
}

/** The trainer, said in words with a mark that breathes while it is connected. */
export function TrainerBadge({ job }: { job: Pick<Job, 'status' | 'trainer'> }) {
  const t = job.trainer
  if (!isOpen(job.status) && !t.connected) return null
  return t.connected ? (
    <Pill tone="ok" testId="trainer-badge" title={t.last_seen ? `Last heard ${agoText(t.last_seen)}` : undefined}>
      <span aria-hidden className="size-1.5 rounded-full bg-current motion-safe:animate-beacon" />
      {connectedText(t)}
    </Pill>
  ) : (
    <Pill tone="grey" testId="trainer-badge">
      <span aria-hidden className="size-1.5 rounded-full border border-current" />
      No trainer connected
    </Pill>
  )
}

function Waiting({ job, command, onRotate }: { job: Job; command?: string; onRotate: () => Promise<unknown> }) {
  return (
    <Card title="Waiting for the trainer" hint="The job starts by itself as soon as the trainer connects. The token in the command stops working after a day.">
      <div className="grid gap-4 p-4 xl:grid-cols-[1fr_minmax(0,24rem)]" data-testid="waiting">
        <div className="space-y-4">
          <CommandBox command={command} canRotate={canRotate(job.status)} connected={job.trainer.connected} onRotate={onRotate} />
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
            <li>Open a terminal on a machine with an NVIDIA graphics card and Docker.</li>
            <li>Paste the command and press Enter. The first start downloads the trainer and the student, which can take a while.</li>
            <li>This page changes by itself when the trainer connects.</li>
          </ol>
        </div>
        <div className="space-y-3">
          <Wire state={job.trainer.connected ? 'connected' : 'waiting'} />
          <p className="text-xs leading-relaxed text-muted">{COST_HINT}</p>
        </div>
      </div>
    </Card>
  )
}

function FailedPanel({ job }: { job: Job }) {
  return (
    <div role="alert" className="space-y-2 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300" data-testid="job-error">
      <p className="flex items-start gap-2">
        <CircleX size={16} aria-hidden className="mt-0.5 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <b>The job stopped.</b> {asSentence(job.error) || 'No reason was given.'}
        </span>
      </p>
      <div className="pl-6">
        {!!job.model_name && (
          <p className="mb-2 text-xs" data-testid="registered-note">
            The new model, <b>{job.model_name}</b>, is already added, so the training is not lost. Fix the cause (for example, give the eval set held-out questions again), then press Re-evaluate.
          </p>
        )}
        <p className="text-xs font-medium">What to try</p>
        <ul className="mt-1 list-disc space-y-1 pl-4 text-xs" data-testid="failure-hints">
          {failureHints(job.error).map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
        <Link to={`${PAGE_PATH}/new`} className="mt-2 inline-block text-xs font-medium underline">
          Start a new fine-tune
        </Link>
      </div>
    </div>
  )
}

function Stat({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <dt className="flex items-center gap-1.5 text-xs font-medium text-muted">
        <Icon size={13} aria-hidden /> {label}
      </dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{children}</dd>
    </div>
  )
}

function Training({ job, events }: { job: Job; events: Events['items'] }) {
  const step = useCountUp(job.step)
  const p = stepPct(job.step, job.total_steps)
  const live = job.status === 'training'
  const eta = etaSeconds(job, events)
  return (
    <Card title="Training" hint="Each step is one small batch of examples. The picture follows what the trainer reports.">
      <div className="space-y-4 p-4">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-accent-soft" role="progressbar" aria-label="Training steps done" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
          <i className="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${p}%` }} />
        </div>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="train-stats">
          <Stat icon={Cpu} label="Step">
            <span data-testid="stat-step">{num(step)}</span>
            <span className="text-sm font-normal text-muted"> of {job.total_steps > 0 ? num(job.total_steps) : '?'}</span>
          </Stat>
          <Stat icon={ArrowDown} label="Loss now">
            <span key={job.loss ?? 'none'} className="inline-block motion-safe:animate-pop-in" data-testid="stat-loss">{lossText(job.loss)}</span>
          </Stat>
          <Stat icon={Check} label="Time left">
            <span className="text-base" data-testid="stat-eta">{live ? etaText(eta) : job.status === 'waiting' ? '-' : 'finished'}</span>
          </Stat>
          <Stat icon={ArrowUp} label="Examples">
            <span data-testid="stat-examples">{num(job.examples.train)}</span>
            <span className="block text-xs font-normal text-muted">to learn from, plus {num(job.examples.val)} to check</span>
          </Stat>
        </dl>
        <LossCurve events={events} step={job.step} totalSteps={job.total_steps} live={live} />
      </div>
    </Card>
  )
}

const VERDICT_ICON: Record<Exclude<Verdict, ''>, LucideIcon> = { better: ArrowUp, worse: ArrowDown, cant_tell: Minus }
const VERDICT_TONE = { better: 'ok', worse: 'bad', cant_tell: 'grey' } as const

/** One bar: the score as a share of 100, with its range (the confidence interval) drawn over it. */
export function ScoreBar({ label, score, range, tone }: { label: string; score: number | null; range?: [number, number]; tone: 'base' | 'tuned' }) {
  return (
    <div className="space-y-1" data-testid={`score-${tone}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">
          <b>{scoreText(score)}</b>
          {range && <span className="text-xs text-muted"> (range {rangeText(range)})</span>}
        </span>
      </div>
      <div role="img" aria-label={`${label}: ${scoreText(score)} out of 100${range ? `, range ${rangeText(range)}` : ''}`} className="relative h-3 w-full overflow-hidden rounded-full bg-surface-2">
        <i className={cx('ft-grow absolute inset-y-0 left-0 block rounded-full', tone === 'tuned' ? 'bg-accent' : 'bg-muted/60')} style={{ width: `${barPct(score)}%` }} />
        {range && <i aria-hidden className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-fg/70" style={{ left: `${barPct(range[0])}%`, width: `${Math.max(0, barPct(range[1]) - barPct(range[0]))}%` }} />}
      </div>
    </div>
  )
}

function Result({ job, onDeploy }: { job: Job; onDeploy?: () => void }) {
  const s = job.scores
  const g = gain(s)
  const v = job.verdict
  const Icon = v ? VERDICT_ICON[v] : Info
  return (
    <Card title="The test" hint="Both answered the held-out questions of the eval set, inside the same assistant. Scores are points from 0 to 100; the line on a bar is the range the score could plausibly have, given so few questions.">
      <div className="space-y-4 p-4" data-testid="result">
        <div className="space-y-3">
          <ScoreBar label="The assistant as it is" score={s.base} range={s.ci_base} tone="base" />
          <ScoreBar label="With the tuned model" score={s.tuned} range={s.ci_tuned} tone="tuned" />
        </div>
        <div className="flex flex-col items-start gap-2 rounded-xl bg-surface-2 p-3 sm:flex-row sm:gap-3" data-testid="verdict" data-verdict={v}>
          {v ? (
            <Pill tone={VERDICT_TONE[v]}>
              <Icon size={12} aria-hidden /> {VERDICT_WORD[v]}
              {g != null && v !== 'cant_tell' && <span className="tabular-nums"> {g > 0 ? '+' : ''}{g}</span>}
            </Pill>
          ) : null}
          <p className="min-w-0 flex-1 text-sm leading-relaxed" data-testid="verdict-text">
            {verdictText(job)}
          </p>
        </div>
        {job.status === 'ready' && !v ? (
          <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="untested-note">
            <Info size={16} className="mt-0.5 shrink-0" aria-hidden />
            <span>This model was not tested, so there is no result and it cannot be deployed yet. Press Re-evaluate to test it. If that is refused, the message says what the eval set still needs.</span>
          </p>
        ) : job.status === 'deployed' ? (
          <p className="flex gap-2 rounded-xl bg-ok-soft p-3 text-sm text-ok-ink" data-testid="deployed-note">
            <Check size={16} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              <b>{job.model_name}</b> is available to admins now and runs only on your own model server, never on a hosted one. Other people cannot use it until you give them, or a group, access: in <Link to="/admin/settings/models" className="underline">Settings, Models</Link>, press the access button of the model. To use it yourself, pick it in a chat or set it as the model of an assistant.
            </span>
          </p>
        ) : (
          <>
            <p className="text-xs text-muted">{SAFE_NOTE}</p>
            {onDeploy && (
              <Btn variant="primary" onClick={onDeploy} data-testid="deploy-result">
                <Rocket size={15} aria-hidden /> Deploy
              </Btn>
            )}
          </>
        )}
      </div>
    </Card>
  )
}

function Privacy({ job }: { job: Job }) {
  return (
    <section className="space-y-1 rounded-xl border border-line bg-surface p-3 text-xs leading-relaxed text-muted" aria-label="Privacy" data-testid="privacy">
      <p>{LEAVES_NOTE}</p>
      {job.private_override && (
        <p className="font-medium text-warn-ink" data-testid="override-note">
          This data is private and was sent to a rented machine on purpose: an admin typed the confirmation, and it is recorded in the audit log.
        </p>
      )}
    </section>
  )
}
