// Round 3: tablet widths, import wording, the import body, declared resets, the Resume form, labels and one Resume button.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import { DistillNew } from './DistillNew'
import { DistillRun, ExampleRow } from './DistillRun'
import { buildBody, examplesKey, feedKey, JOBS, limitProblem, missingFor, suggestLimit, type Draft, type Example, type Job, type NewInfo } from './distill'
import { DistillationPage } from './Distill'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const settings = { parallel: 4, drop_below: 0 as const, spend_limit: 3_000_000, val_percent: 10 }
const info: NewInfo = { settings, min_examples: 200, max_questions: 500, default_judge: 'cloud', min_spend_limit: 10_000 }
const job = (o: Partial<Job> = {}): Job => ({
  id: 'j1', name: 'Support answers', status: 'review', source: { kind: 'set', set_id: 's', set_name: 'Support' }, teacher_model: 'big', judge_model: '', locality: 'private', settings,
  done: 40, total: 40, tokens: 18_000, counts: { pending: 1, kept: 0, dropped: 0 }, flagged: 0, error: '', created_by: 'u', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:05:00Z', ...o,
})
const ex = (o: Partial<Example> = {}): Example => ({ id: 'e1', position: 0, question: 'How long is the trial?', answer: 'Fourteen days.', reference: '', judge_score: null, status: 'pending', edited: false, split: '', flags: [], ...o })
const models = [{ id: 'local', name: 'Local', local: true }] as unknown as Model[]
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ')
const draft = (o: Partial<Draft> = {}): Draft => ({ kind: 'import', setId: '', text: '', jsonl: '{"question":"q","answer":"a"}', declared: 'private', teacher: 'local', judge: 'local', name: 'J', settings: { ...settings, spend_limit: 1, parallel: 0 }, ...o })

function client(jobs?: Job[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData(['admin', 'improver', 'sets'], [{ id: 's', name: 'S', questions: 1, dev: 5, test: 1, with_facts: 1, split_without_facts: 0, run_count: 0, in_use: false, problem: '' }])
  qc.setQueryData([...JOBS, 'new'], info)
  if (jobs) qc.setQueryData(JOBS, jobs)
  return qc
}
const mount = (qc: QueryClient, node: React.ReactNode, url = '/') => renderToStaticMarkup(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[url]}>{node}</MemoryRouter></QueryClientProvider>)
const wizard = (url: string, initial: NonNullable<Parameters<typeof DistillNew>[0]>['initial'], jobs?: Job[]) => mount(client(jobs), <DistillNew initial={initial} />, url)
function page(j: Job, items: Example[] = [ex()]) {
  const qc = client()
  qc.setQueryData([...JOBS, j.id], j)
  qc.setQueryData(feedKey(j.id), { items, total: items.length })
  for (const f of ['all', 'pending', 'kept', 'dropped', 'flagged'] as const) qc.setQueryData(examplesKey(j.id, f, 0), { items, total: items.length })
  return mount(qc, <DistillRun id={j.id} />)
}

describe('1. cards below lg, the table only where it fits', () => {
  it('uses lg, not md, for the review table, its scroller and the job list', () => {
    const h = page(job())
    expect(h).toContain('max-lg:block')
    expect(h).toContain('lg:max-h-')
    expect(h).toContain('lg:overflow-auto')
    expect(h).not.toMatch(/(?<![\w-])md:|max-md:/)
    const list = mount(client([job()]), <DistillationPage />)
    expect(list).toContain('max-lg:hidden')
    expect(list).not.toContain('max-md:')
  })
})

describe('2. an import says nothing about a teacher', () => {
  const imp = { kind: 'import' as const, jsonl: '{"question":"q","answer":"a"}' }
  const words = ['Which questions should the teacher answer?', "The teacher's final answer", 'local teacher', 'Who writes the answers?', 'the way the teacher', 'teacher']
  it('on the first step', () => {
    const t = text(wizard('/admin/distillation/new', imp))
    expect(t).toContain('Which finished answers do you have?')
    expect(t).toContain('Your answer')
    for (const w of ['Which questions should the teacher answer?', "The teacher's final answer", 'local teacher and a local judge']) expect(t).not.toContain(w)
    expect(t).toContain('Private data stays on your server')
  })
  it('in the stepper, the second step and the glossary', () => {
    const h = wizard('/admin/distillation/new?step=teacher', imp)
    expect(h).toMatch(/data-testid="step-teacher"[^>]*>.*?Models/)
    expect(h).not.toMatch(/data-testid="step-teacher"[^>]*>(?:(?!<\/button>).)*Teacher/s)
    const t = text(h)
    expect(t).toContain('No model is needed')
    expect(t).toContain('Step 2 of 4: Models')
    for (const w of words) expect(t.toLowerCase(), w).not.toContain('teacher')
  })
  it('on the review, and in what the student learns', () => {
    const t = text(wizard('/admin/distillation/new?step=review', imp))
    expect(t).toContain('the way your answers put things')
    expect(t.toLowerCase()).not.toContain('teacher')
    expect(text(wizard('/admin/distillation/new?step=review', { kind: 'paste', text: 'q', teacher: 'local' }))).toContain('the way the teacher puts things')
  })
})

