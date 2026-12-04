// The settings of an improvement target, each explained: the eval set, the rule, the models and the spending limit.
// The page that adds a target and the Settings card of a target use the same ones.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowDown, ArrowUp, AudioLines, Boxes, Check as CheckIcon, Coins, FlaskConical, Gavel, Ghost, GraduationCap, ListChecks, Lock, Pencil, Play, Plus, Scale, ShieldCheck, ShieldAlert,
  SlidersHorizontal, Target, TriangleAlert, Undo2, Wallet, WandSparkles, type LucideIcon,
} from 'lucide-react'
import { api } from '@/api/client'
import type { Model } from '@/api/types'
import { cx } from '@/lib/format'
import { Select } from '@/ui/Select'
import { choiceCard } from '@/features/cowork/wizard/ui'
import { JudgeCheckLine } from './JudgeCheck'
import { lowerIsBetter, MEASURE_LABEL, MEASURES, optional, pointsText, presetOf, STRICT, tokensText, type MeasureName, type Preset, type SetChoice, type Settings } from './improvement'
import { SetEditor } from './SetEditor'
import { setReasons } from './setdraft'
import { Btn, inputCls, Loading } from './ui'

export const SET_CHOICES = ['admin', 'improver', 'sets']
export const useSetChoices = () => useQuery({ queryKey: SET_CHOICES, queryFn: () => api<SetChoice[]>('/api/v1/improver/sets') })
export const chatModels = (models: Model[] | undefined) => (models ?? []).filter((m) => !m.kind || m.kind === 'chat')
export const baseOf = (m: Model) => (m.info as { base_model_id?: string } | undefined)?.base_model_id ?? ''
export const modelName = (models: Model[] | undefined, id: string) => models?.find((m) => m.id === id)?.name || id
export const modelOptions = (models: Model[]) => models.map((m) => ({ value: m.id, label: m.name || m.id, description: m.local ? 'Runs on this server' : undefined }))

export type FieldErrors = Partial<Record<string, string>>

export const TONES = {
  accent: 'bg-accent-soft text-accent-ink',
  ok: 'bg-ok-soft text-ok-ink',
  warn: 'bg-warn-soft text-warn-ink',
  bad: 'bg-bad-soft text-bad-ink',
  grey: 'bg-surface-2 text-muted',
}
export type Tone = keyof typeof TONES

export function IconTile({ icon: Icon, tone = 'accent' }: { icon: LucideIcon; tone?: Tone }) {
  return (
    <span aria-hidden className={cx('grid size-9 shrink-0 place-items-center rounded-lg', TONES[tone])}>
      <Icon size={18} />
    </span>
  )
}

export function Chip({ icon: Icon, tone = 'grey', children }: { icon?: LucideIcon; tone?: Tone; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', TONES[tone])}>
      {Icon && <Icon size={11} aria-hidden />}
      {children}
    </span>
  )
}

export function Problem({ children }: { children?: string }) {
  return children ? (
    <p role="alert" className="flex gap-1.5 text-xs font-medium text-red-600 dark:text-red-400" data-testid="field-error">
      <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
      {children}
    </p>
  ) : null
}

/** One parameter: its icon and colour, what it does in plain words, and the control. */
export function Param({ icon, tone, title, about, error, children, className }: { icon: LucideIcon; tone?: Tone; title: ReactNode; about: ReactNode; error?: string; children?: ReactNode; className?: string }) {
  return (
    <section className={cx('space-y-3 rounded-2xl border bg-surface p-4', error ? 'border-red-500' : 'border-line', className)}>
      <div className="flex gap-3">
        <IconTile icon={icon} tone={tone} />
        <div className="min-w-0">
          <h4 className="text-sm font-semibold">{title}</h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">{about}</p>
        </div>
      </div>
      {children}
      <Problem>{error}</Problem>
    </section>
  )
}

/** A radio drawn as a card with an icon. */
export function Choice({ name, value, checked, onSelect, icon, tone, title, children, disabled }: { name: string; value: string; checked: boolean; onSelect: () => void; icon: LucideIcon; tone?: Tone; title: string; children: ReactNode; disabled?: boolean }) {
  return (
    <label className={choiceCard} data-testid={`${name}-${value}`}>
      <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={onSelect} className="peer sr-only" />
      <IconTile icon={icon} tone={tone} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs leading-relaxed text-muted">{children}</span>
      </span>
      <span aria-hidden className={cx('grid size-5 shrink-0 place-items-center rounded-full border', checked ? 'border-accent bg-accent text-white' : 'border-line')}>
        {checked && <CheckIcon size={12} strokeWidth={3} />}
      </span>
    </label>
  )
}

