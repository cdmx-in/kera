// Admin > Fine-tuning: the shapes of the API (/api/v1/finetune) and the pure helpers the pages share.
// A student model is trained on the kept answers of a finished distillation job, on a GPU the admin starts with one pasted command.
import type { Model } from '@/api/types'
import { lowExamples, makeGuard, num, sentence, type Job as DistillJob, type Locality } from '../distill/distill'

export { lowExamples, makeGuard, num, sentence }
export type { Locality }

export type Status = 'waiting' | 'training' | 'uploading' | 'registering' | 'evaluating' | 'ready' | 'deployed' | 'failed' | 'cancelled'
export type Phase = '' | 'prepare' | 'train' | 'merge' | 'export' | 'upload' | 'register' | 'evaluate'
export type Verdict = '' | 'better' | 'worse' | 'cant_tell'
export type PresetId = 'quick' | 'balanced' | 'thorough'

export interface Student {
  id: string
  name: string
  hf_id: string
  ollama_base: string
  params_b: number
  vram_gb: number
  note: string
  /** false when this server refuses the student (missing = usable); `reason` says why */
  usable?: boolean
  reason?: string
}

export interface Preset {
  id: PresetId
  label: string
  description: string
  rank: number
  alpha: number
  epochs: number
  lr: number
  max_seq_len: number
}

export interface Job {
  id: string
  name: string
  status: Status
  phase: Phase
  distill_job_id: string
  distill_job_name: string
  student: string
  preset: PresetId
  where: 'remote'
  locality: Locality
  private_override: boolean
  examples: { train: number; val: number }
  /** kept questions left out at the start because they now match a test question */
  blocked: number
  assistant_id: string
  eval_set_id: string
  trainer: { connected: boolean; gpu: string; vram_gb: number; last_seen: string | null }
  /** what Kera or the trainer is doing right now (also from the trainer's heartbeats), '' when there is nothing to say */
  message?: string
  step: number
  total_steps: number
  loss: number | null
  eta_seconds: number | null
  /** the Ollama name once registered, '' before */
  model_name: string
  adapter_only: boolean
  verdict: Verdict
  scores: { base: number | null; tuned: number | null; ci_base?: [number, number]; ci_tuned?: [number, number]; n: number }
  eval_run_ids: { base: string; tuned: string }
  error: string
  created_by: string
  created_at: string
  updated_at: string
}

/** GET /new */
export interface NewInfo {
  students: Student[]
  presets: Preset[]
  /** what a remote trainer connects to */
  kera_url: string
  trainer_image: string
  /** below it the wizard warns */
  min_examples: number
  /** the exact text an admin types to send private data to a remote trainer */
  override_phrase: string
}

/** DELETE /jobs/{id}: `note` is sent when Ollama could not be reached and the model (with its hidden row) was left behind */
export interface Deleted {
  ok: boolean
  note?: string
}

/** The note a delete may come back with, trimmed; '' when there is none. */
export const deleteNote = (r: Deleted | undefined | null) => (typeof r?.note === 'string' ? r.note.trim() : '')

/** POST /jobs, and POST /jobs/{id}/token (token and command only) */
export interface Secret {
  token: string
  command: string
}

export interface EventItem {
  n: number
  at: string
  phase: string
  step: number
  total_steps: number
  loss: number | null
  lr: number | null
  message: string
}
export interface Events {
  items: EventItem[]
  next: number
}

export interface CreateBody {
  name: string
  distill_job_id: string
  student: string
  preset: PresetId
  where: 'remote'
  assistant_id: string
  eval_set_id: string
  override?: string
}

export const BASE = '/api/v1/finetune'
export const JOBS = ['admin', 'finetune', 'jobs']
export const eventsKey = (id: string) => [...JOBS, id, 'events']
export const PAGE_PATH = '/admin/finetune'

// ---- status -----------------------------------------------------------------------------------------------------

