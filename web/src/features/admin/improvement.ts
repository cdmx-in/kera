// Admin > Improvement: API shapes and the pure helpers behind the page.
import type { Tone } from './evals'

export const MEASURES = ['judge', 'facts', 'invented', 'tokens'] as const
export type MeasureName = (typeof MEASURES)[number]
export const MEASURE_LABEL: Record<MeasureName, string> = { judge: 'Judge grade', facts: 'Facts found', invented: 'Invented details', tokens: 'Tokens per answer' }
/** judge and facts are better higher; invented and tokens lower, and their objective is a maximum. */
export const lowerIsBetter = (m: MeasureName) => m === 'invented' || m === 'tokens'

export interface Measure {
  noise: number
  tolerance: number
  min?: number | null
  max?: number | null
}
export interface Settings {
  measures: Record<MeasureName, Measure>
  spend_limit: number
  models_allowed: string[]
  improver_model: string
  judge_model: string
  /** the Cowork prompt only: the assistant or model its tasks are run with */
  run_model?: string
  /** on a round's copy only: the set it measures on */
  set_id?: string
}
export interface Scores {
  runs: number
  ungraded: number
  judge: number | null
  facts: number | null
  invented: number | null
  tokens: number | null
}
export interface Compared {
  name: MeasureName
  cur: number | null
  cand: number | null
  delta: number | null
}
export interface Verdict {
  keep: boolean
  code: string
  measures: Compared[]
  not_compared?: string[]
}
export interface Version {
  id: string
  round_id: string
  parent_id: string
  instructions: string
  model: string
  effort: string
  reason: string
  origin: 'live' | 'outside' | 'improver'
  status: string
  note: string
  verdict: Verdict | null
  applied: boolean
  created_at: number
  dev: Scores
  test: Scores
}
export interface Round {
  id: string
  status: string
  settings: Settings
  /** the recipe the round runs with, "" for the built-in one; the other three are about the one it proposes */
  recipe: string
  recipe_proposal: string
  recipe_reason: string
  recipe_note: string
  spent: number
  error: string
  created_at: number
  finished_at: number | null
}
export interface TargetRow {
  id: string
  kind: string
  ref: string
  name: string
  set_id: string
  set_name: string
  round_status: string
}
export interface TargetPage {
  id: string
  kind: string
  ref: string
  name: string
  set_id: string
  settings: Settings
  current_version_id: string
  managed: boolean
  set: { id: string; name: string; dev: number; test: number }
  rule: string
  problem: string
  versions: Version[]
  rounds: Round[]
  open_round: Round | null
  builtin_recipe: string
  /** the judge model a round would use now */
  judge: string
  /** the eval runs of the versions, oldest first */
  runs: RunProgress[]
  /** about what the next round needs to reach a verdict, in tokens; 0 = nothing to go by */
  round_tokens: number
}

/** The version of a round that waits for a decision, and the one it was made from. */
export function proposalOf(versions: Version[], roundId: string) {
  const proposal = versions.find((v) => v.round_id === roundId && v.status === 'proposed')
  return proposal && { proposal, from: versions.find((v) => v.id === proposal.parent_id) }
}

/** The current version when it was kept but is not what runs: a config file holds the target. */
export const keptNotLive = (page: Pick<TargetPage, 'versions' | 'current_version_id'>) =>
  page.versions.find((v) => v.id === page.current_version_id && v.status === 'kept' && !v.applied)

/** A model or effort before and after a proposal. */
export const fromTo = (before: string, after: string) => (before === after ? after || 'default' : `${before || 'default'} → ${after || 'default'}`)

const num = (v: number | null, digits = 1) => (v == null ? '–' : v.toLocaleString('en-US', { maximumFractionDigits: digits }))

/** One measure of a version's scores: points, or tokens. */
export function scoreText(s: Scores, m: MeasureName): string {
  return s.runs - s.ungraded > 0 ? num(s[m], m === 'tokens' ? 0 : 1) : '–'
}

const VERDICTS: Record<string, string> = {
  better: 'Keep: better by more than the noise',
  no_grade: 'Roll back: a held-out run is missing, or too many of its answers failed or were not graded',
  objective: 'Roll back: an objective is not met',
  worse: 'Roll back: worse by more than the tolerance',
  no_gain: 'Roll back: no gain above the noise',
  target_changed: 'Roll back: the live version was changed during the round',
}
export const verdictText = (v: Verdict) => VERDICTS[v.code] ?? v.code
/** What the rule said of a rolled-back version, to follow "which rolled it back:". */
export const ruleSaid = (v: Verdict) => verdictText(v).replace('Roll back: ', '')

