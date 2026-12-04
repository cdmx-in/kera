import { describe, expect, it } from 'vitest'
import { errorText, fromTo, keptNotLive, optional, pointsText, presetOf, proposalOf, questionWorth, STRICT, roundTone, scoreText, verdictText, type Scores, type Version, localProblems, roundAnswers, tokensText, asked, planned, roundView, tally, changeOf, outcome, canKeepAnyway, keptAgainstRule, type RunProposal } from './improvement'

const scores: Scores = { runs: 2, ungraded: 0, judge: 66.666, facts: 50, invented: 0, tokens: 12345.6 }

describe('improvement helpers', () => {
  it('shows scores only when a run was graded', () => {
    expect(scoreText(scores, 'judge')).toBe('66.7')
    expect(scoreText(scores, 'tokens')).toBe('12,346')
    expect(scoreText(scores, 'invented')).toBe('0')
    expect(scoreText({ ...scores, ungraded: 2 }, 'judge')).toBe('–')
    expect(scoreText({ ...scores, facts: null }, 'facts')).toBe('–')
  })
  it('names verdicts, errors and states', () => {
    expect(verdictText({ keep: false, code: 'worse', measures: [] })).toContain('Roll back')
    expect(verdictText({ keep: false, code: 'new_code', measures: [] })).toBe('new_code')
    expect(errorText('spending_limit')).toContain('spending limit')
    expect(errorText('model not found')).toBe('model not found')
    expect(roundTone('awaiting_version')).toBe('amber')
    expect(roundTone('measuring')).toBe('accent')
  })
  it('finds the waiting proposal and what is kept but not live', () => {
    const v = (id: string, patch: Partial<Version>) => ({ id, round_id: 'r', parent_id: '', status: 'measured', applied: true, ...patch }) as Version
    const versions = [v('b', { parent_id: 'a', status: 'proposed', applied: false }), v('a', {})]
    expect(proposalOf(versions, 'r')).toMatchObject({ proposal: { id: 'b' }, from: { id: 'a' } })
    expect(proposalOf(versions, 'other')).toBeUndefined()
    expect(keptNotLive({ versions, current_version_id: 'a' })).toBeUndefined()
    expect(keptNotLive({ versions: [v('c', { status: 'kept', applied: false })], current_version_id: 'c' })?.id).toBe('c')
    expect(fromTo('', '')).toBe('default')
    expect(fromTo('low', '')).toBe('low → default')
  })
  it('says what one question is worth and reads optional numbers', () => {
    expect(questionWorth(12)).toBe('One held-out question is 8.3 points.')
    expect(optional('')).toBeNull()
    expect(optional('0')).toBe(0)
    expect(optional('x')).toBeNull()
  })
})

describe('the rule as the wizard explains it', () => {
  const balanced = { judge: { noise: 8, tolerance: 8 }, facts: { noise: 8, tolerance: 8 }, invented: { noise: 8, tolerance: 8 }, tokens: { noise: 15, tolerance: 30 } }
  it('names the preset the values are, and custom for any other', () => {
    expect(presetOf(balanced, balanced)).toBe('balanced')
    expect(presetOf(STRICT, balanced)).toBe('strict')
    expect(presetOf({ ...balanced, judge: { noise: 8, tolerance: 8, min: 70 } }, balanced)).toBe('custom')
    expect(presetOf({ ...balanced, tokens: { noise: 15, tolerance: 31 } }, balanced)).toBe('custom')
  })
  it('puts points into the size of the set', () => {
    expect(pointsText(8, 12)).toBe('about 1 of your 12 held-out questions')
    expect(pointsText(16, 12)).toBe('about 2 of your 12 held-out questions')
    expect(pointsText(8, 4)).toBe('less than 1 of your 4 held-out questions')
    expect(pointsText(0, 12)).toBe('any difference at all')
    expect(pointsText(8, 0)).toBe('')
  })
})

