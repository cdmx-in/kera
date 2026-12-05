// Admin > Fine-tuning > New: four steps. Data, student, test, then where to train and start.
// The same pattern as the distillation wizard: a step opens once every step before it is complete, the address carries
// ?step=, and a field the server refuses sends you back to the step that shows it. The command comes back from the
// server only once, and is handed to the job page in the navigation state (never stored).
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ArrowLeft, ArrowRight, Check, Clock, Cloud, Coins, Cpu, Database, FlaskConical, Gauge, Loader2, Lock, Rocket, Server, ShieldAlert, TriangleAlert, Zap, type LucideIcon } from 'lucide-react'
import { api, ApiError } from '@/api/client'
import type { Model } from '@/api/types'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Select } from '@/ui/Select'
import { Block, StepHeader } from '@/features/cowork/wizard/ui'
import { Stepper } from '@/features/cowork/wizard/Stepper'
import { chatModels, Chip, Choice, type FieldErrors, IconTile, modelName, modelOptions, Param, Problem, useSetChoices } from '../ImproveFields'
import { BASE as DISTILL_BASE, JOBS as DISTILL_JOBS, type Job as DistillJob } from '../distill/distill'
import { Learns } from '../distill/DistillNew'
import { LocalityPill } from '../distill/DistillRun'
import { Glossary } from '../distill/Glossary'
import { Btn, inputCls, Loading } from '../ui'
import {
  assistantReason, BASE, buildBody, defaultName, distillReason, JOBS, lowExamples, makeGuard, missingFor, num, openJob, overrideOk, PAGE_PATH, presetFacts, reachable, sentence, splitCounts, STEP_LABEL, STEPS, stepOfField, stepToShow, studentSize, studentUsable, usableDistill, usableTestSet,
  type Draft, type Job, type NewInfo, type PresetId, type Secret, type Step,
} from './finetune'
import { COST_HINT, GLOSSARY, LEAVES_NOTE, PRIVATE_REMOTE_NOTE, SAFE_NOTE, STEP_HELP } from './help'

const ICON: Record<Step, LucideIcon> = { data: Database, student: Cpu, test: FlaskConical, start: Rocket }
const PRESET_ICON: Record<PresetId, LucideIcon> = { quick: Zap, balanced: Gauge, thorough: Coins }

