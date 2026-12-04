// Admin > Distillation > one job: the live picture while the teacher answers, then the review (keep, drop, edit),
// finish and export. The page polls every 1.5 s while the job is queued or running and stops when it is not.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Ban, Check, CircleX, Clock, Download, Eye, Flag, Globe, Gavel, Loader2, Lock, Pencil, Play, RotateCcw, Square, Trash2, X, CircleDashed, ClipboardCheck, SquarePen, type LucideIcon } from 'lucide-react'
import { api, apiFetch } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Pill } from '@/features/cowork/wizard/ui'
import { enc } from '../api'
import { saveText } from '../evals'
import { modelName } from '../ImproveFields'
import { toast } from '@/stores/toast'
import { attempt, Btn, Card, Confirm, inputCls, Loading, Page, tdCls, theadCls, thCls } from '../ui'
import { Flow } from './Flow'
import { PRIVATE_NOTE } from './help'
import {
  BASE, blockedCount, blockedNote, canDecide, canResume, canStart, clampOffset, decide, exportName, examplesKey, examplesQuery, feedKey, feedQuery, filterCount, FILTER_LABEL, FILTERS, finishBlock, flagWord, hasReview, isLive, JOBS, keepable, limitProblem, makeGuard, mergeFeed, minSpend, needsLimit, num, PAGE, pollMs, scoreWord, showsReview, STATUS_TONE, STATUS_WORD, suggestLimit,
  type Example, type ExampleStatus, type Filter, type Job, type NewInfo, type Status,
} from './distill'

const ICON: Record<Status, LucideIcon> = { draft: SquarePen, queued: Clock, running: Loader2, review: Eye, done: Check, failed: CircleX, cancelled: Ban }

/** The status as a word with an icon on a wash: never colour alone. */
export function StatusPill({ status }: { status: Status }) {
  const Icon = ICON[status]
  return (
    <Pill tone={STATUS_TONE[status]} testId="job-status">
      <Icon size={12} aria-hidden className={cx(status === 'running' && 'motion-safe:animate-spin')} />
      {STATUS_WORD[status]}
    </Pill>
  )
}

export function LocalityPill({ locality }: { locality: Job['locality'] }) {
  return locality === 'private' ? (
    <Pill tone="ok" title={PRIVATE_NOTE}>
      <Lock size={11} aria-hidden /> Private
    </Pill>
  ) : (
    <Pill tone="warn" title="A hosted model may read this data">
      <Globe size={11} aria-hidden /> Public
    </Pill>
  )
}

