import { describe, expect, it } from 'vitest'
import { agreementText, agreementWord, groupCases, isLive, pct, plannedCalls, progress, rateText, sortBy, statText, statusTone, type EvalRow } from './evals'

const row = (id: string, i: number, rep: number, facts: number, extra: Partial<EvalRow> = {}): EvalRow => ({
  i, id, answerable: true, rep, q: `question ${id}`, ref: 'ref', ans: 'a', facts, evidence: null, seconds: null, usage: {}, sources: 0, tools: [],
  judge: { score: null, invented: null, note: '' }, ...extra,
})

describe('evals formatting', () => {
  it('formats shares and intervals', () => {
    expect(pct(0.8291)).toBe('82.9%')
    expect(pct(null)).toBe('–')
    expect(statText({ n: 26, mean: 0.8291, ci: [0.7137, 0.9295] })).toBe('82.9% (71.4 to 93.0)')
    expect(statText({ n: 26, mean: 0.5, ci: null })).toBe('50.0%')
    expect(statText({ n: 0, mean: null, ci: null })).toBe('–')
    expect(rateText({ k: 3, n: 78, ci: [0.013, 0.108] })).toBe('3 of 78 (1 to 11%)')
    expect(rateText({ k: 0, n: 0, ci: null })).toBe('–')
  })

  it('counts the model calls a run will make', () => {
    expect(plannedCalls(36, 3, false)).toEqual({ answers: 108, judges: 0, total: 108 })
    expect(plannedCalls(36, 3, true)).toEqual({ answers: 108, judges: 108, total: 216 })
  })

  it('reports progress and status', () => {
    expect(progress(26, 78)).toBe(33)
    expect(progress(0, 0)).toBe(0)
    expect(progress(5, 4)).toBe(100)
    expect(statusTone('done')).toBe('green')
    expect(isLive('queued') && isLive('running') && !isLive('done')).toBe(true)
  })
})

describe('sortBy', () => {
  it('sorts numbers and numbered ids, nulls last either way', () => {
    const rows = [{ id: 'q10', v: 0.5 }, { id: 'q2', v: null }, { id: 'q1', v: 0.9 }]
    expect(sortBy(rows, (r) => r.v, true).map((r) => r.id)).toEqual(['q1', 'q10', 'q2'])
    expect(sortBy(rows, (r) => r.v, false).map((r) => r.id)).toEqual(['q10', 'q1', 'q2'])
    expect(sortBy(rows, (r) => r.id, false).map((r) => r.id)).toEqual(['q1', 'q2', 'q10'])
    expect(rows[0].id).toBe('q10') // the input is not reordered
  })
})

describe('groupCases', () => {
  it('folds the repeats of a question into means', () => {
    const tool = (name: string) => ({ name, args: {}, result: '' })
    const rows = [
      row('q2', 1, 0, 0, { judge: { score: 0, invented: true, note: 'wrong' } }),
      row('q1', 0, 1, 0.5, { evidence: 0.5, seconds: 4, tools: [tool('search_kb')], judge: { score: 1, invented: false, note: '' } }),
      row('q1', 0, 0, 1, { evidence: 1, seconds: 2, tools: [tool('search_kb'), tool('get_section'), tool('get_task')], judge: { score: 2, invented: false, note: '' } }),
    ]
    const [a, b] = groupCases(rows)
    expect([a.id, b.id]).toEqual(['q1', 'q2'])
    expect(a.rows.map((r) => r.rep)).toEqual([0, 1])
    expect(a.facts).toBeCloseTo(0.75)
    expect(a.full).toBeCloseTo(0.5)
    expect(a.evidence).toBeCloseTo(0.75)
    expect(a.judge).toBeCloseTo(1.5)
    expect(a.rounds).toBeCloseTo(2)
    expect(a.seconds).toBeCloseTo(3)
    expect(b.judge).toBe(0)
    expect(b.evidence).toBeNull()
  })
})

describe('agreement in words', () => {
  it('names each band from its lower edge', () => {
    const at = [-0.01, 0, 0.19, 0.2, 0.4, 0.6, 0.79, 0.8, 1].map(agreementWord)
    expect(at).toEqual(['worse than chance', 'hardly beyond chance', 'hardly beyond chance', 'weak', 'moderate', 'good', 'good', 'very good', 'very good'])
  })
  it('says how far the sample leaves it open, and why there is no number', () => {
    expect(agreementText({ kappa: 0.72, ci: [0.45, 0.85], graded: 38 })).toBe('Agreement is good (κ 0.72; could be anywhere from moderate to very good)')
    expect(agreementText({ kappa: 0.72, ci: [0.65, 0.75], graded: 38 })).toBe('Agreement is good (κ 0.72)')
    expect(agreementText({ kappa: null, ci: null, graded: 12 })).toContain('Too few')
    expect(agreementText({ kappa: null, ci: null, graded: 30 })).toContain('same grade')
  })
})