describe('model choices and cost', () => {
  const models = [{ id: 'gpt', local: false }, { id: 'qwen', name: 'Qwen', local: true }]
  const st = (o: object) => ({ models_allowed: ['gpt'], judge_model: '', improver_model: '', ...o }) as never
  it('says which choices a round would refuse', () => {
    expect(localProblems(st({}), false, 'gpt', models)).toEqual({})
    const mixed = localProblems(st({ models_allowed: ['gpt', 'qwen'] }), false, 'gpt', models)
    expect(Object.keys(mixed)).toEqual(['judge_model', 'improver_model'])
    expect(mixed.judge_model).toContain('Automatic picks gpt')
    expect(localProblems(st({ models_allowed: ['gpt', 'qwen'], judge_model: 'qwen', improver_model: 'qwen' }), false, 'gpt', models)).toEqual({})
    expect(Object.keys(localProblems(st({}), true, 'qwen', models))).toEqual(['models_allowed'])
    // a model the list does not have is left to the server
    expect(localProblems(st({ models_allowed: ['qwen'] }), true, 'other', models)).toEqual({})
  })
  it('counts and words a round', () => {
    expect(roundAnswers({ dev: 24, test: 12 })).toBe(96)
    expect(tokensText(6_480_000)).toBe('6.5 million')
  })
})

describe('a round, stage by stage', () => {
  const mark = (score: number | null) => ({ case: 'q', score, invented: false, facts: 1, failed: false })
  const run = (id: string, round_id: string, version_id: string, split: string, status: string, n: number, created_at = 1) =>
    ({ id, round_id, version_id, split, status, set_id: 's', judge_model: 'j', total: n, created_at, marks: Array.from({ length: n }, () => mark(2)) })
  const round = (o: object) => ({ id: 'r2', status: 'measuring', finished_at: null, settings: { set_id: 's', judge_model: 'j' }, ...o }) as never
  const page = (o: object) => ({ set: { dev: 4, test: 2 }, current_version_id: 'v1', versions: [], runs: [], ...o }) as never

  it('counts an earlier round’s finished runs, and the run at work', () => {
    const v = roundView(page({ runs: [run('a', 'r1', 'v1', 'dev', 'done', 4), run('b', 'r1', 'v1', 'test', 'cancelled', 1), run('c', 'r2', 'v1', 'test', 'done', 2), run('d', 'r2', 'v1', 'test', 'running', 1)] }), round({}))
    expect(v.states).toEqual(['active', 'pending', 'pending', 'pending', 'pending', 'pending'])
    expect(v.current.map((s) => s.run?.id)).toEqual(['a', 'c', 'd'])
    expect([asked(v.current), planned(v.current), asked(v.proposed), planned(v.proposed)]).toEqual([7, 8, 0, 8])
  })
  it('marks where a stopped round stopped', () => {
    const stopped = (o: object) => roundView(page(o), round({ status: 'stopped', finished_at: 9 })).states
    expect(stopped({ runs: [run('a', 'r2', 'v1', 'dev', 'done', 4), run('b', 'r2', 'v1', 'test', 'cancelled', 1)] })[0]).toBe('stopped')
    const proposal = { id: 'v2', round_id: 'r2', parent_id: 'v1', origin: 'improver', status: 'rolled_back', verdict: null }
    expect(stopped({ versions: [proposal], runs: [run('c', 'r2', 'v2', 'dev', 'cancelled', 1)] })).toEqual(['done', 'done', 'done', 'stopped', 'pending', 'pending'])
  })
  it('waits for a decision, and finishes', () => {
    const proposal = { id: 'v2', round_id: 'r2', parent_id: 'v1', origin: 'improver', status: 'proposed' }
    expect(roundView(page({ versions: [proposal] }), round({ status: 'awaiting_version' })).states[2]).toBe('waiting')
    expect(roundView(page({}), round({ status: 'done', finished_at: 9 })).states.every((s) => s === 'done')).toBe(true)
  })
  it('tallies pass, partly and fail', () => {
    expect(tally([mark(2), mark(1), mark(0), mark(null)])).toEqual({ right: 1, partly: 1, wrong: 1, none: 1, invented: 0 })
  })
})