export function DistillRun({ id }: { id: string }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const models = useModels()
  const job = useQuery({ queryKey: [...JOBS, id], queryFn: () => api<Job>(`${BASE}/jobs/${enc(id)}`), refetchInterval: (q) => pollMs(q.state.data?.status) })
  const [deleting, setDeleting] = useState(false)
  const once = useRef(makeGuard()).current
  // kept questions the server left out of the last export because they now match a test question
  const [blocked, setBlocked] = useState(0)
  const j = job.data
  const refresh = () => qc.invalidateQueries({ queryKey: JOBS })
  const act = (path: string, ok?: string, json?: unknown) => once(() => attempt(async () => { await api(`${BASE}/jobs/${enc(id)}/${path}`, { method: 'POST', json }) }, ok).then(refresh))
  // the server's lowest limit, for the Resume form of a job that ran out
  const info = useQuery({ queryKey: [...JOBS, 'new'], queryFn: () => api<NewInfo>(`${BASE}/new`), enabled: !!j && needsLimit(j) })
  const exportJob = () =>
    once(() => attempt(async () => {
      if (!j) return
      const res = await apiFetch(`${BASE}/jobs/${enc(id)}/export`)
      saveText(exportName(j), await res.text(), 'application/x-ndjson')
      const n = blockedCount(res.headers.get('X-Distill-Blocked'))
      setBlocked(n)
      if (n) toast(blockedNote(n))
    }))

  if (!j)
    return (
      <Page title="Distillation">
        <Link to="/admin/distillation" className="-mt-3 text-sm text-muted hover:text-fg">
          ← All distillations
        </Link>
        <Loading q={job} />
      </Page>
    )
  const block = finishBlock(j)
  const low = needsLimit(j)
  const min = minSpend(info.data)
  const resume = (spend_limit?: number) => act('start', undefined, spend_limit == null ? undefined : { spend_limit })
  return (
    <Page
      title={j.name}
      actions={
        <>
          {isLive(j.status) && (
            <Btn onClick={() => void act('cancel')} data-testid="cancel-job">
              <Square size={15} aria-hidden /> Cancel
            </Btn>
          )}
          {canStart(j.status) && (
            <Btn variant="primary" onClick={() => void act('start')} data-testid="start-job">
              <Play size={15} aria-hidden /> Start
            </Btn>
          )}
          {/* a failed job has its Resume in the notice below: one button, not two */}
          {j.status === 'cancelled' && !low && (
            <Btn variant="primary" onClick={() => void resume()} data-testid="resume-job">
              <RotateCcw size={15} aria-hidden /> Resume
            </Btn>
          )}
          {hasReview(j.status) && (
            <Btn onClick={() => void exportJob()} data-testid="export-job">
              <Download size={15} aria-hidden /> Export
            </Btn>
          )}
          {j.status === 'review' && (
            <Btn variant="primary" disabled={!!block} title={block || undefined} onClick={() => void act('finish', 'Finished: the kept answers are split into train and val.')} data-testid="finish-job">
              <ClipboardCheck size={15} aria-hidden /> Finish
            </Btn>
          )}
          {!isLive(j.status) && (
            <Btn variant="ghost" onClick={() => setDeleting(true)} aria-label="Delete job">
              <Trash2 size={15} aria-hidden />
            </Btn>
          )}
        </>
      }
    >
      <Link to="/admin/distillation" className="-mt-3 text-sm text-muted hover:text-fg">
        ← All distillations
      </Link>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted" data-testid="job-meta">
        <StatusPill status={j.status} />
        <LocalityPill locality={j.locality} />
        <span>{j.source.kind === 'import' ? 'Imported answers' : `Teacher: ${modelName(models.data, j.teacher_model)}`}</span>
        <span>{j.judge_model ? `Judge: ${modelName(models.data, j.judge_model)}` : 'No judge'}</span>
        {j.source.set_name && <span>Set: {j.source.set_name}</span>}
        <time dateTime={j.created_at}>{new Date(j.created_at).toLocaleString()}</time>
      </div>

      {blocked > 0 && (
        <p role="status" className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="blocked-note">
          <Flag size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>{blockedNote(blocked)}</span>
        </p>
      )}
      {j.status === 'failed' && (
        <div role="alert" className="space-y-3 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300" data-testid="job-error">
          <div className="flex flex-wrap items-center gap-3">
            <CircleX size={16} aria-hidden className="shrink-0" />
            <p className="min-w-60 flex-1">
              <b>The job stopped.</b> {j.error || 'No reason was given.'} Resume asks only the questions that still have no answer.
            </p>
            {!low && (
              <Btn variant="primary" onClick={() => void resume()} data-testid="resume-error">
                <RotateCcw size={15} aria-hidden /> Resume
              </Btn>
            )}
          </div>
          {low && <ResumeLimit job={j} min={min} onResume={resume} />}
        </div>
      )}
      {j.status === 'cancelled' && (
        <div className="space-y-3 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink">
          <p>You cancelled this job. Resume asks only the questions that still have no answer; the ones already answered are kept.</p>
          {low && <ResumeLimit job={j} min={min} onResume={resume} />}
        </div>
      )}
      {j.status === 'draft' && <p className="rounded-xl bg-surface-2 p-3 text-sm">This job is created but has not started. Only one job can be open at a time.</p>}

      {j.source.kind !== 'import' && (
        <Card title="Progress" hint={j.status === 'running' ? 'The picture follows the real counts.' : undefined}>
          <div className="p-5">
            <Flow job={j} />
          </div>
        </Card>
      )}

      {isLive(j.status) && j.done > 0 && <Feed job={j} />}
      {showsReview(j.status) && <ReviewTable job={j} />}

      <Confirm
        open={deleting}
        title="Delete this job?"
        body="Its questions, answers and choices are removed. A file you exported stays where you saved it."
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          await api(`${BASE}/jobs/${enc(id)}`, { method: 'DELETE' })
          await refresh()
          nav('/admin/distillation')
        }}
      />
    </Page>
  )
}

