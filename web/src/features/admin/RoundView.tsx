// A round of Admin > Improvement, drawn stage by stage: how far it is, how each answer did, what the rule decided.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Check, ChevronDown, FlaskConical, GraduationCap, Hand, Loader2, Lock, Scale, Sparkles, ThumbsUp, WandSparkles, X, type LucideIcon } from 'lucide-react'
import { cx } from '@/lib/format'
import { asked, canKeepAnyway, errorText, keptAgainstRule, planned, roundText, roundTone, roundView, tally, tokensText, type Mark, type Round, type Slot, type StageState, type TargetPage, type Version } from './improvement'
import { JudgeCheckLine } from './JudgeCheck'
import { ago } from './lib'
import { Badge } from './ui'
import { KeepAnyway, MeasureTiles, VerdictBanner } from './VersionCards'

const STRIPES = 'bg-[linear-gradient(45deg,rgb(255_255_255/0.25)_25%,transparent_25%,transparent_50%,rgb(255_255_255/0.25)_50%,rgb(255_255_255/0.25)_75%,transparent_75%)] [background-size:1rem_1rem] motion-safe:animate-stripes'
const SWEEP = 'h-1.5 rounded-full bg-accent-soft bg-[linear-gradient(90deg,transparent,var(--accent),transparent)] bg-no-repeat [background-size:40%_100%] motion-safe:animate-sweep'

/** One round: a header that opens to its stages. */
export function RoundItem({ page, round, first }: { page: TargetPage; round: Round; first: boolean }) {
  const [open, setOpen] = useState(first)
  const v = roundView(page, round)
  const live = !round.finished_at
  const answering = round.status === 'measuring' || round.status === 'evaluating'
  const done = asked(v.current) + asked(v.proposed)
  const all = planned(v.current) + planned(v.proposed)
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-surface" data-testid={live ? 'open-round' : 'past-round'}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3.5 text-left hover:bg-surface-2/50">
        <ChevronDown size={16} aria-hidden className={cx('shrink-0 text-muted transition-transform', !open && '-rotate-90')} />
        <Badge tone={roundTone(round.status)}>
          {live && <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-current motion-safe:animate-beacon" />}
          {roundText(round.status)}
        </Badge>
        <span className="text-sm text-muted">{ago(round.created_at)} · {round.spent.toLocaleString()} tokens</span>
        <span className="ml-auto text-sm font-medium tabular-nums">{done} of {all} answers</span>
      </button>
      {open && (
        <div className="space-y-5 border-t border-line p-5 motion-safe:animate-fade-up">
          {round.error && <p className="rounded-lg bg-warn-soft p-3 text-sm text-warn-ink">{errorText(round.error)}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Part label="Current version" slots={v.current} live={round.status === 'measuring'} />
            <Part label="Proposed version" slots={v.proposed} live={round.status === 'evaluating'} />
          </div>
          <Tokens spent={round.spent} limit={round.settings.spend_limit} />
          <ol>
            <Stage n={1} icon={FlaskConical} title="Measure the current version" state={v.states[0]} note={`${asked(v.current)} of ${planned(v.current)} answers`}>
              <Slots slots={v.current} round={round} live={round.status === 'measuring'} />
              <MeasureTiles v={v.base} />
            </Stage>
            <Stage n={2} icon={WandSparkles} title="Write a proposal" state={v.states[1]} note={v.refused ? `${v.refused} unusable ${v.refused === 1 ? 'reply' : 'replies'}` : ''}>
              {v.states[1] === 'active' && <div className={SWEEP} />}
              {v.proposal ? (
                <>
                  {v.proposal.reason && <p className="text-sm">{v.proposal.reason}</p>}
                  <details>
                    <summary className="cursor-pointer text-sm font-medium text-link">Proposed instructions</summary>
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-3 text-xs">{v.proposal.instructions}</pre>
                  </details>
                </>
              ) : (
                <p className="text-sm text-muted">The improver reads the wrong and weakest dev answers and writes a better version.</p>
              )}
            </Stage>
            <Stage n={3} icon={ThumbsUp} title="Your decision" state={v.states[2]} note={decision(v.proposal)}>
              <p className="text-sm text-muted">
                {v.states[2] === 'waiting' ? 'Approve or reject the proposal above.' : v.proposal?.status === 'rejected' && v.proposal.note ? `Rejected: ${v.proposal.note}` : 'Nothing is measured until you approve a proposal.'}
              </p>
            </Stage>
            <Stage n={4} icon={Lock} title="Measure the proposed version" state={v.states[3]} note={`${asked(v.proposed)} of ${planned(v.proposed)} answers`}>
              <Slots slots={v.proposed} round={round} live={round.status === 'evaluating'} />
              <MeasureTiles v={v.proposal && v.proposal.status !== 'rejected' ? v.proposal : undefined} />
            </Stage>
            <Stage n={5} icon={Scale} title="Keep or roll back" state={v.states[4]} note={v.proposal?.verdict ? (v.proposal.verdict.keep ? 'Kept' : keptAgainstRule(v.proposal) ? 'Kept anyway' : 'Rolled back') : ''}>
              {v.proposal?.verdict ? (
                <>
                  <VerdictBanner v={v.proposal} limits={round.settings.measures} />
                  {canKeepAnyway(page, v.proposal) && <KeepAnyway page={page} v={v.proposal} />}
                  <MeasureTiles v={v.proposal} limits={round.settings.measures} />
                </>
              ) : (
                <p className="text-sm text-muted">The rule decides on the held-out scores alone (see Settings).</p>
              )}
            </Stage>
            <Stage n={6} icon={Sparkles} title="Better recipe for next time" state={v.states[5]} last>
              <p className="text-sm text-muted">{v.states[5] === 'waiting' ? 'Approve or reject the recipe above.' : round.recipe_reason || 'The improver suggests how to write better proposals.'}</p>
            </Stage>
          </ol>
          <Fold icon={GraduationCap} title="Can you trust the judge?">
            <JudgeCheckLine setId={round.settings.set_id} judge={round.settings.judge_model} />
          </Fold>
          <p className="text-xs text-muted">
            Judge: {round.settings.judge_model}. Improver: {round.settings.improver_model}.{answering && ' Squares fill in as answers are graded.'}
          </p>
        </div>
      )}
    </section>
  )
}

const decision = (p?: Version) => (!p || p.status === 'proposed' ? '' : p.status === 'rejected' ? 'Rejected' : 'Approved')

/** Half of the round's answers: one version's. */
function Part({ label, slots, live }: { label: string; slots: Slot[]; live: boolean }) {
  const done = asked(slots)
  const all = planned(slots)
  const pct = all ? Math.round((100 * done) / all) : 0
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className={cx(live ? 'font-semibold' : 'text-muted')}>{label}</span>
        <span className="font-semibold tabular-nums">{pct}%</span>
      </div>
      <div className="h-3 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        {/* a live bar shows a sliver before the first answer, so it is seen to be working */}
        <i className={cx('block h-full rounded-full transition-[width] duration-700', pct === 100 ? 'bg-green-500' : 'bg-accent', live && STRIPES)} style={{ width: `${live ? Math.max(pct, 4) : pct}%` }} />
      </div>
    </div>
  )
}