describe('what a measure did', () => {
  const of = (name: string, delta: number | null) => changeOf({ name, delta, cur: 1, cand: 1 } as never, { noise: name === 'tokens' ? 15 : 8, tolerance: name === 'tokens' ? 30 : 8 })
  it('words it the way the number moved, and judges it by the round’s limits', () => {
    expect(of('judge', 10.4)).toMatchObject({ text: '10.4 higher', up: true, tone: 'good' })
    expect(of('invented', 8.3)).toMatchObject({ text: '8.3 fewer', up: false, tone: 'good' })
    expect(of('tokens', -31.1)).toMatchObject({ text: '31.1% more', up: true, tone: 'bad', word: 'over the 30% limit' })
    expect(of('tokens', -30)).toMatchObject({ tone: 'poor', word: 'allowed' })
    expect(of('facts', 8)).toMatchObject({ tone: 'flat', word: 'within noise' })
    expect(of('facts', null)).toBeUndefined()
  })
})

describe('what became of a proposal', () => {
  const limits = { judge: { noise: 8, tolerance: 8 }, facts: { noise: 8, tolerance: 8 }, invented: { noise: 8, tolerance: 8 }, tokens: { noise: 15, tolerance: 30 } }
  const said = (verdict: RunProposal['verdict'], round_status = 'done', status = 'rolled_back') => outcome({ target_id: 't', status, verdict, limits, round_status, started: 1 })
  it('names the measures that rolled it back', () => {
    const measures = [{ name: 'judge' as const, cur: 64.6, cand: 75, delta: 10.4 }, { name: 'tokens' as const, cur: 100, cand: 131.1, delta: -31.1 }]
    expect(said({ keep: false, code: 'worse', measures })).toEqual({ word: 'Rolled back', tone: 'red', why: 'Tokens per answer got worse by more than allowed.' })
  })
  it('covers kept, no gain, and a proposal not judged', () => {
    expect(said({ keep: true, code: 'better', measures: [] }).word).toBe('Kept')
    expect(said({ keep: false, code: 'no_gain', measures: [] }).why).toBe('No gain above the noise.')
    expect(said(null, 'evaluating').word).toBe('Being measured')
    expect(said(null, 'stopped').word).toBe('Not judged')
  })
})

describe('keeping a rolled-back proposal anyway', () => {
  const rolled = (over: Partial<Version> = {}) => ({ origin: 'improver', status: 'rolled_back', parent_id: 'cur', verdict: { keep: false, code: 'worse', measures: [] }, ...over }) as Version
  const page = { current_version_id: 'cur', open_round: null } as unknown as Parameters<typeof canKeepAnyway>[0]
  it('offers it for a measured proposal made for the current version, with no round open', () => {
    expect(canKeepAnyway(page, rolled())).toBe(true)
    expect(canKeepAnyway(page, rolled({ verdict: { keep: false, code: 'no_gain', measures: [] } }))).toBe(true)
  })
  it('does not when nothing was measured, the target moved on, a round is open, or it is not a proposal', () => {
    expect(canKeepAnyway(page, rolled({ verdict: { keep: false, code: 'no_grade', measures: [] } }))).toBe(false)
    expect(canKeepAnyway(page, rolled({ verdict: { keep: false, code: 'target_changed', measures: [] } }))).toBe(false)
    expect(canKeepAnyway(page, rolled({ parent_id: 'older' }))).toBe(false)
    expect(canKeepAnyway({ ...page, open_round: {} } as never, rolled())).toBe(false)
    expect(canKeepAnyway(page, rolled({ origin: 'outside' }))).toBe(false)
    expect(canKeepAnyway(page, rolled({ status: 'kept' }))).toBe(false)
  })
  it('says a kept version went against the rule, in the list too', () => {
    expect(keptAgainstRule(rolled({ status: 'kept' }))).toBe(true)
    expect(keptAgainstRule(rolled({ status: 'kept', verdict: { keep: true, code: 'better', measures: [] } }))).toBe(false)
    expect(outcome({ target_id: 't', status: 'kept', verdict: { keep: false, code: 'worse', measures: [] }, limits: {} as never, round_status: 'done', started: 1 })).toMatchObject({ word: 'Kept anyway', tone: 'amber' })
  })
})
