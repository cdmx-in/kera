// Grading is blind: no markup of an open check may carry anything of the judge's, even if a payload did. Static markup only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { CheckBrief, CheckItem, CheckList } from './evals'
import { CheckPage, Grading, JudgeCheckLine } from './JudgeCheck'

const items = (n: number, graded: number): CheckItem[] =>
  Array.from({ length: n }, (_, i) => ({ n: i + 1, q: `Question ${i + 1}?`, ref: 'Reference', answer: 'Answer', answerable: false, score: i < graded ? 2 : null, invented: false, note: '' }))
const brief = (o: Partial<CheckBrief> = {}): CheckBrief => ({
  id: 'c', set_id: 's', set_name: 'Support', grader: 'Ada', mine: true, total: 30, graded: 3, finished: false, stale: false, created_at: 1, finished_at: null, kappa: null, ci: null, ...o,
})

function render(node: React.ReactNode, data: [unknown[], unknown][] = []) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  for (const [k, v] of data) qc.setQueryData(k, v)
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}
const grading = (list: CheckItem[]) => render(<Grading items={list} onChange={() => {}} onFinish={async () => {}} />)
const finishButton = (h: string) => h.match(/<button[^>]*data-testid="finish-check"[^>]*>/)![0]

describe('grading', () => {
  it('shows nothing of the judge, even if a payload carries it', () => {
    const leaky = items(30, 3).map((i) => ({ ...i, judge: { score: 0, note: 'JUDGE-CANARY' }, judge_note: 'JUDGE-CANARY', model_id: 'model-canary', run_id: 'run-canary' }))
    const h = render(<CheckPage id="c" />, [[['admin', 'evals', 'check', 'c'], { check: { ...brief(), judge_model: 'model-canary' }, items: leaky }]])
    expect(h).toContain('data-testid="check-item"')
    expect(h).toContain('Should decline')
    for (const leak of ['canary', 'CANARY', 'tab-answers', '/admin/evals/run/']) expect(h).not.toContain(leak)
  })
  it('shows an answer as Markdown with nothing remote loaded', () => {
    const [first, ...rest] = items(30, 0)
    const h = grading([{ ...first, answer: '**bold** ![x](https://example.com/a.png)' }, ...rest])
    expect(h).toContain('<strong>bold</strong>')
    expect(h).not.toContain('<img')
  })
  it('opens on the first answer without a grade', () => {
    expect(grading(items(30, 3))).toContain('Answer 4 of 30 · 3 graded')
  })
  it('cannot finish below 20 graded', () => {
    expect(finishButton(grading(items(30, 19)))).toContain('disabled=""')
    expect(grading(items(30, 19))).toContain('Grade 1 more')
    expect(finishButton(grading(items(30, 20)))).not.toContain('disabled=""')
  })
  it('shows only who is grading to someone else', () => {
    const h = render(<CheckPage id="c" />, [[['admin', 'evals', 'check', 'c'], { check: brief({ mine: false }) }]])
    expect(h).toContain('Ada is grading this check (3 of 30)')
    expect(h).not.toContain('check-item')
  })
})

describe('the judge check line', () => {
  const line = (data: CheckList, passive = false) => render(<JudgeCheckLine setId="s" judge="j" passive={passive} />, [[['admin', 'evals', 'check', 'list', 's', 'j'], data]])
  it('offers a check only once the judge has graded 20 answers, and never from a page that would lose its choices', () => {
    expect(line({ pool: 19, checks: [] })).toContain('Not checked yet')
    expect(line({ pool: 19, checks: [] })).not.toContain('start-check')
    expect(line({ pool: 20, checks: [] })).toContain('start-check')
    expect(line({ pool: 20, checks: [] }, true)).not.toContain('start-check')
  })
  it('continues your open check instead of starting another', () => {
    const h = line({ pool: 40, checks: [brief()] })
    expect(h).toContain('3 of 30 graded')
    expect(h).toContain('href="/admin/evals/check/c"')
    expect(h).not.toContain('start-check')
  })
  it('says what a finished check found, and when the set changed since', () => {
    const h = line({ pool: 25, checks: [brief({ finished: true, graded: 38, kappa: 0.72, ci: [0.55, 0.85], finished_at: 1, stale: true, mine: false })] })
    for (const w of ['Agreement is good (κ 0.72', 'See where they disagree', 'check again', 'Check again', 'does not use it']) expect(h).toContain(w)
  })
})