const OPEN: Status[] = ['waiting', 'training', 'uploading', 'registering', 'evaluating']
/** One job may be open install-wide: until it ends, a new one cannot start. */
export const isOpen = (s: Status) => OPEN.includes(s)
/** Nothing more will happen to a job that is failed, cancelled or deployed; a `ready` one waits for a click but changes nothing by itself. */
export const isTerminal = (s: Status) => s === 'failed' || s === 'cancelled' || s === 'deployed'
/** Poll every 1.5 s (the contract) while the job is open, never otherwise. */
export const pollMs = (s: Status | undefined): number | false => (s && isOpen(s) ? 1500 : false)
/** The trainer may be told to stop only while the job is open. */
export const canCancel = (s: Status) => isOpen(s)
/** A new command (a new token) only while the trainer can still use it. */
export const canRotate = (s: Status) => s === 'waiting' || s === 'training'
/** Deploy needs a test result: a ready job with no verdict was not tested (the server refuses it too). */
export const canDeploy = (j: Pick<Job, 'status' | 'verdict'>) => j.status === 'ready' && j.verdict !== ''
/** A registered model that has no verdict: it needs Re-evaluate before anything else. */
export const untested = (j: Pick<Job, 'status' | 'verdict'>) => j.status === 'ready' && j.verdict === ''
export const canDelete = (s: Status) => !isOpen(s)

export const STATUS_WORD: Record<Status, string> = {
  waiting: 'Waiting for the trainer',
  training: 'Training',
  uploading: 'Receiving the result',
  registering: 'Adding the model',
  evaluating: 'Testing',
  ready: 'Ready to deploy',
  deployed: 'Deployed',
  failed: 'Failed',
  cancelled: 'Cancelled',
}
export const STATUS_TONE: Record<Status, 'ok' | 'warn' | 'bad' | 'accent' | 'grey'> = {
  waiting: 'grey', training: 'accent', uploading: 'accent', registering: 'accent', evaluating: 'accent', ready: 'warn', deployed: 'ok', failed: 'bad', cancelled: 'warn',
}
/** The word for a job's status: a ready job without a verdict was never tested, so it is not "ready to deploy". */
export const statusLabel = (j: Pick<Job, 'status' | 'verdict'>) => (j.status === 'ready' && j.verdict === '' ? 'Not tested' : STATUS_WORD[j.status])
export const statusTone = (j: Pick<Job, 'status' | 'verdict'>) => STATUS_TONE[j.status]

/** The sentence read out as the job moves on (aria-live). */
export function statusSentence(j: Pick<Job, 'status' | 'step' | 'total_steps' | 'model_name'> & { verdict?: Verdict }): string {
  switch (j.status) {
    case 'waiting': return 'Waiting for the trainer to connect. Paste the command on the GPU machine.'
    case 'training': return j.total_steps > 0 ? `Training: step ${num(j.step)} of ${num(j.total_steps)}.` : 'Training has started.'
    case 'uploading': return 'The trainer finished and is sending the result to Kera.'
    case 'registering': return 'Kera is adding the new model to the model server. This can take a few minutes the first time.'
    case 'evaluating': return 'Testing the new model on the held-out questions, next to the assistant as it is.'
    case 'ready': return j.verdict === '' ? 'The model is added but has not been tested. Press Re-evaluate to test it; it cannot be deployed before that.' : 'The test is finished. Nothing is live until you press Deploy.'
    case 'deployed': return `Deployed${j.model_name ? ` as ${j.model_name}` : ''}.`
    case 'failed': return 'The job stopped with an error.'
    case 'cancelled': return 'The job was cancelled.'
  }
}

// ---- the phase timeline -----------------------------------------------------------------------------------------

export const NODES = ['prepare', 'train', 'upload', 'register', 'evaluate', 'deploy'] as const
export type Node = (typeof NODES)[number]
export const NODE_LABEL: Record<Node, string> = { prepare: 'Prepare', train: 'Train', upload: 'Upload', register: 'Register', evaluate: 'Evaluate', deploy: 'Deploy' }
export const NODE_ABOUT: Record<Node, string> = {
  prepare: 'The trainer starts, downloads the examples and loads the student.',
  train: 'The student learns from the examples. The loss curve shows it.',
  upload: 'The trainer sends the result back to Kera.',
  register: 'Kera adds the new model to the model server, hidden.',
  evaluate: 'The new model and the assistant as it is answer the held-out questions.',
  deploy: 'You decide. Nothing goes live before you press Deploy.',
}
export type NodeState = 'done' | 'active' | 'todo' | 'stopped' | 'untested'
export const NODE_STATE_WORD: Record<NodeState, string> = { untested: 'Not tested', done: 'Done', active: 'In progress', todo: 'Not yet', stopped: 'Stopped here' }

