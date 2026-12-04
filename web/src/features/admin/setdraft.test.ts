import { describe, expect, it } from 'vitest'
import { countDrafts, factLine, parseFactLine, parseFacts, setReasons, toCases, toDraft } from './setdraft'
import type { EvalCase } from './evals'

describe('required facts as typed', () => {
  it('matches plain words as written', () => {
    expect(parseFactLine('20 days | twenty')).toEqual(['20 days', 'twenty'])
    expect(parseFactLine('v1.2 (beta)? | $5+')).toEqual(['v1\\.2 \\(beta\\)\\?', '\\$5\\+'])
    expect(parseFactLine(' a || b | ')).toEqual(['a', 'b'])
    expect(parseFactLine('/etc/hosts')).toEqual(['/etc/hosts'])
    expect(parseFactLine('   ')).toEqual([])
    expect(parseFactLine('//')).toEqual([])
  })
  it('takes /…/ as a regular expression, which may hold a |', () => {
    expect(parseFactLine('/\\b20\\b/ | twenty')).toEqual(['\\b20\\b', 'twenty'])
    expect(parseFactLine('/per (year|month)/ | yearly')).toEqual(['per (year|month)', 'yearly'])
  })
  it('shows a stored pattern so that it reads back as itself', () => {
    expect(factLine(['v1\\.2', 'twenty'])).toBe('v1.2 | twenty')
    expect(factLine(['\\b20\\b', 'per year|a year'])).toBe('/\\b20\\b/ | /per year|a year/')
    for (const p of ['a.b', 'x\\|y', ' padded ', '/admin/', '\\bq\\b', 'plain', '(?s)a.*b'])
      expect(parseFactLine(factLine([p])), p).toEqual([p])
  })
  it('keeps untouched lines exactly when another line changes', () => {
    const stored = [['\\bERR-7\\b'], ['a/|b']]
    const text = stored.map(factLine).join('\n') + '\nnew (one)'
    expect(parseFacts(text, stored)).toEqual([['\\bERR-7\\b'], ['a/|b'], ['new \\(one\\)']])
  })
})

describe('questions to drafts and back', () => {
  const stored = { id: 'q02', cat: 'lookup', q: 'How many?', ref: 'Twenty', facts: [['\\b20\\b']], answerable: false, tools: ['search'], note: 'n', extra: { a: 1 } } as unknown as EvalCase
  it('keeps what the editor does not show and does not rewrite patterns', () => {
    const d = { ...toDraft(stored, 'k'), split: 'test' as const }
    expect(toCases([d]).cases).toEqual([{ ...stored, split: 'test' }])
  })
  it('numbers new questions around the ids in use, and leaves blank ones out', () => {
    const blank = toDraft(undefined, 'b')
    const { cases, keyOf } = toCases([toDraft({ ...stored, id: 'q01' }, 'a'), { ...blank, key: 'n', q: 'New?', facts: 'yes | oui' }, blank])
    expect(cases.map((c) => c.id)).toEqual(['q01', 'q02'])
    expect(cases[1].facts).toEqual([['yes', 'oui']])
    expect(keyOf.q02).toBe('n')
  })
  it('reads a set built from a run, which has no facts', () => {
    expect(toDraft({ ...stored, facts: null as unknown as string[][] }, 'k').facts).toBe('')
  })
  it('says why a set cannot be used', () => {
    const none = countDrafts([toDraft({ ...stored, facts: [] }, 'k')])
    expect(setReasons(none)).toEqual(['No question is marked dev or held-out.', 'No question has required facts.'])
    expect(setReasons({ questions: 36, dev: 24, test: 12, with_facts: 0, split_without_facts: 36 })).toEqual(['36 questions marked dev or held-out have no required facts.'])
    expect(setReasons({ questions: 2, dev: 1, test: 1, with_facts: 2, split_without_facts: 0 })).toEqual([])
  })
})
