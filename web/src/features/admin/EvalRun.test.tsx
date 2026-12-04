// The run page's two tabs, and that showing an answer fetches nothing. Static markup only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { Markdown } from '@/features/chat/markdown/Markdown'
import { RunPage } from './EvalRun'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const run = { id: 'r', set_id: 's', set_name: 'Support', model_id: 'helper', repeats: 1, judge_model: '', source: 'live', status: 'running', done: 1, total: 4, error: '', meta: {} }

function render(url: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['admin', 'evals', 'runs', 'r'], { run, summary: { answers: 0 } })
  qc.setQueryData(['admin', 'evals', 'runs', 'r', 'results'], { kb: [{ i: 0, id: 'q1', q: 'How long?', ref: '**30** days', ans: 'x', rep: 0, facts: 1, usage: {}, tools: [], judge: {}, answerable: true }], bare: [] })
  qc.setQueryData(['admin', 'evals', 'runs'], [])
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <RunPage id="r" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('a run page', () => {
  it('opens on the summary, counts the questions on the Answers tab, and keeps the status above both', () => {
    const h = render('/admin/evals/run/r')
    expect(h).toMatch(/aria-selected="true"[^>]*data-testid="tab-summary"/)
    expect(h).toMatch(/data-testid="tab-answers".*?>1</)
    expect(h.indexOf('data-testid="run-meta"')).toBeLessThan(h.indexOf('role="tablist"'))
    expect(h).toMatch(/role="tabpanel" aria-label="Answers" hidden=""/)
  })
  it('opens the Answers tab from the address', () => {
    const h = render('/admin/evals/run/r?tab=answers')
    expect(h).toMatch(/role="tabpanel" aria-label="Summary" hidden=""/)
    expect(h).toContain('How long?')
    expect(h).toContain('1 of 1 questions')
  })
})

describe('Markdown with nothing remote', () => {
  const text = '![chart](https://example.com/p.png?q=secret) and [a link](javascript:alert(1))\n\n```mermaid\ngraph TD; A-->B\n```'
  it('turns an image into a link, draws no diagram and drops script links', () => {
    const h = renderToStaticMarkup(<Markdown text={text} remote={false} />)
    expect(h).not.toContain('<img')
    expect(h).toContain('[image: chart]')
    expect(h).toContain('graph TD')
    expect(h).not.toContain('javascript:')
  })
  it('leaves chat messages as they were', () => {
    expect(renderToStaticMarkup(<Markdown text="![c](https://example.com/p.png)" />)).toContain('<img')
  })
})
