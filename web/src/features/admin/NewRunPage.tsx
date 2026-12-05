// Admin > Evals > New run: which questions, which assistants or models (one run each), how many passes, whether to grade.
import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Bot, Check, FlaskConical, Gavel, ListChecks, Lock, Play, Repeat, Search, TriangleAlert } from 'lucide-react'
import { api } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Select } from '@/ui/Select'
import { enc } from './api'
import { RUNS, SETS } from './EvalRun'
import { type EvalRun, plannedCalls, toggle } from './evals'
import { baseOf, chatModels, Chip, modelName, modelOptions, Param, Problem, useSetChoices } from './ImproveFields'
import type { SetChoice } from './improvement'
import { attempt, Btn, Card, inputCls, Loading, Page } from './ui'

/** A run scores every answer against its required facts, so every question needs some. */
export const runnable = (s: Pick<SetChoice, 'questions' | 'with_facts'>) => s.questions > 0 && s.with_facts === s.questions

export function NewRunPage() {
  const nav = useNavigate()
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const sets = useSetChoices()
  const models = useModels()
  const chat = useMemo(() => chatModels(models.data), [models.data])
  const [chosen, setChosen] = useState(params.get('set') ?? '')
  const [picked, setPicked] = useState<string[]>([])
  const [find, setFind] = useState('')
  const [repeats, setRepeats] = useState(1)
  const [judge, setJudge] = useState(false)
  const [judgeModel, setJudgeModel] = useState('')
  const [busy, setBusy] = useState(false)

  const set = sets.data?.find((s) => s.id === chosen && runnable(s)) ?? sets.data?.find(runnable)
  const per = plannedCalls(set?.questions ?? 0, repeats, judge)
  const answers = per.answers * picked.length
  const judges = per.judges * picked.length
  const clash = judge && !!judgeModel && picked.includes(judgeModel)
  const needle = find.trim().toLowerCase()
  const listed = chat.filter((m) => !needle || `${m.name} ${m.id}`.toLowerCase().includes(needle))
  const assistants = listed.filter((m) => baseOf(m))
  const plain = listed.filter((m) => !baseOf(m))

  const start = async () => {
    if (!set) return
    setBusy(true)
    const ids: string[] = []
    await attempt(
      async () => {
        for (const model_id of picked) ids.push((await api<EvalRun>('/api/v1/evals/runs', { method: 'POST', json: { set_id: set.id, model_id, repeats, judge, judge_model: judge ? judgeModel : '' } })).id)
      },
      picked.length > 1 ? `${picked.length} runs queued` : 'Run started',
    )
    setBusy(false)
    if (ids.length) {
      await Promise.all([qc.invalidateQueries({ queryKey: RUNS }), qc.invalidateQueries({ queryKey: SETS })])
      nav(ids.length === 1 ? `/admin/evals/run/${enc(ids[0])}` : '/admin/evals')
    }
  }

  return (
    <Page
      title="New eval run"
      actions={
        <Link to="/admin/evals" className="text-sm text-muted hover:text-fg">
          ← All evals
        </Link>
      }
    >
      <p className="-mt-2 max-w-3xl text-sm text-muted">A run asks every question of one assistant or model, the way an API client would, and scores each answer. Pick several and each gets its own run, so you can compare them afterwards.</p>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="space-y-4">
          <Param icon={ListChecks} title="Questions" about="The set to ask. Only sets whose questions all have required facts can be run.">
            <Loading q={sets} />
            {sets.data && !sets.data.length && (
              <p className="text-sm text-muted">
                There is no question set yet. <Link to="/admin/evals" className="underline">Write one</Link> on the Evals page.
              </p>
            )}
            <ul className="grid gap-3 md:grid-cols-2" role="radiogroup" aria-label="Question set">
              {sets.data?.map((s) => {
                const ok = runnable(s)
                const on = set?.id === s.id
                return (
                  <li key={s.id} data-testid="run-set-choice" className={cx('flex flex-col gap-2 rounded-xl border p-3.5', on ? 'border-accent bg-accent-soft' : 'border-line bg-surface')}>
                    <label className={cx('flex items-start gap-2.5', ok ? 'cursor-pointer' : 'cursor-not-allowed opacity-70')}>
                      <input type="radio" name="run-set" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={on} disabled={!ok} onChange={() => setChosen(s.id)} />
                      <span className="min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere]">{s.name}</span>
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      <Chip icon={ListChecks}>{s.questions} questions</Chip>
                      {!!s.dev && (
                        <Chip icon={FlaskConical} tone="accent">
                          {s.dev} dev
                        </Chip>
                      )}
                      {!!s.test && (
                        <Chip icon={Lock} tone="ok">
                          {s.test} held-out
                        </Chip>
                      )}
                    </div>
                    {!ok && (
                      <p className="flex gap-1.5 text-xs text-warn-ink">
                        <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
                        {s.with_facts ? `${s.questions - s.with_facts} of ${s.questions} questions have no required facts.` : 'No question has required facts.'}{' '}
                        <Link to={`/admin/evals/set/${enc(s.id)}`} className="underline">
                          Open it
                        </Link>
                      </p>
                    )}
                  </li>
                )
              })}
            </ul>
          </Param>

          <Param icon={Bot} tone="ok" title="Assistants and models" about="What to test. Each one you tick gets its own run with its own prompt, knowledge and tools; tools that may change things are not offered.">
            <div className="relative max-w-sm">
              <Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input className={cx(inputCls, 'pl-9')} type="search" placeholder="Search" aria-label="Search assistants and models" value={find} onChange={(e) => setFind(e.target.value)} />
            </div>
            <Loading q={models} />
            <ModelGroup title="Assistants" list={assistants} picked={picked} models={chat} onToggle={(id) => setPicked(toggle(picked, id))} />
            <ModelGroup title="Models" list={plain} picked={picked} models={chat} onToggle={(id) => setPicked(toggle(picked, id))} />
            {!!models.data && !listed.length && <p className="text-sm text-muted">Nothing matches.</p>}
          </Param>

          <Param icon={Repeat} tone="warn" title="Passes" about="How often each question is asked. Answers vary from one try to the next: with 12 questions two passes of the same assistant routinely differ by 6 to 8 points, so use more than one when you compare.">
            <div className="inline-flex overflow-hidden rounded-lg border border-line" role="radiogroup" aria-label="Passes per question">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" role="radio" aria-checked={repeats === n} onClick={() => setRepeats(n)} className={cx('w-11 py-1.5 text-sm font-medium tabular-nums transition-colors', repeats === n ? 'bg-accent text-white' : 'bg-surface hover:bg-surface-2', n > 1 && 'border-l border-line')}>
                  {n}
                </button>
              ))}
            </div>
          </Param>

          <Param icon={Gavel} tone="accent" title="Grading" about="Without a judge, answers are only checked for the required facts. A judge model also grades each answer 0 to 2 and flags invented details.">
            <label className="inline-flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={judge} onChange={(e) => setJudge(e.target.checked)} className="size-4 accent-[var(--accent)]" data-testid="run-judge" />
              Grade each answer with a judge model
            </label>
            {judge && (
              <div className="space-y-1.5">
                <Select
                  value={judgeModel}
                  onChange={setJudgeModel}
                  aria-label="Judge model"
                  data-testid="run-judge-model"
                  options={[{ value: '', label: 'Automatic', description: 'The task model (Settings > Tasks); a local one when a model under test is local' }, ...modelOptions(chat)]}
                />
                <p className="text-xs text-muted">The judge is sent every question, reference answer and answer, so a hosted judge sees them. Use a different model from the ones under test.</p>
                <Problem>{clash ? `${modelName(chat, judgeModel)} is also under test; a model grades itself kindly.` : ''}</Problem>
              </div>
            )}
          </Param>
        </div>

        <aside className="space-y-3 lg:sticky lg:top-4" data-testid="run-summary">
          <Card title="This run">
            <dl className="space-y-3 p-4 text-sm">
              <Row label="Questions" value={set ? `${set.questions} in ${set.name}` : 'none chosen'} />
              <Row label="Testing" value={picked.length ? picked.map((id) => modelName(chat, id)).join(', ') : 'nothing ticked yet'} />
              <Row label="Passes" value={String(repeats)} />
              <Row label="Grading" value={judge ? (judgeModel ? modelName(chat, judgeModel) : 'Automatic judge') : 'Required facts only'} />
            </dl>
            <p className="mx-4 mb-4 rounded-lg bg-surface-2 p-3 text-sm" data-testid="call-note">
              {picked.length ? (
                <>
                  <b>{picked.length}</b> {picked.length === 1 ? 'run' : 'runs'}, <b>{answers}</b> answers
                  {judge && (
                    <>
                      {' '}
                      and <b>{judges}</b> judge grades
                    </>
                  )}
                  . Only one run executes at a time; the others wait.
                </>
              ) : (
                'Tick at least one assistant or model to see what this will take.'
              )}
            </p>
            <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
              <Btn onClick={() => nav('/admin/evals')}>Cancel</Btn>
              <Btn variant="primary" disabled={busy || !set || !picked.length} onClick={() => void start()} data-testid="start-run">
                <Play size={15} /> {picked.length > 1 ? `Start ${picked.length} runs` : 'Start run'}
              </Btn>
            </div>
          </Card>
        </aside>
      </div>
    </Page>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{value}</dd>
    </div>
  )
}

