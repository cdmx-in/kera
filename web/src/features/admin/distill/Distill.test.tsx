// Render checks for the Distillation pages: static markup with the data each page would have fetched.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import type { SetChoice } from '../improvement'
import { DistillationPage } from './Distill'
import { DistillNew } from './DistillNew'
import { DistillRun, ExampleRow } from './DistillRun'
import { examplesKey, feedKey, JOBS, type Example, type Job } from './distill'
import { Flow } from './Flow'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const settings = { parallel: 4, drop_below: 0 as const, spend_limit: 3_000_000, val_percent: 10 }
const job = (o: Partial<Job> = {}): Job => ({
  id: 'j1', name: 'Support answers', status: 'running', source: { kind: 'set', set_id: 's', set_name: 'Support' }, teacher_model: 'big', judge_model: '', locality: 'private', settings,
  done: 12, total: 40, tokens: 18_000, counts: { pending: 0, kept: 0, dropped: 0 }, flagged: 0, error: '', created_by: 'u', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:05:00Z', ...o,
})
const ex = (o: Partial<Example> = {}): Example => ({ id: 'e1', position: 0, question: 'How long is the trial?', answer: 'Fourteen days.', reference: '', judge_score: null, status: 'pending', edited: false, split: '', flags: [], ...o })
const models = [{ id: 'big', name: 'Big Teacher', local: false }, { id: 'small', name: 'Small', local: true }] as unknown as Model[]
const set = (o: Partial<SetChoice>): SetChoice => ({ id: 's', name: 'Support', questions: 36, dev: 24, test: 12, with_facts: 36, split_without_facts: 0, run_count: 0, in_use: false, problem: '', ...o })
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')

function client() {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  return qc
}
function page(node: React.ReactNode, qc: QueryClient, url = '/admin/distillation') {
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}
function run(j: Job, items: Example[] = [], feed: Example[] = []) {
  const qc = client()
  qc.setQueryData([...JOBS, j.id], j)
  qc.setQueryData(feedKey(j.id), { items: feed, total: feed.length })
  for (const f of ['all', 'pending', 'kept', 'dropped', 'flagged'] as const) qc.setQueryData(examplesKey(j.id, f, 0), { items, total: items.length })
  return page(<DistillRun id={j.id} />, qc, `/admin/distillation/${j.id}`)
}

describe('the list', () => {
  it('shows a friendly start with an explainer, a looping picture and the glossary when there are no jobs', () => {
    const qc = client()
    qc.setQueryData(JOBS, [])
    const h = page(<DistillationPage />, qc)
    const t = text(h)
    expect(t).toContain('Teach a smaller model')
    expect(t).toContain('What do these words mean?')
    expect(t).toContain('New distillation')
    expect(h).toContain('distill-loop')
    expect(t).toContain('What the student will learn')
  })
  it('lists jobs with status, counts, teacher, locality and date', () => {
    const qc = client()
    qc.setQueryData(JOBS, [job({ counts: { pending: 2, kept: 7, dropped: 3 }, flagged: 1 }), job({ id: 'j2', name: 'Imported', status: 'review', source: { kind: 'import' }, teacher_model: '', locality: 'public' })])
    const t = text(page(<DistillationPage />, qc))
    for (const w of ['Support answers', 'Running', '12/40', '30%', '7 kept, 3 dropped, 1 flagged', 'Big Teacher', 'Private', 'Needs review', 'Imported', 'Public']) expect(t).toContain(w)
  })
})

describe('the wizard', () => {
  const wizard = (url: string, sets: SetChoice[] = [set({})]) => {
    const qc = client()
    qc.setQueryData(['admin', 'improver', 'sets'], sets)
    qc.setQueryData([...JOBS, 'new'], { settings, min_examples: 200, max_questions: 500, default_judge: 'small' })
    return page(<DistillNew />, qc, url)
  }
  it('starts on the questions, explains a row of the dataset, and offers the three sources and the glossary', () => {
    const h = wizard('/admin/distillation/new')
    const t = text(h)
    expect(h).toContain('data-step="questions"')
    for (const w of ['Which questions should the teacher answer?', 'Pick the questions a stronger model', 'The teacher\'s final answer', 'An eval set', 'Paste a list', 'Import finished answers', 'Support', '24 dev', 'What do these words mean?', 'Teacher', 'Student', 'Dataset', 'Judge', 'Split']) expect(t).toContain(w)
    expect(h).toContain('aria-label="Steps of the new distillation"')
  })
  it('does not open a later step while the teacher is missing', () => {
    expect(wizard('/admin/distillation/new?step=review')).toContain('data-step="teacher"')
    expect(wizard('/admin/distillation/new?step=quality')).toContain('data-step="teacher"')
  })
  it('stays on the questions while no set has dev questions, and says so', () => {
    const h = wizard('/admin/distillation/new?step=teacher', [set({ dev: 0, test: 0, problem: 'no_split' })])
    expect(h).toContain('data-step="questions"')
    const t = text(h)
    expect(t).toContain('No set has dev questions yet')
    expect(h).toMatch(/<input[^>]*disabled=""[^>]*name="eval-set"/)
  })
  it('asks for the teacher with a local-model note, and the judge as optional', () => {
    const h = wizard('/admin/distillation/new?step=teacher')
    const t = text(h)
    expect(h).toContain('data-testid="teacher-model"')
    expect(t).toContain('Judge (optional)')
    expect(t).toContain('must run on your own server')
    expect(t).toContain('Use the suggested judge: Small')
  })
})

