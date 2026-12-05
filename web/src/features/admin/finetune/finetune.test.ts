import { describe, expect, it } from 'vitest'
import type { Model } from '@/api/types'
import type { Job as DistillJob } from '../distill/distill'
import {
  agoText, asSentence, assistantReason, barPct, buildBody, canDeploy, canReevaluate, ciOverlap, connectedText, curve, curveSummary, defaultName, diskMessage, deployWarning, distillReason, durationText, etaSeconds, etaText, EVENTS_PAGE, failureHints, fetchEvents, gain, isOpen, isLocalChain, isTerminal, lastRun, lossEvents, lossText, makeGuard, mergeEvents, missingFor,
  NODES, nodeIndex, nodeStates, nodeWord, openJob, overrideOk, phaseMessage, pollMs, rangeText, reachable, silentSeconds, splitCounts, splitProblem, statusLabel, statusSentence, statusTone, STATUS_WORD, stepOfField, stepPct, stepToShow, STEPS, studentUsable, takeCommand, thin, untested, usableDistill, usableTestSet, verdictText,
  type Draft, type Events, type EventItem, type Job, type NewInfo, type Status,
} from './finetune'

const ev = (n: number, step: number, loss: number | null, o: Partial<EventItem> = {}): EventItem => ({ n, at: `2026-12-05T10:${String(n).padStart(2, '0')}:00Z`, phase: 'train', step, total_steps: 100, loss, lr: 0.0002, message: '', ...o })
const info: NewInfo = { students: [], presets: [], kera_url: 'https://kera.example', trainer_image: 'ghcr.io/cdmx-in/kera-trainer:v1.12.0', min_examples: 200, override_phrase: 'send private data to a rented machine' }
const draft = (o: Partial<Draft> = {}): Draft => ({ distillId: 'd1', student: 's', preset: 'balanced', assistant: 'a', setId: 'set', name: 'Job', typed: '', ...o })
const full = { distill: { status: 'done' as const, counts: { pending: 0, kept: 300, dropped: 0 } }, info, assistantOk: true, setOk: true, priv: false }

describe('status', () => {
  const all = Object.keys(STATUS_WORD) as Status[]
  it('open means the install-wide one-job limit applies; ended and ready jobs do not poll', () => {
    expect(all.filter(isOpen)).toEqual(['waiting', 'training', 'uploading', 'registering', 'evaluating'])
    for (const s of all) expect(pollMs(s)).toBe(isOpen(s) ? 1500 : false)
    expect(pollMs(undefined)).toBe(false)
    expect(all.filter(isTerminal)).toEqual(['deployed', 'failed', 'cancelled'])
  })
  it('every status says something in a sentence', () => {
    for (const s of all) expect(statusSentence({ status: s, step: 3, total_steps: 10, model_name: 'kera-x-1' })).toMatch(/\.$/)
    expect(statusSentence({ status: 'training', step: 3, total_steps: 10, model_name: '' })).toBe('Training: step 3 of 10.')
    expect(statusSentence({ status: 'deployed', step: 0, total_steps: 0, model_name: 'kera-x-1' })).toBe('Deployed as kera-x-1.')
  })
})

describe('the timeline', () => {
  const states = (status: Status, phase: Job['phase'] = '') => nodeStates({ status, phase })
  it('puts the active node where the work is', () => {
    expect(states('waiting').indexOf('active')).toBe(0)
    expect(states('training', 'prepare').indexOf('active')).toBe(0)
    expect(states('training', 'train').indexOf('active')).toBe(1)
    // merging and exporting are still the trainer's training step
    expect(states('training', 'merge').indexOf('active')).toBe(1)
    expect(states('training', 'export').indexOf('active')).toBe(1)
    expect(states('training', 'upload').indexOf('active')).toBe(2)
    expect(states('uploading').indexOf('active')).toBe(2)
    expect(states('registering').indexOf('active')).toBe(3)
    expect(states('evaluating').indexOf('active')).toBe(4)
  })
  it('marks what is behind as done, and what is ahead as not yet', () => {
    expect(states('registering')).toEqual(['done', 'done', 'done', 'active', 'todo', 'todo'])
  })
  it('a ready job waits for you at Deploy, and a deployed one is all done', () => {
    expect(states('ready')).toEqual(['done', 'done', 'done', 'done', 'done', 'active'])
    expect(nodeWord('deploy', 'active', 'ready')).toBe('Waiting for you')
    expect(states('deployed')).toEqual(Array(NODES.length).fill('done'))
  })
  it('a failed or cancelled job shows where it stopped, with no node working', () => {
    expect(states('failed', 'train')).toEqual(['done', 'stopped', 'todo', 'todo', 'todo', 'todo'])
    expect(states('cancelled', 'upload').indexOf('stopped')).toBe(2)
    expect(states('failed', 'train')).not.toContain('active')
    expect(nodeIndex({ status: 'failed', phase: '' })).toBe(0)
  })
  it('says a waiting job is waiting for the trainer', () => {
    expect(nodeWord('prepare', 'active', 'waiting')).toBe('Waiting for the trainer')
    expect(nodeWord('prepare', 'active', 'training')).toBe('In progress')
  })
})

