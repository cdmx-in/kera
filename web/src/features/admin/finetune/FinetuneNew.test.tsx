// Render checks for the wizard: static markup, with the data it would have fetched.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import type { SetChoice } from '../improvement'
import { JOBS as DISTILL_JOBS, type Job as DistillJob } from '../distill/distill'
import { AssistantPick, FinetuneNew, Override, SetPick } from './FinetuneNew'
import { JOBS, type Draft, type Job, type NewInfo } from './finetune'
import { COST_HINT, GLOSSARY, LEAVES_NOTE, STEP_HELP } from './help'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const info: NewInfo = {
  students: [
    { id: 'small', name: 'Small 1B', hf_id: 'org/small-1b', ollama_base: 'small:1b', params_b: 1, vram_gb: 8, note: 'Quick to train.' },
    { id: 'mid', name: 'Medium 3B', hf_id: 'org/mid-3b', ollama_base: 'mid:3b', params_b: 3, vram_gb: 16, note: '' },
  ],
  presets: [
    { id: 'quick', label: 'Quick try', description: 'A short run to see it work.', rank: 8, alpha: 16, epochs: 1, lr: 0.0002, max_seq_len: 1024 },
    { id: 'balanced', label: 'Balanced', description: 'A good first run.', rank: 16, alpha: 32, epochs: 3, lr: 0.0002, max_seq_len: 2048 },
    { id: 'thorough', label: 'Thorough', description: 'More passes.', rank: 32, alpha: 64, epochs: 5, lr: 0.0001, max_seq_len: 2048 },
  ],
  kera_url: 'https://kera.example', trainer_image: 'ghcr.io/cdmx-in/kera-trainer:v1.12.0', min_examples: 200, override_phrase: 'send private data to a rented machine',
}
const dj = (o: Partial<DistillJob> = {}): DistillJob => ({
  id: 'd1', name: 'Support answers', status: 'done', source: { kind: 'set', set_id: 's', set_name: 'Support' }, teacher_model: 'big', judge_model: '', locality: 'public',
  settings: { parallel: 4, drop_below: 0, spend_limit: 3_000_000, val_percent: 10 }, done: 40, total: 40, tokens: 1000, counts: { pending: 0, kept: 300, dropped: 4 }, flagged: 0, error: '',
  created_by: 'u', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:05:00Z', ...o,
})
const set = (o: Partial<SetChoice>): SetChoice => ({ id: 'set1', name: 'Support set', questions: 36, dev: 24, test: 12, with_facts: 36, split_without_facts: 0, run_count: 0, in_use: false, problem: '', ...o })
// a preset on a local base, a preset on a hosted base, a plain base model, a hidden fine-tuned model, an embedder
const models = [
  { id: 'base-local', name: 'Local base', local: true },
  { id: 'base-cloud', name: 'Cloud base' },
  { id: 'assistant', name: 'Support assistant', info: { base_model_id: 'base-local' } },
  { id: 'cloud-assistant', name: 'Cloud assistant', info: { base_model_id: 'base-cloud' } },
  { id: 'kera-old-1', name: 'Old tuned', hidden: true, info: { base_model_id: 'base-local' } },
  { id: 'embed', name: 'Embedder', kind: 'embedding' },
] as unknown as Model[]
const open = { id: 'o1', name: 'Running one', status: 'training' } as Job

