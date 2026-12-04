// The Fable review fixes: the Resume form for a spent limit, the review of a stopped job, imports without a judge,
// the private wording and the assistant warning, the pager clamp and the server's minimum limit.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import type { SetChoice } from '../improvement'
import { DistillNew } from './DistillNew'
import { DistillRun, ExampleRow } from './DistillRun'
import { buildBody, canDecide, clampOffset, examplesKey, examplesQuery, feedKey, feedQuery, JOBS, limitProblem, minSpend, missingFor, needsLimit, showsReview, suggestLimit, type Draft, type Example, type Job, type NewInfo } from './distill'
import { PRIVATE_NOTE } from './help'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const settings = { parallel: 4, drop_below: 0 as const, spend_limit: 3_000_000, val_percent: 10 }
const info: NewInfo = { settings, min_examples: 200, max_questions: 500, default_judge: 'cloud', min_spend_limit: 20_000 }
const job = (o: Partial<Job> = {}): Job => ({
  id: 'j1', name: 'Support answers', status: 'failed', source: { kind: 'set', set_id: 's', set_name: 'Support' }, teacher_model: 'big', judge_model: '', locality: 'private', settings,
  done: 12, total: 40, tokens: 18_000, counts: { pending: 12, kept: 0, dropped: 0 }, flagged: 0, error: 'spending limit reached', created_by: 'u', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:05:00Z', ...o,
})
const ex = (o: Partial<Example> = {}): Example => ({ id: 'e1', position: 0, question: 'How long is the trial?', answer: 'Fourteen days.', reference: '', judge_score: null, status: 'pending', edited: false, split: '', flags: [], ...o })
const models = [
  { id: 'local', name: 'Local', local: true },
  { id: 'cloud', name: 'Cloud', local: false },
  { id: 'helper', name: 'Helper', local: true, info: { base_model_id: 'local' } },
] as unknown as Model[]
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ')
const draft = (o: Partial<Draft> = {}): Draft => ({ kind: 'paste', setId: '', text: 'q', jsonl: '', declared: 'private', teacher: 'local', judge: '', name: 'J', settings, ...o })