describe('the loss curve', () => {
  const box = { w: 100, h: 50, pad: [10, 10, 5, 5] as [number, number, number, number] }
  it('is empty without a loss, and ignores events that carry none', () => {
    expect(curve([], 100, box).points).toBe('')
    expect(curve([ev(1, 5, null), ev(2, 0, 1.2)], 100, box).count).toBe(0)
    expect(lossEvents([ev(1, 5, null), ev(2, 5, NaN), ev(3, 5, 1)])).toHaveLength(1)
  })
  it('puts the step on x against the planned total and a high loss at the top', () => {
    const c = curve([ev(1, 0.0001, 2), ev(2, 50, 1), ev(3, 100, 0)], 100, box)
    const pts = c.points.split(' ').map((p) => p.split(',').map(Number))
    expect(pts).toHaveLength(3)
    expect(pts[0][0]).toBeCloseTo(10, 0)
    expect(pts[1][0]).toBeCloseTo(50, 0)
    expect(pts[2][0]).toBeCloseTo(90, 0)
    expect(pts[0][1]).toBeCloseTo(5, 0)
    expect(pts[2][1]).toBeCloseTo(45, 0)
    expect(c.last).toEqual({ x: pts[2][0], y: pts[2][1] })
    expect([c.first, c.latest, c.min, c.max]).toEqual([2, 0, 0, 2])
  })
  it('grows to the right as training goes: a quarter done fills a quarter of the width', () => {
    const c = curve([ev(1, 10, 2), ev(2, 25, 1)], 100, box)
    expect(c.last!.x).toBeCloseTo(10 + 0.25 * 80, 0)
  })
  it('draws a flat run in the middle, and copes with an unknown total', () => {
    const flat = curve([ev(1, 1, 1.5), ev(2, 2, 1.5)], 0, box)
    expect(flat.points.split(' ').every((p) => p.endsWith(',25'))).toBe(true)
    expect(flat.last!.x).toBeCloseTo(90, 0)
  })
  it('thins long runs but keeps the first and the last', () => {
    const items = Array.from({ length: 1000 }, (_, i) => i)
    const t = thin(items, 200)
    expect(t).toHaveLength(200)
    expect([t[0], t[199]]).toEqual([0, 999])
    expect(thin([1, 2, 3], 200)).toEqual([1, 2, 3])
    expect(curve(Array.from({ length: 1000 }, (_, i) => ev(i, i + 1, 3 - i / 500)), 1000, box).points.split(' ')).toHaveLength(200)
  })
  it('describes itself in words', () => {
    const c = curve([ev(1, 10, 2.4), ev(2, 60, 1.1)], 100, box)
    expect(curveSummary(c, 60, 100)).toBe('The loss fell from 2.40 to 1.10 by step 60 of 100.')
    expect(curveSummary(curve([], 100, box), 0, 100)).toBe('No loss has been reported yet.')
    expect(curveSummary(curve([ev(1, 5, 2)], 100, box), 5, 100)).toBe('The loss is 2.00 at step 5 of 100.')
    expect(curveSummary(curve([ev(1, 1, 2), ev(2, 2, 3)], 0, box), 2, 0)).toBe('The loss rose from 2.00 to 3.00 by step 2.')
    expect(lossText(null)).toBe('-')
    expect(lossText(12.345)).toBe('12.3')
  })
  it('merges polled events by number, without repeats, in order', () => {
    const a = [ev(1, 1, 3), ev(2, 2, 2)]
    const m = mergeEvents(a, [ev(2, 2, 2), ev(3, 3, 1)])
    expect(m.map((e) => e.n)).toEqual([1, 2, 3])
    expect(mergeEvents(m, [])).toEqual(m)
  })
})