/** The word under a node: a ready job waits for you at Deploy, and a waiting job has not started anything yet. */
export function nodeWord(node: Node, state: NodeState, status: Status): string {
  if (state === 'active' && node === 'deploy' && status === 'ready') return 'Waiting for you'
  if (state === 'active' && status === 'waiting') return 'Waiting for the trainer'
  return NODE_STATE_WORD[state]
}

const OF_PHASE: Record<Phase, number> = { '': 0, prepare: 0, train: 1, merge: 1, export: 1, upload: 2, register: 3, evaluate: 4 }

/** Which node of the timeline the job is at: the one that is working, waiting for you (ready), or where it stopped. */
export function nodeIndex(j: Pick<Job, 'status' | 'phase'>): number {
  switch (j.status) {
    case 'waiting': return 0
    case 'training': return OF_PHASE[j.phase] ?? 1
    case 'uploading': return 2
    case 'registering': return 3
    case 'evaluating': return 4
    case 'ready': return 5
    case 'deployed': return NODES.length
    // ponytail: a failed or cancelled job stops at the phase the trainer last reported; Kera's own steps are told apart by the error text only
    default: return OF_PHASE[j.phase] ?? 0
  }
}

/** One state per node. A ready job is waiting at Deploy; a deployed one has every node done. */
export function nodeStates(j: Pick<Job, 'status' | 'phase'> & { verdict?: Verdict }): NodeState[] {
  // registered but never tested: Evaluate did not happen, so it is not shown as done, and Deploy is not yet open
  if (j.status === 'ready' && j.verdict === '') return NODES.map((_, i) => (i < 4 ? 'done' : i === 4 ? 'untested' : 'todo'))
  const at = nodeIndex(j)
  const stopped = j.status === 'failed' || j.status === 'cancelled'
  return NODES.map((_, i) => (i < at ? 'done' : i === at ? (stopped ? 'stopped' : 'active') : 'todo'))
}

// ---- the loss curve ---------------------------------------------------------------------------------------------

/** Adds new events to those held: by number, in order, no repeats (a poll may overlap the last one). */
export function mergeEvents(prev: EventItem[], next: EventItem[]): EventItem[] {
  const by = new Map(prev.map((e) => [e.n, e]))
  for (const e of next) by.set(e.n, e)
  return [...by.values()].sort((a, b) => a.n - b.n)
}

/**
 * The events of the run in progress. A trainer that was started again (a job back from uploading to training) begins
 * at step 1 once more: everything before the step that fell belongs to the run that was thrown away.
 */
export function lastRun(events: EventItem[]): EventItem[] {
  let from = 0
  let prev = 0
  events.forEach((e, i) => {
    if (e.step <= 0) return
    if (e.step < prev) from = i
    prev = e.step
  })
  return from ? events.slice(from) : events
}

/** The events that carry a loss, and the steps they are on (of the run in progress). */
export const lossEvents = (events: EventItem[]) => lastRun(events).filter((e) => e.loss != null && Number.isFinite(e.loss) && e.step > 0)

/** At most `max` events, always keeping the first and the last. */
export function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max || max < 2) return items
  const out: T[] = []
  for (let i = 0; i < max; i++) out.push(items[Math.round((i * (items.length - 1)) / (max - 1))])
  return out
}

export interface Box {
  w: number
  h: number
  /** left, right, top, bottom room for the labels */
  pad: [number, number, number, number]
}

export interface Curve {
  /** the polyline's `points` attribute; '' when there is nothing to draw */
  points: string
  /** where the newest point is */
  last: { x: number; y: number } | null
  min: number
  max: number
  first: number | null
  latest: number | null
  count: number
}