// ---- eval set ---------------------------------------------------------------------------------------------------

export function SplitExplainer() {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Param icon={FlaskConical} tone="accent" title="Dev questions" about="What changes are made from: the improver reads the wrong and weakest answers to these. Each is asked once." />
      <Param icon={Lock} tone="ok" title="Held-out questions" about="What decides: only their scores keep or roll back a version. The improver never sees the questions or the answers. Each is asked twice." />
    </div>
  )
}

/**
 * The eval sets as cards: what each holds, and why one cannot be used. Writing or fixing a set happens here, in place
 * of the list. value '' = none chosen.
 */
export function SetChooser({ value, onChange, error, onEditing }: { value: string; onChange: (id: string) => void; error?: string; onEditing?: (editing: boolean) => void }) {
  const sets = useSetChoices()
  const [editing, setEditing] = useState<{ id?: string; inUse?: boolean } | null>(null)
  const open = (e: typeof editing) => {
    setEditing(e)
    onEditing?.(!!e)
  }
  if (editing)
    return (
      <SetEditor
        setId={editing.id}
        inUse={editing.inUse}
        onCancel={() => open(null)}
        onSaved={async (saved) => {
          const fresh = (await sets.refetch()).data
          if (fresh?.some((s) => s.id === saved.id && !s.problem)) onChange(saved.id)
          open(null)
        }}
      />
    )
  const usable = sets.data?.some((s) => !s.problem)
  return (
    <div className="space-y-3">
      <Loading q={sets} />
      {sets.data && !usable && (
        <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink" data-testid="no-usable-set">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>{sets.data.length ? 'None of your sets can be used yet. A set needs dev and held-out questions, each with required facts: fix one below, or write a new one.' : 'There is no question set yet. Write one, or import a file.'}</span>
        </p>
      )}
      <ul className="grid gap-3 lg:grid-cols-2" role="radiogroup" aria-label="Eval set">
        {sets.data?.map((s) => {
          const reasons = s.problem ? setReasons(s) : []
          const checked = value === s.id && !s.problem
          return (
            <li key={s.id} data-testid="set-choice" className={cx('flex flex-col gap-2.5 rounded-xl border p-3.5', checked ? 'border-accent bg-accent-soft' : 'border-line bg-surface')}>
              <label className={cx('flex items-start gap-2.5', s.problem ? 'cursor-not-allowed' : 'cursor-pointer')}>
                <input type="radio" name="eval-set" className="mt-1 size-4 shrink-0 accent-[var(--accent)]" checked={checked} disabled={!!s.problem} onChange={() => onChange(s.id)} />
                <span className="min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere]">{s.name}</span>
                {s.problem ? <Chip icon={TriangleAlert} tone="warn">Cannot be used</Chip> : <Chip icon={CheckIcon} tone="ok">Ready</Chip>}
              </label>
              <div className="flex flex-wrap gap-1.5">
                <Chip icon={FlaskConical} tone="accent">{s.dev} dev</Chip>
                <Chip icon={Lock} tone="ok">{s.test} held-out</Chip>
                <Chip icon={ListChecks}>
                  {s.with_facts} of {s.questions} with required facts
                </Chip>
              </div>
              {!!reasons.length && <p className="text-xs leading-relaxed text-warn-ink">{reasons.join(' ')}</p>}
              <div className="mt-auto">
                <Btn onClick={() => open({ id: s.id, inUse: s.in_use })} data-testid="fix-set">
                  <Pencil size={13} /> {s.problem ? (s.in_use ? 'Fix in a copy' : 'Fix this set') : 'Open questions'}
                </Btn>
              </div>
            </li>
          )
        })}
      </ul>
      <Btn onClick={() => open({})} data-testid="new-set">
        <Plus size={15} /> New question set
      </Btn>
      <Problem>{error}</Problem>
    </div>
  )
}

// ---- the rule ---------------------------------------------------------------------------------------------------

const CHECKS: [string, string][] = [
  ['The held-out runs are complete', 'A run is missing, or more than 1 answer in 10 failed or got no grade'],
  ['Your objectives are met', 'A minimum or maximum you set is not reached'],
  ['Nothing got worse', 'A measure is worse by more than its tolerance'],
  ['Something got better', 'No measure is better by more than its noise'],
]

