// Admin > Improvement > Add target: a page in five steps. What to improve, its questions, the rule that keeps or rolls
// back, the models, then the spending limit and a review. One request creates the target with its settings; no round
// starts here.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ArrowLeft, ArrowRight, Bot, FileText, ListChecks, Loader2, Lock, Scale, Target, TriangleAlert, Users, Wallet, type LucideIcon } from 'lucide-react'
import { api, ApiError } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Select } from '@/ui/Select'
import { StepHeader } from '@/features/cowork/wizard/ui'
import { Stepper } from '@/features/cowork/wizard/Stepper'
import { enc } from './api'
import { localProblems, MEASURE_LABEL, MEASURES, pointsText, presetOf, roundAnswers, type NewTarget, type Settings, type TargetRow } from './improvement'
import {
  baseOf, chatModels, Chip, Choice, type FieldErrors, IconTile, JudgeCheckBox, modelName, modelOptions, ModelSettings, Param, Problem, RuleSettings, RunModelField, SetChooser, SpendSettings, SplitExplainer, useSetChoices,
} from './ImproveFields'
import { Btn, Loading } from './ui'

const TARGETS = ['admin', 'improver', 'targets']
const BASE = '/api/v1/improver'

export const STEPS = ['what', 'questions', 'rule', 'models', 'review'] as const
export type Step = (typeof STEPS)[number]
const LABEL: Record<Step, string> = { what: 'What to improve', questions: 'Questions', rule: 'Keep or roll back', models: 'Models', review: 'Spend and review' }
const ICON: Record<Step, LucideIcon> = { what: Target, questions: ListChecks, rule: Scale, models: Bot, review: Wallet }

/** Which step shows a field the server refuses. */
export const STEP_OF_FIELD: Record<string, Step> = { kind: 'what', ref: 'what', run_model: 'what', set_id: 'questions', measures: 'rule', judge_model: 'models', improver_model: 'models', models_allowed: 'models', spend_limit: 'review' }

type Kind = 'assistant' | 'cowork'