function run(j: Job, items: Example[] = [ex()], withInfo = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData([...JOBS, j.id], j)
  if (withInfo) qc.setQueryData([...JOBS, 'new'], info)
  qc.setQueryData(feedKey(j.id), { items, total: items.length })
  for (const f of ['all', 'pending', 'kept', 'dropped', 'flagged'] as const) qc.setQueryData(examplesKey(j.id, f, 0), { items, total: items.length })
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DistillRun id={j.id} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
function wizard(url: string, initial: NonNullable<Parameters<typeof DistillNew>[0]>['initial']) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData(['admin', 'improver', 'sets'], [{ id: 's', name: 'S', questions: 1, dev: 1, test: 1, with_facts: 1, split_without_facts: 0, run_count: 0, in_use: false, problem: '' } satisfies SetChoice])
  qc.setQueryData([...JOBS, 'new'], info)
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <DistillNew initial={initial} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('1. resuming a job that used its whole limit', () => {
  const spent = job({ tokens: 3_000_500 })
  it('knows which jobs need a higher limit', () => {
    expect(needsLimit(spent)).toBe(true)
    expect(needsLimit(job({ status: 'cancelled', tokens: 3_000_000 }))).toBe(true)
    expect(needsLimit(job())).toBe(false)
    expect(needsLimit(job({ status: 'running', tokens: 5_000_000 }))).toBe(false)
  })
  it('suggests double the old limit, never under the minimum, and refuses what would stop at once', () => {
    expect(suggestLimit(spent, 20_000)).toBe(6_000_000)
    expect(suggestLimit(job({ settings: { ...settings, spend_limit: 5_000 } }), 20_000)).toBe(20_000)
    expect(limitProblem(6_000_000, spent, 20_000)).toBe('')
    expect(limitProblem(10_000, spent, 20_000)).toBe('At least 20,000 tokens.')
    expect(limitProblem(3_000_000, spent, 20_000)).toContain('More than the 3,000,500 tokens already used')
    expect(limitProblem(NaN, spent)).toContain('whole number')
    expect(limitProblem(6_000_000.5, spent)).toContain('whole number')
    expect(suggestLimit(job({ tokens: 9_000_000, settings: { ...settings, spend_limit: 3_000_000 } }), 20_000)).toBe(9_000_001)
  })
  it('shows the form prefilled with double, in place of a plain Resume', () => {
    const h = run(spent)
    expect(h).toContain('data-testid="resume-limit"')
    expect(h).toMatch(/aria-label="New spending limit"[^>]*value="6000000"/)
    expect(h).toContain('min="20000"')
    expect(h).toContain('data-testid="resume-with-limit"')
    expect(h).not.toContain('data-testid="resume-job"')
    expect(h).not.toContain('data-testid="resume-error"')
    expect(text(h)).toContain('would stop at once')
  })
  it('falls back to 10 000 until the server minimum arrives, and keeps a plain Resume otherwise', () => {
    expect(run(spent, [ex()], false)).toContain('min="10000"')
    const h = run(job())
    expect(h).toContain('data-testid="resume-error"')
    expect(h).not.toContain('data-testid="resume-limit"')
  })
  it('a cancelled job that ran out gets the form too', () => {
    expect(run(job({ status: 'cancelled', tokens: 3_000_000 }))).toContain('data-testid="resume-limit"')
  })
})

describe('2. the review of a job that stopped', () => {
  it('shows the table for failed and cancelled jobs, not for a running or draft one', () => {
    for (const s of ['failed', 'cancelled'] as const) expect(run(job({ status: s }))).toContain('data-testid="review-table"')
    for (const s of ['running', 'queued', 'draft'] as const) expect(run(job({ status: s }))).not.toContain('data-testid="review-table"')
    expect([showsReview('failed'), showsReview('cancelled'), showsReview('review'), showsReview('done'), showsReview('running')]).toEqual([true, true, true, true, false])
    expect([canDecide('failed'), canDecide('review'), canDecide('done')]).toEqual([true, true, false])
  })
  it('explains how dropping leads to review, and still offers no Export or Finish', () => {
    const h = run(job())
    expect(text(h)).toContain('Resume sends the job to review')
    expect(h).not.toContain('data-testid="finish-job"')
    expect(h).not.toContain('data-testid="export-job"')
  })
  it('an unanswered row can be dropped but not kept', () => {
    const row = renderToStaticMarkup(
      <table>
        <tbody>
          <ExampleRow ex={ex({ answer: '' })} editable onPatch={() => {}} />
        </tbody>
      </table>,
    )
    expect(row).toMatch(/disabled=""[^>]*data-testid="keep"/)
    expect(row).not.toMatch(/disabled=""[^>]*data-testid="drop"/)
    expect(row).not.toMatch(/data-testid="drop"[^>]*disabled=""/)
  })
})

describe('3. an import has no teacher, judge or model settings', () => {
  const imp = { kind: 'import' as const, jsonl: '{"question":"q","answer":"a"}', judge: 'local' }
  it('hides the judge on the teacher step', () => {
    const h = wizard('/admin/distillation/new?step=teacher', imp)
    expect(h).toContain('data-testid="no-teacher"')
    expect(h).not.toContain('data-testid="judge-model"')
    expect(text(h)).not.toContain('can still choose a judge')
    expect(text(h)).toContain('no model is used')
  })
  it('keeps only the validation share on the quality step', () => {
    const h = wizard('/admin/distillation/new?step=quality', imp)
    expect(h).toContain('data-step="quality"')
    expect(h).toContain('aria-label="Validation share"')
    for (const gone of ['aria-label="Answers at once"', 'Drop weak answers automatically', 'name="spend"']) expect(h).not.toContain(gone)
    expect(h).toContain('data-testid="import-quality-note"')
  })
  it('the review shows no judge, and a chosen judge is not sent or checked', () => {
    const h = text(wizard('/admin/distillation/new?step=review', { ...imp, judge: 'cloud' }))
    expect(h).not.toContain('Judge:')
    expect(h).not.toContain('will refuse it')
    expect(buildBody(draft({ kind: 'import', jsonl: 'x', judge: 'cloud' })).judge_model).toBe('')
  })
  it('does not ask an import for model limits', () => {
    const bad = { ...settings, parallel: 0, spend_limit: 0 }
    expect(missingFor(draft({ kind: 'import', jsonl: '{"question":"q","answer":"a"}', settings: bad }), { info }).quality).toBe('')
    expect(missingFor(draft({ kind: 'import', jsonl: '{"question":"q","answer":"a"}', settings: { ...settings, val_percent: 60 } }), { info }).quality).toContain('0 and 50')
  })
})

describe('4. the live feed asks for answered rows only', () => {
  it('uses answered=1 and the window just under done', () => {
    expect(feedQuery(40)).toBe('answered=1&offset=32&limit=8')
    expect(feedQuery(2)).toBe('answered=1&offset=0&limit=8')
    expect(examplesQuery('all', 0, 50)).not.toContain('answered')
  })
})

describe('5. private means local models, and an assistant may run its own tools', () => {
  it('says so in the glossary text, the wizard and the pill', () => {
    expect(PRIVATE_NOTE).toContain('go only to local models')
    expect(PRIVATE_NOTE).toContain('its own tools (search, web)')
    const q = wizard('/admin/distillation/new', { kind: 'paste' })
    expect(text(q)).toContain('The questions go only to local models')
    expect(text(q)).not.toContain('touch this data')
    expect(run(job({ status: 'review' }))).toContain('title="The questions go only to local models')
  })
  it('warns visibly on the teacher step when a private job uses an assistant', () => {
    const h = wizard('/admin/distillation/new?step=teacher', { kind: 'paste', text: 'q', teacher: 'helper' })
    expect(h).toContain('data-testid="assistant-warning"')
    expect(text(h)).toContain('may also run its own tools')
    expect(wizard('/admin/distillation/new?step=teacher', { kind: 'paste', text: 'q', teacher: 'local' })).not.toContain('assistant-warning')
    expect(wizard('/admin/distillation/new?step=teacher', { kind: 'paste', text: 'q', teacher: 'helper', declared: 'public' })).not.toContain('assistant-warning')
  })
})

describe('6. the pager', () => {
  it('goes back to the last page that has rows', () => {
    expect(clampOffset(100, 100)).toBe(50)
    expect(clampOffset(100, 101)).toBe(100)
    expect(clampOffset(50, 10)).toBe(0)
    expect(clampOffset(150, 0)).toBe(0)
    expect(clampOffset(50, 120)).toBe(50)
    expect(clampOffset(0, 0)).toBe(0)
  })
})

describe('7. the spending limit minimum comes from the server', () => {
  it('uses min_spend_limit, else 10 000', () => {
    expect(minSpend(info)).toBe(20_000)
    expect(minSpend({})).toBe(10_000)
    expect(minSpend(undefined)).toBe(10_000)
    const d = draft({ settings: { ...settings, spend_limit: 15_000 } })
    expect(missingFor(d, { info }).quality).toBe('Set a whole spending limit of at least 20,000 tokens.')
    expect(missingFor(d, { info: { ...info, min_spend_limit: undefined } }).quality).toBe('')
    expect(missingFor(draft({ settings: { ...settings, spend_limit: 9_999 } }), { info: { ...info, min_spend_limit: undefined } }).quality).toContain('10,000')
  })
})
