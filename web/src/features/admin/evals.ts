// Admin > Evals: API shapes and the pure helpers behind the tables.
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

export function statusTone(s: RunStatus): Tone {
  return { queued: 'grey', running: 'accent', done: 'green', failed: 'red', cancelled: 'amber' }[s] as Tone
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