export function NewTargetPage() {
  const nav = useNavigate()
  const qc = useQueryClient()
  const [search, setSearch] = useSearchParams()
  const models = useModels()
  const targets = useQuery({ queryKey: TARGETS, queryFn: () => api<TargetRow[]>(`${BASE}/targets`) })
  const sets = useSetChoices()

  // ponytail: the choices live here only: a reload starts over at step 1; keep them in sessionStorage if that bites
  const [kind, setKind] = useState<Kind>('assistant')
  const [pickedRef, setRef] = useState('')
  const [pickedRun, setRunModel] = useState('')
  const [pickedSet, setSetId] = useState('')
  // only what was changed: the rest stays the server's default for what is chosen
  const [changed, setChanged] = useState<Partial<Settings>>({})
  const [editingSet, setEditingSet] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [failed, setFailed] = useState('')
  const [busy, setBusy] = useState(false)

  const cowork = kind === 'cowork'
  const chat = chatModels(models.data)
  const assistants = chat.filter(baseOf)
  const taken = new Map(targets.data?.map((t) => [t.kind === 'cowork' ? '' : t.ref, t.id]))
  const coworkTaken = targets.data?.find((t) => t.kind === 'cowork')?.id
  const ref = pickedRef || assistants.find((m) => !taken.has(m.id))?.id || ''
  const runModel = pickedRun || assistants[0]?.id || chat[0]?.id || ''

  const start = useQuery({
    // the Cowork prompt's default judge follows what runs its tasks
    queryKey: ['admin', 'improver', 'new', kind, cowork ? runModel : ref],
    queryFn: () => api<NewTarget>(`${BASE}/new?kind=${kind}&ref=${enc(cowork ? '' : ref)}${cowork ? `&run_model=${enc(runModel)}` : ''}`),
    enabled: cowork || !!ref,
  })
  const defaults = start.data?.settings
  const settings: Settings | undefined = defaults && { ...defaults, ...changed }
  const setSettings = (next: Settings) => {
    const diff: Partial<Settings> = {}
    for (const k of Object.keys(next) as (keyof Settings)[]) if (JSON.stringify(next[k]) !== JSON.stringify(defaults?.[k])) Object.assign(diff, { [k]: next[k] })
    setChanged(diff)
    setErrors({})
    setFailed('')
  }
  // never a set a round cannot measure on, whether picked or preselected
  const usable = sets.data?.filter((s) => !s.problem) ?? []
  const set = usable.find((s) => s.id === pickedSet) ?? usable[0]

  const chosen = cowork ? runModel : ref
  const model = models.data?.find((m) => m.id === chosen)
  // what the server would refuse is said on the Models step, and no later step opens until it fits
  const clash = settings ? localProblems(settings, !!model?.local, start.data!.default_judge, chat) : {}
  // its own query: the settings above must not reload when another set is picked
  const cost = useQuery({
    queryKey: ['admin', 'improver', 'cost', kind, chosen, set?.id],
    queryFn: () => api<NewTarget>(`${BASE}/new?kind=${kind}&ref=${enc(cowork ? '' : ref)}${cowork ? `&run_model=${enc(runModel)}` : ''}&set_id=${enc(set!.id)}`),
    enabled: !!set && !!chosen,
  })
  const answers = set ? roundAnswers(set) : 0
  const whatMissing = cowork
    ? coworkTaken ? 'There is already a target for the Cowork prompt.' : !runModel ? 'Choose what runs the tasks.' : ''
    : !ref ? 'Choose an assistant.' : taken.has(ref) ? 'This assistant is already a target.' : ''
  const missing: Record<Step, string> = {
    what: whatMissing || (!settings ? 'Loading…' : ''),
    questions: editingSet ? 'Save or cancel the questions first.' : !set ? 'Choose an eval set that can be used.' : '',
    rule: '',
    models: !cowork && settings && !settings.models_allowed.length ? 'Allow at least one model.' : Object.keys(clash).length ? 'These model choices would not run: see the note in red.' : '',
    review: settings && start.data && settings.spend_limit < start.data.min_spend_limit ? `The spending limit is at least ${start.data.min_spend_limit.toLocaleString('en-US')} tokens.` : '',
  }
  const reachable = (s: Step) => STEPS.slice(0, STEPS.indexOf(s)).every((x) => !missing[x])
  const wanted = STEPS.find((s) => s === search.get('step')) ?? 'what'
  // an open question editor holds typed work: nothing (a step, the browser's Back) takes the page away from it
  const step = editingSet ? 'questions' : reachable(wanted) ? wanted : (STEPS.find((s) => missing[s]) ?? 'what')
  const at = STEPS.indexOf(step)

  const top = useRef<HTMLDivElement>(null)
  const go = (to: Step) => setSearch({ step: to })
  const shown = useRef(step)
  useEffect(() => {
    if (shown.current === step) return
    shown.current = step
    top.current?.scrollIntoView({ block: 'start' })
    top.current?.querySelector<HTMLElement>('[data-step-title]')?.focus({ preventScroll: true })
  }, [step])

  const create = async () => {
    if (!settings || !set) return
    setBusy(true)
    setFailed('')
    setErrors({})
    try {
      const body = cowork ? { kind, set_id: set.id, run_model: runModel, settings: { ...settings, run_model: runModel } } : { kind, ref, set_id: set.id, settings }
      const { id } = await api<{ id: string }>(`${BASE}/targets`, { method: 'POST', json: body })
      await qc.invalidateQueries({ queryKey: TARGETS })
      nav(`/admin/improvement/${id}`)
    } catch (e) {
      const field = e instanceof ApiError ? e.field : undefined
      const to = field ? STEP_OF_FIELD[field] : undefined
      if (field && to) {
        setErrors({ [field]: (e as Error).message })
        go(to)
      } else setFailed((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const loading = models.isLoading || targets.isLoading
  return (
    <div ref={top} className="mx-auto flex min-h-full w-full max-w-6xl flex-col" data-testid="new-target-page" data-step={step}>
      <div className="flex-1 space-y-5 p-4 sm:p-6">
        <p className="text-sm text-muted">
          <Link to="/admin/improvement" className="hover:text-fg hover:underline">
            Improvement
          </Link>{' '}
          / Add target
        </p>
        <Stepper steps={[...STEPS]} current={step} done={(s) => !missing[s]} reachable={(s) => !editingSet && reachable(s)} onGo={go} labels={LABEL} icons={ICON} name="Steps of the new target" />
        <p className="text-xs text-muted sm:hidden" aria-hidden>
          Step {at + 1} of {STEPS.length}: {LABEL[step]}
        </p>

        {loading ? (
          <Loading q={{ isLoading: true, error: null }} />
        ) : (
          <div key={step} className="animate-fade-up space-y-5" data-testid={`panel-${step}`}>
            {step === 'what' && (
              <>
                <StepHeader title="What should get better?">One target is one thing Kera may rewrite, measured on your own questions.</StepHeader>
                <div role="radiogroup" aria-label="What to improve" className="grid gap-3 sm:grid-cols-2">
                  <Choice name="kind" value="assistant" checked={!cowork} onSelect={() => (setKind('assistant'), setChanged({}), setErrors({}))} icon={Bot} title="An assistant">
                    Its instructions, base model and reasoning effort can change.
                  </Choice>
                  <Choice name="kind" value="cowork" checked={cowork} onSelect={() => (setKind('cowork'), setChanged({}), setErrors({}))} icon={Users} tone="ok" title="The Cowork prompt">
                    The instructions every Cowork task of every user gets.
                  </Choice>
                </div>

                {cowork ? (
                  <>
                    <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink">
                      <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                      <span>These instructions are part of every Cowork task of every user. A version that is kept changes all of them.</span>
                    </p>
                    {coworkTaken && (
                      <p className="text-sm">
                        There is already a target for it. <Link to={`/admin/improvement/${coworkTaken}`} className="underline">Open it</Link>
                      </p>
                    )}
                    <RunModelField value={runModel} onChange={(v) => (setRunModel(v), setErrors({}))} models={chat} error={errors.run_model} />
                  </>
                ) : (
                  <Param icon={Bot} title="Assistant" about="A model with a base model. Create one under Workspace > Models if it is not listed." error={errors.ref}>
                    <Select
                      aria-label="Assistant"
                      data-testid="target-ref"
                      value={ref}
                      placeholder={assistants.length ? 'Choose an assistant' : 'There are no assistants yet'}
                      disabled={!assistants.length}
                      onChange={(v) => (setRef(v), setChanged(({ models_allowed: _, ...rest }) => rest), setErrors({}))}
                      options={modelOptions(assistants).map((o) => (taken.has(o.value) ? { ...o, disabled: true, description: 'Already a target' } : o))}
                    />
                  </Param>
                )}

                {(cowork ? !coworkTaken : !!ref) && (
                  <>
                    <Loading q={start} />
                    {start.data && (
                      <dl className="grid gap-3 sm:grid-cols-3" data-testid="target-facts">
                        {!cowork && <Fact label="Base model">{modelName(models.data, start.data.model)}</Fact>}
                        {!cowork && <Fact label="Reasoning effort">{start.data.effort || 'Not set (model default)'}</Fact>}
                        <Fact label="Config file">
                          {start.data.managed ? (
                            <>
                              <Chip icon={Lock} tone="warn">Managed</Chip> Kera never writes it: a kept version is shown for you to copy.
                            </>
                          ) : (
                            <>
                              <Chip icon={FileText}>Not managed</Chip> A kept version is written by Kera.
                            </>
                          )}
                        </Fact>
                      </dl>
                    )}
                  </>
                )}
                {model?.local && (
                  <p className="text-sm text-muted" data-testid="local-note">
                    This runs on a local model, so the judge, the improver and any allowed model must be local too: its answers do not leave your server.
                  </p>
                )}
              </>
            )}

            {step === 'questions' && (
              <>
                <StepHeader title="Which questions say what a good answer is?">An eval set: questions, reference answers and the facts a right answer must contain.</StepHeader>
                {!editingSet && <SplitExplainer />}
                <SetChooser value={set?.id ?? ''} onChange={(id) => (setSetId(id), setErrors({}))} error={errors.set_id} onEditing={setEditingSet} />
              </>
            )}

            {step === 'rule' && settings && defaults && (
              <>
                <StepHeader title="When is a new version kept?">Four checks, in this order, with no judgement of the improver in them. The defaults suit a first target.</StepHeader>
                <RuleSettings value={settings.measures} onChange={(measures) => setSettings({ ...settings, measures })} defaults={defaults.measures} test={set?.test ?? 0} error={errors.measures} />
              </>
            )}

            {step === 'models' && settings && (
              <>
                <StepHeader title="Which models do the work?">Automatic uses the task model (Settings &gt; Tasks), else the base model of what is measured, so one model is enough. The judge receives every answer, and the improver the instructions and dev answers: if they are hosted, that text leaves your server.</StepHeader>
                <ModelSettings value={settings} onChange={setSettings} models={chat} cowork={cowork} errors={{ ...clash, ...errors }} judgeCheck={<JudgeCheckBox setId={set?.id} judge={settings.judge_model || start.data?.default_judge} />} />
              </>
            )}

            {step === 'review' && settings && defaults && set && (
              <>
                <StepHeader title="Set a limit, then review">Adding the target starts no round and spends nothing. You start rounds on the target's page.</StepHeader>
                <SpendSettings value={settings.spend_limit} onChange={(spend_limit) => setSettings({ ...settings, spend_limit })} min={start.data!.min_spend_limit} error={errors.spend_limit} answers={answers} need={answers * (cost.data?.tokens_per_answer ?? 0)} />
                <div className="grid gap-3 md:grid-cols-2" data-testid="review">
                  <Review step="what" go={go}>
                    <b>{cowork ? 'The Cowork prompt' : modelName(models.data, ref)}</b>
                    <br />
                    {cowork ? `Tasks run with ${modelName(models.data, runModel)}.` : `Base model ${modelName(models.data, start.data!.model)}.`}
                  </Review>
                  <Review step="questions" go={go}>
                    <b>{set.name}</b>
                    <br />
                    {set.dev} dev and {set.test} held-out questions.
                  </Review>
                  <Review step="rule" go={go}>
                    <b className="capitalize">{presetOf(settings.measures, defaults.measures)}</b>
                    <ul>
                      {MEASURES.map((m) => {
                        const v = settings.measures[m]
                        const bar = v.max ?? v.min
                        return (
                          <li key={m}>
                            {MEASURE_LABEL[m]}: noise {v.noise}, tolerance {v.tolerance}
                            {m === 'tokens' && ' (%)'}
                            {bar != null && `, objective ${bar}`}
                          </li>
                        )
                      })}
                    </ul>
                    <span className="text-muted">A judge grade gain above {settings.measures.judge.noise} points is {pointsText(settings.measures.judge.noise, set.test)}.</span>
                  </Review>
                  <Review step="models" go={go}>
                    Judge: {settings.judge_model ? modelName(models.data, settings.judge_model) : 'automatic'}
                    <br />
                    Improver: {settings.improver_model ? modelName(models.data, settings.improver_model) : 'automatic'}
                    {!cowork && (
                      <>
                        <br />
                        May use: {settings.models_allowed.map((id) => modelName(models.data, id)).join(', ')}
                      </>
                    )}
                  </Review>
                </div>
                <p className="rounded-xl bg-surface-2 p-3 text-sm" data-testid="data-warning">
                  When you start a round, the questions are asked as your account: answers can use your knowledge access, connected apps and earlier chats, and the judge and improver models receive text from them.
                </p>
              </>
            )}
          </div>
        )}
      </div>

      <footer className={cx('sticky bottom-0 z-20 border-t border-line bg-bg', editingSet && 'hidden')}>
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6">
          {at > 0 ? (
            <Btn onClick={() => go(STEPS[at - 1])} data-testid="wizard-back">
              <ArrowLeft size={15} aria-hidden /> Back
            </Btn>
          ) : (
            <Link to="/admin/improvement" className="rounded-lg px-3 py-1.5 text-sm font-medium text-muted hover:bg-surface-2 hover:text-fg">
              Cancel
            </Link>
          )}
          <div className="min-w-0 flex-1 text-right text-xs" role="status">
            {failed ? <Problem>{failed}</Problem> : <span className="text-muted">{missing[step]}</span>}
          </div>
          {step === 'review' ? (
            <Btn variant="primary" disabled={busy || !!missing.review || !set || !settings} onClick={() => void create()} data-testid="create-target">
              {busy && <Loader2 size={15} className="animate-spin" aria-hidden />} Add target
            </Btn>
          ) : (
            <Btn variant="primary" disabled={!!missing[step]} onClick={() => go(STEPS[at + 1])} data-testid="wizard-next">
              Next <ArrowRight size={15} aria-hidden />
            </Btn>
          )}
        </div>
      </footer>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="mt-1 text-sm [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

function Review({ step, go, children }: { step: Step; go: (s: Step) => void; children: ReactNode }) {
  return (
    <section className="flex gap-3 rounded-2xl border border-line bg-surface p-4" aria-label={LABEL[step]}>
      <IconTile icon={ICON[step]} />
      <div className="min-w-0 flex-1 text-sm leading-relaxed [overflow-wrap:anywhere]">
        <div className="flex items-start gap-2">
          <h4 className="min-w-0 flex-1 text-xs font-medium text-muted">{LABEL[step]}</h4>
          <button type="button" className="text-xs font-medium text-link hover:underline" onClick={() => go(step)} aria-label={`Change: ${LABEL[step]}`}>
            Change
          </button>
        </div>
        {children}
      </div>
    </section>
  )
}
