// Round 2 of the review: phone layouts, the export notice, refused fields, the open-job note, imports, sets, small touches.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import { DistillationPage } from './Distill'
import { DistillNew } from './DistillNew'
import { DistillRun } from './DistillRun'
import { blockedCount, blockedNote, buildBody, defaultName, examplesKey, feedKey, isPrivate, JOBS, localDate, openJob, sentence, spendCaption, type Draft, type Example, type Job, type NewInfo } from './distill'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const settings = { parallel: 4, drop_below: 0 as const, spend_limit: 3_000_000, val_percent: 10 }
const info: NewInfo = { settings, min_examples: 200, max_questions: 500, default_judge: 'cloud', min_spend_limit: 10_000 }
const job = (o: Partial<Job> = {}): Job => ({
  id: 'j1', name: 'Support answers', status: 'review', source: { kind: 'set', set_id: 's', set_name: 'Support' }, teacher_model: 'big', judge_model: '', locality: 'private', settings,
  done: 40, total: 40, tokens: 18_000, counts: { pending: 1, kept: 0, dropped: 0 }, flagged: 0, error: '', created_by: 'u', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:05:00Z', ...o,
})
const ex = (o: Partial<Example> = {}): Example => ({ id: 'e1', position: 0, question: 'How long is the trial?', answer: 'Fourteen days.', reference: '', judge_score: null, status: 'pending', edited: false, split: '', flags: [], ...o })
const models = [{ id: 'local', name: 'Local', local: true }, { id: 'big', name: 'Big', local: false }] as unknown as Model[]
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ')
const draft = (o: Partial<Draft> = {}): Draft => ({ kind: 'set', setId: 's', text: '', jsonl: '', declared: 'private', teacher: 'local', judge: '', name: 'J', settings, ...o })

function client(jobs?: Job[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData(['admin', 'improver', 'sets'], [{ id: 's', name: 'S', questions: 1, dev: 5, test: 1, with_facts: 1, split_without_facts: 0, run_count: 0, in_use: false, problem: '' }])
  qc.setQueryData([...JOBS, 'new'], info)
  if (jobs) qc.setQueryData(JOBS, jobs)
  return qc
}
const mount = (qc: QueryClient, node: React.ReactNode, url = '/') => renderToStaticMarkup(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[url]}>{node}</MemoryRouter></QueryClientProvider>)
function wizard(url: string, initial: NonNullable<Parameters<typeof DistillNew>[0]>['initial'], jobs?: Job[]) {
  return mount(client(jobs), <DistillNew initial={initial} />, url)
}
function review(items: Example[]) {
  const qc = client()
  qc.setQueryData([...JOBS, 'j1'], job())
  qc.setQueryData(feedKey('j1'), { items, total: items.length })
  for (const f of ['all', 'pending', 'kept', 'dropped', 'flagged'] as const) qc.setQueryData(examplesKey('j1', f, 0), { items, total: items.length })
  return mount(qc, <DistillRun id="j1" />)
}

describe('1. phone layouts', () => {
  const long = 'Word '.repeat(80)
  it('the review rows stack as cards below md and the table keeps its shape from md up', () => {
    const h = review([ex({ answer: long })])
    expect(h).toMatch(/<table[^>]*class="[^"]*max-lg:block/)
    expect(h).toMatch(/<thead[^>]*class="[^"]*max-lg:hidden/)
    expect(h).toMatch(/<tr[^>]*data-testid="example-row"[^>]*class="[^"]*max-lg:block[^"]*max-lg:rounded-xl/)
    expect((h.match(/<td[^>]*max-lg:block/g) ?? []).length).toBe(4)
    // no scroller of its own on a phone: it only scrolls from md up
    expect(h).toMatch(/class="lg:max-h-\[[^"]*lg:overflow-auto"/)
    expect(h).not.toMatch(/class="[^"]*(?<!lg:)overflow-auto[^"]*"><table/)
  })
  it('Keep, Drop and Edit stay in the row, and a long answer can be expanded on a phone', () => {
    const h = review([ex({ answer: long })])
    for (const t of ['keep', 'drop', 'edit-answer']) expect(h).toContain(`data-testid="${t}"`)
    expect(h).toMatch(/data-testid="answer"[^>]*>/)
    expect(h).toContain('line-clamp-6')
    expect(h).toMatch(/aria-expanded="false"[^>]*data-testid="expand-answer"/)
    expect(review([ex()])).not.toContain('expand-answer')
  })
  it('the status pill has a fixed width so the buttons stay put', () => {
    expect(review([ex()])).toContain('min-w-[5.5rem]')
  })
  it('the job list folds Teacher, Data and Created into the first cell on a phone', () => {
    const qc = client([job(), job({ id: 'j2', name: 'Other', locality: 'public' })])
    const h = mount(qc, <DistillationPage />)
    expect((h.match(/data-testid="job-small"/g) ?? []).length).toBe(2)
    expect(h).toMatch(/data-testid="job-small"[^>]*>.*?Private/)
    expect(h).toMatch(/<th[^>]*max-lg:hidden[^>]*>Data/)
    expect(h).toMatch(/<th[^>]*max-lg:hidden[^>]*>Created/)
  })
})