describe('progress and the ETA', () => {
  it('prefers what the trainer says', () => {
    expect(etaSeconds({ eta_seconds: 90, step: 10, total_steps: 100 })).toBe(90)
  })
  it('otherwise is elapsed over steps, times the steps that are left', () => {
    // 20 steps in 600 s: 30 s a step; 80 steps left
    const events = [ev(0, 10, 2), ev(10, 30, 1.5)]
    expect(etaSeconds({ eta_seconds: null, step: 30, total_steps: 100 }, events)).toBe(2100)
  })
  it('does not guess without two events, a total, or progress', () => {
    expect(etaSeconds({ eta_seconds: null, step: 10, total_steps: 100 }, [ev(1, 10, 1)])).toBeNull()
    expect(etaSeconds({ eta_seconds: null, step: 0, total_steps: 100 }, [])).toBeNull()
    expect(etaSeconds({ eta_seconds: null, step: 100, total_steps: 100 }, [ev(1, 5, 1), ev(2, 100, 1)])).toBeNull()
    expect(etaSeconds({ eta_seconds: null, step: 10, total_steps: 0 }, [])).toBeNull()
  })
  it('says times in words', () => {
    expect(durationText(20)).toBe('under a minute')
    expect(durationText(60)).toBe('about 1 minute')
    expect(durationText(15 * 60)).toBe('about 15 minutes')
    expect(durationText(3600)).toBe('about 1 hour')
    expect(durationText(5400)).toBe('about 1 h 30 min')
    expect(etaText(null)).toBe('not known yet')
    expect(etaText(0)).toBe('almost done')
    expect(etaText(600)).toBe('about 10 minutes left')
    expect(stepPct(50, 200)).toBe(25)
    expect(stepPct(5, 0)).toBe(0)
    expect(stepPct(300, 200)).toBe(100)
  })
  it('says when the trainer was last heard, and when it has gone quiet', () => {
    const now = Date.parse('2026-12-05T10:10:00Z')
    expect(agoText('2026-12-05T10:09:57Z', now)).toBe('just now')
    expect(agoText('2026-12-05T10:09:30Z', now)).toBe('30 s ago')
    expect(agoText('2026-12-05T10:05:00Z', now)).toBe('5 min ago')
    expect(agoText(null, now)).toBe('never')
    const j = (status: Status, last: string | null) => ({ status, trainer: { connected: true, gpu: 'x', vram_gb: 24, last_seen: last } })
    expect(silentSeconds(j('training', '2026-12-05T10:09:00Z'), now)).toBe(0)
    expect(silentSeconds(j('training', '2026-12-05T10:05:00Z'), now)).toBe(300)
    expect(silentSeconds(j('waiting', '2026-12-05T10:00:00Z'), now)).toBe(0)
    expect(silentSeconds(j('training', null), now)).toBe(0)
  })
})