/** A job that used its whole limit cannot just be resumed: it would stop at once. Asks for a higher one: double by default, and always above what is already used. */
export function ResumeLimit({ job, min, onResume }: { job: Job; min: number; onResume: (spend_limit: number) => Promise<unknown> | void }) {
  const [v, setV] = useState(suggestLimit(job, min))
  const [busy, setBusy] = useState(false)
  const problem = limitProblem(v, job, min)
  return (
    <form
      className="space-y-2 rounded-lg bg-surface/70 p-3 text-fg"
      data-testid="resume-limit"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (problem || busy) return
        // one click, one request: the button stays off until the answer is back
        setBusy(true)
        void Promise.resolve(onResume(v)).finally(() => setBusy(false))
      }}
    >
      <p>
        <b>The spending limit was reached</b> ({num(job.tokens)} of {num(job.settings.spend_limit)} tokens). Resuming at the same limit would stop at once: choose a higher one.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="block space-y-1">
          <span className="block text-xs font-medium text-muted">New limit, in tokens</span>
          <input type="number" aria-label="New spending limit" min={min} step={1} value={v} aria-invalid={!!problem} onChange={(e) => setV(Number(e.target.value))} className={cx(inputCls, 'w-44')} data-testid="resume-limit-input" />
        </label>
        <Btn variant="primary" type="submit" disabled={!!problem || busy} data-testid="resume-with-limit">
          <RotateCcw size={15} aria-hidden /> Resume with this limit
        </Btn>
      </div>
      {problem && <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">{problem}</p>}
    </form>
  )
}

/** New answers slide in at the top. A screen reader hears each one politely, without interrupting. */
// ponytail: after a resume (or any gap) the window shows the highest positions answered, not the newest arrivals; fixing it needs an arrival time on each example (answered_at) to sort by.
function Feed({ job }: { job: Job }) {
  const q = useQuery({ queryKey: feedKey(job.id), queryFn: () => api<{ items: Example[]; total: number }>(`${BASE}/jobs/${enc(job.id)}/examples?${feedQuery(job.done)}`), refetchInterval: pollMs(job.status) })
  const [items, setItems] = useState<Example[]>(() => mergeFeed([], q.data?.items ?? []))
  useEffect(() => {
    if (q.data) setItems((prev) => mergeFeed(prev, q.data.items))
  }, [q.data])
  return (
    <Card title="Latest answers" hint="Each new answer appears here as the teacher writes it.">
      <ol aria-live="polite" aria-relevant="additions" aria-label="Latest answers" className="divide-y divide-line" data-testid="feed">
        {items.map((e) => (
          <li key={e.id} className="animate-rise space-y-1 px-5 py-3 text-sm" data-testid="feed-item">
            <p className="font-medium [overflow-wrap:anywhere]">
              <span className="mr-1.5 text-xs font-normal text-muted">#{e.position + 1}</span>
              {e.question}
            </p>
            <p className="line-clamp-2 text-muted [overflow-wrap:anywhere]">{e.answer}</p>
          </li>
        ))}
        {!items.length && <li className="px-5 py-4 text-sm text-muted">Waiting for the first answer…</li>}
      </ol>
    </Card>
  )
}

const SCORE_ICON: Record<0 | 1 | 2, LucideIcon> = { 0: X, 1: CircleDashed, 2: Check }
const SCORE_TONE = { 0: 'bad', 1: 'warn', 2: 'ok' } as const

type Patch = { status?: ExampleStatus; answer?: string }

