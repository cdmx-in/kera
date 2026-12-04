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

/** "+8.3" is better, "-8.3" worse, whichever way the measure counts; tokens in percent. */
export function deltaText(c: Compared): string {
  if (c.delta == null) return 'not compared'
  return `${c.delta > 0 ? '+' : ''}${num(c.delta)}${c.name === 'tokens' ? '%' : ''}`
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