describe('a job page', () => {
  it('shows the live picture, the real counters and an announced feed while running', () => {
    const h = run(job(), [], [ex({ id: 'a', position: 11 })])
    const t = text(h)
    expect(h).toContain('data-testid="flow"')
    expect(h).toMatch(/aria-label="12 of 40 questions answered, 18000 tokens used, 0 answers kept\. The teacher is working\."/)
    expect(h).toMatch(/aria-live="polite"/)
    expect(h.match(/class="[^"]*distill-fly/g)).toHaveLength(4)
    expect(t).toContain('How long is the trial?')
    expect(t).toContain('Running')
    expect(h).toContain('data-testid="cancel-job"')
    expect(h).not.toContain('data-testid="finish-job"')
    expect(h).toContain('role="progressbar"')
  })
  it('says a queued job waits, and offers Start on a draft', () => {
    expect(text(run(job({ status: 'queued', done: 0 })))).toContain('Queued')
    expect(h(run(job({ status: 'queued', done: 0 }))).fly).toBe(0)
    const d = run(job({ status: 'draft', done: 0 }))
    expect(d).toContain('data-testid="start-job"')
    expect(text(d)).toContain('has not started')
  })
  it('shows a failed job with its error and a Resume', () => {
    const f = run(job({ status: 'failed', error: 'spend limit reached' }))
    expect(f).toContain('data-testid="job-error"')
    expect(text(f)).toContain('spend limit reached')
    expect(f).toContain('data-testid="resume-error"')
    // one Resume, in the notice: not a second one in the header
    expect(f).not.toContain('data-testid="resume-job"')
    expect(f).not.toContain('data-testid="cancel-job"')
  })
  it('offers Resume on a cancelled job', () => {
    const c = run(job({ status: 'cancelled' }))
    expect(text(c)).toContain('Cancelled')
    expect(c).toContain('data-testid="resume-job"')
  })
  it('shows the review with filters, flags, scores, Finish and Export', () => {
    const items = [ex({ id: 'a', judge_score: 2, flags: ['near_test'] }), ex({ id: 'b', position: 1, status: 'kept', answer: 'Two weeks.', edited: true })]
    const r = run(job({ status: 'review', done: 40, counts: { pending: 1, kept: 1, dropped: 0 }, flagged: 1 }), items)
    const t = text(r)
    for (const w of ['Needs review', 'Review the answers', 'All 2', 'Pending 1', 'Kept 1', 'Dropped 0', 'Flagged 1', 'Close to a test question', 'Right', 'Edited', 'Kept', 'Keep these 1 pending']) expect(t).toContain(w)
    expect(r).toContain('data-testid="finish-job"')
    expect(r).toContain('data-testid="export-job"')
    expect(r.match(/data-testid="example-row"/g)).toHaveLength(2)
    expect(r).not.toContain('data-testid="finish-job" disabled')
  })
  it('disables Finish with nothing kept', () => {
    expect(run(job({ status: 'review', done: 40 }), [ex()])).toMatch(/<button[^>]*disabled=""[^>]*data-testid="finish-job"/)
  })
  it('shows a done job read-only, with the split and Export but no Finish', () => {
    const d = run(job({ status: 'done', done: 40, counts: { pending: 0, kept: 1, dropped: 0 } }), [ex({ status: 'kept', split: 'val' })])
    expect(text(d)).toContain('Done')
    expect(d).toContain('data-testid="export-job"')
    expect(d).not.toContain('data-testid="finish-job"')
    expect(d).not.toContain('data-testid="keep"')
    expect(text(d)).toContain('val')
  })
})

const h = (html: string) => ({ fly: (html.match(/class="[^"]*distill-fly/g) ?? []).length })

describe('a review row', () => {
  const row = (e: Example, editable = true) =>
    renderToStaticMarkup(
      <table>
        <tbody>
          <ExampleRow ex={e} editable={editable} onPatch={() => {}} />
        </tbody>
      </table>,
    )
  it('has keep and drop toggles that show their state without colour', () => {
    const kept = row(ex({ status: 'kept' }))
    expect(kept).toMatch(/aria-pressed="true"[^>]*data-testid="keep"/)
    expect(kept).toMatch(/aria-pressed="false"[^>]*data-testid="drop"/)
    expect(text(kept)).toContain('Kept')
    expect(text(row(ex({ status: 'dropped' })))).toContain('Dropped')
  })
  it('offers an edit button, and none when read-only or unanswered', () => {
    expect(row(ex())).toContain('aria-label="Edit the answer to question 1"')
    expect(row(ex(), false)).not.toContain('data-testid="keep"')
    expect(row(ex({ answer: '' }))).toMatch(/data-testid="keep"[^>]*disabled=""|disabled=""[^>]*data-testid="keep"/)
  })
  it('shows the reference and the judge score', () => {
    const t = text(row(ex({ reference: '14 days', judge_score: 0 })))
    expect(t).toContain('Reference: 14 days')
    expect(t).toContain('Wrong')
  })
})

describe('the flow picture', () => {
  it('lights the stack by the answers collected and keeps the numbers as text', () => {
    const j = { ...job({ done: 20, total: 40, counts: { pending: 0, kept: 9, dropped: 1 } }) }
    const html = renderToStaticMarkup(<Flow job={j} />)
    expect(html.match(/distill-bar[^"]*fill-accent"/g)).toHaveLength(3)
    expect(text(html)).toContain('20 of 40')
    expect(text(html)).toContain('9')
  })
  it('draws nothing in flight when the job is not running', () => {
    expect(renderToStaticMarkup(<Flow job={job({ status: 'review' })} />)).not.toContain('distill-fly')
  })
})
