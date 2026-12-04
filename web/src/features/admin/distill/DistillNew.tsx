// Admin > Distillation > New: four steps. Questions, teacher, quality, then a review that starts the job.
// The same pattern as the page that adds an improvement target: a step opens once every step before it is complete,
// the address carries ?step=, and a field the server refuses sends you back to the step that shows it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ArrowLeft, ArrowRight, Ban, FileUp, FlaskConical, Globe, GraduationCap, Layers, ListChecks, Loader2, Lock, Rocket, Scissors, ShieldAlert, SlidersHorizontal, TriangleAlert, Users, Wallet, Zap, ClipboardPaste, type LucideIcon } from 'lucide-react'
import { api, ApiError } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Select } from '@/ui/Select'
import { toast } from '@/stores/toast'
import { Block, StepHeader } from '@/features/cowork/wizard/ui'
import { Stepper } from '@/features/cowork/wizard/Stepper'
import { baseOf, chatModels, Chip, Choice, type FieldErrors, IconTile, modelName, modelOptions, Param, Problem, useSetChoices } from '../ImproveFields'
import { Btn, inputCls, Loading } from '../ui'
import { Glossary } from './Glossary'
import {
  BASE, buildBody, checkImport, defaultName, isPrivate, JOBS, localClash, lowExamples, makeGuard, minSpend, missingFor, openJob, sentence, spendCaption, num, pasteQuestions, questionCount, reachable, STEP_LABEL, STEPS, stepOfField, stepToShow, tokensText, usableSet,
  type Draft, type Job, type Locality, type NewInfo, type Settings, type SourceKind, type Step,
} from './distill'
import { IMPORT_GLOSSARY, IMPORT_HELP, IMPORT_PRIVATE_NOTE, LEARNS, LEARNS_IMPORT, PRIVATE_NOTE, STEP_HELP } from './help'

const ICON: Record<Step, LucideIcon> = { questions: ListChecks, teacher: GraduationCap, quality: SlidersHorizontal, review: Rocket }
// shown until the server's defaults arrive; the wizard waits for them
const FALLBACK: Settings = { parallel: 4, drop_below: 0, spend_limit: 3_000_000, val_percent: 10 }