/** The four checks, in the order the server applies them. */
export function RuleFlow() {
  return (
    <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label="How a version is judged, in order" data-testid="rule-flow">
      {CHECKS.map(([title, fails], i) => (
        <li key={title} className="flex flex-col gap-1.5 rounded-xl border border-line bg-surface p-3">
          <span className="flex items-center gap-2 text-sm font-semibold">
            <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-[11px] text-white">{i + 1}</span>
            {title}
          </span>
          <span className="text-xs leading-relaxed text-muted">{fails}:</span>
          <span className="mt-auto flex flex-wrap gap-1.5">
            <Chip icon={Undo2} tone="bad">Roll back</Chip>
            {i === 3 && (
              <>
                <span className="text-xs text-muted">otherwise</span>
                <Chip icon={CheckIcon} tone="ok">Keep</Chip>
              </>
            )}
          </span>
        </li>
      ))}
    </ol>
  )
}

export const MEASURE: Record<MeasureName, { icon: LucideIcon; tone: Tone; about: string }> = {
  judge: { icon: Gavel, tone: 'accent', about: 'A second model grades each answer against your reference answer: wrong, partly right or right.' },
  facts: { icon: ListChecks, tone: 'ok', about: 'How many of the required facts you wrote appear in the answers. Counted by matching text, not by a model.' },
  invented: { icon: Ghost, tone: 'bad', about: 'Answers the judge flags for stating a name, number or code that contradicts the reference.' },
  tokens: { icon: Coins, tone: 'warn', about: 'How much text the model reads and writes for one answer. Longer prompts and answers cost more.' },
}

const PARTS: { icon: LucideIcon; tone: Tone; title: string; about: string }[] = [
  { icon: AudioLines, tone: 'accent', title: 'Noise', about: 'The change that counts as chance. Only a gain above it keeps a version. Higher: fewer versions are kept. Lower: random variation can pass as a gain.' },
  { icon: ShieldAlert, tone: 'warn', title: 'Tolerance', about: 'How much worse a measure may get without rolling the version back. Higher: more trade-offs get through. Lower: stricter.' },
  { icon: Target, tone: 'ok', title: 'Objective', about: 'An optional bar a new version must reach, whatever the old one scored. Empty: no bar.' },
]