/**
 * The curve as SVG points. x follows the step (against the planned total when it is known, so the line grows to the
 * right as training goes), y follows the loss, high at the top. A flat run is drawn in the middle.
 */
export function curve(events: EventItem[], totalSteps: number, box: Box, maxPoints = 200): Curve {
  const all = lossEvents(events)
  const pts = thin(all, maxPoints)
  if (!pts.length) return { points: '', last: null, min: 0, max: 0, first: null, latest: null, count: 0 }
  const losses = pts.map((e) => e.loss as number)
  const min = Math.min(...losses)
  const max = Math.max(...losses)
  const lastStep = pts[pts.length - 1].step
  const span = Math.max(totalSteps, lastStep, 1)
  const [pl, pr, pt, pb] = box.pad
  const iw = box.w - pl - pr
  const ih = box.h - pt - pb
  const xy = pts.map((e) => ({
    x: pl + (iw * e.step) / span,
    y: pt + (max === min ? ih / 2 : (ih * (max - (e.loss as number))) / (max - min)),
  }))
  const r = (n: number) => Math.round(n * 10) / 10
  return {
    points: xy.map((p) => `${r(p.x)},${r(p.y)}`).join(' '),
    last: { x: r(xy[xy.length - 1].x), y: r(xy[xy.length - 1].y) },
    min, max,
    first: all[0].loss, latest: all[all.length - 1].loss,
    count: all.length,
  }
}

export const lossText = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '-' : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2))

/** What the curve says, for a screen reader and for anyone who does not read a chart. Never more than the numbers show. */
export function curveSummary(c: Pick<Curve, 'first' | 'latest' | 'count'>, step: number, total: number): string {
  if (!c.count || c.first == null || c.latest == null) return 'No loss has been reported yet.'
  const at = total > 0 ? `step ${num(step)} of ${num(total)}` : `step ${num(step)}`
  const dir = c.latest < c.first ? 'fell' : c.latest > c.first ? 'rose' : 'stayed'
  return c.count < 2 ? `The loss is ${lossText(c.latest)} at ${at}.` : `The loss ${dir === 'stayed' ? 'stayed at' : `${dir} from`} ${lossText(c.first)}${dir === 'stayed' ? '' : ` to ${lossText(c.latest)}`} by ${at}.`
}

// ---- progress, ETA and the trainer -------------------------------------------------------------------------------

export const stepPct = (step: number, total: number) => (total > 0 ? Math.min(100, Math.round((100 * step) / total)) : 0)

/**
 * Seconds left: what the trainer reported, else elapsed over steps (no calibration), from the first and last event
 * that carry a step. null when there is nothing to base it on.
 */
export function etaSeconds(j: Pick<Job, 'eta_seconds' | 'step' | 'total_steps'>, events: EventItem[] = []): number | null {
  if (j.eta_seconds != null && Number.isFinite(j.eta_seconds) && j.eta_seconds >= 0) return Math.round(j.eta_seconds)
  if (j.total_steps <= 0 || j.step <= 0 || j.step >= j.total_steps) return null
  const stepped = lastRun(events).filter((e) => e.step > 0)
  if (stepped.length < 2) return null
  const a = stepped[0]
  const b = stepped[stepped.length - 1]
  const elapsed = (Date.parse(b.at) - Date.parse(a.at)) / 1000
  const done = b.step - a.step
  if (!(elapsed > 0) || done <= 0) return null
  return Math.round((elapsed / done) * (j.total_steps - b.step))
}

export function durationText(seconds: number): string {
  if (seconds < 45) return 'under a minute'
  const m = Math.round(seconds / 60)
  if (m < 60) return `about ${m} minute${m === 1 ? '' : 's'}`
  const h = Math.floor(m / 60)
  const rest = m % 60
  return rest ? `about ${h} h ${rest} min` : `about ${h} hour${h === 1 ? '' : 's'}`
}
export const etaText = (s: number | null) => (s == null ? 'not known yet' : s <= 0 ? 'almost done' : `${durationText(s)} left`)