describe('the verdict, in words that never claim more than the test shows', () => {
  const s = (base: number, tuned: number, o = {}) => ({ base, tuned, n: 12, ci_base: [base - 5, base + 5] as [number, number], ci_tuned: [tuned - 5, tuned + 5] as [number, number], ...o })
  const v = (verdict: Job['verdict'], base: number, tuned: number, o = {}) => verdictText({ verdict, scores: s(base, tuned, o) })
  it('better is a good sign, not a promise, and names overlapping ranges', () => {
    const t = v('better', 50, 58)
    expect(t).toContain('12 held-out questions')
    expect(t).toContain('8 points higher')
    expect(t).toContain('good sign, not a promise')
    expect(t).toContain('part of the gap may be chance')
    expect(v('better', 40, 80)).not.toContain('chance')
    expect(v('better', 50, 51)).toContain('1 point higher')
  })
  it('worse says so plainly', () => {
    const t = v('worse', 60, 50)
    expect(t).toContain('10 points lower')
    expect(t).toContain('not a good reason')
  })
  it("can't tell does not lean either way, and gives the signed gap in the right direction", () => {
    const t = v('cant_tell', 50, 51)
    expect(t).toContain('too small to tell from chance')
    expect(t).toContain('not shown to be better or worse')
    expect(t).toContain('1 point higher')
    expect(v('cant_tell', 50, 47)).toContain('3 points lower')
    expect(v('cant_tell', 50, 47)).not.toContain('higher')
    expect(v('cant_tell', 50, 50)).toContain('the same')
    expect(v('cant_tell', 50, 50)).not.toMatch(/higher|lower/)
  })
  it('every verdict against every sign: higher only for a gain, lower only for a loss', () => {
    for (const verdict of ['better', 'worse', 'cant_tell'] as const) {
      for (const [base, tuned] of [[50, 57], [57, 50], [50, 50], [50, 52], [52, 50]]) {
        const t = v(verdict, base, tuned)
        const g = tuned - base
        // a phrase of the form "N point(s) higher/lower" must match the sign of the gain, whatever the verdict says
        const said = [...t.matchAll(/(\d+) points? (higher|lower)/g)]
        for (const m of said) expect(m[2], `${verdict} ${base}->${tuned}: ${t}`).toBe(g > 0 ? 'higher' : 'lower')
        for (const m of said) expect(Number(m[1])).toBe(Math.abs(g))
        if (g === 0) expect(said).toHaveLength(0)
        // a gain is never described as lower, a loss never as higher
        if (g > 0) expect(t).not.toMatch(/points? lower/)
        if (g < 0) expect(t).not.toMatch(/points? higher/)
      }
    }
  })
  it('a verdict that disagrees with the scores says so, instead of claiming a gain that is not there', () => {
    const b = v('better', 57, 50)
    expect(b).toContain('counted the tuned model as better, but its score is 7 points lower')
    expect(b).not.toContain('good sign')
    expect(v('better', 50, 50)).toContain('the same as')
    expect(v('worse', 50, 57)).toContain('counted the tuned model as worse, though its score is 7 points higher')
    expect(v('worse', 50, 50)).toContain('the same as')
  })
  it('a small gain with overlapping ranges, called "can\'t tell", never reads as better', () => {
    const t = v('cant_tell', 50, 53)
    expect(t).not.toContain('good sign')
    expect(t).not.toMatch(/\bBetter\b/)
  })
  it('without scores it still keeps to the verdict', () => {
    const nos = { base: null, tuned: null, n: 0 }
    expect(verdictText({ verdict: 'better', scores: nos })).toContain('scored higher than the assistant')
    expect(verdictText({ verdict: 'worse', scores: nos })).toContain('scored lower than the assistant')
    expect(verdictText({ verdict: 'cant_tell', scores: nos })).toContain('the difference is too small')
  })
  it('has no verdict before the test ends', () => {
    expect(verdictText({ verdict: '', scores: { base: null, tuned: null, n: 0 } })).toBe('There is no verdict yet.')
  })
  it('does the arithmetic of the bars and the ranges', () => {
    expect(gain({ base: 50.04, tuned: 58.2 })).toBe(8.2)
    expect(gain({ base: null, tuned: 5 })).toBeNull()
    expect(ciOverlap([40, 60], [55, 70])).toBe(true)
    expect(ciOverlap([40, 50], [55, 70])).toBe(false)
    expect(ciOverlap(undefined, [1, 2])).toBe(false)
    expect([barPct(-3), barPct(55), barPct(140), barPct(null)]).toEqual([0, 55, 100, 0])
    expect(rangeText([44.04, 70])).toBe('44 to 70')
  })
  it('the deploy dialog repeats what the test found', () => {
    expect(deployWarning('worse')).toContain('worse')
    expect(deployWarning('cant_tell')).toContain('could not show')
    expect(deployWarning('better')).toContain('small set')
    expect(deployWarning('')).toContain('has not been tested')
    expect(deployWarning('')).not.toContain('found the tuned model better')
  })
})

describe('failure hints', () => {
  it('match the cause and always end with where to look', () => {
    expect(failureHints('CUDA out of memory')[0]).toContain('ran out of memory')
    expect(failureHints('trainer token expired')[0]).toContain('command may be out of date')
    expect(failureHints('server restarted')[0]).toContain('restarted')
    const generic = failureHints('something odd')
    expect(generic).toHaveLength(1)
    expect(generic[0]).toContain('end of the trainer output')
    expect(failureHints('out of memory')).toHaveLength(2)
  })
})