function ModelGroup({ title, list, picked, models, onToggle }: { title: string; list: ReturnType<typeof chatModels>; picked: string[]; models: ReturnType<typeof chatModels>; onToggle: (id: string) => void }) {
  if (!list.length) return null
  return (
    <div className="space-y-2" role="group" aria-label={title}>
      <h5 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
        {title} <span className="tabular-nums">({list.length})</span>
      </h5>
      <ul className="grid gap-2 md:grid-cols-2">
        {list.map((m) => {
          const base = baseOf(m)
          return (
            <li key={m.id}>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-surface p-3 transition-colors has-[:checked]:border-accent has-[:checked]:bg-accent-soft" data-testid="run-model-choice">
                <input type="checkbox" className="peer sr-only" checked={picked.includes(m.id)} onChange={() => onToggle(m.id)} />
                <span aria-hidden className="mt-0.5 grid size-4 shrink-0 place-items-center rounded border border-line bg-surface text-white peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40">
                  <Check size={11} strokeWidth={3.5} className={picked.includes(m.id) ? '' : 'invisible'} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium leading-snug [overflow-wrap:anywhere]">{m.name || m.id}</span>
                  <span className="mt-1 flex flex-wrap gap-1.5">
                    {base && <Chip>on {modelName(models, base)}</Chip>}
                    {m.local && <Chip tone="ok">Runs on this server</Chip>}
                  </span>
                </span>
              </label>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