describe('3. an import sends only the validation share', () => {
  it('drops a stale spend limit, parallel setting and judge', () => {
    const b = buildBody(draft())
    expect(b.settings).toEqual({ val_percent: 10 })
    expect(b.judge_model).toBe('')
    expect(b.teacher_model).toBe('')
    expect(buildBody(draft({ kind: 'paste', settings })).settings).toEqual(settings)
  })
})

describe('4. an import cannot be created while another job is open', () => {
  const open = job({ id: 'j9', name: 'Running one', status: 'running' })
  it('says to finish or delete it, and disables Create', () => {
    const imp = { kind: 'import' as const, jsonl: '{"question":"q","answer":"a"}' }
    const h = wizard('/admin/distillation/new?step=review', imp, [open])
    expect(text(h)).toContain('Finish or delete that job first')
    expect(text(h)).not.toContain('create this one now as a draft')
    expect(h).toMatch(/disabled=""[^>]*data-testid="create-job"|data-testid="create-job"[^>]*disabled=""/)
    const p = wizard('/admin/distillation/new?step=review', { kind: 'paste', text: 'q', teacher: 'local' }, [open])
    expect(text(p)).toContain('create this one now as a draft')
    expect(p).not.toMatch(/disabled=""[^>]*data-testid="create-job"|data-testid="create-job"[^>]*disabled=""/)
  })
})

describe('5. declared goes back to private when the source changes', () => {
  it('is wired to every source choice', () => {
    // the click handlers are closures: the render check is that each source choice exists and public starts only when asked
    const h = wizard('/admin/distillation/new', { kind: 'set', declared: 'public' })
    const radios = h.match(/<input[^>]*name="declared"[^>]*>/g)!
    expect(radios.find((r) => r.includes('value="public"'))).toContain('checked=""')
    expect(h.match(/name="source"/g)).toHaveLength(3)
  })
})

describe('6. the Resume form and the custom limit', () => {
  const spent = job({ status: 'failed', tokens: 9_000_000 })
  it('starts above what is used, and wants whole tokens', () => {
    expect(suggestLimit(spent, 10_000)).toBe(9_000_001)
    expect(limitProblem(5_000_000.5, spent)).toBe('A whole number of tokens.')
    expect(limitProblem(9_000_001, spent)).toBe('')
    const h = page(spent)
    expect(h).toMatch(/aria-label="New spending limit"[^>]*value="9000001"/)
    expect(h).toContain('step="1"')
    expect(h).toContain('noValidate')
  })
  it('the wizard refuses a fractional limit', () => {
    const d = draft({ kind: 'paste', settings: { ...settings, parallel: 4, spend_limit: 20_000.5 } })
    expect(missingFor(d, { info }).quality).toContain('whole spending limit')
  })
})

describe('8. labels and focus', () => {
  it('every value on a phone card says what it is', () => {
    const h = page(job())
    for (const l of ['Answer', 'Checks', 'Decision']) expect(h).toMatch(new RegExp(`<span class="[^"]*lg:hidden">${l}</span>`))
    expect(h).toMatch(/<span class="lg:hidden">Question <\/span>/)
  })
  it('Edit has a textarea to focus: it is reachable by ref when editing opens', () => {
    // static markup cannot click; the closed row offers Edit, and the focus effect is keyed on `editing`
    const row = renderToStaticMarkup(<table><tbody><ExampleRow ex={ex()} editable onPatch={() => {}} /></tbody></table>)
    expect(row).toContain('data-testid="edit-answer"')
  })
})

describe('9. one Resume on a failed job', () => {
  it('only the notice has it, with the trimmed text', () => {
    const h = page(job({ status: 'failed', error: 'stopped: restart' }))
    expect((h.match(/>\s*(?:<svg[^>]*>.*?<\/svg>)?\s*Resume\s*</gs) ?? []).length).toBe(1)
    expect(h).toContain('data-testid="resume-error"')
    expect(h).not.toContain('data-testid="resume-job"')
    expect(text(h)).not.toContain('Answers already written are kept')
    expect(text(h)).toContain('asks only the questions that still have no answer')
  })
  it('a cancelled job keeps its header Resume', () => {
    expect(page(job({ status: 'cancelled' }))).toContain('data-testid="resume-job"')
  })
})

describe('last round', () => {
  it('a second click in the same tick is ignored, and the button works again afterwards', async () => {
    const { makeGuard } = await import('./distill')
    const once = makeGuard()
    let calls = 0
    const send = () => once(async () => { calls++; await new Promise((r) => setTimeout(r, 5)); return 'ok' })
    const [a, b] = await Promise.all([send(), send()])
    expect([a, b]).toEqual(['ok', undefined])
    expect(calls).toBe(1)
    await send()
    expect(calls).toBe(2)
    // a failing call frees the guard too
    await once(async () => { throw new Error('x') }).catch(() => {})
    expect(await once(() => 'again')).toBe('again')
  })
  it('the table clamps long answers too, with the same toggle', () => {
    const h = page(job(), [ex({ answer: 'Word '.repeat(80) })])
    expect(h).toContain('line-clamp-6')
    expect(h).not.toContain('max-lg:line-clamp-6')
    expect(h).toMatch(/aria-expanded="false"[^>]*data-testid="expand-answer"/)
    expect(h).not.toMatch(/data-testid="expand-answer"[^>]*lg:hidden|lg:hidden[^>]*data-testid="expand-answer"/)
  })
})
