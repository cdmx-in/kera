// The pure helpers of Distillation: what the wizard asks before each step, what the review sends, what the page polls.
import { describe, expect, it } from 'vitest'
import {
  buildBody, canResume, checkImport, decide, defaultName, examplesQuery, exportName, feedQuery, filterCount, finishBlock, flagWord, inflight, isLive, keepable, localClash, lowExamples, mergeFeed, missingFor, pasteQuestions, pollMs, questionCount,
  reachable, STEP_OF_FIELD, STEPS, stackLevel, stepOfField, stepToShow, usableSet, type Draft, type Example, type NewInfo,
} from './distill'
import { GLOSSARY, STEP_HELP } from './help'

const settings = { parallel: 4, drop_below: 0 as const, spend_limit: 3_000_000, val_percent: 10 }
const info: NewInfo = { settings, min_examples: 200, max_questions: 500, default_judge: 'judge' }
const draft = (o: Partial<Draft> = {}): Draft => ({ kind: 'paste', setId: '', text: '', jsonl: '', declared: 'private', teacher: '', judge: '', name: 'Job', settings, ...o })
const ex = (o: Partial<Example> = {}): Example => ({ id: 'e1', position: 0, question: 'Q?', answer: 'A', reference: '', judge_score: null, status: 'pending', edited: false, split: '', flags: [], ...o })

describe('questions', () => {
  it('reads one question per line and skips blank lines', () => {
    expect(pasteQuestions(' a? \n\n  \nb?\n')).toEqual(['a?', 'b?'])
  })
  it('checks import lines and names the first bad ones', () => {
    const c = checkImport('{"question":"q","answer":"a"}\nnot json\n{"question":"q"}\n[1]\n{"question":"q","answer":"a","reference":3}\n\n{"question":"q2","answer":"a2","reference":"r"}')
    expect(c.count).toBe(2)
    expect(c.bad).toBe(4)
    expect(c.problems).toEqual(['Line 2 is not valid JSON.', 'Line 3 has no "answer".', 'Line 4 is not an object.'])
  })
  it('counts what a source would start with', () => {
    expect(questionCount(draft({ text: 'a\nb' }))).toBe(2)
    expect(questionCount(draft({ kind: 'import', jsonl: '{"question":"q","answer":"a"}' }))).toBe(1)
    expect(questionCount(draft({ kind: 'set' }), { dev: 24 })).toBe(24)
    expect(questionCount(draft({ kind: 'set' }))).toBe(0)
  })
  it('only a set with dev questions can be used', () => {
    expect(usableSet({ dev: 0 })).toBe(false)
    expect(usableSet({ dev: 3 })).toBe(true)
  })
  it('names a job from what it holds', () => {
    const day = new Date('2026-12-05T10:00:00Z')
    expect(defaultName({ kind: 'set' }, { name: 'Support' }, day)).toBe('Support, 2026-12-05')
    expect(defaultName({ kind: 'paste' }, undefined, day)).toBe('Pasted questions, 2026-12-05')
    expect(defaultName({ kind: 'import' }, undefined, day)).toBe('Imported answers, 2026-12-05')
  })
})