/** One answer in the review: its checks, the keep/drop pair (pressing the active one undoes it) and an inline edit. */
export function ExampleRow({ ex, editable, onPatch }: { ex: Example; editable: boolean; onPatch: (p: Patch) => Promise<unknown> | void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(ex.answer)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  // Edit opens the box and puts the cursor in it
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (editing) box.current?.focus()
  }, [editing])
  const run = async (p: Patch) => {
    setBusy(true)
    try {
      await onPatch(p)
    } finally {
      setBusy(false)
    }
  }
  const Score = ex.judge_score == null ? null : SCORE_ICON[ex.judge_score]
  return (
    <tr data-testid="example-row" data-status={ex.status} className="align-top max-lg:m-3 max-lg:block max-lg:rounded-xl max-lg:border max-lg:border-line max-lg:p-1">
      <td className={cx(tdCls, 'text-xs tabular-nums text-muted max-lg:block max-lg:pb-0 lg:w-10')}>
        <span className="lg:hidden">Question </span>
        {ex.position + 1}
      </td>
      <td className={cx(tdCls, 'max-w-3xl space-y-2 [overflow-wrap:anywhere] max-lg:block lg:min-w-[22rem]')}>
        <p className="font-medium">{ex.question}</p>
        {/* the table header is hidden on a phone, so each value says what it is */}
        <span className="block text-xs font-medium text-muted lg:hidden">Answer</span>
        {editing ? (
          <div className="space-y-2">
            <textarea ref={box} aria-label={`Answer to question ${ex.position + 1}`} rows={6} className="w-full min-w-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm outline-none focus:border-accent" value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div className="flex gap-2">
              <Btn variant="primary" disabled={busy || !draft.trim() || draft === ex.answer} onClick={() => void run({ answer: draft }).then(() => setEditing(false))} data-testid="save-answer">
                Save
              </Btn>
              <Btn onClick={() => (setDraft(ex.answer), setEditing(false))}>Cancel</Btn>
            </div>
          </div>
        ) : (
          <>
            <p className={cx('whitespace-pre-wrap', !open && 'line-clamp-6')} data-testid="answer">{ex.answer || <span className="text-muted">No answer yet.</span>}</p>
            {ex.answer.length > 240 && (
              <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="rounded text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent" data-testid="expand-answer">
                {open ? 'Show less' : 'Show the whole answer'}
              </button>
            )}
          </>
        )}
        {ex.reference && (
          <p className="line-clamp-3 text-xs text-muted">
            <b className="font-medium">Reference:</b> {ex.reference}
          </p>
        )}
      </td>
      <td className={cx(tdCls, 'space-y-1.5 max-lg:block')}>
        <span className="block text-xs font-medium text-muted lg:hidden">Checks</span>
        {Score ? (
          <Pill tone={SCORE_TONE[ex.judge_score!]} title="The judge's grade">
            <Gavel size={11} aria-hidden /> <Score size={11} aria-hidden /> {scoreWord(ex.judge_score)}
          </Pill>
        ) : (
          <span className="text-xs text-muted">Not graded</span>
        )}
        <div className="flex flex-wrap gap-1">
          {ex.flags.map((f) => (
            <Pill key={f} tone="warn" title={f}>
              <Flag size={11} aria-hidden /> {flagWord(f)}
            </Pill>
          ))}
          {ex.edited && <Pill tone="accent">Edited</Pill>}
          {ex.split && <Pill tone="grey">{ex.split}</Pill>}
        </div>
      </td>
      <td className={cx(tdCls, 'max-lg:block')}>
        <span className="mb-1 block text-xs font-medium text-muted lg:hidden">Decision</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex min-w-[5.5rem] [&>span]:w-full [&>span]:justify-center"><Pill tone={ex.status === 'kept' ? 'ok' : ex.status === 'dropped' ? 'bad' : 'grey'} testId="example-status">
            {ex.status === 'kept' ? <Check size={11} aria-hidden /> : ex.status === 'dropped' ? <X size={11} aria-hidden /> : <CircleDashed size={11} aria-hidden />}
            {ex.status === 'kept' ? 'Kept' : ex.status === 'dropped' ? 'Dropped' : 'Pending'}
          </Pill></span>
          {editable && (
            <>
              <button type="button" aria-pressed={ex.status === 'kept'} disabled={busy || !ex.answer} onClick={() => void run(decide(ex.status, 'kept'))} className={toggle(ex.status === 'kept')} data-testid="keep">
                <Check size={13} aria-hidden /> Keep
              </button>
              <button type="button" aria-pressed={ex.status === 'dropped'} disabled={busy} onClick={() => void run(decide(ex.status, 'dropped'))} className={toggle(ex.status === 'dropped')} data-testid="drop">
                <X size={13} aria-hidden /> Drop
              </button>
              {!editing && (
                <Btn variant="ghost" className="px-2" aria-label={`Edit the answer to question ${ex.position + 1}`} disabled={!ex.answer} onClick={() => (setDraft(ex.answer), setEditing(true))} data-testid="edit-answer">
                  <Pencil size={13} aria-hidden /> Edit
                </Btn>
              )}
            </>
          )}
        </div>
      </td>
    </tr>
  )
}