function Tokens({ spent, limit }: { spent: number; limit: number }) {
  const pct = limit ? Math.min(100, (100 * spent) / limit) : 0
  return (
    <div className="flex items-center gap-3 text-xs text-muted">
      <span className="shrink-0">Tokens</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
        <i className={cx('block h-full rounded-full transition-[width] duration-700', pct > 80 ? 'bg-amber-500' : 'bg-accent/60')} style={{ width: `${pct}%` }} />
      </div>
      <span className="shrink-0 tabular-nums">{tokensText(spent)} of {tokensText(limit)}</span>
    </div>
  )
}

const DOT: Record<StageState, string> = {
  done: 'border-green-500 bg-green-500 text-white',
  active: 'border-accent bg-accent text-white motion-safe:animate-beacon',
  waiting: 'border-amber-500 bg-amber-500 text-white motion-safe:animate-beacon',
  stopped: 'border-red-500 bg-red-500 text-white',
  pending: 'border-line bg-surface text-muted',
}
const STATE_TEXT: Record<StageState, string> = { done: 'done', active: 'working', waiting: 'needs you', stopped: 'stopped here', pending: 'not yet' }

function Stage({ n, icon: Icon, title, state, note, last, children }: { n: number; icon: LucideIcon; title: string; state: StageState; note?: string; last?: boolean; children: ReactNode }) {
  // open while something happens there, until the reader says otherwise
  const [picked, setPicked] = useState<boolean>()
  const open = picked ?? (state === 'active' || state === 'waiting' || state === 'stopped')
  const Glyph = state === 'done' ? Check : state === 'active' ? Loader2 : state === 'waiting' ? Hand : state === 'stopped' ? X : Icon
  return (
    <li className="relative pl-11" data-testid={`stage-${n}`} data-state={state}>
      {!last && <span aria-hidden className={cx('absolute bottom-0 left-[15px] top-9 w-0.5', state === 'done' ? 'bg-green-500' : 'bg-line')} />}
      <span aria-hidden className={cx('absolute left-0 top-1 grid size-8 place-items-center rounded-full border-2 transition-colors duration-500', DOT[state])}>
        <Glyph key={state} size={15} className={cx(state === 'active' ? 'motion-safe:animate-spin' : 'motion-safe:animate-pop-in')} />
      </span>
      <button type="button" aria-expanded={open} onClick={() => setPicked(!open)} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-surface-2/60">
        <span className={cx('text-sm', state === 'pending' ? 'text-muted' : 'font-semibold')}>{title}</span>
        <span className="sr-only">: {STATE_TEXT[state]}</span>
        {(state === 'active' || state === 'waiting' || state === 'stopped') && <Badge tone={state === 'active' ? 'accent' : state === 'waiting' ? 'amber' : 'red'}>{STATE_TEXT[state]}</Badge>}
        <span className="ml-auto text-xs tabular-nums text-muted">{note}</span>
        <ChevronDown size={15} aria-hidden className={cx('shrink-0 text-muted transition-transform', !open && '-rotate-90')} />
      </button>
      <div className={cx('px-2', last ? '' : 'pb-3')}>
        {open && <div className="space-y-3 pt-2 motion-safe:animate-fade-up">{children}</div>}
      </div>
    </li>
  )
}