/** "12 s ago", "3 min ago". */
export function agoText(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return 'never'
  const s = Math.max(0, Math.round((now - t) / 1000))
  return s < 5 ? 'just now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`
}

/** A training job whose trainer has not been heard from for this long is probably gone. */
export const SILENT_AFTER = 120
export function silentSeconds(j: Pick<Job, 'status' | 'trainer'>, now = Date.now()): number {
  if (j.status !== 'training' && j.status !== 'uploading') return 0
  const t = j.trainer.last_seen ? Date.parse(j.trainer.last_seen) : NaN
  if (!Number.isFinite(t)) return 0
  const s = Math.round((now - t) / 1000)
  return s >= SILENT_AFTER ? s : 0
}

/** The GPU as the trainer reported it; '' until a name arrives (a trainer that only fetched its job has not reported one). */
export const gpuText = (t: Pick<Job['trainer'], 'gpu' | 'vram_gb'>) => (t.gpu ? `${t.gpu}${t.vram_gb > 0 ? `, ${t.vram_gb} GB` : ''}` : '')
/** The badge text: just "connected" until a GPU name arrives. */
export const connectedText = (t: Pick<Job['trainer'], 'gpu' | 'vram_gb'>) => (t.gpu ? `Trainer connected: ${gpuText(t)}` : 'Trainer connected')

// ---- the result -------------------------------------------------------------------------------------------------

export const VERDICT_WORD: Record<Exclude<Verdict, ''>, string> = { better: 'Better', worse: 'Worse', cant_tell: "Can't tell" }

/** Do the two score ranges overlap? Then a gap between the scores may be chance. */
export const ciOverlap = (a?: [number, number], b?: [number, number]) => !!a && !!b && a[0] <= b[1] && b[0] <= a[1]

/** Whole points between tuned and base, or null when either is missing. */
export const gain = (s: Pick<Job['scores'], 'base' | 'tuned'>) => (s.base == null || s.tuned == null ? null : Math.round((s.tuned - s.base) * 10) / 10)

/**
 * The verdict in plain words. It never claims more than a small test can show: "better" still says to try it, and
 * overlapping ranges are named. Scores are points from 0 to 100.
 */
export function verdictText(j: Pick<Job, 'verdict' | 'scores'>): string {
  const g = gain(j.scores)
  const n = j.scores.n > 0 ? `${num(j.scores.n)} held-out question${j.scores.n === 1 ? '' : 's'}` : 'the held-out questions'
  const overlap = ciOverlap(j.scores.ci_base, j.scores.ci_tuned)
  // the words follow the SIGNED gain (tuned minus the assistant as it is), never the size alone
  const pts = (n: number) => `${n} point${n === 1 ? '' : 's'}`
  const gap = g == null ? '' : g > 0 ? `${pts(g)} higher` : g < 0 ? `${pts(-g)} lower` : 'the same'
  const scored = g == null || g === 0 ? 'scored' : `scored ${gap} than`
  switch (j.verdict) {
    case 'better':
      // ponytail: the server decides the verdict; if its sign and the scores disagree the text says so instead of picking one
      if (g != null && g <= 0) return `On ${n}, the test counted the tuned model as better, but its score is ${g === 0 ? 'the same as' : `${pts(-g)} lower than`} the assistant's as it is. Read the scores above yourself before you rely on it.`
      return `On ${n}, the tuned model ${scored}${g == null ? ' higher than' : ''} the assistant as it is. ${overlap ? 'The two ranges overlap, so part of the gap may be chance. ' : ''}That is a good sign, not a promise: try it in a chat before you rely on it.`
    case 'worse':
      if (g != null && g >= 0) return `On ${n}, the test counted the tuned model as worse, though its score is ${g === 0 ? 'the same as' : `${pts(g)} higher than`} the assistant's as it is. Read the scores above yourself before you decide.`
      return `On ${n}, the tuned model ${scored}${g == null ? ' lower than' : ''} the assistant as it is. Deploying it would make answers worse by this test. You can still deploy it to look at it yourself, but this is not a good reason to.`
    case 'cant_tell':
      return `On ${n}, ${g == null ? 'the difference is too small to tell from chance.' : g === 0 ? 'the two scores are the same, so nothing can be told apart.' : `the tuned model's score is ${gap}, a difference too small to tell from chance.`} The tuned model is not shown to be better or worse. A small test cannot settle it: more held-out questions, or more examples to train on, would.`
    default:
      return 'There is no verdict yet.'
  }
}