describe('the wizard', () => {
  it('a complete draft has nothing missing', () => {
    expect(Object.values(missingFor(draft(), full)).every((m) => m === '')).toBe(true)
  })
  it('each step says what is missing', () => {
    expect(missingFor(draft(), { ...full, info: undefined }).data).toBe('Loading…')
    expect(missingFor(draft({ distillId: '' }), { ...full, distill: undefined }).data).toContain('Choose a finished')
    expect(missingFor(draft(), { ...full, distill: { status: 'running', counts: { pending: 1, kept: 0, dropped: 0 } } }).data).toContain('Not finished')
    expect(missingFor(draft({ preset: '' }), full).student).toContain('thorough')
    expect(missingFor(draft({ assistant: '' }), full).test).toContain('assistant')
    expect(missingFor(draft(), { ...full, assistantOk: false }).test).toContain('chat assistant')
    expect(missingFor(draft(), { ...full, setOk: false }).test).toContain('held-out')
    expect(missingFor(draft({ name: '  ' }), full).start).toBe('Give the job a name.')
  })
  it('a later step opens only when every step before it is complete', () => {
    const m = missingFor(draft({ assistant: '' }), full)
    expect(reachable(m, 'test')).toBe(true)
    expect(reachable(m, 'start')).toBe(false)
    expect(stepToShow(m, 'start')).toBe('test')
    expect(stepToShow(m, 'student')).toBe('student')
    expect(stepToShow(m, null)).toBe('data')
    expect(stepToShow(m, 'nonsense')).toBe('data')
    expect(stepToShow(missingFor(draft({ distillId: '' }), { ...full, distill: undefined }), 'start')).toBe('data')
    expect(STEPS).toEqual(['data', 'student', 'test', 'start'])
  })
  it('sends a refused field back to the step that shows it', () => {
    expect(stepOfField('distill_job_id')).toBe('data')
    expect(stepOfField('student')).toBe('student')
    expect(stepOfField('preset')).toBe('student')
    expect(stepOfField('assistant_id')).toBe('test')
    expect(stepOfField('eval_set_id')).toBe('test')
    expect(stepOfField('name')).toBe('start')
    expect(stepOfField('override')).toBe('start')
    expect(stepOfField('where')).toBe('start')
    expect(stepOfField('whatever')).toBeUndefined()
    expect(stepOfField(undefined)).toBeUndefined()
  })
  it('gates a private job on the exact typed phrase', () => {
    const ctx = { ...full, priv: true }
    expect(missingFor(draft(), ctx).start).toContain('Type the confirmation')
    expect(missingFor(draft({ typed: 'send private data' }), ctx).start).toContain('Type the confirmation')
    expect(missingFor(draft({ typed: 'Send private data to a rented machine' }), ctx).start).not.toBe('')
    expect(missingFor(draft({ typed: ` ${info.override_phrase} ` }), ctx).start).toBe('')
    // a public job never asks
    expect(missingFor(draft(), full).start).toBe('')
    expect(overrideOk('', '')).toBe(false)
    expect(overrideOk('x', info.override_phrase)).toBe(false)
  })
  it('sends the phrase only for private data, and only once it matches', () => {
    const phrase = info.override_phrase
    expect(buildBody(draft({ typed: phrase }), { priv: false, phrase })).not.toHaveProperty('override')
    expect(buildBody(draft({ typed: 'no' }), { priv: true, phrase })).not.toHaveProperty('override')
    const b = buildBody(draft({ typed: `${phrase} `, name: ' My job ' }), { priv: true, phrase })
    expect(b.override).toBe(phrase)
    expect(b).toMatchObject({ name: 'My job', distill_job_id: 'd1', student: 's', preset: 'balanced', where: 'remote', assistant_id: 'a', eval_set_id: 'set' })
  })
  it('picks finished jobs with answers, and sets with held-out questions', () => {
    const c = (kept: number) => ({ pending: 0, kept, dropped: 0 })
    expect(usableDistill({ status: 'done', counts: c(5) })).toBe(true)
    expect(usableDistill({ status: 'done', counts: c(0) })).toBe(false)
    expect(usableDistill({ status: 'review', counts: c(5) })).toBe(false)
    expect(distillReason({ status: 'review', counts: c(5) })).toContain('Not finished')
    expect(distillReason({ status: 'done', counts: c(0) })).toBe('No kept answers.')
    expect(distillReason({ status: 'done', counts: c(1) })).toBe('')
    expect(usableTestSet({ test: 12, problem: '' })).toBe(true)
    expect(usableTestSet({ test: 0 })).toBe(false)
    expect(usableTestSet({ test: 12, problem: 'no_split' })).toBe(false)
  })
  it('estimates the split from the validation share', () => {
    const j = { counts: { pending: 0, kept: 250, dropped: 3 }, settings: { parallel: 4, drop_below: 0 as const, spend_limit: 1, val_percent: 10 } } satisfies Pick<DistillJob, 'counts' | 'settings'>
    expect(splitCounts(j)).toEqual({ kept: 250, train: 225, val: 25 })
  })
  it('names the job and finds the open one', () => {
    expect(defaultName('Support answers', { name: 'Small 3B' })).toBe('Support answers, Small 3B')
    expect(defaultName(undefined, undefined)).toBe('Fine-tune')
    expect(openJob([{ id: 'a', name: 'A', status: 'ready' }, { id: 'b', name: 'B', status: 'evaluating' }])?.id).toBe('b')
    expect(openJob([{ id: 'a', name: 'A', status: 'failed' }])).toBeUndefined()
  })
})