function render(url: string, o: { pick?: boolean; info?: NewInfo; distills?: DistillJob[]; sets?: SetChoice[]; initial?: Partial<Draft>; jobs?: Job[] } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData(['admin', 'improver', 'sets'], o.sets ?? [set({}), set({ id: 'set2', name: 'No test', test: 0, problem: 'no_split' })])
  qc.setQueryData(DISTILL_JOBS, o.distills ?? [dj(), dj({ id: 'd2', name: 'Still reviewing', status: 'review' }), dj({ id: 'd3', name: 'Nothing kept', counts: { pending: 0, kept: 0, dropped: 9 } })])
  qc.setQueryData([...JOBS, 'new'], o.info ?? info)
  qc.setQueryData(JOBS, o.jobs ?? [])
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <FinetuneNew initial={o.pick === false ? o.initial : { distillId: 'd1', ...o.initial }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
const has = (h: string, id: string) => h.includes(`data-testid="${id}"`)
const base = '/admin/finetune/new'
const full = { assistant: 'assistant' }

describe('step 1, data', () => {
  const h = render(base, { pick: false })
  it('starts on the data with the four steps, the help and the glossary', () => {
    const t = text(h)
    expect(h).toContain('data-step="data"')
    for (const w of ['Data', 'Student', 'Test', 'Where and start']) expect(h).toContain(w)
    expect(t).toContain(STEP_HELP.data)
    expect(t).toContain('What do these words mean?')
    for (const g of GLOSSARY.slice(0, 5)) expect(t).toContain(g.term)
    expect(h).toContain('aria-label="Steps of the new fine-tune"')
    // the focus target of every step change
    expect(h).toContain('data-step-title')
  })
  it('offers only finished jobs with answers and says why the others cannot be used', () => {
    const radios = h.match(/<input[^>]*name="distill-job"[^>]*>/g)!
    expect(radios).toHaveLength(3)
    // nothing is chosen for you
    expect(radios.every((r) => !r.includes('checked=""'))).toBe(true)
    expect(radios[1]).toContain('disabled=""')
    expect(radios[2]).toContain('disabled=""')
    expect(text(h)).toContain('Not finished: finish its review first.')
    expect(text(h)).toContain('No kept answers.')
  })
  it('shows nothing about the examples, and no Next, until a job is chosen', () => {
    expect(has(h, 'data-counts')).toBe(false)
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*data-testid="wizard-next"/)
    expect(text(h)).toContain('Choose a finished distillation job.')
    // a private job is never the one that happens to be first
    const p = render(base, { pick: false, distills: [dj({ locality: 'private' })] })
    expect(has(p, 'data-counts')).toBe(false)
    expect(has(p, 'private-hint')).toBe(false)
  })
  it('shows the kept, train and validation counts and the locality of the chosen job', () => {
    const h = render(base)
    const t = text(h)
    expect(has(h, 'data-counts')).toBe(true)
    expect(t).toContain('300 kept answers: about 270 to learn from and 30 held back')
    expect(t).toContain('Public')
    expect(has(h, 'low-warning')).toBe(false)
  })
  it('warns, without blocking, below the minimum number of examples', () => {
    const w = render(base, { distills: [dj({ counts: { pending: 0, kept: 50, dropped: 0 } })] })
    expect(has(w, 'low-warning')).toBe(true)
    expect(text(w)).toContain('below 200')
    expect(w).not.toMatch(/data-testid="wizard-next"[^>]*disabled/)
    expect(w).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="wizard-next"/)
  })
  it('says a private job needs an extra confirmation later', () => {
    const p = render(base, { distills: [dj({ locality: 'private' })] })
    expect(has(p, 'private-hint')).toBe(true)
    expect(text(p)).toContain('Private')
  })
  it('points to Distillation when there is nothing to use, and blocks Next', () => {
    const e = render(base, { distills: [dj({ status: 'review' })] })
    expect(has(e, 'no-usable-data')).toBe(true)
    expect(e).toMatch(/disabled=""[^>]*data-testid="wizard-next"/)
  })
})

describe('step 2, student', () => {
  const h = render(`${base}?step=student`)
  it('lists the students in plain words and preselects the first, with Balanced', () => {
    const t = text(h)
    expect(h).toContain('data-step="student"')
    expect(t).toContain(STEP_HELP.student)
    expect(t).toContain('1 billion parameters, about 8 GB of GPU memory')
    expect(t).toContain('Quick to train.')
    const students = h.match(/<input[^>]*name="student"[^>]*>/g)!
    expect(students).toHaveLength(2)
    expect(students[0]).toContain('checked=""')
    const presets = h.match(/<input[^>]*name="preset"[^>]*>/g)!
    expect(presets).toHaveLength(3)
    expect(presets.find((p) => p.includes('value="balanced"'))).toContain('checked=""')
  })
  it('keeps the numbers behind a collapsed details, with every term glossed', () => {
    expect(h).toMatch(/<details[^>]*data-testid="preset-details"/)
    expect(h).not.toMatch(/<details[^>]*data-testid="preset-details"[^>]*open/)
    const t = text(h)
    expect(t).toContain('3 epochs, rank 16')
    expect(t).toContain('An epoch is one pass over every example')
    for (const w of ['Adapter', 'LoRA', 'Epoch', 'Loss']) expect(t).toContain(w)
  })
  it('says what the student will and will not learn', () => {
    expect(text(h)).toContain('What the student will learn')
  })
})

