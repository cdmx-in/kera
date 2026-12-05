// Admin > Evals: API shapes and the pure helpers behind the tables.
import type { RunProposal } from './improvement'

export interface Stat {
  n: number
  mean: number | null
  ci: [number, number] | null
}
export interface Rate {
  k: number
  n: number
  ci: [number, number] | null
}
export interface EvalGroup {
  name: string
  facts: Stat
  full: Stat
  judge: Stat
  invented: Stat
}
export interface ToolStat {
  fired: number
  mean_rounds: number
  max_rounds: number
  first: Record<string, number>
  search_then_read: number
  first_tool_as_expected: number | null
}
export interface EvalSummary {
  questions: number
  reps: number
  answers: number
  errors: number
  groups: EvalGroup[]
  bare?: EvalGroup
  rep_means: number[]
  rep_spread: number | null
  abstention: { answerable: Record<string, number>; unanswerable: Record<string, number> }
  false_abstain: Rate
  false_answer: Rate
  agentic: { found_right: number; found_wrong: number; missed_right: number; missed_wrong: number } | null
  tools: ToolStat | null
  cost: { tokens_mean: number | null; sec_p50: number | null; sec_p95: number | null }
}
export interface EvalCase {
  id: string
  cat?: string
  split?: string
  q: string
  ref: string
  facts: string[][]
  answerable: boolean
  tools?: string[]
}
export interface EvalSet {
  id: string
  name: string
  description: string
  system: string
  cases?: EvalCase[]
  case_count: number
  run_count: number
  created_at: number
  updated_at: number
}
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
export interface EvalRun {
  id: string
  set_id: string
  set_name: string
  model_id: string
  repeats: number
  judge_model: string
  source: 'live' | 'import'
  status: RunStatus
  done: number
  total: number
  error: string
  meta: Record<string, unknown>
  summary: Partial<EvalSummary>
  created_at: number
  started_at: number | null
  finished_at: number | null
  split?: '' | 'dev' | 'test' // set when only that part of the set was asked
  version_id?: string // set on the runs of Improvement rounds
  round_id?: string
  against?: string // a run of a round's proposal: the version it is compared with
  proposal?: RunProposal | null // of such a run too: what the rule said of the proposal
  current?: boolean // it measured the version that is the target's current one now
}
export interface EvalTool {
  name: string
  args: unknown
  result: string
  error?: boolean
}
export interface EvalRow {
  i: number
  id: string
  cat?: string
  split?: string
  answerable: boolean
  rep: number
  q: string
  ref: string
  ans: string
  facts: number
  evidence: number | null
  seconds: number | null
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  sources: number
  tools: EvalTool[]
  exp_tools?: string[]
  judge: { score: number | null; invented: boolean | null; note: string }
  error?: string
}
export interface CaseDelta {
  id: string
  q: string
  cat?: string
  split?: string
  a_facts: number | null
  b_facts: number | null
  delta: number | null
  a_judge: number | null
  b_judge: number | null
}

/** All facts found (the same float compare the scorer uses). */
export const FULL = 0.999

export const pct = (v: number | null | undefined, digits = 1) => (v == null ? '–' : `${(v * 100).toFixed(digits)}%`)

/** "82.9% (70.7 to 93.6)" or just the mean when there is no interval. */
export function statText(s: Stat | undefined): string {
  if (!s || s.mean == null) return '–'
  return s.ci ? `${pct(s.mean)} (${(s.ci[0] * 100).toFixed(1)} to ${(s.ci[1] * 100).toFixed(1)})` : pct(s.mean)
}

export function rateText(r: Rate): string {
  if (!r.n) return '–'
  return `${r.k} of ${r.n}` + (r.ci ? ` (${(r.ci[0] * 100).toFixed(0)} to ${(r.ci[1] * 100).toFixed(0)}%)` : '')
}

/** What starting a run will cost in model calls. */
export function plannedCalls(cases: number, repeats: number, judge: boolean) {
  const answers = cases * repeats
  return { answers, judges: judge ? answers : 0, total: answers * (judge ? 2 : 1) }
}

export function progress(done: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((100 * done) / total)) : 0
}

export type Tone = 'grey' | 'accent' | 'red' | 'amber' | 'green'

