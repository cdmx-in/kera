// Admin > Distillation: the shapes of the API (/api/v1/distill) and the pure helpers the pages share.
// A teacher answers a list of questions; the answers are reviewed and exported as chat JSONL.

export type Status = 'draft' | 'queued' | 'running' | 'review' | 'done' | 'failed' | 'cancelled'
export type SourceKind = 'set' | 'paste' | 'import'
export type Locality = 'private' | 'public'
export type ExampleStatus = 'pending' | 'kept' | 'dropped'

export interface Settings {
  /** 1..8 */
  parallel: number
  /** judge score under which an answer is dropped on its own; 0 = never */
  drop_below: 0 | 1 | 2
  /** token cap for the whole job (teacher and judge) */
  spend_limit: number
  /** 0..50: share of kept examples exported as "val" */
  val_percent: number
}

export interface Job {
  id: string
  name: string
  status: Status
  source: { kind: SourceKind; set_id?: string; set_name?: string }
  /** '' for an import */
  teacher_model: string
  /** '' = no judge */
  judge_model: string
  locality: Locality
  settings: Settings
  done: number
  total: number
  tokens: number
  counts: { pending: number; kept: number; dropped: number }
  flagged: number
  /** '' unless failed */
  error: string
  created_by: string
  created_at: string
  updated_at: string
}

export interface Example {
  id: string
  position: number
  question: string
  /** '' until answered */
  answer: string
  reference: string
  judge_score: 0 | 1 | 2 | null
  status: ExampleStatus
  edited: boolean
  split: 'train' | 'val' | ''
  flags: string[]
}

/** GET /new */
export interface NewInfo {
  settings: Settings
  /** below it the wizard warns */
  min_examples: number
  max_questions: number
  default_judge: string
  /** the server's lowest spending limit */
  min_spend_limit?: number
}

/** Used until, or unless, the server says. */
export const MIN_SPEND = 10_000
export const minSpend = (info?: Pick<NewInfo, 'min_spend_limit'>) => info?.min_spend_limit ?? MIN_SPEND

export type Source = { kind: 'set'; set_id: string; declared: Locality } | { kind: 'paste'; text: string; declared: Locality } | { kind: 'import'; jsonl: string; declared: Locality }

export interface CreateBody {
  name: string
  source: Source
  teacher_model: string
  judge_model: string
  /** an import sends only val_percent: it asks no model, and the server refuses the rest */
  settings: Partial<Settings>
}

export const BASE = '/api/v1/distill'
export const JOBS = ['admin', 'distill', 'jobs']
export const PAGE = 50

// ---- status -----------------------------------------------------------------------------------------------------

/** Polled while the server is working on it. */
export const isLive = (s: Status) => s === 'queued' || s === 'running'
/** Poll every 1.5 s while queued or running (the contract), never otherwise. */
export const pollMs = (s: Status | undefined): number | false => (s && isLive(s) ? 1500 : false)
export const canStart = (s: Status) => s === 'draft'
export const canResume = (s: Status) => s === 'failed' || s === 'cancelled'
/** Export and the final split: only a job that finished its answers. */
export const hasReview = (s: Status) => s === 'review' || s === 'done'
/** The review table: also for a job that stopped, where unanswered rows can be dropped (so a resume can end in review). */
export const showsReview = (s: Status) => hasReview(s) || canResume(s)
/** Keep, drop and edit are open until the job is done. */
export const canDecide = (s: Status) => s === 'review' || canResume(s)

/** A stopped job that already used its whole limit: Resume has to come with a higher one. */
export const needsLimit = (j: Pick<Job, 'status' | 'tokens' | 'settings'>) => canResume(j.status) && j.settings.spend_limit > 0 && j.tokens >= j.settings.spend_limit
/** What the Resume form starts with: double the old limit, never under the server's minimum or at what is already used. */
export const suggestLimit = (j: Pick<Job, 'settings' | 'tokens'>, min = MIN_SPEND) => Math.max(min, j.settings.spend_limit * 2, j.tokens + 1)
/** Why a new limit will not do ('' = fine). */
export function limitProblem(v: number, j: Pick<Job, 'tokens'>, min = MIN_SPEND): string {
  if (!Number.isInteger(v)) return 'A whole number of tokens.'
  if (v < min) return `At least ${num(min)} tokens.`
  return v <= j.tokens ? `More than the ${num(j.tokens)} tokens already used.` : ''
}
/** Keeps a pager from stranding past the last page (after rows leave the filter). */
export const clampOffset = (offset: number, total: number, page = PAGE) => (offset > 0 && offset >= total ? Math.max(0, Math.floor((total - 1) / page) * page) : offset)

