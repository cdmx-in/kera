// Render checks for the wizard: static markup, with the data it would have fetched.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import type { SetChoice } from '../improvement'
import { DistillNew } from './DistillNew'
import { JOBS, type NewInfo } from './distill'
import { GLOSSARY, STEP_HELP } from './help'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const info: NewInfo = { settings: { parallel: 4, drop_below: 0, spend_limit: 3_000_000, val_percent: 10 }, min_examples: 200, max_questions: 500, default_judge: 'cloud' }
const set = (o: Partial<SetChoice>): SetChoice => ({ id: 's', name: 'Support', questions: 36, dev: 24, test: 12, with_facts: 36, split_without_facts: 0, run_count: 0, in_use: false, problem: '', ...o })
const models = [
  { id: 'local', name: 'Local', local: true },
  { id: 'cloud', name: 'Cloud' },
] as unknown as Model[]

function render(url: string, sets: SetChoice[] = [set({}), set({ id: 'x', name: 'Empty', dev: 0, test: 0, problem: 'no_split' })], initial?: NonNullable<Parameters<typeof DistillNew>[0]>['initial']) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData(['admin', 'improver', 'sets'], sets)
  qc.setQueryData([...JOBS, 'new'], info)
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <DistillNew initial={initial} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ')

describe('the distillation wizard', () => {
  it('starts on the questions with the four steps, the row example and the glossary', () => {
    const h = render('/admin/distillation/new')
    const t = text(h)
    expect(h).toContain('data-step="questions"')
    for (const w of ['Questions', 'Teacher', 'Quality', 'Review &amp; start']) expect(h).toContain(w)
    expect(t).toContain('One question and one answer make one row')
    expect(t).toContain('What do these words mean?')
    expect(t).toContain(STEP_HELP.questions)
    for (const g of GLOSSARY.slice(0, 5)) expect(t).toContain(g.term)
    expect(h).toContain('aria-label="Steps of the new distillation"')
  })
  it('lists sets and disables one without dev questions', () => {
    const h = render('/admin/distillation/new')
    const radios = h.match(/<input[^>]*name="eval-set"[^>]*>/g)!
    expect(radios).toHaveLength(2)
    expect(radios[0]).toContain('checked=""')
    expect(radios[1]).toContain('disabled=""')
    expect(text(h)).toContain('No dev questions')
  })
  it('does not open a later step until the questions are complete', () => {
    expect(render('/admin/distillation/new?step=review', [])).toContain('data-step="questions"')
    expect(render('/admin/distillation/new?step=teacher')).toContain('data-step="teacher"')
    // a teacher is still missing
    expect(render('/admin/distillation/new?step=review')).toContain('data-step="teacher"')
  })
  it('asks for the teacher, offers the optional judge, and explains private jobs', () => {
    const h = render('/admin/distillation/new?step=teacher')
    const t = text(h)
    expect(t).toContain(STEP_HELP.teacher)
    expect(h).toContain('data-testid="teacher-model"')
    expect(h).toContain('data-testid="judge-model"')
    expect(h).toContain('No judge: I review by hand')
    expect(h).toContain('Use the suggested judge')
    expect(h).toContain('data-testid="local-note"')
    expect(t).toContain('must run on your own server')
  })
  const filled = { kind: 'paste' as const, text: 'How long?\nWhat plan?', teacher: 'local' }
  it('shows the quality limits, each explained', () => {
    const h = render('/admin/distillation/new?step=quality', undefined, filled)
    const t = text(h)
    expect(h).toContain('data-step="quality"')
    expect(t).toContain(STEP_HELP.quality)
    for (const w of ['Answers at once', 'Share kept for checking', 'Drop weak answers automatically', 'Spending limit', 'Never', 'Drop wrong answers']) expect(t).toContain(w)
    expect(h).toMatch(/<input[^>]*type="range"[^>]*aria-label="Answers at once"[^>]*max="8"|<input[^>]*aria-label="Answers at once"[^>]*max="8"/)
  })
  it('reviews: summary, what the student learns, and a low-example warning with the start button', () => {
    const h = render('/admin/distillation/new?step=review', undefined, filled)
    const t = text(h)
    expect(h).toContain('data-step="review"')
    expect(t).toContain('What the student will learn')
    expect(t).toContain('does not learn to use tools')
    expect(t).toContain('judged later inside the assistant')
    expect(h).toContain('data-testid="low-warning"')
    expect(t).toContain('2 questions, private')
    expect(t).toContain('Create and start')
    expect(h).not.toContain('data-testid="clash-warning"')
  })
  it('warns that a private job with a hosted teacher will be refused, without blocking it', () => {
    const h = render('/admin/distillation/new?step=review', undefined, { ...filled, teacher: 'cloud' })
    expect(h).toContain('data-testid="clash-warning"')
    expect(h).not.toMatch(/data-testid="create-job"[^>]*disabled/)
    expect(h).not.toMatch(/disabled=""[^>]*data-testid="create-job"/)
    expect(text(render('/admin/distillation/new?step=review', undefined, { ...filled, teacher: 'cloud', declared: 'public' }))).not.toContain('will refuse it')
  })
  it('an import needs no teacher and creates the dataset without starting it', () => {
    const jsonl = '{"question":"q","answer":"a"}'
    const t = render('/admin/distillation/new?step=teacher', undefined, { kind: 'import', jsonl })
    expect(t).toContain('data-testid="no-teacher"')
    expect(t).not.toContain('data-testid="teacher-model"')
    expect(text(render('/admin/distillation/new?step=review', undefined, { kind: 'import', jsonl }))).toContain('Create dataset')
  })
  it('says a pasted list is private unless declared public, in one line', () => {
    const h = render('/admin/distillation/new', undefined, { kind: 'paste' })
    const radios = h.match(/<input[^>]*name="declared"[^>]*>/g)!
    expect(radios.find((r) => r.includes('value="private"'))).toContain('checked=""')
    expect(radios.find((r) => r.includes('value="public"'))).not.toContain('checked=""')
    expect(text(h)).toContain('The questions go only to local models')
  })
})