/** A line for the deploy dialog: what the test found, so the click is an informed one. */
export function deployWarning(v: Verdict): string {
  if (v === '') return 'This model has not been tested, so there is no result to go by. Test it with Re-evaluate first.'
  if (v === 'worse') return 'The test found the tuned model worse than the assistant as it is. Deploying only makes it visible; it does not replace the assistant.'
  if (v === 'cant_tell') return 'The test could not show that the tuned model is better. Deploying only makes it visible; it does not replace the assistant.'
  return 'The test found the tuned model better, on a small set of questions. Deploying only makes it visible; it does not replace the assistant.'
}

/** A score as a width in percent of the bar (scores are points from 0 to 100), clamped. */
export const barPct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? 0 : Math.max(0, Math.min(100, v)))
export const scoreText = (v: number | null | undefined) => (v == null ? '-' : String(Math.round(v * 10) / 10))
export const rangeText = (r?: [number, number]) => (r ? `${scoreText(r[0])} to ${scoreText(r[1])}` : '')

/** What to try, from the error text. Several may apply; the last one is always there. */
export function failureHints(error: string): string[] {
  const e = error.toLowerCase()
  const out: string[] = []
  if (/out of memory|oom|cuda.*memory|vram/.test(e)) out.push('The GPU ran out of memory. Pick a smaller student or the Quick preset, or rent a GPU with more memory.')
  if (/token|unauthori|expired|401/.test(e)) out.push('The trainer could not sign in: its command may be out of date. Start a new job and use its command.')
  if (/restart/.test(e)) out.push('Kera was restarted while the job ran. Start the job again.')
  if (/disk|no space|free space|space left/.test(e)) out.push('The result did not fit. Check the free disk space of this server and of the GPU machine.')
  if (/sha|checksum|hash|corrupt|bad_artifact|bad_chunk/.test(e)) out.push('The file was damaged on its way to Kera. Start a new job: the trainer sends it again from the start.')
  if (/too large|larger than|size limit|max_artifact/.test(e)) out.push('The result is bigger than Kera accepts. Pick a smaller student.')
  if (/ollama|register|create|pull/.test(e)) out.push('The model server could not add the new model. Check that it is running and has disk space, then start a new job.')
  if (/network|timeout|connect|dns|unreachable/.test(e)) out.push('The machine could not reach Kera. Check that the address in the command opens from there.')
  out.push('Look at the end of the trainer output on the GPU machine: it prints the cause. Then start a new job; only one job can be open at a time, and this one is closed.')
  return out
}

// ---- the wizard -------------------------------------------------------------------------------------------------

export const STEPS = ['data', 'student', 'test', 'start'] as const
export type Step = (typeof STEPS)[number]
export const STEP_LABEL: Record<Step, string> = { data: 'Data', student: 'Student', test: 'Test', start: 'Where and start' }

/** Which step shows a field the server refuses. */
export const STEP_OF_FIELD: Record<string, Step> = {
  distill_job_id: 'data',
  student: 'student',
  preset: 'student',
  assistant_id: 'test',
  eval_set_id: 'test',
  where: 'start',
  name: 'start',
  override: 'start',
}

export interface Draft {
  distillId: string
  student: string
  preset: PresetId | ''
  assistant: string
  setId: string
  name: string
  /** what was typed in the override box */
  typed: string
}

/** A student this server accepts (the field is missing on an older server: then it is). */
export const studentUsable = (s: Pick<Student, 'usable'>) => s.usable !== false

/** A distillation job a fine-tune can use: finished, with answers kept. */
export const usableDistill = (j: Pick<DistillJob, 'status' | 'counts'>) => j.status === 'done' && j.counts.kept > 0