const GRADE = ['bg-red-500', 'bg-amber-400', 'bg-green-500']
const GRADE_TEXT = ['wrong', 'partly right', 'right']

const markText = (m: Mark) => `${m.case}: ${m.failed ? 'failed' : m.score == null ? 'not graded' : GRADE_TEXT[m.score]}, ${Math.round(100 * m.facts)}% of facts${m.invented ? ', invented details' : ''}`

/** One square per question of each run: pass, partly, fail; empty until answered. */
function Slots({ slots, round, live }: { slots: Slot[]; round: Round; live: boolean }) {
  return (
    <div className="space-y-2.5">
      {slots.map(({ label, size, run }) => {
        const marks = run?.marks ?? []
        const t = tally(marks)
        const running = live && (run?.status === 'running' || run?.status === 'queued')
        return (
          <div key={label} className="grid items-center gap-x-3 gap-y-1 sm:grid-cols-[10rem_1fr_auto]" data-testid="slot">
            <div className="text-xs">
              {run ? <Link to={`/admin/evals/run/${run.id}`} className="font-medium hover:underline">{label}</Link> : <span className="font-medium text-muted">{label}</span>}
              <div className="text-muted">
                {!run ? 'not started' : running ? `answering ${marks.length} of ${size}` : run.status === 'done' ? (run.round_id === round.id ? 'done' : 'from an earlier round') : 'cut off, not counted'}
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {Array.from({ length: size }, (_, i) => {
                const m = marks[i]
                return m ? (
                  <span key={m.case} title={markText(m)} className={cx('size-3.5 rounded-sm motion-safe:animate-pop-in', m.score == null ? 'bg-muted/50' : GRADE[m.score], m.invented && 'ring-2 ring-fuchsia-500')} />
                ) : (
                  <span key={i} className={cx('size-3.5 rounded-sm border border-line bg-surface-2', running && i === marks.length && 'border-accent motion-safe:animate-pulse')} />
                )
              })}
            </div>
            <div className={cx('flex gap-2 text-xs tabular-nums', !marks.length && 'invisible')}>
              <span className="text-green-700 dark:text-green-400" title="right">✓ {t.right}</span>
              <span className="text-amber-700 dark:text-amber-400" title="partly right">◐ {t.partly}</span>
              <span className="text-red-700 dark:text-red-400" title="wrong">✗ {t.wrong}</span>
              {t.none > 0 && <span className="text-muted" title="failed or not graded">? {t.none}</span>}
              {t.invented > 0 && <span className="text-fuchsia-700 dark:text-fuchsia-400" title="with invented details">{t.invented} invented</span>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Fold({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-xl border border-line">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-medium">
        <Icon size={16} aria-hidden className="text-accent" />
        {title}
        <ChevronDown size={15} aria-hidden className={cx('ml-auto text-muted transition-transform', !open && '-rotate-90')} />
      </button>
      {open && <div className="border-t border-line p-3 motion-safe:animate-fade-up">{children}</div>}
    </div>
  )
}
