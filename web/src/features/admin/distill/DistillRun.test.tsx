// The job page and the list, one status at a time. Static markup, with the data the page would have fetched.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import { DistillationPage } from './Distill'
import { ExampleRow } from './DistillRun'
import { examplesKey, feedKey, JOBS, STATUS_WORD, type Example, type Job, type Status } from './distill'
import { Flow } from './Flow'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const job = (o: Partial<Job> = {}): Job => ({
  id: 'j1', name: 'Support answers', status: 'running', source: { kind: 'set', set_id: 's', set_name: 'Support' }, teacher_model: 'big', judge_model: '', locality: 'private',
  settings: { parallel: 4, drop_below: 0, spend_limit: 3_000_000, val_percent: 10 }, done: 12, total: 40, tokens: 18_000, counts: { pending: 12, kept: 0, dropped: 0 }, flagged: 0, error: '',
  created_by: 'user', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:05:00Z', ...o,
})
const ex = (o: Partial<Example> = {}): Example => ({ id: 'e1', position: 0, question: 'How long is the trial?', answer: 'Fourteen days.', reference: '', judge_score: null, status: 'pending', edited: false, split: '', flags: [], ...o })
const models = [{ id: 'big', name: 'Big teacher', local: true }] as unknown as Model[]

function render(j: Job, items: Example[] = [ex()], sub = 'j1') {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData([...JOBS, 'j1'], j)
  qc.setQueryData(feedKey('j1'), { items, total: items.length })
  qc.setQueryData(examplesKey('j1', 'all', 0), { items, total: items.length })
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DistillationPage sub={sub} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')
const has = (h: string, id: string) => h.includes(`data-testid="${id}"`)

describe('a running job', () => {
  const h = render(job())
  it('shows its status in words, the live picture with the real counts, and Cancel', () => {
    expect(text(h)).toContain('Running')
    expect(h).toContain('data-live="true"')
    expect(h).toMatch(/aria-label="12 of 40 questions answered, 18000 tokens used, 0 answers kept\. The teacher is working\."/)
    expect(h).toMatch(/role="progressbar"[^>]*aria-valuenow="30"/)
    expect(h.match(/class="distill-fly /g)).toHaveLength(4)
    expect(has(h, 'cancel-job')).toBe(true)
    expect(has(h, 'review-table')).toBe(false)
    expect(has(h, 'finish-job') || has(h, 'export-job')).toBe(false)
  })
  it('lists the new answers in a polite live region', () => {
    expect(h).toMatch(/<ol aria-live="polite"/)
    expect(text(h)).toContain('How long is the trial?')
    expect(text(h)).toContain('Fourteen days.')
  })
  it('puts no dots in flight for a queued job and no hop before the first answer', () => {
    const q = render(job({ status: 'queued', done: 0 }))
    expect(q).not.toContain('distill-fly')
    expect(q).not.toContain('distill-hop')
    expect(text(q)).toContain('Queued')
    expect(has(q, 'cancel-job')).toBe(true)
  })
})

describe('the other statuses', () => {
  it('a draft offers Start and says it has not started', () => {
    const h = render(job({ status: 'draft', done: 0 }))
    expect(has(h, 'start-job')).toBe(true)
    expect(text(h)).toContain('has not started')
  })
  it('a failed job shows its error and a clear Resume that asks only the unanswered', () => {
    const h = render(job({ status: 'failed', error: 'spending limit reached' }))
    expect(h).toContain('role="alert"')
    expect(text(h)).toContain('spending limit reached')
    expect(text(h)).toContain('asks only the questions that still have no answer')
    expect(has(h, 'resume-error')).toBe(true)
    expect(has(h, 'resume-job')).toBe(false)
    expect(has(render(job({ status: 'failed', error: '' })), 'job-error')).toBe(true)
  })
  it('a cancelled job can be resumed', () => {
    const h = render(job({ status: 'cancelled' }))
    expect(has(h, 'resume-job')).toBe(true)
    expect(text(h)).toContain('Cancelled')
  })
  it('a job in review shows the table, the filters with counts, Finish and Export', () => {
    const j = job({ status: 'review', done: 40, counts: { pending: 30, kept: 6, dropped: 4 }, flagged: 2 })
    const h = render(j)
    expect(text(h)).toContain('Needs review')
    expect(has(h, 'review-table') && has(h, 'finish-job') && has(h, 'export-job')).toBe(true)
    expect(h).toMatch(/aria-pressed="true"[^>]*data-testid="filter-all"/)
    for (const [f, n] of [['all', 40], ['pending', 30], ['kept', 6], ['dropped', 4], ['flagged', 2]] as const) expect(h).toMatch(new RegExp(`data-testid="filter-${f}"[^>]*>[^<]*<?[^>]*>?[^<]*<span[^>]*>${n}<`))
    expect(has(h, 'keep-shown')).toBe(true)
    expect(h).not.toMatch(/data-testid="finish-job"[^>]*disabled/)
  })
  it('Finish is off until something is kept, and says why', () => {
    const h = render(job({ status: 'review', done: 40, counts: { pending: 40, kept: 0, dropped: 0 } }))
    expect(h).toMatch(/disabled=""[^>]*title="Keep at least one answer first\."[^>]*data-testid="finish-job"/)
  })
  it('a finished job is read-only but can still be exported', () => {
    const h = render(job({ status: 'done', done: 40, counts: { pending: 0, kept: 9, dropped: 1 } }), [ex({ status: 'kept', split: 'train' })])
    expect(text(h)).toContain('Done')
    expect(has(h, 'export-job')).toBe(true)
    expect(has(h, 'finish-job')).toBe(false)
    expect(has(h, 'keep')).toBe(false)
    expect(has(h, 'keep-shown')).toBe(false)
    expect(text(h)).toContain('train')
  })
  it('an import goes straight to review and has no live picture', () => {
    const h = render(job({ status: 'review', source: { kind: 'import' }, teacher_model: '', done: 3, total: 3 }))
    expect(text(h)).toContain('Imported answers')
    expect(has(h, 'flow')).toBe(false)
  })
  it('every status has a word', () => {
    for (const s of Object.keys(STATUS_WORD) as Status[]) expect(text(render(job({ status: s }))).includes(STATUS_WORD[s])).toBe(true)
  })
})

describe('a row of the review', () => {
  const row = (e: Example, editable = true) => renderToStaticMarkup(<table><tbody><ExampleRow ex={e} editable={editable} onPatch={() => {}} /></tbody></table>)
  it('shows the flag, the judge score and the reference in words', () => {
    const h = text(row(ex({ flags: ['near_test'], judge_score: 1, reference: 'Fourteen' })))
    expect(h).toContain('Close to a test question')
    expect(h).toContain('Partly right')
    expect(h).toContain('Reference: Fourteen')
    expect(text(row(ex()))).toContain('Not graded')
  })
  it('has keep and drop as toggles that show which is on', () => {
    const h = row(ex({ status: 'kept' }))
    expect(h).toMatch(/aria-pressed="true"[^>]*data-testid="keep"/)
    expect(h).toMatch(/aria-pressed="false"[^>]*data-testid="drop"/)
    expect(text(h)).toContain('Kept')
    expect(text(row(ex({ status: 'dropped' })))).toContain('Dropped')
    expect(text(row(ex()))).toContain('Pending')
  })
  it('offers an edit that names its question, and marks an edited answer', () => {
    const h = row(ex({ edited: true }))
    expect(h).toContain('aria-label="Edit the answer to question 1"')
    expect(text(h)).toContain('Edited')
  })
  it('cannot decide on an answer that does not exist yet, nor when read-only', () => {
    expect(row(ex({ answer: '' }))).toMatch(/disabled=""[^>]*data-testid="keep"/)
    expect(row(ex(), false)).not.toContain('data-testid="keep"')
  })
})

describe('the list', () => {
  function list(jobs: Job[]) {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    qc.setQueryData(['models'], models)
    qc.setQueryData(JOBS, jobs)
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <DistillationPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  it('says what distillation is, with a small loop, when there are no jobs', () => {
    const h = list([])
    expect(has(h, 'distill-empty')).toBe(true)
    expect(text(h)).toContain('Teach a smaller model')
    expect(text(h)).toContain('What do these words mean?')
    expect(h).toContain('distill-loop')
    expect(has(h, 'new-distillation')).toBe(true)
  })
  it('shows each job with status, counts, teacher, locality and date', () => {
    const t = text(list([job({ status: 'review', counts: { pending: 1, kept: 5, dropped: 2 }, flagged: 3 }), job({ id: 'j2', source: { kind: 'import' }, teacher_model: '', locality: 'public' })]))
    for (const w of ['Support answers', 'Needs review', '12/40', '5 kept, 2 dropped, 3 flagged', 'Big teacher', 'Private', 'Imported', 'Public']) expect(t).toContain(w)
  })
})

describe('the flow picture', () => {
  const counters = (o: Partial<Job> = {}) => ({ done: 5, total: 10, tokens: 1500, status: 'running' as const, settings: job().settings, counts: { pending: 0, kept: 2, dropped: 1 }, ...o })
  it('rests when the job is not running, and the numbers still say where it is', () => {
    const h = renderToStaticMarkup(<Flow job={counters({ status: 'review', done: 10 })} />)
    expect(h).not.toContain('distill-fly')
    expect(h).not.toContain('distill-hop')
    expect(h).not.toContain('distill-ring')
    expect(text(h)).toContain('10 of 10')
  })
  it('lights bars of the stack by the share answered', () => {
    const lit = (done: number) => (renderToStaticMarkup(<Flow job={counters({ done })} />).match(/distill-bar stroke-line fill-accent"/g) ?? []).length
    expect(lit(0)).toBe(0)
    expect(lit(5)).toBe(3)
    expect(lit(10)).toBe(5)
  })
})