describe('what is missing before each step', () => {
  it('waits for the server defaults', () => {
    expect(missingFor(draft({ text: 'a' }), {}).questions).toBe('Loading…')
  })
  it('wants questions, a teacher (not for an import), sane limits and a name', () => {
    const m = missingFor(draft(), { info })
    expect(m.questions).toContain('Paste at least one question')
    expect(m.teacher).toBe('Choose the teacher.')
    expect(missingFor(draft({ kind: 'import', jsonl: '{"question":"q","answer":"a"}' }), { info }).teacher).toBe('')
    expect(missingFor(draft({ settings: { ...settings, parallel: 9 } }), { info }).quality).toContain('between 1 and 8')
    expect(missingFor(draft({ settings: { ...settings, val_percent: 60 } }), { info }).quality).toContain('0 and 50')
    expect(missingFor(draft({ settings: { ...settings, spend_limit: 0 } }), { info }).quality).toContain('spending limit')
    expect(missingFor(draft({ name: '  ' }), { info }).review).toContain('name')
  })
  it('refuses more questions than the server allows, and an import with a bad line', () => {
    expect(missingFor(draft({ text: Array.from({ length: 501 }, (_, i) => `q${i}`).join('\n') }), { info }).questions).toContain('At most 500')
    expect(missingFor(draft({ kind: 'import', jsonl: '{"question":"q","answer":"a"}\nnope' }), { info }).questions).toContain('1 line cannot be used')
  })
  it('needs a chosen set for a set source', () => {
    expect(missingFor(draft({ kind: 'set' }), { info }).questions).toContain('eval set')
    expect(missingFor(draft({ kind: 'set' }), { info, set: { id: 's', name: 'S', dev: 5, test: 5 } }).questions).toBe('')
  })
  it('opens a step only when every step before it is complete, and shows the first incomplete one otherwise', () => {
    const m = missingFor(draft({ text: 'a?' }), { info })
    expect(reachable(m, 'teacher')).toBe(true)
    expect(reachable(m, 'quality')).toBe(false)
    expect(stepToShow(m, 'review')).toBe('teacher')
    expect(stepToShow(m, 'teacher')).toBe('teacher')
    expect(stepToShow(m, 'nonsense')).toBe('questions')
    const ok = missingFor(draft({ text: 'a?', teacher: 'm' }), { info })
    expect(stepToShow(ok, 'review')).toBe('review')
  })
})

describe('server field errors', () => {
  it('send the user back to the step that owns the field', () => {
    expect(stepOfField('source')).toBe('questions')
    expect(stepOfField('set_id')).toBe('questions')
    expect(stepOfField('teacher_model')).toBe('teacher')
    expect(stepOfField('judge_model')).toBe('teacher')
    expect(stepOfField('spend_limit')).toBe('quality')
    expect(stepOfField('settings')).toBe('quality')
    expect(stepOfField('name')).toBe('review')
    expect(stepOfField('unknown')).toBeUndefined()
    expect(stepOfField(undefined)).toBeUndefined()
    for (const s of Object.values(STEP_OF_FIELD)) expect(STEPS).toContain(s)
  })
})

describe('the request', () => {
  it('builds each source, and sends no teacher for an import', () => {
    expect(buildBody(draft({ kind: 'set', setId: 's1', teacher: 'm', name: ' N ' }))).toEqual({ name: 'N', source: { kind: 'set', set_id: 's1', declared: 'private' }, teacher_model: 'm', judge_model: '', settings })
    expect(buildBody(draft({ text: 'a', teacher: 'm', declared: 'public' })).source).toEqual({ kind: 'paste', text: 'a', declared: 'public' })
    const imp = buildBody(draft({ kind: 'import', jsonl: 'x', teacher: 'leftover' }))
    expect(imp.source).toEqual({ kind: 'import', jsonl: 'x', declared: 'private' })
    expect(imp.teacher_model).toBe('')
  })
  it('says early what the server will refuse for private data', () => {
    expect(localClash(true, { local: false }, { local: true })).toEqual({ teacher: expect.stringContaining('not local') })
    expect(localClash(true, { local: true }, { local: false }).judge).toContain('not local')
    expect(localClash(false, { local: false }, { local: false })).toEqual({})
    expect(localClash(true, undefined, undefined)).toEqual({})
  })
  it('warns below the minimum, never on zero', () => {
    expect(lowExamples(20, 200)).toBe(true)
    expect(lowExamples(200, 200)).toBe(false)
    expect(lowExamples(0, 200)).toBe(false)
    expect(lowExamples(5, undefined)).toBe(false)
  })
})