export function RuleSettings({ value, onChange, defaults, test, error }: { value: Settings['measures']; onChange: (m: Settings['measures']) => void; defaults: Settings['measures']; test: number; error?: string }) {
  const [picked, setPicked] = useState(false)
  const preset: Preset = picked ? 'custom' : presetOf(value, defaults)
  const custom = preset === 'custom'
  const choose = (p: Preset) => {
    setPicked(p === 'custom')
    if (p !== 'custom') onChange(structuredClone(p === 'strict' ? STRICT : defaults))
  }
  const change = (m: MeasureName, patch: object) => onChange({ ...value, [m]: { ...value[m], ...patch } })
  return (
    <div className="space-y-4">
      <RuleFlow />
      <p className="text-xs leading-relaxed text-muted">
        Compared on held-out questions only, as the mean of two runs. Grades, facts and invented details are in points from 0 to 100; tokens in percent.
        {test > 0 && <> With {test} held-out questions, one question is worth {(100 / test).toLocaleString('en-US', { maximumFractionDigits: 1 })} points.</>}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        {PARTS.map((p) => (
          <Param key={p.title} icon={p.icon} tone={p.tone} title={p.title} about={p.about} />
        ))}
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">How careful should it be?</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <Choice name="rule" value="balanced" checked={preset === 'balanced'} onSelect={() => choose('balanced')} icon={Scale} title="Balanced (default)">
            Noise and tolerance {defaults.judge.noise} points; tokens {defaults.tokens.noise}% and {defaults.tokens.tolerance}%.
          </Choice>
          <Choice name="rule" value="strict" checked={preset === 'strict'} onSelect={() => choose('strict')} icon={ShieldCheck} tone="ok" title="Strict">
            A gain must be twice as large ({STRICT.judge.noise} points), and answers may grow only {STRICT.tokens.tolerance}%.
          </Choice>
          <Choice name="rule" value="custom" checked={custom} onSelect={() => choose('custom')} icon={SlidersHorizontal} tone="grey" title="Custom">
            Set noise, tolerance and objective for each measure.
          </Choice>
        </div>
      </fieldset>
      <div className="grid gap-3 lg:grid-cols-2">
        {MEASURES.map((m) => {
          const v = value[m]
          const low = lowerIsBetter(m)
          const unit = m === 'tokens' ? '%' : ' points'
          const meaning = (n: number) => (m === 'tokens' ? '' : pointsText(n, test))
          const bar = low ? v.max : v.min
          return (
            <Param key={m} icon={MEASURE[m].icon} tone={MEASURE[m].tone} title={<span className="flex flex-wrap items-center gap-2">{MEASURE_LABEL[m]} <Chip icon={low ? ArrowDown : ArrowUp}>{low ? 'lower is better' : 'higher is better'}</Chip></span>} about={MEASURE[m].about} error={error?.startsWith(`${m}:`) ? error : undefined}>
              <div className="grid gap-2 sm:grid-cols-3" data-testid={`measure-${m}`}>
                {(['noise', 'tolerance'] as const).map((part) => (
                  <label key={part} className="block space-y-1">
                    <span className="block text-xs font-medium capitalize text-muted">{part}</span>
                    {custom ? (
                      <input aria-label={`${MEASURE_LABEL[m]} ${part}`} type="number" min={0} className={inputCls} value={v[part]} onChange={(e) => change(m, { [part]: Number(e.target.value) })} />
                    ) : (
                      <span className="block text-base font-semibold tabular-nums">
                        {v[part]}
                        <span className="text-xs font-normal text-muted">{unit}</span>
                      </span>
                    )}
                    <span className="block text-[11px] leading-snug text-muted">{meaning(v[part])}</span>
                  </label>
                ))}
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-muted">Objective</span>
                  {custom ? (
                    <input aria-label={`${MEASURE_LABEL[m]} objective`} type="number" min={0} className={inputCls} placeholder={low ? 'at most' : 'at least'} value={bar ?? ''} onChange={(e) => change(m, { [low ? 'max' : 'min']: optional(e.target.value) })} />
                  ) : (
                    <span className="block text-base font-semibold text-muted">none</span>
                  )}
                  <span className="block text-[11px] leading-snug text-muted">{custom ? (low ? 'at most' : 'at least') + (m === 'tokens' ? ', tokens' : ', points') : ''}</span>
                </label>
              </div>
            </Param>
          )
        })}
      </div>
      {error && !MEASURES.some((m) => error.startsWith(`${m}:`)) && <Problem>{error}</Problem>}
    </div>
  )
}

// ---- models -----------------------------------------------------------------------------------------------------

const AUTO = 'Automatic (task model, else base model)'

export function RunModelField({ value, onChange, models, error }: { value: string; onChange: (v: string) => void; models: Model[]; error?: string }) {
  return (
    <Param icon={Play} title="Run the tasks with" about="The assistant or model that does the tasks while they are measured. It does not change; only the Cowork instructions do. Changing it later starts the scores over." error={error}>
      <Select aria-label="Run the tasks with" data-testid="target-run-model" value={value} onChange={onChange} placeholder="Choose a model" options={modelOptions(models)} />
    </Param>
  )
}

/** The judge check, boxed for the place it takes among the model settings. */
export function JudgeCheckBox({ setId, judge }: { setId?: string; judge?: string }) {
  return (
    <aside className="space-y-1.5 rounded-2xl border border-line bg-surface p-4" aria-label="Can you trust the judge?">
      <h4 className="flex items-center gap-2 text-sm font-semibold">
        <GraduationCap size={17} aria-hidden /> Can you trust the judge?
      </h4>
      <JudgeCheckLine setId={setId} judge={judge} passive />
    </aside>
  )
}