describe('2. the export notice', () => {
  it('reads X-Distill-Blocked, a missing or odd header counting as 0', () => {
    expect(blockedCount('3')).toBe(3)
    for (const h of [null, undefined, '', '0', '-2', 'x', '1.5']) expect(blockedCount(h)).toBe(0)
  })
  it('says it in the words asked for', () => {
    expect(blockedNote(4)).toBe('4 kept questions were left out of the export because they now match a test question.')
    expect(blockedNote(1)).toBe('1 kept question was left out of the export because it now matches a test question.')
  })
  it('shows no notice before an export', () => {
    expect(review([ex()])).not.toContain('blocked-note')
  })
})

describe('3. a refused field', () => {
  it('is worded as a sentence', () => {
    expect(sentence('spend limit must be at least 10000')).toBe('Spend limit must be at least 10000.')
    expect(sentence('  Already a sentence. ')).toBe('Already a sentence.')
    expect(sentence('')).toBe('')
  })
})

describe('4. another job is open', () => {
  const open = job({ id: 'j9', name: 'Running one', status: 'running' })
  const filled = { kind: 'paste' as const, text: 'q', teacher: 'local' }
  it('opens a note with a link, and the button says it makes a draft', () => {
    const h = wizard('/admin/distillation/new?step=review', filled, [open])
    expect(h).toContain('data-testid="open-job-note"')
    expect(h).toContain('href="/admin/distillation/j9"')
    expect(text(h)).toContain('Running one')
    expect(text(h)).toContain('Create draft (cannot start yet)')
    expect(h).not.toMatch(/disabled=""[^>]*data-testid="create-job"|data-testid="create-job"[^>]*disabled=""/)
  })
  it('says nothing when no job is open, or only finished ones are', () => {
    for (const jobs of [[], [job({ status: 'done' }), job({ status: 'failed' }), job({ status: 'draft' })]]) {
      const h = wizard('/admin/distillation/new?step=review', filled, jobs)
      expect(h).not.toContain('open-job-note')
      expect(text(h)).toContain('Create and start')
    }
    expect(openJob([job({ status: 'queued' })])?.status).toBe('queued')
    expect(openJob([job({ status: 'review' })])?.status).toBe('review')
    expect(openJob(undefined)).toBeUndefined()
  })
})

describe('5. an import shows nothing that belongs to a model', () => {
  const imp = { kind: 'import' as const, jsonl: '{"question":"q","answer":"a"}' }
  const gone = ['Wrong answers dropped', 'Nothing dropped automatically', 'Only right answers kept', 'The teacher answers in the background', 'Limit ', 'tokens.', 'must run on your own server', 'Drop weak answers', 'Spending limit', 'Four limits', 'Answers at once', 'Judge:', 'Teacher:', 'Create and start', 'Review and start']
  for (const step of ['teacher', 'quality', 'review'] as const)
    it(`on the ${step} step`, () => {
      const h = wizard(`/admin/distillation/new?step=${step}`, imp)
      expect(h).toContain(`data-step="${step}"`)
      const t = text(h)
      for (const g of gone) expect(t, g).not.toContain(g)
      expect(h).not.toContain('data-testid="local-note"')
    })
  it('the review says it creates a dataset', () => {
    const t = text(wizard('/admin/distillation/new?step=review', imp))
    expect(t).toContain('Review and create')
    expect(t).toContain('Create dataset')
    expect(t).toContain('the answers are already written')
  })
})

describe('6. a set can be declared private or public too', () => {
  it('shows the control on the questions step, private by default', () => {
    const h = wizard('/admin/distillation/new', { kind: 'set' })
    const radios = h.match(/<input[^>]*name="declared"[^>]*>/g)!
    expect(radios).toHaveLength(2)
    expect(radios.find((r) => r.includes('value="private"'))).toContain('checked=""')
    expect(text(h)).toContain('The questions go only to local models')
    expect(text(h)).not.toContain('treated as private')
  })
  it('sends declared with the set, and a public set is no longer private', () => {
    expect(buildBody(draft()).source).toEqual({ kind: 'set', set_id: 's', declared: 'private' })
    expect(buildBody(draft({ declared: 'public' })).source).toEqual({ kind: 'set', set_id: 's', declared: 'public' })
    expect(isPrivate(draft({ declared: 'public' }))).toBe(false)
    // a hosted teacher is fine for a public set
    expect(text(wizard('/admin/distillation/new?step=review', { kind: 'set', teacher: 'big', declared: 'public' }))).not.toContain('will refuse it')
    expect(text(wizard('/admin/distillation/new?step=review', { kind: 'set', teacher: 'big' }))).toContain('will refuse it')
  })
})

describe('7. small touches', () => {
  it('names a job from the local date, not UTC', () => {
    expect(localDate(new Date(2026, 11, 5, 23, 30))).toBe('2026-12-05')
    expect(localDate(new Date(2026, 0, 3, 0, 5))).toBe('2026-01-03')
    expect(defaultName({ kind: 'paste' }, undefined, new Date(2026, 11, 5, 23, 59))).toBe('Pasted questions, 2026-12-05')
  })
  it('gives every spending card its own caption', () => {
    for (const def of [1_000_000, 3_000_000, 5_000_000, 10_000_000]) {
      const caps = [...new Set([def, 1_000_000, 3_000_000, 10_000_000])].map((n) => spendCaption(n, def))
      expect(new Set(caps).size).toBe(caps.length)
    }
  })
  it('the step icons grow to 32 px on a phone, and the flow fills its card', () => {
    expect(wizard('/admin/distillation/new', { kind: 'set' })).toContain('max-sm:[&amp;_nav_.place-items-center]:size-8!')
  })
})