describe('the job page', () => {
  it('polls every 1.5 s while queued or running, never otherwise', () => {
    expect(pollMs('queued')).toBe(1500)
    expect(pollMs('running')).toBe(1500)
    for (const s of ['draft', 'review', 'done', 'failed', 'cancelled', undefined] as const) expect(pollMs(s)).toBe(false)
    expect(isLive('running')).toBe(true)
    expect(canResume('failed')).toBe(true)
    expect(canResume('review')).toBe(false)
  })
  it('puts one dot in flight per answer in hand, never more than the parallel setting or the questions left', () => {
    const j = { done: 0, total: 40, status: 'running' as const, settings }
    expect(inflight(j)).toBe(4)
    expect(inflight({ ...j, done: 38 })).toBe(2)
    expect(inflight({ ...j, status: 'queued' })).toBe(0)
  })
  it('lights the stack by the share answered', () => {
    expect(stackLevel(0, 10)).toBe(0)
    expect(stackLevel(1, 100)).toBe(1)
    expect(stackLevel(5, 10)).toBe(3)
    expect(stackLevel(10, 10)).toBe(5)
  })
  it('asks for the right page of examples', () => {
    expect(examplesQuery('all')).toBe('offset=0&limit=50')
    expect(examplesQuery('kept', 50)).toBe('status=kept&offset=50&limit=50')
    expect(examplesQuery('flagged')).toBe('flagged=1&offset=0&limit=50')
    expect(feedQuery(3)).toBe('answered=1&offset=0&limit=8')
    expect(feedQuery(30)).toBe('answered=1&offset=22&limit=8')
  })
  it('counts each filter', () => {
    const j = { counts: { pending: 3, kept: 5, dropped: 2 }, flagged: 4 }
    expect(['all', 'pending', 'kept', 'dropped', 'flagged'].map((f) => filterCount(j, f as never))).toEqual([10, 3, 5, 2, 4])
  })
  it('keeps the feed newest first, answered only, and updates an answer in place', () => {
    const a = mergeFeed([], [ex({ id: 'a', position: 0 }), ex({ id: 'b', position: 1, answer: '' })])
    expect(a.map((e) => e.id)).toEqual(['a'])
    const b = mergeFeed(a, [ex({ id: 'a', answer: 'new' }), ex({ id: 'c', position: 2 })])
    expect(b.map((e) => e.id)).toEqual(['c', 'a'])
    expect(b[1].answer).toBe('new')
    expect(mergeFeed([], Array.from({ length: 12 }, (_, i) => ex({ id: String(i), position: i }))).length).toBe(8)
  })
})

describe('the review', () => {
  it('pressing keep or drop again undoes it', () => {
    expect(decide('pending', 'kept')).toEqual({ status: 'kept' })
    expect(decide('kept', 'kept')).toEqual({ status: 'pending' })
    expect(decide('kept', 'dropped')).toEqual({ status: 'dropped' })
    expect(decide('dropped', 'dropped')).toEqual({ status: 'pending' })
  })
  it('bulk keep acts on pending answered rows only', () => {
    expect(keepable([ex({ id: 'a' }), ex({ id: 'b', status: 'kept' }), ex({ id: 'c', answer: '' })]).map((e) => e.id)).toEqual(['a'])
  })
  it('words a flag, and an unknown one plainly', () => {
    expect(flagWord('near_test')).toBe('Close to a test question')
    expect(flagWord('too_long')).toBe('too long')
  })
  it('refuses to finish with nothing kept or outside review', () => {
    expect(finishBlock({ status: 'review', counts: { pending: 1, kept: 0, dropped: 0 } })).toContain('Keep at least one')
    expect(finishBlock({ status: 'review', counts: { pending: 0, kept: 1, dropped: 0 } })).toBe('')
    expect(finishBlock({ status: 'done', counts: { pending: 0, kept: 1, dropped: 0 } })).toContain('review')
  })
  it('names the export file safely', () => {
    expect(exportName({ name: 'Support, 2026-12-05!' })).toBe('support-2026-12-05.jsonl')
    expect(exportName({ name: '???' })).toBe('distillation.jsonl')
  })
})

describe('help', () => {
  it('explains every step in a sentence, and the five words an admin needs', () => {
    for (const s of STEPS) expect(STEP_HELP[s].length).toBeGreaterThan(20)
    for (const w of ['Teacher', 'Student', 'Dataset', 'Judge', 'Split']) expect(GLOSSARY.map((t) => t.term)).toContain(w)
  })
})