describe('the double-submit guard', () => {
  it('lets one call through while it runs, and the next after it ends', async () => {
    const once = makeGuard()
    let calls = 0
    let release = () => {}
    const slow = () => new Promise<void>((r) => ((calls++, (release = r))))
    const first = once(slow)
    expect(await once(slow)).toBeUndefined()
    release()
    await first
    expect(calls).toBe(1)
    await once(async () => calls++)
    expect(calls).toBe(2)
  })
})

describe('events paging', () => {
  const page = (from: number, count: number): EventItem[] => Array.from({ length: count }, (_, i) => ev(from + i + 1, from + i + 1, 2))
  // a fake server holding `total` events, at most EVENTS_PAGE per call
  const server = (total: number) => {
    const calls: number[] = []
    const get = async (after: number): Promise<Events> => {
      calls.push(after)
      const items = page(after, Math.max(0, Math.min(EVENTS_PAGE, total - after)))
      return { items, next: items.length ? after + items.length : after }
    }
    return { get, calls }
  }
  it('a finished job with more than a page loads every event, page by page', async () => {
    const s = server(2500)
    const r = await fetchEvents(s.get)
    expect(r.items).toHaveLength(2500)
    expect(r.next).toBe(2500)
    expect(s.calls).toEqual([0, 1000, 2000])
    expect(r.items.map((e) => e.n)).toEqual(Array.from({ length: 2500 }, (_, i) => i + 1))
  })
  it('stops after the page that is not full, and after a full page that ends the list', async () => {
    const a = server(300)
    expect((await fetchEvents(a.get)).items).toHaveLength(300)
    expect(a.calls).toEqual([0])
    const b = server(1000)
    expect((await fetchEvents(b.get)).items).toHaveLength(1000)
    // the next call comes back empty, and `next` does not advance: that ends it
    expect(b.calls).toEqual([0, 1000])
  })
  it('while live it asks only for what is new', async () => {
    const s = server(1040)
    const first = await fetchEvents(s.get, { items: page(0, 1000), next: 1000 })
    expect(s.calls).toEqual([1000])
    expect(first.items).toHaveLength(1040)
    expect(first.next).toBe(1040)
    const again = await fetchEvents(s.get, first)
    expect(again.items).toHaveLength(1040)
  })
  it('does not loop when the server never advances, and keeps what it held', async () => {
    let n = 0
    const stuck = async (): Promise<Events> => ((n++), { items: page(0, EVENTS_PAGE), next: 0 })
    const r = await fetchEvents(stuck, { items: [], next: 0 })
    expect(n).toBe(1)
    expect(r.next).toBe(0)
  })
  it('stops at the cap', async () => {
    let n = 0
    const endless = async (after: number): Promise<Events> => ((n++), { items: page(after, EVENTS_PAGE), next: after + EVENTS_PAGE })
    await fetchEvents(endless, undefined, 3)
    expect(n).toBe(3)
  })
})

describe('the phase message, the command, re-evaluating, students', () => {
  it('shows the job message while it is open, else the newest event message', () => {
    const j = (status: Status, message?: string) => ({ status, message })
    expect(phaseMessage(j('registering', ' Adding the model '), [ev(1, 1, 1, { message: 'old chunk 3 of 3' })])).toBe('Adding the model')
    expect(phaseMessage(j('training'), [ev(1, 1, 1, { message: 'merging' }), ev(2, 2, 1, { message: '  ' })])).toBe('merging')
    expect(phaseMessage(j('evaluating', ''), [])).toBe('')
    // an ended job has nothing in hand
    expect(phaseMessage(j('ready', 'Question 12 of 12'), [])).toBe('')
    expect(phaseMessage(j('failed', 'x'), [])).toBe('')
  })
  it('takes the command out of a navigation state, and nothing else', () => {
    expect(takeCommand({ command: 'docker run x' })).toBe('docker run x')
    expect(takeCommand(null)).toBeUndefined()
    expect(takeCommand(undefined)).toBeUndefined()
    expect(takeCommand({ command: '' })).toBeUndefined()
    expect(takeCommand({ command: 5 })).toBeUndefined()
    expect(takeCommand({ other: 'x' })).toBeUndefined()
  })
  it('re-evaluating is offered for a ready job, and for a failed one that holds its model', () => {
    expect(canReevaluate({ status: 'ready', model_name: 'kera-x-1' })).toBe(true)
    expect(canReevaluate({ status: 'failed', model_name: 'kera-x-1' })).toBe(true)
    expect(canReevaluate({ status: 'failed', model_name: '' })).toBe(false)
    expect(canReevaluate({ status: 'deployed', model_name: 'kera-x-1' })).toBe(false)
    expect(canReevaluate({ status: 'evaluating', model_name: 'kera-x-1' })).toBe(false)
    expect(canReevaluate({ status: 'cancelled', model_name: 'kera-x-1' })).toBe(false)
  })
  it('a missing usable field means usable', () => {
    expect(studentUsable({})).toBe(true)
    expect(studentUsable({ usable: true })).toBe(true)
    expect(studentUsable({ usable: false })).toBe(false)
  })
})

