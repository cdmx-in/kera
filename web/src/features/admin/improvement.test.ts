import { describe, expect, it } from 'vitest'
import { deltaText, errorText, fromTo, keptNotLive, optional, pointsText, presetOf, proposalOf, questionWorth, STRICT, roundTone, scoreText, verdictText, type Scores, type Version, localProblems, roundAnswers, tokensText } from './improvement'

const scores: Scores = { runs: 2, ungraded: 0, judge: 66.666, facts: 50, invented: 0, tokens: 12345.6 }

describe('improvement helpers', () => {
  it('shows scores only when a run was graded', () => {
    expect(scoreText(scores, 'judge')).toBe('66.7')
    expect(scoreText(scores, 'tokens')).toBe('12,346')
    expect(scoreText(scores, 'invented')).toBe('0')
    expect(scoreText({ ...scores, ungraded: 2 }, 'judge')).toBe('–')
    expect(scoreText({ ...scores, facts: null }, 'facts')).toBe('–')
  })
  it('signs a change so that plus is better', () => {
    expect(deltaText({ name: 'judge', cur: 50, cand: 58.3, delta: 8.3 })).toBe('+8.3')
    expect(deltaText({ name: 'tokens', cur: 100, cand: 120, delta: -20 })).toBe('-20%')
    expect(deltaText({ name: 'facts', cur: null, cand: 1, delta: null })).toBe('not compared')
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