/** Kept by an admin although the rule rolled it back. */
export const keptAgainstRule = (v: Pick<Version, 'status' | 'verdict'>) => v.status === 'kept' && !!v.verdict && !v.verdict.keep

/** A proposal the rule rolled back after measuring it, which an admin may still keep: made for the current version, no round open. */
export const canKeepAnyway = (page: Pick<TargetPage, 'current_version_id' | 'open_round'>, v: Version) =>
  v.origin === 'improver' && v.status === 'rolled_back' && !page.open_round && v.parent_id === page.current_version_id && ['worse', 'no_gain', 'objective'].includes(v.verdict?.code ?? '')

/** What the Evals list gets with a run of a proposal. */
export interface RunProposal {
  target_id: string
  status: string
  verdict: Verdict | null
  limits: Settings['measures']
  round_status: string
  started: number
}
export const valueText = (v: number | null, m: MeasureName) => num(v, m === 'tokens' ? 0 : 1)

/** What became of a proposal, in a word and why. */
export function outcome(p: RunProposal): { word: string; tone: Tone; why: string } {
  const v = p.verdict
  if (!v) return p.round_status === 'evaluating' ? { word: 'Being measured', tone: 'accent', why: '' } : { word: 'Not judged', tone: 'grey', why: 'The round ended before the two could be compared.' }
  if (v.keep) return { word: 'Kept', tone: 'green', why: 'Better by more than the noise, and nothing worse than allowed.' }
  if (p.status === 'kept') return { word: 'Kept anyway', tone: 'amber', why: `An admin kept it against the rule, which said: ${ruleSaid(v)}.` }
  const broke = v.code === 'worse' ? v.measures.filter((c) => changeOf(c, p.limits[c.name])?.tone === 'bad') : []
  const why = broke.length ? `${broke.map((c) => MEASURE_LABEL[c.name]).join(' and ')} got worse by more than allowed.` : `${verdictText(v).replace('Roll back: ', '')}.`
  return { word: 'Rolled back', tone: 'red', why: why[0].toUpperCase() + why.slice(1) }
}

const ROUND_STATUS: Record<string, string> = {
  measuring: 'Measuring the current version',
  proposing: 'Writing a proposal',
  awaiting_version: 'Waiting for your decision on a proposal',
  evaluating: 'Measuring the proposed version',
  proposing_recipe: 'Writing a better recipe',
  awaiting_recipe: 'Waiting for your decision on a recipe',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
}
export const roundText = (s: string) => ROUND_STATUS[s] ?? s

const ROUND_ERRORS: Record<string, string> = {
  spending_limit: 'The spending limit was reached before the round could finish. Finished measurements of the current version are kept and not asked again; a run cut off part-way is lost. Raise the limit under Settings, then start a round.',
  judge_did_not_grade: 'Too many answers failed or were not graded, twice. Look at the runs in Evals, or pick another judge model.',
  run_cancelled: 'A run of the round was stopped in Evals.',
  no_valid_proposal: 'Three proposals in a row could not be used. Pick another improver model.',
}
export const errorText = (e: string) => ROUND_ERRORS[e] ?? e

export function roundTone(s: string): Tone {
  if (s === 'done') return 'green'
  if (s === 'failed') return 'red'
  if (s === 'stopped') return 'amber'
  return s.startsWith('awaiting') ? 'amber' : 'accent'
}

/** What one held-out question is worth, which is what the noise and tolerance inputs are measured in. */
export const questionWorth = (test: number) => (test > 0 ? `One held-out question is ${num(100 / test)} points.` : 'The set has no held-out questions.')

/** An optional number input: empty means none. */
export const optional = (v: string): number | null => (v.trim() === '' || Number.isNaN(Number(v)) ? null : Number(v))