export function ModelSettings({ value, onChange, models, cowork, errors, judgeCheck }: { value: Settings; onChange: (s: Settings) => void; models: Model[]; cowork: boolean; errors: FieldErrors; judgeCheck?: ReactNode }) {
  const base = models.filter((m) => !baseOf(m) || value.models_allowed.includes(m.id))
  const auto = [{ value: '', label: AUTO }, ...modelOptions(models)]
  const allow = (id: string, on: boolean) => onChange({ ...value, models_allowed: on ? [...value.models_allowed, id] : value.models_allowed.filter((x) => x !== id) })
  return (
    <div className="space-y-3">
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Param icon={Gavel} title="Judge model" about="Grades every answer against the reference, the held-out ones too. Prefer a different model from the one that answers. Changing it later starts the scores over." error={errors.judge_model}>
          <Select aria-label="Judge model" data-testid="judge-model" aria-invalid={!!errors.judge_model} value={value.judge_model} onChange={(v) => onChange({ ...value, judge_model: v })} options={auto} />
        </Param>
        {judgeCheck}
        <Param icon={WandSparkles} tone="ok" title="Improver model" about="Reads the instructions and the dev answers and writes the proposals. A stronger model tends to write better ones; give it a long context." error={errors.improver_model}>
          <Select aria-label="Improver model" data-testid="improver-model" aria-invalid={!!errors.improver_model} value={value.improver_model} onChange={(v) => onChange({ ...value, improver_model: v })} options={auto} />
        </Param>
        {!cowork && (
          <Param icon={Boxes} tone="warn" title="Models a proposal may use" about="A proposal can move the assistant to one of the ticked models. With only the current one ticked, the model never changes." error={errors.models_allowed}>
            <fieldset className="flex max-h-44 flex-wrap gap-2 overflow-auto">
              <legend className="sr-only">Models a proposal may use</legend>
              {base.map((m) => {
                const on = value.models_allowed.includes(m.id)
                return (
                  <label key={m.id} className={cx('inline-flex max-w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm', on ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2')}>
                    <input type="checkbox" checked={on} onChange={(e) => allow(m.id, e.target.checked)} className="size-4 shrink-0 accent-[var(--accent)]" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{m.name || m.id}</span>
                    {m.local && <span className="text-[11px] text-muted">local</span>}
                  </label>
                )
              })}
            </fieldset>
          </Param>
        )}
      </div>
    </div>
  )
}

// ---- spending ---------------------------------------------------------------------------------------------------

const LIMITS: [number, string, string][] = [
  [1_000_000, '1 million', 'Stops soonest.'],
  [3_000_000, '3 million (default)', 'The usual limit.'],
  [10_000_000, '10 million', 'Room for large sets or long answers.'],
]

/** need: what the next round is expected to cost; answers: how many a first round asks, for when there is no cost yet. */
export function SpendSettings({ value, onChange, min, error, need = 0, answers = 0 }: { value: number; onChange: (v: number) => void; min: number; error?: string; need?: number; answers?: number }) {
  const [picked, setPicked] = useState(false)
  const custom = picked || !LIMITS.some(([n]) => n === value)
  return (
    <Param icon={Wallet} tone="warn" title="Spending limit per round" about="A round that reaches this many tokens stops. Answers, grades and proposals all count, and it can overshoot by what was already being answered. Higher: a round can finish on bigger sets. Lower: less can be spent without you." error={error}>
      {need > 0 ? (
        <p className={cx('text-xs leading-relaxed', value < need ? 'rounded-lg bg-warn-soft p-3 text-warn-ink' : 'text-muted')} data-testid="spend-need">
          Going by what one answer has cost so far, the next round needs about {tokensText(need)} tokens.
          {value < need && ' At this limit it is likely to stop before it can keep or roll back anything.'}
        </p>
      ) : (
        answers > 0 && (
          <p className="text-xs leading-relaxed text-muted" data-testid="spend-need">
            A round asks about {answers} answers, so this limit leaves about {tokensText(value / answers)} tokens for each, grading included. An assistant that searches or uses tools can need much more.
          </p>
        )
      )}
      <fieldset className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <legend className="sr-only">Spending limit per round, in tokens</legend>
        {LIMITS.map(([n, title, about]) => (
          <Choice key={n} name="spend" value={String(n)} checked={!custom && value === n} onSelect={() => (setPicked(false), onChange(n))} icon={Coins} tone="warn" title={title}>
            {about}
          </Choice>
        ))}
        <Choice name="spend" value="custom" checked={custom} onSelect={() => setPicked(true)} icon={SlidersHorizontal} tone="grey" title="Custom">
          Your own number.
        </Choice>
      </fieldset>
      {custom && (
        <label className="block max-w-xs space-y-1">
          <span className="block text-xs font-medium text-muted">Tokens per round, at least {min.toLocaleString('en-US')}</span>
          <input type="number" min={min} step={10000} className={inputCls} value={value} aria-invalid={value < min} onChange={(e) => onChange(Number(e.target.value))} data-testid="spend-custom" />
        </label>
      )}
    </Param>
  )
}