export const STATUS_WORD: Record<Status, string> = { draft: 'Draft', queued: 'Queued', running: 'Running', review: 'Needs review', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' }
export const STATUS_TONE: Record<Status, 'ok' | 'warn' | 'bad' | 'accent' | 'grey'> = { draft: 'grey', queued: 'grey', running: 'accent', review: 'warn', done: 'ok', failed: 'bad', cancelled: 'warn' }

export const pct = (done: number, total: number) => (total > 0 ? Math.min(100, Math.round((100 * done) / total)) : 0)
export const num = (n: number) => n.toLocaleString('en-US')
export const tokensText = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)

/** Answers still to come, and the questions the teacher has in hand right now (never more than `parallel`). */
export const remaining = (j: Pick<Job, 'done' | 'total'>) => Math.max(0, j.total - j.done)
export const inflight = (j: Pick<Job, 'done' | 'total' | 'status' | 'settings'>) => (j.status === 'running' ? Math.min(j.settings.parallel, remaining(j)) : 0)

/** How full the dataset stack is: bars lit out of `bars`, by answers collected. */
export const stackLevel = (done: number, total: number, bars = 5) => (total > 0 && done > 0 ? Math.max(1, Math.ceil((bars * Math.min(done, total)) / total)) : 0)

// ---- the wizard -------------------------------------------------------------------------------------------------

export const STEPS = ['questions', 'teacher', 'quality', 'review'] as const
export type Step = (typeof STEPS)[number]
export const STEP_LABEL: Record<Step, string> = { questions: 'Questions', teacher: 'Teacher', quality: 'Quality', review: 'Review & start' }

/** Which step shows a field the server refuses. */
export const STEP_OF_FIELD: Record<string, Step> = {
  name: 'review',
  source: 'questions',
  set_id: 'questions',
  text: 'questions',
  jsonl: 'questions',
  declared: 'questions',
  teacher_model: 'teacher',
  judge_model: 'teacher',
  settings: 'quality',
  parallel: 'quality',
  drop_below: 'quality',
  spend_limit: 'quality',
  val_percent: 'quality',
}

export interface Draft {
  kind: SourceKind
  setId: string
  text: string
  jsonl: string
  declared: Locality
  teacher: string
  judge: string
  name: string
  settings: Settings
}

/** One question per line; blank lines are ignored. */
export const pasteQuestions = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)

export interface ImportCheck {
  /** lines that hold a usable question and answer */
  count: number
  /** the first few lines that do not, in words */
  problems: string[]
  /** how many lines do not */
  bad: number
}

/** Finished Q/A JSONL: {"question": "...", "answer": "...", "reference"?: "..."} per line. The server checks again. */
export function checkImport(jsonl: string): ImportCheck {
  let count = 0
  let bad = 0
  const problems: string[] = []
  jsonl.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    let why = ''
    try {
      const o = JSON.parse(line) as Record<string, unknown> | null
      if (!o || typeof o !== 'object' || Array.isArray(o)) why = 'is not an object'
      else if (typeof o.question !== 'string' || !o.question.trim()) why = 'has no "question"'
      else if (typeof o.answer !== 'string' || !o.answer.trim()) why = 'has no "answer"'
      else if (o.reference != null && typeof o.reference !== 'string') why = 'has a "reference" that is not text'
    } catch {
      why = 'is not valid JSON'
    }
    if (!why) count++
    else {
      bad++
      if (problems.length < 3) problems.push(`Line ${i + 1} ${why}.`)
    }
  })
  return { count, problems, bad }
}

export interface SetLike {
  id: string
  name: string
  dev: number
  test: number
}
/** Only a set with dev questions can train anything; the server also needs an explicit split. */
export const usableSet = (s: Pick<SetLike, 'dev'>) => s.dev > 0

/** How many questions the job would start with (before the server removes any that match a test question). */
export function questionCount(d: Draft, set?: Pick<SetLike, 'dev'>): number {
  if (d.kind === 'set') return set?.dev ?? 0
  return d.kind === 'paste' ? pasteQuestions(d.text).length : checkImport(d.jsonl).count
}

/** YYYY-MM-DD of the day as the admin lives it (not UTC, which can be yesterday or tomorrow). */
export const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** A short, human default for the job's name. */
export function defaultName(d: Pick<Draft, 'kind'>, set?: Pick<SetLike, 'name'>, day = new Date()): string {
  const date = localDate(day)
  if (d.kind === 'set') return set ? `${set.name}, ${date}` : `Distillation, ${date}`
  return d.kind === 'paste' ? `Pasted questions, ${date}` : `Imported answers, ${date}`
}