export interface SetChoice {
  id: string
  name: string
  questions: number
  dev: number
  test: number
  with_facts: number
  split_without_facts: number
  run_count: number
  in_use: boolean
  /** "" = a round can measure on it */
  problem: '' | 'no_split' | 'no_facts'
}
/** What a new target starts from (GET /improver/new). */
export interface NewTarget {
  settings: Settings
  model: string
  effort: string
  managed: boolean
  min_spend_limit: number
  default_judge: string
  /** with set_id: what one answer has cost in the last run of that set, grade included; 0 = no such run */
  tokens_per_answer: number
}

type Measures = Settings['measures']
export type Preset = 'balanced' | 'strict' | 'custom'

/** Strict asks for twice the gain, and lets answers grow half as much. There is no lenient one: it would keep noise. */
export const STRICT: Measures = { judge: { noise: 16, tolerance: 8 }, facts: { noise: 16, tolerance: 8 }, invented: { noise: 16, tolerance: 8 }, tokens: { noise: 15, tolerance: 15 } }

const sameMeasures = (a: Measures, b: Measures) =>
  MEASURES.every((m) => a[m].noise === b[m].noise && a[m].tolerance === b[m].tolerance && (a[m].min ?? null) === (b[m].min ?? null) && (a[m].max ?? null) === (b[m].max ?? null))

/** balanced = the server's defaults. */
export const presetOf = (m: Measures, defaults: Measures): Preset => (sameMeasures(m, defaults) ? 'balanced' : sameMeasures(m, STRICT) ? 'strict' : 'custom')

/** What a number of points means on a set with this many held-out questions. */
export function pointsText(points: number, test: number): string {
  if (!(test > 0)) return ''
  if (!points) return 'any difference at all'
  const n = (points * test) / 100
  return n < 0.75 ? `less than 1 of your ${test} held-out questions` : `about ${num(Math.round(n * 2) / 2)} of your ${test} held-out questions`
}

/** "6.5 million", "31 thousand": token counts as people say them. */
export const tokensText = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', compactDisplay: 'long', maximumSignificantDigits: 2 }).format(n)

/** Answers a first round asks: dev once and held-out twice, for the current version and for a proposed one. */
export const roundAnswers = (set: { dev: number; test: number }) => 2 * (set.dev + 2 * set.test)

/**
 * Model choices the server would refuse, by field: once a local model is involved (what is measured, or one a proposal
 * may use), the judge and the improver must be local, whatever "Automatic" picks included. A model that is not in the
 * list is left to the server.
 */
export function localProblems(s: Settings, targetLocal: boolean, auto: string, models: { id: string; name?: string; local?: boolean }[]) {
  const find = (id: string) => models.find((m) => m.id === id)
  const name = (id: string) => find(id)?.name || id
  const hosted = (id: string) => find(id)?.local === false
  const out: Partial<Record<'models_allowed' | 'judge_model' | 'improver_model', string>> = {}
  const moved = targetLocal ? s.models_allowed.find(hosted) : undefined
  if (moved) out.models_allowed = `${name(moved)} is hosted: a local assistant can only move to local models. Untick it.`
  if (!targetLocal && !s.models_allowed.some((id) => find(id)?.local)) return out
  const fix = targetLocal ? 'Pick a local model.' : 'Pick a local model, or untick the local one under "Models a proposal may use".'
  for (const field of ['judge_model', 'improver_model'] as const) {
    const id = s[field] || auto
    if (hosted(id)) out[field] = `${s[field] ? `${name(id)} is` : `Automatic picks ${name(id)}, which is`} hosted, and answers of a local model would go to it. ${fix}`
  }
  return out
}

// ---- a round, stage by stage ------------------------------------------------------------------------------------

export interface Mark {
  case: string
  /** the judge's grade: 0 wrong, 1 partly, 2 right */
  score: number | null
  invented: boolean
  facts: number
  failed: boolean
}
export interface RunProgress {
  id: string
  round_id: string
  version_id: string
  set_id: string
  judge_model: string
  split: string
  status: string
  total: number
  created_at: number
  marks: Mark[]
}
/** One run a version needs: the dev questions once, the held-out ones twice. run is absent until it starts. */
export interface Slot {
  label: string
  size: number
  run?: RunProgress
}
export type StageState = 'done' | 'active' | 'waiting' | 'stopped' | 'pending'

/** Which stage (measure, propose, decide, evaluate, verdict, recipe) a round in this status is at. */
const AT: Record<string, number> = { measuring: 0, proposing: 1, awaiting_version: 2, evaluating: 3, proposing_recipe: 5, awaiting_recipe: 5, done: 6 }