/** Why a distillation job cannot be chosen ('' = it can). */
export function distillReason(j: Pick<DistillJob, 'status' | 'counts'>): string {
  if (j.status !== 'done') return 'Not finished: finish its review first.'
  return j.counts.kept < 1 ? 'No kept answers.' : ''
}

/**
 * The split the job will get: the distillation job's validation share of its kept answers. The server decides the real
 * numbers (it also drops questions that now match a test question); this only gives the page something to show.
 */
// ponytail: an estimate from val_percent; the exact counts come with the created job, so there is no extra request here
export function splitCounts(j: Pick<DistillJob, 'counts' | 'settings'>): { kept: number; train: number; val: number } {
  const kept = j.counts.kept
  const val = Math.round((kept * j.settings.val_percent) / 100)
  return { kept, train: kept - val, val }
}

/** An eval set whose held-out (test) split can judge the tuned model. */
export const usableTestSet = (s: { test: number; problem?: string }) => s.test > 0 && s.problem !== 'no_split'

/** Can the private-data override be sent? What was typed matches the phrase (spaces at either end do not count). */
export const overrideOk = (typed: string, phrase: string) => !!phrase && typed.trim() === phrase

export interface Ctx {
  distill?: Pick<DistillJob, 'status' | 'counts'>
  info?: NewInfo
  assistantOk: boolean
  setOk: boolean
  /** the chosen data is private */
  priv: boolean
  busy?: boolean
}

/** What is missing before each step is done ('' = complete). A later step opens only when every earlier one is complete. */
export function missingFor(d: Draft, c: Ctx): Record<Step, string> {
  return {
    data: !c.info ? 'Loading…' : !d.distillId || !c.distill ? 'Choose a finished distillation job.' : distillReason(c.distill),
    student: !d.student ? 'Choose a student model.' : !d.preset ? 'Choose how thorough the training should be.' : '',
    test: !d.assistant ? 'Choose the assistant the new model is tested in.' : !c.assistantOk ? 'Choose a chat assistant or model.' : !d.setId || !c.setOk ? 'Choose an eval set that has held-out questions.' : '',
    start: !d.name.trim() ? 'Give the job a name.' : c.priv && c.info && !overrideOk(d.typed, c.info.override_phrase) ? 'Type the confirmation to send private data to a rented machine.' : '',
  }
}

export const reachable = (missing: Record<Step, string>, s: Step) => STEPS.slice(0, STEPS.indexOf(s)).every((x) => !missing[x])

/** The step to show: the one asked for if it is open, else the first that is incomplete. */
export function stepToShow(missing: Record<Step, string>, wanted: string | null): Step {
  const w = STEPS.find((s) => s === wanted) ?? 'data'
  return reachable(missing, w) ? w : (STEPS.find((s) => missing[s]) ?? 'data')
}

/** The step that owns a refused field, or undefined for one no step shows. */
export const stepOfField = (field: string | undefined): Step | undefined => (field ? STEP_OF_FIELD[field] : undefined)

/** A short default name: the distillation job's name and the student. */
export const defaultName = (distillName: string | undefined, student: Pick<Student, 'name'> | undefined) => [distillName, student?.name].filter(Boolean).join(', ') || 'Fine-tune'

/** POST /jobs. The phrase goes only for private data: a public job sends no override at all. */
export function buildBody(d: Draft, c: { priv: boolean; phrase: string }): CreateBody {
  return {
    name: d.name.trim(), distill_job_id: d.distillId, student: d.student, preset: d.preset as PresetId, where: 'remote', assistant_id: d.assistant, eval_set_id: d.setId,
    ...(c.priv && overrideOk(d.typed, c.phrase) ? { override: c.phrase } : {}),
  }
}

/** The open job (one at a time install-wide), so the wizard can say why a new one cannot start. */
export const openJob = (jobs: Pick<Job, 'id' | 'name' | 'status'>[] | undefined) => jobs?.find((j) => isOpen(j.status))