/** `initial` seeds the choices; the render tests use it to reach the later steps, which a static render cannot click through to. */
export function FinetuneNew({ initial }: { initial?: Partial<Draft> } = {}) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const [search, setSearch] = useSearchParams()
  const models = useModels()
  const sets = useSetChoices()
  const distills = useQuery({ queryKey: DISTILL_JOBS, queryFn: () => api<DistillJob[]>(`${DISTILL_BASE}/jobs`) })
  // the open-job note follows the real state: fresh on every visit and when the last step opens
  const jobs = useQuery({ queryKey: JOBS, queryFn: () => api<Job[]>(`${BASE}/jobs`), staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' })
  const info = useQuery({ queryKey: [...JOBS, 'new'], queryFn: () => api<NewInfo>(`${BASE}/new`) })
  const once = useRef(makeGuard()).current

  // ponytail: the choices live here only: a reload starts over at step 1; keep them in sessionStorage if that bites
  const [pickedData, setPickedData] = useState(initial?.distillId ?? '')
  const [pickedStudent, setPickedStudent] = useState(initial?.student ?? '')
  const [pickedPreset, setPickedPreset] = useState<PresetId | ''>(initial?.preset ?? '')
  const [assistant, setAssistant] = useState(initial?.assistant ?? '')
  const [pickedSet, setPickedSet] = useState(initial?.setId ?? '')
  const [pickedName, setPickedName] = useState<string>()
  const [typed, setTyped] = useState(initial?.typed ?? '')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [failed, setFailed] = useState('')
  const [busy, setBusy] = useState(false)

  // nothing is preselected: which examples to train on is the admin's choice, above all for private data
  const data = distills.data?.find((j) => j.id === pickedData && usableDistill(j))
  const students = info.data?.students ?? []
  // a student this server refuses is shown, with its reason, but cannot be chosen
  const student = students.find((s) => s.id === pickedStudent && studentUsable(s)) ?? students.find(studentUsable)
  // the middle preset is the default: a first try that is neither a toy nor a long wait
  const presets = info.data?.presets ?? []
  const preset = presets.find((p) => p.id === pickedPreset) ?? presets.find((p) => p.id === 'balanced') ?? presets[0]
  const testSets = sets.data?.filter(usableTestSet) ?? []
  const set = testSets.find((s) => s.id === pickedSet) ?? testSets[0]
  const chat = chatModels(models.data)
  const priv = data?.locality === 'private'
  const picks = chat.map((m) => ({ m, why: assistantReason(m, models.data ?? [], priv) }))
  const assistantOk = picks.some((p) => p.m.id === assistant && !p.why)
  const name = pickedName ?? defaultName(data?.name, student)
  const d: Draft = { distillId: data?.id ?? '', student: student?.id ?? '', preset: preset?.id ?? '', assistant: assistantOk ? assistant : '', setId: set?.id ?? '', name, typed }
  const missing = missingFor(d, { distill: data, info: info.data, assistantOk, setOk: !!set, priv })
  const step = stepToShow(missing, search.get('step'))
  const at = STEPS.indexOf(step)
  const busyJob = openJob(jobs.data)
  const split = data ? splitCounts(data) : undefined

  useEffect(() => {
    if (step === 'start') void jobs.refetch()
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
    const field = el.closest('section, div')?.querySelector<HTMLElement>('input:not([type=radio]), textarea')
    ;(field ?? Object.assign(el, { tabIndex: -1 })).focus({ preventScroll: true })
  }, [errors, step])

  const touched = () => (setErrors({}), setFailed(''))
  const create = () => once(createJob)
  const createJob = async () => {
    setBusy(true)
    touched()
    try {
      const job = await api<Job & Secret>(`${BASE}/jobs`, { method: 'POST', json: buildBody(d, { priv, phrase: info.data?.override_phrase ?? '' }) })
      await qc.invalidateQueries({ queryKey: JOBS })
      // the command is handed on in memory only
      nav(`${PAGE_PATH}/${job.id}`, { state: { command: job.command } })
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

  const loading = models.isLoading || info.isLoading || sets.isLoading || distills.isLoading
  return (
    <div ref={top} className="mx-auto flex min-h-full w-full max-w-6xl flex-col" data-testid="new-finetune-page" data-step={step}>
      <div className="flex-1 space-y-5 p-4 sm:p-6">
        <p className="text-sm text-muted">
          <Link to={PAGE_PATH} className="hover:text-fg hover:underline">
            Fine-tuning
          </Link>{' '}
          / New
        </p>
        {/* the step icons are at least 32 px on a phone */}
        <div className="max-sm:[&_nav_.place-items-center]:size-8!">
          <Stepper steps={[...STEPS]} current={step} done={(s) => !missing[s]} reachable={(s) => reachable(missing, s)} onGo={go} labels={STEP_LABEL} icons={ICON} name="Steps of the new fine-tune" />
        </div>
        <p className="text-xs text-muted sm:hidden" aria-hidden>
          Step {at + 1} of {STEPS.length}: {STEP_LABEL[step]}
        </p>

        {loading ? (
          <Loading q={{ isLoading: true, error: null }} />
        ) : info.error ? (
          <Loading q={info} />
        ) : (
          <div key={step} className="animate-fade-up space-y-5" data-testid={`panel-${step}`}>
            {step === 'data' && (
              <>
                <StepHeader title="Which examples should it learn from?">{STEP_HELP.data}</StepHeader>
                <DataPick jobs={distills.data} value={data?.id ?? ''} onChange={(id) => (setPickedData(id), setTyped(''), touched())} />
                {data && split && (
                  <section className="space-y-2 rounded-2xl border border-line bg-surface p-4" aria-label="The examples" data-testid="data-counts">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-semibold">{data.name}</h4>
                      <LocalityPill locality={data.locality} />
                    </div>
                    <p className="text-sm">
                      <b className="tabular-nums">{num(split.kept)}</b> kept answers: about <b className="tabular-nums">{num(split.train)}</b> to learn from and <b className="tabular-nums">{num(split.val)}</b> held back to check that it learned.
                    </p>
                    <p className="text-xs text-muted">Any kept question that now matches a test question is left out when the job starts, so the test stays fair.</p>
                    {lowExamples(split.kept, info.data?.min_examples) && (
                      <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="low-warning">
                        <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                        <span>
                          {num(split.kept)} example{split.kept === 1 ? '' : 's'} is below {num(info.data!.min_examples)}. That is fine to try the whole path, and too few to teach the student much: expect "can&apos;t tell" at the end.
                        </span>
                      </p>
                    )}
                    {priv && (
                      <p className="flex gap-2 text-sm text-muted" data-testid="private-hint">
                        <Lock size={15} className="mt-0.5 shrink-0" aria-hidden />
                        <span>This data is private. Training on a rented machine needs an extra confirmation on the last step.</span>
                      </p>
                    )}
                  </section>
                )}
                <Problem>{errors.distill_job_id}</Problem>
                <Glossary terms={GLOSSARY} />
              </>
            )}

            {step === 'student' && (
              <>
                <StepHeader title="Which model should it train, and how hard?">{STEP_HELP.student}</StepHeader>
                <Block title="The student" hint="The small model that learns. A bigger one can learn more, and needs a bigger graphics card and more time.">
                  <div role="radiogroup" aria-label="Student model" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="students">
                    {students.map((s) => (
                      <div key={s.id} className="flex min-w-0 flex-col gap-1.5" data-testid="student-choice">
                        <Choice name="student" value={s.id} checked={student?.id === s.id} disabled={!studentUsable(s)} onSelect={() => (setPickedStudent(s.id), touched())} icon={Cpu} tone={studentUsable(s) ? 'accent' : 'grey'} title={s.name}>
                          {studentSize(s)}.{s.note ? ` ${s.note}` : ''}
                        </Choice>
                        {!studentUsable(s) && (
                          <p className="text-xs text-warn-ink" data-testid="student-reason">
                            Cannot be used here: {s.reason || 'this server refuses it'}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                  {!!students.length && !student && (
                    <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="no-usable-student">
                      <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                      <span>No student model can be used on this server right now. The reasons are above.</span>
                    </p>
                  )}
                  <Problem>{errors.student}</Problem>
                </Block>
                <Block title="How thorough?" hint="More passes over the examples take longer and cost more, and can learn more. Balanced suits a first try.">
                  <div role="radiogroup" aria-label="How thorough" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="presets">
                    {presets.map((p) => (
                      <Choice key={p.id} name="preset" value={p.id} checked={preset?.id === p.id} onSelect={() => (setPickedPreset(p.id), touched())} icon={PRESET_ICON[p.id] ?? Gauge} tone={p.id === 'balanced' ? 'ok' : 'grey'} title={p.label}>
                        {p.description}
                      </Choice>
                    ))}
                  </div>
                  <Problem>{errors.preset}</Problem>
                  {preset && (
                    <details className="rounded-xl border border-line bg-surface text-sm" data-testid="preset-details">
                      <summary className="cursor-pointer rounded-xl px-3.5 py-2.5 text-sm font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent">Show the settings behind {preset.label}</summary>
                      <div className="space-y-2 border-t border-line p-3.5 text-xs leading-relaxed text-muted">
                        <p>{presetFacts(preset)}.</p>
                        <p>An epoch is one pass over every example. The rank is how big the adapter is: higher can learn more and needs more memory. The learning rate is how big each correction is.</p>
                      </div>
                    </details>
                  )}
                </Block>
                <Learns />
                <Glossary terms={GLOSSARY} />
              </>
            )}

            {step === 'test' && (
              <>
                <StepHeader title="How should the new model be tested?">{STEP_HELP.test}</StepHeader>
                <ol className="grid gap-3 text-sm sm:grid-cols-3" aria-label="How the test works" data-testid="test-how">
                  {['The new model and the assistant as it is both answer the held-out questions, inside this assistant.', 'A judge grades each answer, and the scores are compared with the same fixed rule an improvement round uses.', 'You read the result. Nothing is live until you press Deploy.'].map((t, i) => (
                    <li key={t} className="flex gap-2.5 rounded-xl border border-line bg-surface p-3">
                      <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-[11px] text-white">{i + 1}</span>
                      <span className="min-w-0 text-xs leading-relaxed">{t}</span>
                    </li>
                  ))}
                </ol>
                <Param icon={Server} title="Assistant" about="The assistant the new model is tested in. It keeps its knowledge and tools; only its model is swapped for the tuned one while it is tested." error={errors.assistant_id}>
                  <AssistantPick picks={picks} value={d.assistant} invalid={!!errors.assistant_id} onChange={(v) => (setAssistant(v), touched())} priv={priv} />
                </Param>
                <SetPick sets={sets.data} value={set?.id ?? ''} onChange={(id) => (setPickedSet(id), touched())} error={errors.eval_set_id} />
                <Glossary terms={GLOSSARY} />
              </>
            )}

            {step === 'start' && (
              <>
                <StepHeader title="Where should it train?">{STEP_HELP.start}</StepHeader>
                <div className="grid gap-3 md:grid-cols-3" data-testid="review">
                  <Summary step="data" go={go}>
                    <b>{data?.name}</b>
                    <br />
                    {num(split?.kept ?? 0)} kept answers, {priv ? 'private' : 'public'}.
                  </Summary>
                  <Summary step="student" go={go}>
                    <b>{student?.name}</b>
                    <br />
                    {preset?.label}.
                  </Summary>
                  <Summary step="test" go={go}>
                    Assistant: <b>{modelName(models.data, assistant)}</b>
                    <br />
                    Held-out questions of <b>{set?.name}</b>.
                  </Summary>
                </div>
                <Block title="Name">
                  <input aria-label="Name" data-testid="job-name" className={cx(inputCls, errors.name && 'border-red-500')} value={name} onChange={(e) => (setPickedName(e.target.value), touched())} />
                  <Problem>{errors.name}</Problem>
                </Block>
                <Block title="Where does the training run?">
                  <div role="radiogroup" aria-label="Where the training runs" className="grid gap-3 sm:grid-cols-2">
                    <Choice name="where" value="host" checked={false} disabled onSelect={() => {}} icon={Server} tone="grey" title="This server's GPU">
                      <Chip icon={Clock} tone="warn">Coming next</Chip> Kera will lend its own graphics card for a job. Not available yet.
                    </Choice>
                    <Choice name="where" value="remote" checked onSelect={() => {}} icon={Cloud} tone="ok" title="A GPU you rent or own">
                      You get one command to paste on any machine with an NVIDIA card and Docker. It trains and sends the result back.
                    </Choice>
                  </div>
                  <Problem>{errors.where}</Problem>
                </Block>
                <div className="space-y-2 rounded-xl bg-surface-2 p-3 text-sm leading-relaxed" data-testid="leaves-note">
                  <p className="flex gap-2">
                    <ShieldAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>{LEAVES_NOTE}</span>
                  </p>
                  <p className="flex gap-2 text-muted" data-testid="cost-hint">
                    <Coins size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>{COST_HINT}</span>
                  </p>
                  <p className="flex gap-2 text-muted">
                    <Check size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>{SAFE_NOTE}</span>
                  </p>
                </div>
                {priv && info.data && <Override phrase={info.data.override_phrase} typed={typed} onChange={(v) => (setTyped(v), touched())} error={errors.override} />}
                {busyJob && (
                  <p role="note" className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="open-job-note">
                    <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
                    <span>
                      Only one fine-tune can be open at a time, and <Link to={`${PAGE_PATH}/${busyJob.id}`} className="font-medium underline">{busyJob.name}</Link> still is. Finish or cancel it first.
                    </span>
                  </p>
                )}
                <Glossary terms={GLOSSARY} />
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
            <Link to={PAGE_PATH} className="rounded-lg px-3 py-1.5 text-sm font-medium text-muted hover:bg-surface-2 hover:text-fg">
              Cancel
            </Link>
          )}
          <div className="min-w-0 flex-1 text-right text-xs" role="status">
            {failed ? <Problem>{failed}</Problem> : <span className="text-muted">{missing[step]}</span>}
          </div>
          {step === 'start' ? (
            <Btn variant="primary" disabled={busy || STEPS.some((s) => missing[s]) || !!busyJob} onClick={() => void create()} data-testid="create-job">
              {busy && <Loader2 size={15} className="animate-spin" aria-hidden />} Create and show the command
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

/** The typed confirmation for sending private data to a machine that is not this server. The server checks the same phrase. */
export function Override({ phrase, typed, onChange, error }: { phrase: string; typed: string; onChange: (v: string) => void; error?: string }) {
  const ok = overrideOk(typed, phrase)
  return (
    <section className={cx('space-y-3 rounded-2xl border bg-warn-soft p-4 text-warn-ink', error ? 'border-red-500' : 'border-line')} aria-label="Private data" data-testid="override">
      <div className="flex gap-3">
        <IconTile icon={Lock} tone="warn" />
        <div className="min-w-0">
          <h4 className="text-sm font-semibold">This data is private</h4>
          <p className="mt-0.5 text-xs leading-relaxed">{PRIVATE_REMOTE_NOTE}</p>
        </div>
      </div>
      <label className="block space-y-1">
        <span className="block text-xs font-medium">
          To send it anyway, type this exactly: <code className="rounded bg-surface px-1 py-0.5 text-fg [overflow-wrap:anywhere]" data-testid="override-phrase">{phrase}</code>
        </span>
        <input
          data-testid="override-input"
          className={cx(inputCls, 'text-fg')}
          value={typed}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={!!typed && !ok}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <p className="flex gap-1.5 text-xs font-medium" role="status" data-testid="override-state">
        {ok ? <Check size={13} className="mt-px shrink-0" aria-hidden /> : <Lock size={13} className="mt-px shrink-0" aria-hidden />}
        {ok ? 'Confirmed. The choice is recorded in the audit log.' : 'Not confirmed: Create stays off until it matches.'}
      </p>
      <Problem>{error}</Problem>
    </section>
  )
}

/** Only a usable assistant can be chosen; the others are listed with the reason, so nothing is a mystery. */
export function AssistantPick({ picks, value, invalid, onChange, priv }: { picks: { m: Model; why: string }[]; value: string; invalid?: boolean; onChange: (v: string) => void; priv: boolean }) {
  const ok = picks.filter((p) => !p.why)
  const no = picks.filter((p) => p.why)
  return (
    <div className="space-y-2">
      <Select aria-label="Assistant" data-testid="assistant" aria-invalid={invalid} value={value} placeholder="Choose an assistant" onChange={onChange} options={modelOptions(ok.map((p) => p.m))} />
      {!ok.length && (
        <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="no-usable-assistant">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>{priv ? 'No assistant runs only on this server, and this data is private.' : 'There is no assistant yet.'} An assistant is a preset made in Settings, Models.</span>
        </p>
      )}
      {!!no.length && (
        <details className="rounded-xl border border-line bg-surface text-xs" data-testid="assistant-reasons">
          <summary className="cursor-pointer rounded-xl px-3 py-2 font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent">Why are {no.length} model{no.length === 1 ? '' : 's'} not listed?</summary>
          <ul className="space-y-1.5 border-t border-line p-3 text-muted">
            {no.map((p) => (
              <li key={p.m.id} data-testid="assistant-reason">
                <b className="font-medium text-fg [overflow-wrap:anywhere]">{p.m.name || p.m.id}</b>: {p.why}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function DataPick({ jobs, value, onChange }: { jobs: DistillJob[] | undefined; value: string; onChange: (id: string) => void }) {
  const any = jobs?.some(usableDistill)
  return (
    <Block title="Which distillation job?" hint="Only a finished job with kept answers can be used.">
      {jobs && !any && (
        <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="no-usable-data">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {jobs.length ? 'No distillation job is finished with kept answers yet.' : 'There is no distillation job yet.'} Make one in <Link to="/admin/distillation" className="underline">Distillation</Link>, review its answers and finish it.
          </span>
        </p>
      )}
      <ul className="grid gap-3 lg:grid-cols-2" role="radiogroup" aria-label="Distillation job">
        {jobs?.map((j) => {
          const reason = distillReason(j)
          const checked = !reason && value === j.id
          return (
            <li key={j.id} data-testid="data-choice" className={cx('rounded-xl border p-3.5', checked ? 'border-accent bg-accent-soft' : 'border-line bg-surface')}>
              <label className={cx('flex items-start gap-2.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent', reason ? 'cursor-not-allowed' : 'cursor-pointer')}>
                <input type="radio" name="distill-job" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={checked} disabled={!!reason} onChange={() => onChange(j.id)} />
                <span className="min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere]">{j.name}</span>
                <span className="flex flex-wrap justify-end gap-1.5">
                  <Chip icon={Check} tone="ok">{num(j.counts.kept)} kept</Chip>
                  <LocalityPill locality={j.locality} />
                </span>
              </label>
              {reason && <p className="mt-2 text-xs text-warn-ink">{reason}</p>}
            </li>
          )
        })}
      </ul>
    </Block>
  )
}

export function SetPick({ sets, value, onChange, error }: { sets: { id: string; name: string; dev: number; test: number; problem?: string }[] | undefined; value: string; onChange: (id: string) => void; error?: string }) {
  const any = sets?.some(usableTestSet)
  return (
    <Block title="Which held-out questions?" hint="The test uses only the held-out (test) questions of an eval set. The student never trains on them.">
      {sets && !any && (
        <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="no-usable-set">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {sets.length ? 'No set has held-out questions yet.' : 'There is no eval set yet.'} Write one in <Link to="/admin/evals" className="underline">Evals</Link> with a dev and a held-out part.
          </span>
        </p>
      )}
      <ul className="grid gap-3 lg:grid-cols-2" role="radiogroup" aria-label="Eval set">
        {sets?.map((s) => {
          const ok = usableTestSet(s)
          const checked = ok && value === s.id
          return (
            <li key={s.id} data-testid="set-choice" className={cx('rounded-xl border p-3.5', checked ? 'border-accent bg-accent-soft' : 'border-line bg-surface')}>
              <label className={cx('flex items-start gap-2.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent', ok ? 'cursor-pointer' : 'cursor-not-allowed')}>
                <input type="radio" name="eval-set" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={checked} disabled={!ok} onChange={() => onChange(s.id)} />
                <span className="min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere]">{s.name}</span>
                <Chip icon={Lock} tone="ok">{s.test} held-out</Chip>
              </label>
              {!ok && <p className="mt-2 text-xs text-warn-ink">No held-out questions: this set cannot judge the new model.</p>}
            </li>
          )
        })}
      </ul>
      <Problem>{error}</Problem>
    </Block>
  )
}

function Summary({ step, go, children }: { step: Exclude<Step, 'start'>; go: (s: Step) => void; children: ReactNode }) {
  return (
    <section className="flex gap-3 rounded-2xl border border-line bg-surface p-4" aria-label={STEP_LABEL[step]}>
      <IconTile icon={ICON[step]} />
      <div className="min-w-0 flex-1 text-sm leading-relaxed [overflow-wrap:anywhere]">
        <div className="flex items-start gap-2">
          <h4 className="min-w-0 flex-1 text-xs font-medium text-muted">{STEP_LABEL[step]}</h4>
          <button type="button" className="rounded text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => go(step)} aria-label={`Change: ${STEP_LABEL[step]}`}>
            Change
          </button>
        </div>
        {children}
      </div>
    </section>
  )
}