describe('students the server refuses', () => {
  const refused = { ...info, students: [{ ...info.students[0], usable: false, reason: 'needs the model small:1b but this server refuses to pull it' }, { ...info.students[1], usable: true }] }
  const h = render(`${base}?step=student`, { info: refused })
  it('disables an unusable student, says why, and chooses the first usable one', () => {
    const students = h.match(/<input[^>]*name="student"[^>]*>/g)!
    expect(students[0]).toContain('disabled=""')
    expect(students[0]).not.toContain('checked=""')
    expect(students[1]).not.toContain('disabled=""')
    expect(students[1]).toContain('checked=""')
    expect(text(h)).toContain('Cannot be used here: needs the model small:1b but this server refuses to pull it')
    expect(h.match(/data-testid="student-reason"/g)).toHaveLength(1)
  })
  it('a student with no usable field is usable, and nothing is said about it', () => {
    const t = render(`${base}?step=student`)
    expect(t).not.toContain('student-reason')
    expect(t.match(/<input[^>]*name="student"[^>]*>/g)!.every((i) => !i.includes('disabled=""'))).toBe(true)
  })
  it('when none can be used it says so and keeps Next off', () => {
    const none = render(`${base}?step=student`, { info: { ...info, students: info.students.map((s) => ({ ...s, usable: false, reason: 'no' })) } })
    expect(none).toContain('data-testid="no-usable-student"')
    expect(none).toMatch(/<button[^>]*disabled=""[^>]*data-testid="wizard-next"/)
  })
})

describe('the wording about what the trainer sends', () => {
  it('says metrics and the finished model, and only Kera and Hugging Face, in the notes and the glossary', () => {
    expect(LEAVES_NOTE).toContain('progress figures and the finished model')
    expect(LEAVES_NOTE).toContain('Hugging Face')
    expect(LEAVES_NOTE).not.toContain('only the trained model')
    const all = GLOSSARY.map((g) => g.meaning).join(' ')
    expect(all).not.toContain('all the trainer sends back')
    expect(all).toContain('only to your Kera address and to Hugging Face')
  })
})

describe('step 3, test', () => {
  it('does not open until the earlier steps are complete', () => {
    expect(render(`${base}?step=start`, { distills: [] })).toContain('data-step="data"')
  })
  const h = render(`${base}?step=test`)
  it('explains the test and that nothing goes live by itself', () => {
    const t = text(h)
    expect(h).toContain('data-step="test"')
    expect(t).toContain(STEP_HELP.test)
    expect(t).toContain('Nothing is live until you press Deploy')
    expect(has(h, 'assistant')).toBe(true)
  })
  it('lists only chat models as assistants', () => {
    expect(h).toContain('Support assistant')
    expect(h).not.toContain('Embedder')
  })
  it('lists the eval sets and disables one without held-out questions', () => {
    const radios = h.match(/<input[^>]*name="eval-set"[^>]*>/g)!
    expect(radios).toHaveLength(2)
    expect(radios[0]).toContain('checked=""')
    expect(radios[1]).toContain('disabled=""')
    expect(text(h)).toContain('No held-out questions')
  })
  it('asks for an assistant before the last step', () => {
    expect(render(`${base}?step=start`)).toContain('data-step="test"')
    expect(text(render(`${base}?step=test`))).toContain('Choose the assistant the new model is tested in.')
  })
})