export const studentSize = (s: Pick<Student, 'params_b' | 'vram_gb'>) => `${s.params_b} billion parameters, about ${s.vram_gb} GB of GPU memory`
export const presetFacts = (p: Pick<Preset, 'rank' | 'epochs' | 'lr' | 'max_seq_len'>) => `${p.epochs} epoch${p.epochs === 1 ? '' : 's'}, rank ${p.rank}, learning rate ${p.lr}, up to ${num(p.max_seq_len)} tokens per example`

// ---- events paging, the phase message, the command, re-evaluating ------------------------------------------------

/** The server sends at most this many events per call. */
export const EVENTS_PAGE = 1000

/**
 * Fetches the events after what is held, and keeps going while a full page comes back and `next` still advances, so a
 * finished job with more than 1000 events loads all of them and a live one only adds the new ones. `max` stops a runaway.
 */
export async function fetchEvents(get: (after: number) => Promise<Events>, prev?: Events, max = 50): Promise<Events> {
  let items = prev?.items ?? []
  let next = prev?.next ?? 0
  for (let i = 0; i < max; i++) {
    const res = await get(next)
    const got = res.items ?? []
    items = mergeEvents(items, got)
    const advanced = typeof res.next === 'number' && res.next > next
    if (advanced) next = res.next
    if (!advanced || got.length < EVENTS_PAGE) break
  }
  return { items, next }
}

/** What to say about the work in hand while the job is open: the job's own message (heartbeats keep it fresh), else the newest event's. */
export function phaseMessage(j: Pick<Job, 'status' | 'message'>, events: EventItem[]): string {
  if (!isOpen(j.status)) return ''
  if (j.message?.trim()) return j.message.trim()
  for (let i = events.length - 1; i >= 0; i--) if (events[i].message.trim()) return events[i].message.trim()
  return ''
}

/** The command a navigation carried, if any. It is read once and then removed from the history entry. */
export const takeCommand = (state: unknown): string | undefined => {
  const c = (state as { command?: unknown } | null | undefined)?.command
  return typeof c === 'string' && c ? c : undefined
}

/** Re-run the test of a model Kera already holds: when it is ready, or when its test failed after it was registered. */
export const canReevaluate = (j: Pick<Job, 'status' | 'model_name'>) => j.status === 'ready' || (j.status === 'failed' && !!j.model_name)

// ---- the assistant picker ---------------------------------------------------------------------------------------

const baseId = (m: Model) => (m.info as { base_model_id?: string } | undefined)?.base_model_id ?? ''

/** Is the model, or the model an assistant stands on, local? Follows the chain of bases (a few hops at most). */
export function isLocalChain(m: Model, all: Model[], hops = 5): boolean {
  if (m.local) return true
  const base = baseId(m)
  const next = base && hops > 0 ? all.find((x) => x.id === base) : undefined
  return next ? isLocalChain(next, all, hops - 1) : false
}

/**
 * Why a model cannot be the assistant the tuned model is tested in ('' = it can): it must be a real assistant, a
 * preset with a base model, that is visible and can chat; and for private data its base must run on this server.
 */
export function assistantReason(m: Model, all: Model[], priv: boolean): string {
  if (m.kind && m.kind !== 'chat') return 'Not a chat model.'
  if (m.hidden) return 'Hidden: a hidden model, such as a fine-tuned one, cannot be tested in.'
  if (!baseId(m)) return 'A plain model, not an assistant: an assistant is a preset with a model, instructions and tools.'
  if (priv && !isLocalChain(m, all)) return 'Not local: this data is private, and the test questions would go to a hosted model.'
  return ''
}

/** Shows a refused re-evaluation next to what to do about it, when it is about the test split. */
export const splitProblem = (message: string) => /split|held-out|test question/i.test(message)

// ---- server words, shown as they are -----------------------------------------------------------------------------

/** A server message as a sentence for the page: trimmed, one full stop at the end when it has no ending mark, nothing else changed. */
export const asSentence = (m: string | undefined | null) => {
  const t = (m ?? '').trim()
  return t && !/[.!?:]$/.test(t) ? `${t}.` : t
}

/** Is a message about the disk filling up? (The server's own sentence while it waits for room.) */
export const diskMessage = (m: string | undefined | null) => /disk|no space|free space|space left/i.test(m ?? '')