/** `initial` seeds the choices; the render tests use it to reach the later steps, which a static render cannot click through to. */
export function DistillNew({ initial }: { initial?: Partial<Pick<Draft, 'kind' | 'text' | 'jsonl' | 'declared' | 'teacher' | 'judge'>> } = {}) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const [search, setSearch] = useSearchParams()
  const models = useModels()
  const sets = useSetChoices()
  // the open-job note follows the real state: fresh on every visit, and again when the window is focused or the review opens
  const jobs = useQuery({ queryKey: JOBS, queryFn: () => api<Job[]>(`${BASE}/jobs`), staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' })
  const once = useRef(makeGuard()).current
  const info = useQuery({ queryKey: [...JOBS, 'new'], queryFn: () => api<NewInfo>(`${BASE}/new`) })

  // ponytail: the choices live here only: a reload starts over at step 1; keep them in sessionStorage if that bites
  const [kind, setKind] = useState<SourceKind>(initial?.kind ?? 'set')
  const [pickedSet, setPickedSet] = useState('')
  const [text, setText] = useState(initial?.text ?? '')
  const [jsonl, setJsonl] = useState(initial?.jsonl ?? '')
  const [declared, setDeclared] = useState<Locality>(initial?.declared ?? 'private')
  const [teacher, setTeacher] = useState(initial?.teacher ?? '')
  const [judge, setJudge] = useState(initial?.judge ?? '')
  const [pickedName, setPickedName] = useState<string>()
  const [changed, setChanged] = useState<Partial<Settings>>({})
  const [errors, setErrors] = useState<FieldErrors>({})
  const [failed, setFailed] = useState('')
  const [busy, setBusy] = useState(false)

  const chat = chatModels(models.data)
  const usable = sets.data?.filter(usableSet) ?? []
  const set = kind === 'set' ? (usable.find((s) => s.id === pickedSet) ?? usable[0]) : undefined
  const settings: Settings = { ...(info.data?.settings ?? FALLBACK), ...changed }
  const draft: Draft = { kind, setId: set?.id ?? '', text, jsonl, declared, teacher, judge: kind === 'import' ? '' : judge, name: '', settings }
  const name = pickedName ?? defaultName(draft, set)
  const d: Draft = { ...draft, name }
  const missing = missingFor(d, { set, info: info.data })
  const wanted = search.get('step')
  const step = stepToShow(missing, wanted)
  const at = STEPS.indexOf(step)
  const count = questionCount(d, set)
  const help = kind === 'import' ? IMPORT_HELP : STEP_HELP
  // an import asks no model: its second step says so, and nothing says teacher
  const labels = kind === 'import' ? { ...STEP_LABEL, teacher: 'Models' } : STEP_LABEL
  const glossary = kind === 'import' ? IMPORT_GLOSSARY : undefined
  const busyJob = openJob(jobs.data)

  useEffect(() => {
    if (step === 'review') void jobs.refetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  const top = useRef<HTMLDivElement>(null)
  const go = (to: Step) => setSearch({ step: to })
  const shown = useRef(step)
  useEffect(() => {
    if (shown.current === step) return
    shown.current = step
    top.current?.scrollIntoView({ block: 'start' })
    top.current?.querySelector<HTMLElement>('[data-step-title]')?.focus({ preventScroll: true })
  }, [step])

  // a refused field: scroll to its message and move focus there (its input when it has one), after the step has changed
  useEffect(() => {
    if (!Object.keys(errors).length) return
    const el = top.current?.querySelector<HTMLElement>('[data-testid="field-error"]')
    if (!el) return
    el.scrollIntoView({ block: 'center' })
    const field = el.closest('section, div')?.querySelector<HTMLElement>('input:not([type=radio]):not([type=file]), textarea')
    ;(field ?? Object.assign(el, { tabIndex: -1 })).focus({ preventScroll: true })
  }, [errors, step])

  const touched = () => (setErrors({}), setFailed(''))
  // what was declared for one source must not carry over to another
  const pickKind = (k: SourceKind) => (setKind(k), setDeclared('private'), touched())
  const change = (patch: Partial<Settings>) => (setChanged((c) => ({ ...c, ...patch })), touched())

  const teacherModel = models.data?.find((m) => m.id === teacher)
  const judgeModel = models.data?.find((m) => m.id === judge)
  const clash = localClash(isPrivate(d), kind === 'import' ? undefined : teacherModel, kind === 'import' ? undefined : judgeModel)
  const viaAssistant = isPrivate(d) && kind !== 'import' && !!teacherModel && !!baseOf(teacherModel)

  const create = () => once(createJob)
  const createJob = async () => {
    setBusy(true)
    touched()
    try {
      const job = await api<Job & { removed?: number }>(`${BASE}/jobs`, { method: 'POST', json: buildBody(d) })
      await qc.invalidateQueries({ queryKey: JOBS })
      if (job.removed) toast(`${num(job.removed)} question${job.removed > 1 ? 's' : ''} removed: they match a test question, which must stay unseen.`)
      // an import is created in review with its answers filled: there is nothing to start
      if (job.status === 'draft' && !busyJob) {
        try {
          await api(`${BASE}/jobs/${job.id}/start`, { method: 'POST' })
          await qc.invalidateQueries({ queryKey: JOBS })
        } catch (e) {
          toast(`The job was created but did not start: ${(e as Error).message}`, 'error')
        }
      }
      nav(`/admin/distillation/${job.id}`)
    } catch (e) {
      const field = e instanceof ApiError ? e.field : undefined
      const to = stepOfField(field)
      if (field && to) {
        setErrors({ [field]: sentence((e as Error).message) })
        go(to)
      } else setFailed((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const loading = models.isLoading || info.isLoading || sets.isLoading
  return (
    <div ref={top} className="mx-auto flex min-h-full w-full max-w-6xl flex-col" data-testid="new-distill-page" data-step={step}>
      <div className="flex-1 space-y-5 p-4 sm:p-6">
        <p className="text-sm text-muted">
          <Link to="/admin/distillation" className="hover:text-fg hover:underline">
            Distillation
          </Link>{' '}
          / New
        </p>
        {/* the step icons are at least 32 px on a phone */}
        <div className="max-sm:[&_nav_.place-items-center]:size-8!">
        <Stepper steps={[...STEPS]} current={step} done={(s) => !missing[s]} reachable={(s) => reachable(missing, s)} onGo={go} labels={labels} icons={ICON} name="Steps of the new distillation" />
        </div>
        <p className="text-xs text-muted sm:hidden" aria-hidden>
          Step {at + 1} of {STEPS.length}: {labels[step]}
        </p>

        {loading ? (
          <Loading q={{ isLoading: true, error: null }} />
        ) : info.error ? (
          <Loading q={info} />
        ) : (
          <div key={step} className="animate-fade-up space-y-5" data-testid={`panel-${step}`}>
            {step === 'questions' && (
              <>
                <StepHeader title={kind === 'import' ? 'Which finished answers do you have?' : 'Which questions should the teacher answer?'}>{help.questions}</StepHeader>
                <RowExample kind={kind} />
                <Block title="Where do the questions come from?">
                  <div role="radiogroup" aria-label="Where the questions come from" className="grid gap-3 md:grid-cols-3">
                    <Choice name="source" value="set" checked={kind === 'set'} onSelect={() => pickKind('set')} icon={FlaskConical} title="An eval set">
                      The dev questions of a set you already have. Its held-out questions are never used.
                    </Choice>
                    <Choice name="source" value="paste" checked={kind === 'paste'} onSelect={() => pickKind('paste')} icon={ClipboardPaste} tone="ok" title="Paste a list">
                      One question per line. The teacher writes the answers.
                    </Choice>
                    <Choice name="source" value="import" checked={kind === 'import'} onSelect={() => pickKind('import')} icon={FileUp} tone="warn" title="Import finished answers">
                      You already have question and answer pairs. No teacher is needed.
                    </Choice>
                  </div>
                </Block>

                {kind === 'set' && <SetPick sets={sets.data} value={set?.id ?? ''} onChange={(id) => (setPickedSet(id), touched())} />}
                {kind === 'paste' && (
                  <Block title="Your questions" hint="One per line; blank lines are skipped.">
                    <textarea aria-label="Questions, one per line" data-testid="paste-text" rows={9} className={cx(inputCls, 'font-mono')} value={text} placeholder={'How long do I have to return an item?\nWhat does the premium plan include?'} onChange={(e) => (setText(e.target.value), touched())} />
                    <p className="text-xs text-muted" data-testid="question-count">{pasteQuestions(text).length ? `${num(pasteQuestions(text).length)} questions` : 'No questions yet.'}</p>
                  </Block>
                )}
                {kind === 'import' && <ImportBox value={jsonl} onChange={(v) => (setJsonl(v), touched())} />}

                <Block title="Is this data private?" hint={kind === 'import' ? IMPORT_PRIVATE_NOTE : `${PRIVATE_NOTE} Choose public only when a hosted model may read them.`}>
                  <div role="radiogroup" aria-label="Is this data private?" className="grid gap-3 sm:grid-cols-2">
                    <Choice name="declared" value="private" checked={declared === 'private'} onSelect={() => (setDeclared('private'), touched())} icon={Lock} tone="ok" title="Private (default)">
                      {kind === 'import' ? 'Kept on your server. Safest.' : 'Only local models see the questions. Safest.'}
                    </Choice>
                    <Choice name="declared" value="public" checked={declared === 'public'} onSelect={() => (setDeclared('public'), touched())} icon={Globe} tone="warn" title="Public">
                      {kind === 'import' ? 'May be used with hosted models later.' : 'A hosted model may read it.'}
                    </Choice>
                  </div>
                </Block>
                <Problem>{errors.source ?? errors.set_id ?? errors.text ?? errors.jsonl ?? errors.declared}</Problem>
                <Glossary terms={glossary} />
              </>
            )}

            {step === 'teacher' && (
              <>
                <StepHeader title={kind === 'import' ? 'No model is needed' : 'Who writes the answers?'}>{help.teacher}</StepHeader>
                {kind === 'import' ? (
                  <p className="flex gap-2 rounded-xl bg-surface-2 p-3 text-sm" data-testid="no-teacher">
                    <Ban size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>The answers are already in your file, so no model is used and nothing is asked of one. There is nothing to choose here: go on to the next step.</span>
                  </p>
                ) : (
                  <Param icon={GraduationCap} title="Teacher" about="A model, or an assistant, which then also uses its knowledge and read-only tools. Pick the strongest one you are happy to pay for." error={errors.teacher_model ?? clash.teacher}>
                    <Select aria-label="Teacher" data-testid="teacher-model" aria-invalid={!!errors.teacher_model} value={teacher} placeholder="Choose a model or assistant" onChange={(v) => (setTeacher(v), touched())} options={modelOptions(chat)} />
                  </Param>
                )}
                {kind !== 'import' && (
                  <>
                <Param icon={ShieldAlert} tone="ok" title="Judge (optional)" about="Grades each answer against the reference answer, so weak ones can be dropped for you. Questions without a reference answer are not graded. Without a judge you decide by hand." error={errors.judge_model ?? clash.judge}>
                  <Select aria-label="Judge" data-testid="judge-model" aria-invalid={!!errors.judge_model} value={judge} onChange={(v) => (setJudge(v), touched())} options={[{ value: '', label: 'No judge: I review by hand' }, ...modelOptions(chat)]} />
                  {!!info.data?.default_judge && !judge && (
                    <Btn variant="ghost" onClick={() => (setJudge(info.data!.default_judge), touched())}>
                      Use the suggested judge: {modelName(models.data, info.data.default_judge)}
                    </Btn>
                  )}
                </Param>
                  </>
                )}
                {viaAssistant && (
                  <p role="note" className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="assistant-warning">
                    <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>This job is private and the teacher is an assistant. Its base model must be local, and the assistant may also run its own tools (search, web) on each question. Pick a plain local model if the questions must not reach those tools.</span>
                  </p>
                )}
                {isPrivate(d) && kind !== 'import' && (
                  <p className="flex gap-2 text-sm text-muted" data-testid="local-note">
                    <Lock size={15} className="mt-0.5 shrink-0" aria-hidden />
                    <span>This job is private, so the questions go only to local models: the teacher and the judge must run on your own server. Models marked "Runs on this server" qualify; the server refuses the others.</span>
                  </p>
                )}
                <Glossary terms={glossary} />
              </>
            )}

            {step === 'quality' && (
              <>
                <StepHeader title="How careful and how big?">{help.quality}</StepHeader>
                <div className="grid gap-3 lg:grid-cols-2">
                  {kind !== 'import' && (
                  <Param icon={Zap} tone="accent" title="Answers at once" about="How many questions the teacher works on together. Higher is faster; hosted providers may then slow you down. Lower is gentler on a local model." error={errors.parallel}>
                    <Range label="Answers at once" value={settings.parallel} min={1} max={8} onChange={(parallel) => change({ parallel })} />
                  </Param>
                  )}
                  <Param icon={Scissors} tone="ok" title="Share kept for checking" about="After you finish, this share of the kept answers is set aside as validation (val), to check later that the student really learned. The rest trains it." error={errors.val_percent}>
                    <Range label="Validation share" value={settings.val_percent} min={0} max={50} unit="%" onChange={(val_percent) => change({ val_percent })} />
                  </Param>
                </div>
                {kind !== 'import' && (
                  <>
                <Param icon={Ban} tone="warn" title="Drop weak answers automatically" about="Only works with a judge and a reference answer. Answers under the bar are dropped for you; you can still bring them back in the review." error={errors.drop_below}>
                  <div role="radiogroup" aria-label="Drop weak answers automatically" className="grid gap-3 sm:grid-cols-3">
                    <Choice name="drop" value="0" checked={settings.drop_below === 0} onSelect={() => change({ drop_below: 0 })} icon={Users} tone="grey" title="Never">
                      Nothing is dropped for you.
                    </Choice>
                    <Choice name="drop" value="1" checked={settings.drop_below === 1} onSelect={() => change({ drop_below: 1 })} icon={ShieldAlert} tone="warn" title="Drop wrong answers">
                      Answers the judge grades wrong.
                    </Choice>
                    <Choice name="drop" value="2" checked={settings.drop_below === 2} onSelect={() => change({ drop_below: 2 })} icon={ShieldAlert} tone="bad" title="Keep only right answers">
                      Wrong and partly right are dropped.
                    </Choice>
                  </div>
                  {settings.drop_below > 0 && !judge && <p className="text-xs text-warn-ink">There is no judge on the Teacher step yet, so nothing would be dropped.</p>}
                </Param>
                <Param icon={Wallet} tone="warn" title="Spending limit" about="The whole job, teacher and judge together, stops when it reaches this many tokens. Answers already written are kept, and you can resume." error={errors.spend_limit ?? errors.settings}>
                  <SpendChoice value={settings.spend_limit} def={info.data?.settings.spend_limit ?? FALLBACK.spend_limit} min={minSpend(info.data)} onChange={(spend_limit) => change({ spend_limit })} />
                </Param>
                  </>
                )}
                {kind === 'import' && <p className="text-xs text-muted" data-testid="import-quality-note">Imported answers are not asked of any model, so there is no parallelism, automatic dropping or spending limit to set.</p>}
                <Glossary terms={glossary} />
              </>
            )}

            {step === 'review' && (
              <>
                <StepHeader title={kind === 'import' ? 'Review and create' : 'Review and start'}>{help.review}</StepHeader>
                <Block title="Name">
                  <input aria-label="Name" data-testid="job-name" className={cx(inputCls, errors.name && 'border-red-500')} value={name} onChange={(e) => (setPickedName(e.target.value), touched())} />
                  <Problem>{errors.name}</Problem>
                </Block>
                {busyJob && (
                  <p role="note" className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="open-job-note">
                    <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>
                      Only one job can be open at a time, and <Link to={`/admin/distillation/${busyJob.id}`} className="font-medium underline">{busyJob.name}</Link> still is.{' '}
                      {kind === 'import' ? 'Finish or delete that job first: imported answers go straight to review, so this one cannot be created while another is open.' : 'You can create this one now as a draft, and start it once that one is finished or cancelled.'}
                    </span>
                  </p>
                )}
                <div className="grid gap-3 md:grid-cols-3" data-testid="review">
                  <Review step="questions" label={labels.questions} go={go}>
                    <b>{kind === 'set' ? (set?.name ?? '') : kind === 'paste' ? 'A pasted list' : 'Imported answers'}</b>
                    <br />
                    {num(count)} question{count === 1 ? '' : 's'}, {isPrivate(d) ? 'private' : 'public'}.
                    {kind === 'import' && checkImport(jsonl).bad === 0 && ' Answers already written.'}
                  </Review>
                  <Review step="teacher" label={labels.teacher} go={go}>
                    {kind === 'import' ? (
                      <>No model is used: the answers are already written.</>
                    ) : (
                      <>
                        Teacher: <b>{modelName(models.data, teacher)}</b>
                        <br />
                        Judge: {judge ? modelName(models.data, judge) : 'none, you review by hand'}
                      </>
                    )}
                  </Review>
                  <Review step="quality" label={labels.quality} go={go}>
                    {kind === 'import' ? (
                      <>{settings.val_percent}% for validation.</>
                    ) : (
                      <>
                        {settings.parallel} at once, {settings.val_percent}% for validation.
                        <br />
                        {settings.drop_below === 0 ? 'Nothing dropped automatically' : settings.drop_below === 1 ? 'Wrong answers dropped' : 'Only right answers kept'}.
                        <br />
                        Limit {tokensText(settings.spend_limit)} tokens.
                      </>
                    )}
                  </Review>
                </div>
                {lowExamples(count, info.data?.min_examples) && (
                  <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="low-warning">
                    <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>
                      About {num(count)} example{count === 1 ? '' : 's'} is below {num(info.data!.min_examples)}. That is fine to try the whole path, and too few to teach a student much. Some may also be removed or dropped on the way.
                    </span>
                  </p>
                )}
                {(clash.teacher || clash.judge) && (
                  <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="clash-warning">
                    <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>This job is private but a chosen model is not local. The server will refuse it: go back and pick a local model, or make the data public.</span>
                  </p>
                )}
                <Learns kind={kind} />
                <p className="rounded-xl bg-surface-2 p-3 text-sm">
                  Questions that match a test question of any eval set are removed before anything starts, so a later test stays fair. Nothing is exported until you review the answers and finish.
                </p>
                <Glossary terms={glossary} />
              </>
            )}
          </div>
        )}
      </div>

      <footer className="sticky bottom-0 z-20 border-t border-line bg-bg">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6">
          {at > 0 ? (
            <Btn onClick={() => go(STEPS[at - 1])} data-testid="wizard-back">
              <ArrowLeft size={15} aria-hidden /> Back
            </Btn>
          ) : (
            <Link to="/admin/distillation" className="rounded-lg px-3 py-1.5 text-sm font-medium text-muted hover:bg-surface-2 hover:text-fg">
              Cancel
            </Link>
          )}
          <div className="min-w-0 flex-1 text-right text-xs" role="status">
            {failed ? <Problem>{failed}</Problem> : <span className="text-muted">{missing[step]}</span>}
          </div>
          {step === 'review' ? (
            <Btn variant="primary" disabled={busy || !!missing.review || STEPS.some((s) => missing[s]) || (kind === 'import' && !!busyJob)} onClick={() => void create()} data-testid="create-job">
              {busy && <Loader2 size={15} className="animate-spin" aria-hidden />} {kind === 'import' ? 'Create dataset' : busyJob ? 'Create draft (cannot start yet)' : 'Create and start'}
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

/** What one row of the dataset is, drawn. */
export function RowExample({ kind }: { kind?: SourceKind }) {
  return (
    <div className="grid items-center gap-2 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-[1fr_auto_1fr]" data-testid="row-example">
      <div className="rounded-xl bg-surface-2 p-3 text-sm">
        <span className="block text-xs font-medium text-muted">Question</span>
        How long do I have to return an item?
      </div>
      <ArrowRight size={18} aria-hidden className="mx-auto text-muted max-sm:rotate-90" />
      <div className="rounded-xl bg-accent-soft p-3 text-sm">
        <span className="block text-xs font-medium text-muted">{kind === 'import' ? 'Your answer' : "The teacher's final answer"}</span>
        You have 30 days from delivery.
      </div>
      <p className="text-xs leading-relaxed text-muted sm:col-span-3">One question and one answer make one row of the dataset: the examples a smaller model can later learn from.</p>
    </div>
  )
}

/** What the student will, and will not, learn. */
export function Learns({ kind }: { kind?: SourceKind }) {
  const l = kind === 'import' ? LEARNS_IMPORT : LEARNS
  return (
    <section className="flex gap-3 rounded-2xl border border-line bg-surface p-4" aria-label="What the student will learn" data-testid="learns">
      <IconTile icon={Layers} />
      <div className="min-w-0 space-y-1 text-sm leading-relaxed">
        <h4 className="text-sm font-semibold">What the student will learn</h4>
        <p>{l.will}</p>
        <p className="text-muted">{l.wont}</p>
        <p className="text-muted">{l.later}</p>
      </div>
    </section>
  )
}

function SetPick({ sets, value, onChange }: { sets: { id: string; name: string; dev: number; test: number }[] | undefined; value: string; onChange: (id: string) => void }) {
  const any = sets?.some(usableSet)
  return (
    <Block title="Which set?" hint="Only its dev questions are asked. Its held-out (test) questions are never used.">
      {sets && !any && (
        <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="no-usable-set">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {sets.length ? 'No set has dev questions yet.' : 'There is no eval set yet.'} Write one in <Link to="/admin/evals" className="underline">Evals</Link>, or paste a list instead.
          </span>
        </p>
      )}
      <ul className="grid gap-3 lg:grid-cols-2" role="radiogroup" aria-label="Eval set">
        {sets?.map((s) => {
          const ok = usableSet(s)
          const checked = ok && value === s.id
          return (
            <li key={s.id} data-testid="set-choice" className={cx('rounded-xl border p-3.5', checked ? 'border-accent bg-accent-soft' : 'border-line bg-surface')}>
              <label className={cx('flex items-start gap-2.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent', ok ? 'cursor-pointer' : 'cursor-not-allowed')}>
                <input type="radio" name="eval-set" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={checked} disabled={!ok} onChange={() => onChange(s.id)} />
                <span className="min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere]">{s.name}</span>
                <span className="flex flex-wrap gap-1.5">
                  <Chip icon={FlaskConical} tone="accent">{s.dev} dev</Chip>
                  <Chip icon={Lock} tone="ok">{s.test} held-out</Chip>
                </span>
              </label>
              {!ok && <p className="mt-2 text-xs text-warn-ink">No dev questions: this set cannot be used.</p>}
            </li>
          )
        })}
      </ul>
    </Block>
  )
}

function ImportBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const c = useMemo(() => checkImport(value), [value])
  const file = useRef<HTMLInputElement>(null)
  return (
    <Block title="Your finished answers" hint={<>One JSON object per line, like <code className="rounded bg-surface-2 px-1">{'{"question": "...", "answer": "..."}'}</code>. A "reference" is optional.</>}>
      <textarea aria-label="Question and answer lines" data-testid="import-text" rows={9} className={cx(inputCls, 'font-mono')} value={value} onChange={(e) => onChange(e.target.value)} />
      <div className="flex flex-wrap items-center gap-3">
        <input ref={file} type="file" accept=".jsonl,.ndjson,.json,.txt,application/x-ndjson" className="sr-only" aria-label="Load a JSONL file" onChange={(e) => void e.target.files?.[0]?.text().then(onChange)} />
        <Btn onClick={() => file.current?.click()}>
          <FileUp size={15} aria-hidden /> Load a file
        </Btn>
        <p className="text-xs text-muted" data-testid="question-count">{c.count ? `${num(c.count)} usable line${c.count > 1 ? 's' : ''}` : 'No usable lines yet.'}</p>
      </div>
      {c.problems.map((p) => (
        <Problem key={p}>{p}</Problem>
      ))}
    </Block>
  )
}

/** A slider with its value said in words, for a whole number in a small range. */
function Range({ label, value, min, max, unit = '', onChange }: { label: string; value: number; min: number; max: number; unit?: string; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-3">
      <input type="range" aria-label={label} aria-valuetext={`${value}${unit}`} min={min} max={max} step={1} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-6 min-w-0 flex-1 accent-[var(--accent)]" />
      <output className="w-12 text-right text-base font-semibold tabular-nums">
        {value}
        {unit}
      </output>
    </div>
  )
}

function SpendChoice({ value, def, min, onChange }: { value: number; def: number; min: number; onChange: (v: number) => void }) {
  const [picked, setPicked] = useState(false)
  const presets = [...new Set([def, 1_000_000, 3_000_000, 10_000_000])].sort((a, b) => a - b)
  const custom = picked || !presets.includes(value)
  return (
    <>
      <fieldset className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <legend className="sr-only">Spending limit, in tokens</legend>
        {presets.map((n) => (
          <Choice key={n} name="spend" value={String(n)} checked={!custom && value === n} onSelect={() => (setPicked(false), onChange(n))} icon={Wallet} tone="warn" title={`${tokensText(n)} tokens`}>
            {spendCaption(n, def)}
          </Choice>
        ))}
        <Choice name="spend" value="custom" checked={custom} onSelect={() => setPicked(true)} icon={SlidersHorizontal} tone="grey" title="Custom">
          Your own number.
        </Choice>
      </fieldset>
      {custom && (
        <label className="block max-w-xs space-y-1">
          <span className="block text-xs font-medium text-muted">Tokens for the whole job, at least {num(min)}</span>
          <input type="number" min={min} step={10000} className={inputCls} value={value} aria-invalid={!(Number.isInteger(value) && value >= min)} onChange={(e) => onChange(Number(e.target.value))} data-testid="spend-custom" />
        </label>
      )}
    </>
  )
}

function Review({ step, label, go, children }: { step: Step; label: string; go: (s: Step) => void; children: ReactNode }) {
  return (
    <section className="flex gap-3 rounded-2xl border border-line bg-surface p-4" aria-label={label}>
      <IconTile icon={ICON[step]} />
      <div className="min-w-0 flex-1 text-sm leading-relaxed [overflow-wrap:anywhere]">
        <div className="flex items-start gap-2">
          <h4 className="min-w-0 flex-1 text-xs font-medium text-muted">{label}</h4>
          <button type="button" className="rounded text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => go(step)} aria-label={`Change: ${label}`}>
            Change
          </button>
        </div>
        {children}
      </div>
    </section>
  )
}