/** What a set holds, for its page and its list. dev and test are the Improvement split; the rest have neither. */
export function setStats(cases: EvalCase[]) {
  const n = (f: (c: EvalCase) => boolean) => cases.filter(f).length
  return {
    questions: cases.length,
    dev: n((c) => c.split === 'dev'),
    test: n((c) => c.split === 'test'),
    unsplit: n((c) => c.split !== 'dev' && c.split !== 'test'),
    withFacts: n((c) => c.facts.length > 0),
    abstain: n((c) => !c.answerable),
    kinds: [...new Set(cases.map((c) => c.cat).filter((k): k is string => !!k))].sort(),
  }
}

export type SplitKey = 'dev' | 'test' | 'none'
export const splitOf = (c: Pick<EvalCase, 'split'>): SplitKey => (c.split === 'dev' ? 'dev' : c.split === 'test' ? 'test' : 'none')

export interface CaseFilter {
  search: string
  splits: SplitKey[]
  kinds: string[]
  /** answerable questions, or ones whose right answer is "the knowledge base does not say" */
  expects: ('answer' | 'abstain')[]
}
export const NO_FILTER: CaseFilter = { search: '', splits: [], kinds: [], expects: [] }
export const filtering = (f: CaseFilter) => !!(f.search.trim() || f.splits.length || f.kinds.length || f.expects.length)

/** Choices inside one group (split, kind, expectation) are alternatives; groups all have to hold. Search reads id, question and reference. */
export function filterCases(cases: EvalCase[], f: CaseFilter): EvalCase[] {
  const q = f.search.trim().toLowerCase()
  return cases.filter(
    (c) =>
      (!f.splits.length || f.splits.includes(splitOf(c))) &&
      (!f.kinds.length || f.kinds.includes(c.cat ?? '')) &&
      (!f.expects.length || f.expects.includes(c.answerable ? 'answer' : 'abstain')) &&
      (!q || `${c.id}\n${c.q}\n${c.ref}`.toLowerCase().includes(q)),
  )
}

/** Adds or removes one choice of a group. */
export const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

/** What tells two runs of one set apart: which of its questions were asked, and of an Improvement round which version. */
export function runTags(r: Pick<EvalRun, 'split' | 'version_id' | 'against' | 'proposal' | 'current'>): { text: string; tone: Tone; title: string }[] {
  const out: { text: string; tone: Tone; title: string }[] = []
  if (r.split === 'test') out.push({ text: 'Held-out', tone: 'accent', title: 'The questions that decide. The improver never sees them.' })
  if (r.split === 'dev') out.push({ text: 'Dev', tone: 'grey', title: 'The questions the improver learns from.' })
  if (r.version_id) {
    // one word for the version a run measured, as it stands now; how it was decided is said once, above its runs
    const p = r.proposal
    out.push(
      r.current
        ? { text: 'Current', tone: 'green', title: 'Measured the version that is current now.' }
        : p?.status === 'rolled_back'
          ? { text: 'Rolled back', tone: 'red', title: 'Measured a proposal that was rolled back.' }
          : p?.status === 'kept' || !r.against
            ? { text: 'Previous', tone: 'grey', title: 'Measured a version that a later one has replaced.' }
            : { text: 'Proposed', tone: 'amber', title: 'Measured a proposal that is not decided yet.' },
    )
  }
  return out
}

/** An Improvement round asks the held-out questions more than once, to average out chance. Which pass a run was, when
 *  there were several of the same version in the same round ("2 of 2"). The rule uses the average, not the newest. */
export function passOf(run: EvalRun, runs: EvalRun[]): { n: number; of: number } | null {
  if (!run.version_id || !run.round_id) return null
  const same = runs.filter((r) => r.version_id === run.version_id && r.round_id === run.round_id && r.split === run.split && r.set_id === run.set_id).sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
  return same.length > 1 ? { n: same.findIndex((r) => r.id === run.id) + 1, of: same.length } : null
}

/** For a finished run of a proposal: what was current scored on the same questions (the newest runs before it that a
 *  round counts: two held-out, one dev) and how far this run is from that, both as fractions. */
export function vsCurrent(run: EvalRun, runs: EvalRun[], of: 'facts' | 'judge'): { base: number; delta: number } | null {
  const mean = (r: EvalRun) => r.summary?.groups?.[0]?.[of]?.mean
  const v = mean(run)
  if (!run.against || run.status !== 'done' || v == null) return null
  const base = runs
    .filter((r) => r.version_id === run.against && r.status === 'done' && r.set_id === run.set_id && r.split === run.split && r.judge_model === run.judge_model && r.created_at <= run.created_at)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, run.split === 'test' ? 2 : 1)
    .map(mean)
    .filter((x) => x != null)
  if (!base.length) return null
  const avg = base.reduce((a, b) => a + b, 0) / base.length
  return { base: avg, delta: v - avg }
}