describe('step 4, where and start', () => {
  const h = render(`${base}?step=start`, { initial: full })
  const t = text(h)
  it('opens once everything before it is complete, with a summary you can change', () => {
    expect(h).toContain('data-step="start"')
    expect(t).toContain(STEP_HELP.start)
    expect(t).toContain('Support answers')
    expect(t).toContain('Small 1B')
    expect(t).toContain('Balanced')
    expect(h).toContain('aria-label="Change: Student"')
    expect(t).toContain('Create and show the command')
  })
  it('offers this server\'s GPU as coming next, disabled, and a rented GPU as the way now', () => {
    const where = h.match(/<input[^>]*name="where"[^>]*>/g)!
    const host = where.find((w) => w.includes('value="host"'))!
    expect(host).toContain('disabled=""')
    expect(host).not.toContain('checked=""')
    expect(where.find((w) => w.includes('value="remote"'))).toContain('checked=""')
    expect(t).toContain("This server's GPU")
    expect(t).toContain('Coming next')
    expect(t).toContain('A GPU you rent or own')
  })
  it('is honest that the data leaves this server, hedges the cost and prints no price table', () => {
    expect(t).toContain(LEAVES_NOTE)
    expect(t).toContain(COST_HINT)
    expect(t).not.toMatch(/[$€£]\s?\d|\d\s?(\/|per) ?(hr|hour)/i)
  })
  it('asks for no override for public data', () => {
    expect(has(h, 'override')).toBe(false)
    expect(h).not.toMatch(/disabled=""[^>]*data-testid="create-job"/)
    expect(h).not.toMatch(/data-testid="create-job"[^>]*disabled=""/)
  })
  const priv = { distills: [dj({ locality: 'private' })], initial: full }
  it('private data: the override box shows the exact phrase and keeps Create off until it is typed', () => {
    const p = render(`${base}?step=start`, priv)
    expect(has(p, 'override')).toBe(true)
    expect(has(p, 'override-input')).toBe(true)
    expect(text(p)).toContain('send private data to a rented machine')
    expect(text(p)).toContain('Not confirmed')
    expect(p).toMatch(/<button[^>]*disabled=""[^>]*data-testid="create-job"/)
  })
  it('private data: a typed phrase confirms it and Create opens', () => {
    const p = render(`${base}?step=start`, { ...priv, initial: { ...full, typed: info.override_phrase } })
    expect(text(p)).toContain('Confirmed')
    expect(p).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="create-job"/)
  })
  it('private data: a wrong phrase stays unconfirmed and marks the input invalid', () => {
    const p = render(`${base}?step=start`, { ...priv, initial: { ...full, typed: 'send it' } })
    expect(text(p)).toContain('Not confirmed')
    expect(p).toMatch(/<input[^>]*aria-invalid="true"[^>]*data-testid="override-input"|data-testid="override-input"[^>]*aria-invalid="true"/)
    expect(p).toMatch(/<button[^>]*disabled=""[^>]*data-testid="create-job"/)
  })
  it('the override box on its own shows a server refusal', () => {
    const o = renderToStaticMarkup(<Override phrase="p" typed="" onChange={() => {}} error="The confirmation does not match." />)
    expect(o).toContain('data-testid="field-error"')
    expect(text(o)).toContain('The confirmation does not match.')
  })
  it('says why Create is off when another job is open', () => {
    const b = render(`${base}?step=start`, { initial: full, jobs: [open] })
    expect(has(b, 'open-job-note')).toBe(true)
    expect(text(b)).toContain('Only one fine-tune can be open at a time')
    expect(b).toMatch(/<button[^>]*disabled=""[^>]*data-testid="create-job"/)
  })
})

describe('the assistant picker', () => {
  const options = (h: string) => [...h.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]).filter(Boolean)
  const t = (o = {}) => render(`${base}?step=test`, o)
  it('offers only real, visible, chat-capable assistants, and says why the others are left out', () => {
    const h = t()
    expect(options(h)).toEqual(['assistant', 'cloud-assistant'])
    const r = text(h)
    expect(has(h, 'assistant-reasons')).toBe(true)
    expect(r).toMatch(/Local base\s*:\s*A plain model, not an assistant/)
    expect(r).toMatch(/Old tuned\s*:\s*Hidden/)
  })
  it('for private data lists only assistants on a local base, with the reason for the others', () => {
    const h = t({ distills: [dj({ locality: 'private' })] })
    expect(options(h)).toEqual(['assistant'])
    expect(text(h)).toMatch(/Cloud assistant\s*:\s*Not local/)
    expect(text(h)).toContain('the test questions would go to a hosted model')
  })
  it('says so when private data leaves no assistant to choose', () => {
    const h = t({ distills: [dj({ locality: 'private' })] })
    expect(has(h, 'no-usable-assistant')).toBe(false)
    const none = renderToStaticMarkup(<AssistantPick picks={[{ m: { id: 'c', name: 'C' } as unknown as Model, why: 'Not local: x' }]} value="" onChange={() => {}} priv />)
    expect(none).toContain('data-testid="no-usable-assistant"')
    expect(text(none)).toContain('this data is private')
  })
  it('an assistant chosen for public data is dropped when the data is private, and the step asks again', () => {
    expect(render(`${base}?step=start`, { distills: [dj({ locality: 'private' })], initial: { assistant: 'cloud-assistant', typed: info.override_phrase } })).toContain('data-step="test"')
    expect(render(`${base}?step=start`, { initial: { assistant: 'cloud-assistant' } })).toContain('data-step="start"')
  })
  it('a refused eval set is shown where it was chosen', () => {
    const e = renderToStaticMarkup(<MemoryRouter><SetPick sets={[set({})]} value="set1" onChange={() => {}} error="Test question 3 has no required facts." /></MemoryRouter>)
    expect(e).toContain('data-testid="field-error"')
    expect(text(e)).toContain('Test question 3 has no required facts.')
  })
})