export interface Ctx {
  set?: SetLike
  info?: NewInfo
}

/** What is missing before each step is done ('' = complete). A later step opens only when every earlier one is complete. */
export function missingFor(d: Draft, { set, info }: Ctx): Record<Step, string> {
  const n = questionCount(d, set)
  const s = d.settings
  let questions = ''
  if (!info) questions = 'Loading…'
  else if (d.kind === 'set') questions = !set ? 'Choose an eval set that has dev questions.' : ''
  else if (d.kind === 'paste') questions = !n ? 'Paste at least one question.' : ''
  else {
    const c = checkImport(d.jsonl)
    questions = !c.count ? 'Paste or load at least one line with a question and an answer.' : c.bad ? `${c.bad} line${c.bad > 1 ? 's' : ''} cannot be used: see the note above.` : ''
  }
  if (!questions && info && n > info.max_questions) questions = `At most ${num(info.max_questions)} questions in one job; there are ${num(n)}.`
  return {
    questions,
    teacher: d.kind !== 'import' && !d.teacher ? 'Choose the teacher.' : '',
    // an import asks no model: only the validation share applies to it
    quality: d.kind !== 'import' && (!Number.isInteger(s.parallel) || s.parallel < 1 || s.parallel > 8) ? 'Parallel answers must be between 1 and 8.' : d.kind !== 'import' && !(Number.isInteger(s.spend_limit) && s.spend_limit >= minSpend(info)) ? `Set a whole spending limit of at least ${num(minSpend(info))} tokens.` : !(s.val_percent >= 0 && s.val_percent <= 50) ? 'The validation share must be between 0 and 50.' : '',
    review: !d.name.trim() ? 'Give the job a name.' : '',
  }
}

export const reachable = (missing: Record<Step, string>, s: Step) => STEPS.slice(0, STEPS.indexOf(s)).every((x) => !missing[x])

/** The step to show: the one asked for if it is open, else the first that is incomplete. */
export function stepToShow(missing: Record<Step, string>, wanted: string | null): Step {
  const w = STEPS.find((s) => s === wanted) ?? 'questions'
  return reachable(missing, w) ? w : (STEPS.find((s) => missing[s]) ?? 'questions')
}

/** The step that owns a refused field, or undefined for one no step shows. */
export const stepOfField = (field: string | undefined): Step | undefined => (field ? STEP_OF_FIELD[field] : undefined)

/** POST /jobs. An import has no teacher. */
export function buildBody(d: Draft): CreateBody {
  const source: Source = d.kind === 'set' ? { kind: 'set', set_id: d.setId, declared: d.declared } : d.kind === 'paste' ? { kind: 'paste', text: d.text, declared: d.declared } : { kind: 'import', jsonl: d.jsonl, declared: d.declared }
  return { name: d.name.trim(), source, teacher_model: d.kind === 'import' ? '' : d.teacher, judge_model: d.kind === 'import' ? '' : d.judge, settings: d.kind === 'import' ? { val_percent: d.settings.val_percent } : d.settings }
}

/** Is a job going to be private? What was declared (private by default). The server decides; this only words the note. */
export const isPrivate = (d: Pick<Draft, 'declared'>) => d.declared === 'private'

/** Private data needs a local teacher and a local judge. The server is the real check; this says it early. */
export function localClash(priv: boolean, teacher?: { local?: boolean }, judge?: { local?: boolean }): { teacher?: string; judge?: string } {
  if (!priv) return {}
  return {
    ...(teacher && !teacher.local ? { teacher: 'This model is not local. Private questions and answers would be sent to it, so the server will refuse it.' } : {}),
    ...(judge && !judge.local ? { judge: 'This model is not local. Private answers would be sent to it, so the server will refuse it.' } : {}),
  }
}

/** Fewer examples than the server says teach anything: warn, never block. */
export const lowExamples = (count: number, min: number | undefined) => min != null && count > 0 && count < min

// ---- the review -------------------------------------------------------------------------------------------------

export const FILTERS = ['all', 'pending', 'kept', 'dropped', 'flagged'] as const
export type Filter = (typeof FILTERS)[number]
export const FILTER_LABEL: Record<Filter, string> = { all: 'All', pending: 'Pending', kept: 'Kept', dropped: 'Dropped', flagged: 'Flagged' }