export const isLive = (s: RunStatus) => s === 'queued' || s === 'running'

/** Sorts by a number or string key, nulls always last. */
export function sortBy<T>(rows: T[], get: (r: T) => number | string | null | undefined, desc: boolean): T[] {
  const out = [...rows]
  out.sort((a, b) => {
    const x = get(a)
    const y = get(b)
    if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
    return desc ? -c : c
  })
  return out
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)

export interface CaseAgg {
  id: string
  i: number
  q: string
  ref: string
  cat?: string
  split?: string
  answerable: boolean
  facts: number
  full: number
  evidence: number | null
  judge: number | null // 0 to 2
  rounds: number
  seconds: number | null
  rows: EvalRow[]
}

/** One line per question: the answers of every repeat folded into means. */
export function groupCases(rows: EvalRow[]): CaseAgg[] {
  const by = new Map<string, EvalRow[]>()
  for (const r of rows) by.set(r.id, [...(by.get(r.id) ?? []), r])
  return [...by.values()]
    .map((rs) => {
      const rr = [...rs].sort((a, b) => a.rep - b.rep)
      const f = rr[0]
      return {
        id: f.id,
        i: f.i,
        q: f.q,
        ref: f.ref,
        cat: f.cat,
        split: f.split,
        answerable: f.answerable,
        facts: avg(rr.map((r) => r.facts)) ?? 0,
        full: avg(rr.map((r) => (r.facts >= FULL ? 1 : 0))) ?? 0,
        evidence: avg(rr.filter((r) => r.evidence != null).map((r) => r.evidence as number)),
        judge: avg(rr.filter((r) => r.judge.score != null).map((r) => r.judge.score as number)),
        rounds: avg(rr.map((r) => r.tools.length)) ?? 0,
        seconds: avg(rr.filter((r) => r.seconds != null).map((r) => r.seconds as number)),
        rows: rr,
      }
    })
    .sort((a, b) => a.i - b.i)
}

/** Saves text as a file through a temporary link. */
export function saveText(name: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Check the judge: a person grades answers without seeing the judge's grades. An open check carries nothing of the judge's.
export interface CheckBrief {
  id: string
  set_id: string
  set_name: string
  /** finished checks only */
  judge_model?: string
  grader: string
  mine: boolean
  total: number
  graded: number
  finished: boolean
  stale: boolean
  created_at: number
  finished_at: number | null
  kappa: number | null
  ci: [number, number] | null
}
export interface CheckList {
  pool: number
  checks: CheckBrief[]
}
export interface CheckItem {
  n: number
  q: string
  ref: string
  answer: string
  answerable: boolean
  score: number | null
  invented: boolean
  note: string
}
export type JudgedItem = CheckItem & { score: number; judge: { score: number; invented: boolean; note: string } }
export interface CheckResult {
  n: number
  same: number
  lenient: number
  harsh: number
  kappa: number | null
  ci: [number, number] | null
  plain_kappa: number | null
  by_judge: { agree: number; n: number }[]
  invented: { both: number; judge_only: number; person_only: number; neither: number }
  pool: number
  disagreements: JudgedItem[]
}
export interface CheckView {
  check: CheckBrief
  items?: CheckItem[]
  result?: CheckResult
}

/** Fewer graded answers than this cannot start or finish a check, or show a kappa (the server's checkMin). */
export const CHECK_MIN = 20

export function agreementWord(k: number): string {
  return k < 0 ? 'worse than chance' : k < 0.2 ? 'hardly beyond chance' : k < 0.4 ? 'weak' : k < 0.6 ? 'moderate' : k < 0.8 ? 'good' : 'very good'
}

/** A finished check's kappa in words, with how far the sample leaves it open. */
export function agreementText(c: { kappa: number | null; ci: [number, number] | null; graded: number }): string {
  if (c.kappa == null)
    return c.graded < CHECK_MIN ? 'Too few graded answers are left to say anything' : 'Kappa cannot be worked out: every answer got the same grade from both'
  const [lo, hi] = (c.ci ?? [c.kappa, c.kappa]).map(agreementWord)
  const range = lo === hi ? '' : `; could be anywhere from ${lo} to ${hi}`
  return `Agreement is ${agreementWord(c.kappa)} (κ ${c.kappa.toFixed(2)}${range})`
}