export function roundView(page: Pick<TargetPage, 'versions' | 'runs' | 'set' | 'current_version_id'>, round: Round) {
  const mine = page.versions.filter((v) => v.round_id === round.id && v.origin === 'improver') // newest first
  const proposal = mine.find((v) => v.status !== 'refused')
  const base = proposal?.parent_id || page.runs.find((r) => r.round_id === round.id)?.version_id || page.current_version_id
  const end = round.finished_at ?? Infinity
  // what counts for this round: its own runs, and finished ones of earlier rounds it did not have to repeat
  const slots = (version: string | undefined): Slot[] => {
    const runs = page.runs.filter((r) => r.version_id === version && r.set_id === round.settings.set_id && r.judge_model === round.settings.judge_model && r.created_at <= end && (r.round_id === round.id || r.status === 'done'))
    const pick = (split: string, n: number) => {
      const done = runs.filter((r) => r.split === split && r.status === 'done').slice(-n)
      const rest = runs.filter((r) => r.split === split && r.status !== 'done').reverse()
      return Array.from({ length: n }, (_, i) => done[i] ?? rest[i - done.length])
    }
    const [first, second] = pick('test', 2)
    return [
      { label: 'Dev', size: page.set.dev, run: pick('dev', 1)[0] },
      { label: 'Held-out, pass 1', size: page.set.test, run: first },
      { label: 'Held-out, pass 2', size: page.set.test, run: second },
    ]
  }
  const current = slots(base)
  const proposed = slots(proposal && proposal.status !== 'rejected' ? proposal.id : undefined)
  const stopped = round.status === 'stopped' || round.status === 'failed'
  let at = AT[round.status] ?? 0
  if (stopped) {
    // the status no longer says how far it got: what it left behind does
    if (proposal?.verdict) at = 5
    else if (proposal && (proposal.status === 'rolled_back' || proposed.some((s) => s.run))) at = 3
    else if (proposal) at = 2
    else at = current.every((s) => s.run?.status === 'done') ? 1 : 0
  }
  const state = (i: number): StageState => (i < at ? 'done' : i > at ? 'pending' : stopped ? 'stopped' : round.status.startsWith('awaiting') ? 'waiting' : 'active')
  return {
    states: [0, 1, 2, 3, 4, 5].map(state),
    base: page.versions.find((v) => v.id === base),
    proposal,
    refused: mine.filter((v) => v.status === 'refused').length,
    current,
    proposed,
  }
}

export const asked = (slots: Slot[]) => slots.reduce((n, s) => n + Math.min(s.run?.marks.length ?? 0, s.size), 0)
export const planned = (slots: Slot[]) => slots.reduce((n, s) => n + s.size, 0)

export function tally(marks: Mark[]) {
  const graded = (g: number) => marks.filter((m) => m.score === g).length
  return { right: graded(2), partly: graded(1), wrong: graded(0), none: marks.filter((m) => m.score == null).length, invented: marks.filter((m) => m.invented).length }
}

/**
 * What a compared measure did, in words. c.delta is positive when better, whichever way the measure counts. limits are
 * the round's: only more than the noise is a gain, and only more than the tolerance rolls a version back.
 */
export function changeOf(c: Compared, limits?: Measure) {
  const d = c.delta
  if (d == null) return undefined
  const up = lowerIsBetter(c.name) ? d < 0 : d > 0 // the number itself went up
  const unit = c.name === 'tokens' ? '%' : ''
  const way = c.name === 'tokens' || c.name === 'invented' ? (up ? 'more' : 'fewer') : up ? 'higher' : 'lower'
  const tone: 'good' | 'flat' | 'poor' | 'bad' = d === 0 ? 'flat' : !limits ? (d > 0 ? 'good' : 'poor') : d > limits.noise ? 'good' : d < -limits.tolerance ? 'bad' : d > 0 ? 'flat' : 'poor'
  const word = d === 0 || !limits ? '' : { good: 'better', flat: 'within noise', poor: 'allowed', bad: `over the ${limits.tolerance}${unit} limit` }[tone]
  return { tone, up, word, text: d === 0 ? 'unchanged' : `${num(Math.abs(d))}${unit} ${way}` }
}