describe('assistants', () => {
  const m = (o: object) => o as Model
  const all = [m({ id: 'b', name: 'B', local: true }), m({ id: 'c', name: 'C' }), m({ id: 'a', name: 'A', info: { base_model_id: 'b' } }), m({ id: 'ca', name: 'CA', info: { base_model_id: 'c' } }), m({ id: 'aa', name: 'AA', info: { base_model_id: 'a' } })]
  const why = (id: string, priv = false) => assistantReason(all.find((x) => x.id === id)!, all, priv)
  it('a preset with a base, visible and chat-capable, is an assistant', () => {
    expect(why('a')).toBe('')
    expect(why('ca')).toBe('')
  })
  it('a plain base model, a hidden model and a non-chat model are refused with a reason', () => {
    expect(why('b')).toContain('plain model')
    expect(assistantReason(m({ id: 'h', hidden: true, info: { base_model_id: 'b' } }), all, false)).toContain('Hidden')
    expect(assistantReason(m({ id: 'e', kind: 'embedding', info: { base_model_id: 'b' } }), all, false)).toContain('Not a chat model')
  })
  it('private data needs a local base at the end of the chain', () => {
    expect(why('a', true)).toBe('')
    expect(why('aa', true)).toBe('')
    expect(why('ca', true)).toContain('Not local')
    expect(isLocalChain(all[4], all)).toBe(true)
    expect(isLocalChain(all[3], all)).toBe(false)
    // a chain that loops does not hang
    const loop = [m({ id: 'x', info: { base_model_id: 'y' } }), m({ id: 'y', info: { base_model_id: 'x' } })]
    expect(isLocalChain(loop[0], loop)).toBe(false)
  })
})

describe('the badge, a restarted trainer, and a refused test', () => {
  it('says just "connected" until a GPU name arrives', () => {
    expect(connectedText({ gpu: '', vram_gb: 0 })).toBe('Trainer connected')
    expect(connectedText({ gpu: '', vram_gb: 24 })).toBe('Trainer connected')
    expect(connectedText({ gpu: 'RTX 4090', vram_gb: 24 })).toBe('Trainer connected: RTX 4090, 24 GB')
    expect(connectedText({ gpu: 'RTX 4090', vram_gb: 0 })).toBe('Trainer connected: RTX 4090')
  })
  it('keeps only the run in progress when the step falls back to the start', () => {
    const first = [ev(1, 10, 3), ev(2, 50, 2), ev(3, 90, 1.5)]
    const second = [ev(4, 5, 3.1), ev(5, 20, 2.4)]
    expect(lastRun([...first, ...second]).map((e) => e.n)).toEqual([4, 5])
    expect(lastRun(first)).toEqual(first)
    expect(lastRun([])).toEqual([])
    // heartbeats carry no step and do not count as a restart
    expect(lastRun([ev(1, 50, 2), ev(2, 0, null), ev(3, 60, 1.8)]).map((e) => e.n)).toEqual([1, 2, 3])
    const c = curve([...first, ...second], 100, { w: 100, h: 50, pad: [10, 10, 5, 5] })
    expect(c.count).toBe(2)
    expect(c.first).toBe(3.1)
    // the ETA is read from the new run too: 15 steps in 60 s
    expect(etaSeconds({ eta_seconds: null, step: 20, total_steps: 100 }, [...first, ...second])).toBe(320)
  })
  it('spots a refused test split in the server\'s words', () => {
    expect(splitProblem('the eval set has no test split')).toBe(true)
    expect(splitProblem('eval set needs held-out questions')).toBe(true)
    expect(splitProblem('the model server is not running')).toBe(false)
  })
})

