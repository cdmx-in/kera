// Render checks for the page that adds a target: static markup only, with the data it would have fetched.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { JudgeCheckBox, ModelSettings, RuleSettings, SetChooser, SpendSettings } from './ImproveFields'
import { NewTargetPage, STEP_OF_FIELD } from './ImproveNew'
import type { SetChoice, Settings } from './improvement'
import type { Model } from '@/api/types'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const settings: Settings = {
  measures: { judge: { noise: 8, tolerance: 8 }, facts: { noise: 8, tolerance: 8 }, invented: { noise: 8, tolerance: 8 }, tokens: { noise: 15, tolerance: 30 } },
  spend_limit: 3_000_000,
  models_allowed: ['base'],
  improver_model: '',
  judge_model: '',
}
const set = (o: Partial<SetChoice>): SetChoice => ({ id: 's', name: 'Set', questions: 36, dev: 24, test: 12, with_facts: 36, split_without_facts: 0, run_count: 0, in_use: false, problem: '', ...o })
const unfit = [
  set({ id: 'a', name: 'No splits', dev: 0, test: 0, with_facts: 0, problem: 'no_split' }),
  set({ id: 'b', name: 'No facts', with_facts: 0, split_without_facts: 36, problem: 'no_facts' }),
]
const models = [{ id: 'helper', name: 'Helper', info: { base_model_id: 'base' } }, { id: 'base', name: 'Base' }] as unknown as Model[]

function render(node: React.ReactNode, sets: SetChoice[] = unfit, url = '/admin/improvement/new') {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData(['admin', 'improver', 'targets'], [])
  qc.setQueryData(['admin', 'improver', 'sets'], sets)
  qc.setQueryData(['admin', 'improver', 'new', 'assistant', 'helper'], { settings, model: 'base', effort: 'low', managed: true, min_spend_limit: 10000 })
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')

describe('adding a target', () => {
  it('starts on what to improve, with the assistant as it is live', () => {
    const h = text(render(<NewTargetPage />))
    for (const w of ['An assistant', 'The Cowork prompt', 'Base model', 'Reasoning effort', 'low', 'Managed', 'Keep or roll back', 'Spend and review']) expect(h).toContain(w)
  })
  it('does not open a later step while no set can be used', () => {
    expect(render(<NewTargetPage />, unfit, '/admin/improvement/new?step=review')).toContain('data-step="questions"')
    expect(render(<NewTargetPage />, [set({})], '/admin/improvement/new?step=review')).toContain('data-step="review"')
  })
  it('neither selects nor allows a set that cannot be used, and says why', () => {
    const h = render(<SetChooser value="b" onChange={() => {}} />)
    expect(h.match(/<input[^>]*name="eval-set"[^>]*>/g)).toHaveLength(2)
    for (const input of h.match(/<input[^>]*name="eval-set"[^>]*>/g)!) {
      expect(input).toContain('disabled=""')
      expect(input).not.toContain('checked=""')
    }
    const t = text(h)
    expect(t).toContain('None of your sets can be used yet')
    expect(t).toContain('No question is marked dev or held-out.')
    expect(t).toContain('36 questions marked dev or held-out have no required facts.')
    expect(t).toContain('Fix this set')
    expect(t).toContain('0 of 36 with required facts')
  })
  it('explains the rule, and what its points are worth on the set', () => {
    const t = text(render(<RuleSettings value={settings.measures} onChange={() => {}} defaults={settings.measures} test={12} />))
    for (const w of ['Roll back', 'Keep', 'Noise', 'Tolerance', 'Objective', 'Judge grade', 'Facts found', 'Invented details', 'Tokens per answer', 'Strict', 'Custom', 'about 1 of your 12 held-out questions', 'one question is worth 8.3 points']) expect(t).toContain(w)
    expect(t).not.toMatch(/lenient/i)
  })
  it('offers inputs only for custom values', () => {
    const rule = (m: Settings['measures']) => render(<RuleSettings value={m} onChange={() => {}} defaults={settings.measures} test={12} />)
    expect(rule(settings.measures)).not.toContain('type="number"')
    expect(rule({ ...settings.measures, judge: { noise: 3, tolerance: 8 } })).toContain('aria-label="Judge grade noise"')
    const spend = (v: number) => render(<SpendSettings value={v} onChange={() => {}} min={10000} />)
    expect(spend(3_000_000)).not.toContain('type="number"')
    expect(spend(2_000_000)).toContain('type="number"')
  })
  it('puts the judge check by the judge model, and shows a server error by its field', () => {
    const box = <JudgeCheckBox setId="s" judge="base" />
    const h = render(<ModelSettings value={settings} onChange={() => {}} models={models} cowork={false} errors={{ judge_model: 'judge: pick a local model' }} judgeCheck={box} />)
    const t = text(h)
    expect(h.match(/data-testid="judge-check"/g)).toHaveLength(1)
    expect(t).toContain('Can you trust the judge?')
    expect(t).toContain('does not use it')
    expect(t).toContain('pick a local model')
    expect(t).toContain('Models a proposal may use')
    expect(STEP_OF_FIELD.judge_model).toBe('models')
  })
})