const toggle = (on: boolean) =>
  cx(
    'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50',
    on ? 'border-accent bg-accent text-white' : 'border-line bg-surface hover:bg-surface-2',
  )

function ReviewTable({ job }: { job: Job }) {
  const qc = useQueryClient()
  const [filter, setFilter] = useState<Filter>('all')
  const [offset, setOffset] = useState(0)
  const editable = canDecide(job.status)
  const stopped = canResume(job.status)
  const q = useQuery({ queryKey: examplesKey(job.id, filter, offset), queryFn: () => api<{ items: Example[]; total: number }>(`${BASE}/jobs/${enc(job.id)}/examples?${examplesQuery(filter, offset)}`) })
  const items = q.data?.items ?? []
  const total = q.data?.total ?? 0
  // rows leave a filter as they are decided: never stay on a page past the last
  useEffect(() => {
    if (q.data && clampOffset(offset, q.data.total) !== offset) setOffset(clampOffset(offset, q.data.total))
  }, [q.data, offset])
  const refresh = () => qc.invalidateQueries({ queryKey: [...JOBS, job.id] })
  const patch = async (id: string, body: Patch) => {
    const ok = await attempt(async () => { await api(`${BASE}/examples/${enc(id)}`, { method: 'PATCH', json: body }) })
    if (ok) await refresh()
    return ok
  }
  const pending = keepable(items)
  const pick = (f: Filter) => (setFilter(f), setOffset(0))
  return (
    <Card
      title="Review the answers"
      hint={
        stopped
          ? 'The job stopped, and what it has is here. Drop the questions you do not want answered: when every question left without an answer is dropped, Resume sends the job to review. A question without an answer can be dropped, not kept.'
          : editable
            ? 'Keep the answers you trust and drop the rest. Edit one to fix it. Only kept answers are exported, and after you finish they can no longer be changed.'
            : 'These answers are final. Each kept one carries the split it was given: train or val.'
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        <div role="group" aria-label="Filter the answers" className="flex flex-wrap gap-1.5" data-testid="filters">
          {FILTERS.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => pick(f)} data-testid={`filter-${f}`} className={cx(toggle(filter === f), 'px-2.5 py-1')}>
              {FILTER_LABEL[f]} <span className="tabular-nums opacity-80">{num(filterCount(job, f))}</span>
            </button>
          ))}
        </div>
        {editable && !!pending.length && (
          <Btn className="ml-auto" onClick={() => void Promise.all(pending.map((e) => patch(e.id, { status: 'kept' })))} data-testid="keep-shown">
            <Check size={15} aria-hidden /> Keep these {pending.length} pending
          </Btn>
        )}
      </div>
      <Loading q={q} />
      {q.data && !items.length && <p className="p-5 text-sm text-muted">Nothing here with this filter.</p>}
      {!!items.length && (
        <div className="lg:max-h-[max(20rem,calc(100dvh-15rem))] lg:overflow-auto">
          <table className="w-full text-sm max-lg:block" data-testid="review-table">
            <thead className={cx(theadCls, 'max-lg:hidden')}>
              <tr>
                <th className={thCls}>#</th>
                <th className={thCls}>Question and answer</th>
                <th className={thCls}>Checks</th>
                <th className={thCls}>Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line max-lg:block max-lg:divide-y-0">
              {items.map((e) => (
                // the key carries the answer, so an edit that comes back from the server resets the row's text box
                <ExampleRow key={`${e.id}:${e.answer}`} ex={e} editable={editable} onPatch={(b) => patch(e.id, b)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > PAGE && (
        <div className="flex items-center gap-2 border-t border-line px-5 py-2.5 text-xs text-muted">
          <Btn disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
            Previous
          </Btn>
          <span className="tabular-nums">
            {offset + 1} to {Math.min(total, offset + PAGE)} of {num(total)}
          </span>
          <Btn disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>
            Next
          </Btn>
        </div>
      )}
    </Card>
  )
}