describe('deploying needs a test result', () => {
  it('only a ready job with a verdict can be deployed', () => {
    for (const verdict of ['better', 'worse', 'cant_tell'] as const) expect(canDeploy({ status: 'ready', verdict })).toBe(true)
    expect(canDeploy({ status: 'ready', verdict: '' })).toBe(false)
    expect(canDeploy({ status: 'deployed', verdict: 'better' })).toBe(false)
    expect(canDeploy({ status: 'evaluating', verdict: '' })).toBe(false)
    expect(untested({ status: 'ready', verdict: '' })).toBe(true)
    expect(untested({ status: 'ready', verdict: 'worse' })).toBe(false)
    expect(untested({ status: 'failed', verdict: '' })).toBe(false)
  })
  it('says an untested ready job is untested, and that Re-evaluate comes first', () => {
    expect(statusSentence({ status: 'ready', step: 0, total_steps: 0, model_name: 'm', verdict: '' })).toContain('has not been tested')
    expect(statusSentence({ status: 'ready', step: 0, total_steps: 0, model_name: 'm', verdict: 'better' })).toContain('Nothing is live until you press Deploy')
  })
})

describe('wording', () => {
  it("can't tell reads as a sentence for every sign", () => {
    const t = (base: number, tuned: number) => verdictText({ verdict: 'cant_tell', scores: { base, tuned, n: 12 } })
    expect(t(50, 50)).toContain('the two scores are the same, so nothing can be told apart.')
    expect(t(50, 50)).not.toContain('same too small')
    expect(t(50, 52)).toContain("the tuned model's score is 2 points higher, a difference too small to tell from chance.")
    expect(t(52, 50)).toContain("the tuned model's score is 2 points lower, a difference too small to tell from chance.")
    expect(verdictText({ verdict: 'cant_tell', scores: { base: null, tuned: null, n: 0 } })).toContain('the difference is too small to tell from chance.')
  })
  it('server messages are shown as they are, with an ending mark and no more', () => {
    expect(asSentence('the eval set has no test split')).toBe('the eval set has no test split.')
    expect(asSentence('  Already deployed.  ')).toBe('Already deployed.')
    expect(asSentence('Why not?')).toBe('Why not?')
    expect(asSentence('No test split: ')).toBe('No test split:')
    expect(asSentence('')).toBe('')
    expect(asSentence(undefined)).toBe('')
    // joined to the next sentence, they no longer run together
    expect(`${asSentence('trained on 300 examples')} Give the eval set questions.`).toBe('trained on 300 examples. Give the eval set questions.')
  })
  it('knows a disk message when it sees one, and a hint matches its cause', () => {
    expect(diskMessage('Waiting for free disk space on this server')).toBe(true)
    expect(diskMessage('no space left on device')).toBe(true)
    expect(diskMessage('Pulling the base model')).toBe(false)
    expect(diskMessage(undefined)).toBe(false)
    expect(failureHints('sha256 mismatch').join(' ')).not.toContain('disk space')
    expect(failureHints('sha256 mismatch').join(' ')).toContain('damaged')
    expect(failureHints('bad_chunk').join(' ')).not.toContain('disk space')
    expect(failureHints('disk full').join(' ')).toContain('free disk space')
    expect(failureHints('artifact too large').join(' ')).toContain('bigger than Kera accepts')
    expect(failureHints('artifact too large').join(' ')).not.toContain('free disk space')
  })
  it('an untested ready job has Evaluate as not tested and Deploy not yet open', () => {
    expect(nodeStates({ status: 'ready', phase: 'evaluate', verdict: '' })).toEqual(['done', 'done', 'done', 'done', 'untested', 'todo'])
    expect(nodeStates({ status: 'ready', phase: 'evaluate', verdict: 'better' })).toEqual(['done', 'done', 'done', 'done', 'done', 'active'])
    expect(nodeWord('evaluate', 'untested', 'ready')).toBe('Not tested')
  })
})

describe('the status label', () => {
  it('ready with a verdict is Ready to deploy; ready without one is Not tested', () => {
    expect(statusLabel({ status: 'ready', verdict: 'better' })).toBe('Ready to deploy')
    expect(statusLabel({ status: 'ready', verdict: 'worse' })).toBe('Ready to deploy')
    expect(statusLabel({ status: 'ready', verdict: 'cant_tell' })).toBe('Ready to deploy')
    expect(statusLabel({ status: 'ready', verdict: '' })).toBe('Not tested')
    expect(statusTone({ status: 'ready', verdict: '' })).toBe('warn')
  })
  it('every other status keeps its word, whatever the verdict field holds', () => {
    for (const s of Object.keys(STATUS_WORD) as Status[]) if (s !== 'ready') expect(statusLabel({ status: s, verdict: '' })).toBe(STATUS_WORD[s])
  })
})