export const filterCount = (j: Pick<Job, 'counts' | 'flagged'>, f: Filter): number =>
  f === 'all' ? j.counts.pending + j.counts.kept + j.counts.dropped : f === 'flagged' ? j.flagged : j.counts[f]

/** The query string of GET /jobs/{id}/examples. */
export function examplesQuery(f: Filter, offset = 0, limit = PAGE, answered = false): string {
  const q = new URLSearchParams()
  if (answered) q.set('answered', '1')
  if (f === 'pending' || f === 'kept' || f === 'dropped') q.set('status', f)
  if (f === 'flagged') q.set('flagged', '1')
  q.set('offset', String(offset))
  q.set('limit', String(limit))
  return q.toString()
}

export const examplesKey = (id: string, f: Filter, offset: number) => [...JOBS, id, 'examples', f, offset]
export const feedKey = (id: string) => [...JOBS, id, 'feed']

/** The window of the feed: the last answered rows only (answered=1), so a resume or an earlier failure does not shift it. */
export const FEED = 8
export const feedQuery = (done: number) => examplesQuery('all', Math.max(0, done - FEED), FEED, true)

/** What a keep/drop button sends: pressing the active one again undoes it. */
export const decide = (cur: ExampleStatus, want: 'kept' | 'dropped'): { status: ExampleStatus } => ({ status: cur === want ? 'pending' : want })

export const SCORE_WORD: Record<0 | 1 | 2, string> = { 0: 'Wrong', 1: 'Partly right', 2: 'Right' }
export const scoreWord = (s: Example['judge_score']) => (s == null ? 'Not graded' : SCORE_WORD[s])

const FLAG_WORD: Record<string, string> = { near_test: 'Close to a test question' }
export const flagWord = (f: string) => FLAG_WORD[f] ?? f.replace(/_/g, ' ')

/** Questions the teacher has answered, newest first, for the feed. */
export const answered = (items: Example[]) => items.filter((e) => e.answer !== '').sort((a, b) => b.position - a.position)

/** Examples the "keep these" button would act on: pending ones with an answer. */
export const keepable = (items: Example[]) => items.filter((e) => e.status === 'pending' && e.answer !== '')

export const exportName = (j: Pick<Job, 'name'>) => `${j.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'distillation'}.jsonl`

/** Why Finish is not offered yet. */
export const finishBlock = (j: Pick<Job, 'status' | 'counts'>) => (j.status !== 'review' ? 'Only a job in review can be finished.' : j.counts.kept < 1 ? 'Keep at least one answer first.' : '')

/** The feed keeps what it showed: new answers join, an updated one replaces its old self, the newest few stay. */
export function mergeFeed(prev: Example[], next: Example[], limit = FEED): Example[] {
  const byId = new Map(prev.map((e) => [e.id, e]))
  for (const e of next) byId.set(e.id, e)
  return answered([...byId.values()]).slice(0, limit)
}

/** The open job (queued, running or in review): only one may be open, so a new one can only be a draft. */
export const openJob = (jobs: Pick<Job, 'id' | 'name' | 'status'>[] | undefined) => jobs?.find((j) => j.status === 'queued' || j.status === 'running' || j.status === 'review')

/** X-Distill-Blocked of an export: kept questions left out because they now match a test question. Missing or odd = 0. */
export const blockedCount = (header: string | null | undefined): number => {
  const n = Number(header)
  return Number.isInteger(n) && n > 0 ? n : 0
}
export const blockedNote = (n: number) => `${num(n)} kept question${n === 1 ? ' was' : 's were'} left out of the export because ${n === 1 ? 'it' : 'they'} now match${n === 1 ? 'es' : ''} a test question.`

/** A server message as a sentence: capital first letter, a full stop at the end. */
export const sentence = (m: string) => {
  const t = m.trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.') : t
}

/** The caption of a spending-limit card: each one different. */
export const spendCaption = (n: number, def: number) => (n === def ? 'The default.' : n <= 1_000_000 ? 'Stops soonest.' : n >= 10_000_000 ? 'Room for large sets or long answers.' : n < def ? 'Stops sooner.' : 'More room for longer answers.')

/**
 * One-shot buttons: while a call is running a second click does nothing. The flag is a plain variable, set at once,
 * so two clicks in the same tick (before React has rendered `disabled`) still send one request.
 */
export function makeGuard() {
  let busy = false
  return async function once<T>(fn: () => Promise<T> | T): Promise<T | undefined> {
    if (busy) return undefined
    busy = true
    try {
      return await fn()
    } finally {
      busy = false
    }
  }
}
