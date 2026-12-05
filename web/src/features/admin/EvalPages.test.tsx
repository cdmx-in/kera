// The question set page and the new run page. Static markup only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { SetPage } from './EvalSetPage'
import { SET_CHOICES } from './ImproveFields'
import { NewRunPage } from './NewRunPage'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const set = {
  id: 's1', name: 'Hard questions', description: 'About the knowledge base.', system: '', run_count: 3, case_count: 3, created_at: 1, updated_at: 1,
  cases: [
    { id: 'a', q: 'First?', ref: '**One**', facts: [['one']], answerable: true, split: 'dev', cat: 'rare' },
    { id: 'b', q: 'Second?', ref: 'Two', facts: [], answerable: true, split: 'test' },
    { id: 'c', q: 'Third?', ref: 'Not in the KB', facts: [['not in the kb', 'no mention']], answerable: false, split: 'test', cat: 'abstain' },
  ],
}
const choice = (over: object) => ({ id: 's1', name: 'Hard questions', questions: 3, dev: 1, test: 2, with_facts: 3, split_without_facts: 0, run_count: 3, in_use: true, problem: '', ...over })
const model = (over: object) => ({ id: 'm', name: 'M', ...over })

function render(node: ReactNode, url: string, data: [unknown[], unknown][]) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  for (const [key, value] of data) qc.setQueryData(key, value)
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}
const disabled = (html: string, testid: string) => new RegExp(`data-testid="${testid}"[^>]*disabled=""|disabled=""[^>]*data-testid="${testid}"`).test(html)

describe('a question set page', () => {
  const html = render(<SetPage id="s1" />, '/admin/evals/set/s1', [[['admin', 'evals', 'sets', 's1'], set]])
  it('counts what the set holds and shows every question with its tags', () => {
    expect(html).toContain('Hard questions')
    expect(html).toMatch(/data-testid="set-stats".*Held-out/s)
    expect(html).toContain('Showing 3 of 3 questions')
    expect(html.match(/data-testid="question"/g)).toHaveLength(3)
    expect(html).toContain('No required facts')
    expect(html).toContain('Not in the KB')
  })
  it('offers filters that can be combined, and says why the set cannot be run', () => {
    expect(html).toMatch(/aria-pressed="false"[^>]*>Dev/)
    expect(html).toContain('1 of 3 questions have no required facts, so this set cannot be run')
    expect(disabled(html, 'run-set')).toBe(true)
  })
})

describe('the new run page', () => {
  const sets = [choice({}), choice({ id: 's2', name: 'Imported', with_facts: 0, problem: 'no_facts' })]
  const models = [model({ id: 'helper', name: 'Helper', info: { base_model_id: 'gpt' } }), model({ id: 'gpt', name: 'GPT', local: true })]
  const html = render(<NewRunPage />, '/admin/evals/new?set=s1', [[SET_CHOICES, sets], [['models'], models]])
  it('lists sets, with those that cannot be scored switched off and explained', () => {
    expect(html.match(/data-testid="run-set-choice"/g)).toHaveLength(2)
    expect(html).toContain('No question has required facts.')
    expect(html).toMatch(/name="run-set"[^>]*checked=""/)
  })
  it('lists assistants and models as ticks, and waits for a choice before it can start', () => {
    expect(html).toContain('Assistants')
    expect(html).toContain('Runs on this server')
    expect(html.match(/data-testid="run-model-choice"/g)).toHaveLength(2)
    expect(html).toContain('Tick at least one assistant or model')
    expect(disabled(html, 'start-run')).toBe(true)
  })
})
