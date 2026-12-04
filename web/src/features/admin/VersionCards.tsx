// The versions of an improvement target as cards: what the rule said and why, the four measures, what changed.
import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, CircleCheck, Undo2 } from 'lucide-react'
import { cx } from '@/lib/format'
import { MEASURE } from './ImproveFields'
import { changeOf, MEASURE_LABEL, MEASURES, scoreText, verdictText, type Settings, type TargetPage, type Version } from './improvement'
import { ago } from './lib'
import { DiffView } from './PipelineScript'
import { collapseDiff, diffLines } from './pipelines'
import { Badge } from './ui'
import type { Tone } from './evals'

const ORIGIN = { live: 'First version', outside: 'Changed by a person', improver: 'Proposed' } as const
const STATUS: Record<string, [string, Tone]> = {
  kept: ['kept', 'green'],
  rolled_back: ['rolled back', 'red'],
  rejected: ['rejected', 'amber'],
  proposed: ['waiting for you', 'amber'],
  approved: ['being measured', 'accent'],
  refused: ['unusable reply', 'grey'],
}
export const CHANGE = {
  good: 'bg-ok-soft text-ok-ink',
  flat: 'bg-surface-2 text-muted',
  poor: 'bg-warn-soft text-warn-ink',
  bad: 'bg-bad-soft text-bad-ink',
}

const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 })

/** The rule's answer in a sentence, with the measures that broke it. */
export function VerdictBanner({ v, limits }: { v: Version; limits: Settings['measures'] }) {
  const verdict = v.verdict!
  const of = (tone: string) => verdict.measures.filter((c) => changeOf(c, limits[c.name])?.tone === tone)
  const broke = of('bad')
  const better = of('good')
  const Icon = verdict.keep ? CircleCheck : Undo2
  return (
    <div className={cx('flex gap-3 rounded-xl p-3.5', verdict.keep ? 'bg-ok-soft text-ok-ink' : 'bg-bad-soft text-bad-ink')} data-testid="verdict">
      <Icon size={20} aria-hidden className="mt-0.5 shrink-0" />
      <div className="space-y-0.5 text-sm">
        <p className="font-semibold">
          {v.origin === 'outside' && 'Advice only. '}
          {verdictText(verdict)}
        </p>
        {broke.map((c) => (
          <p key={c.name}>
            {MEASURE_LABEL[c.name]}: {changeOf(c)!.text}, where {limits[c.name].tolerance}
            {c.name === 'tokens' ? '%' : ' points'} is allowed.
          </p>
        ))}
        {!verdict.keep && better.length > 0 && <p>Better on: {better.map((c) => MEASURE_LABEL[c.name].toLowerCase()).join(', ')}.</p>}
      </div>
    </div>
  )
}

/** The four measures of a version, large: the held-out score, which decides, once there is one. limits: show the change. */
export function MeasureTiles({ v, limits }: { v?: Version; limits?: Settings['measures'] }) {
  if (!v || !(v.dev.runs || v.test.runs)) return null
  const heldOut = v.test.runs - v.test.ungraded > 0
  const main = heldOut ? v.test : v.dev
  return (
    <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {MEASURES.map((m) => {
        const c = limits && v.verdict?.measures.find((x) => x.name === m)
        const change = c ? changeOf(c, limits[m]) : undefined
        const Icon = MEASURE[m].icon
        const value = main[m]
        return (
          <div key={m} className={cx('flex flex-col gap-2 rounded-xl border p-3.5', change?.tone === 'bad' ? 'border-red-500' : 'border-line')} data-testid={`tile-${m}`}>
            <dt className="flex items-center gap-1.5 text-xs font-medium text-muted">
              <Icon size={14} aria-hidden /> {MEASURE_LABEL[m]}
            </dt>
            <dd className="flex flex-col gap-2">
              <span className="text-2xl font-semibold leading-none tabular-nums">{scoreText(main, m)}</span>
              {m !== 'tokens' && (
                <span className="block h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                  <i className={cx('block h-full rounded-full transition-[width] duration-700', m === 'invented' ? 'bg-red-400' : 'bg-accent')} style={{ width: `${Math.min(100, value ?? 0)}%` }} />
                </span>
              )}
              {change && (
                <span className={cx('inline-flex items-center gap-1 self-start rounded-full px-2 py-0.5 text-xs font-medium', CHANGE[change.tone])}>
                  {change.text !== 'unchanged' && (change.up ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />)}
                  {change.text}
                  {change.word && ` · ${change.word}`}
                </span>
              )}
              <span className="text-xs leading-relaxed text-muted">
                {heldOut ? 'held-out' : 'dev'}
                {c?.cur != null && `, was ${num(c.cur)}`}
                {heldOut && <span className="block">dev {scoreText(v.dev, m)}</span>}
              </span>
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

export function VersionList({ page }: { page: TargetPage }) {
  return (
    <div className="space-y-4" data-testid="versions">
      <p className="text-xs text-muted">Newest first. The large numbers are on the held-out questions, which decide; grades, facts and invented details are in points from 0 to 100, tokens are per answer.</p>
      {page.versions.map((v) => (
        <VersionCard key={v.id} page={page} v={v} />
      ))}
    </div>
  )
}

function VersionCard({ page, v }: { page: TargetPage; v: Version }) {
  const limits = page.rounds.find((r) => r.id === v.round_id)?.settings.measures ?? page.settings.measures
  const parent = page.versions.find((x) => x.id === v.parent_id)
  const status = STATUS[v.status]
  const current = v.id === page.current_version_id
  return (
    <article className={cx('overflow-hidden rounded-2xl border bg-surface', current ? 'border-accent' : 'border-line')} data-testid="version-row">
      <header className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2/40 px-5 py-3">
        <h3 className="text-[15px] font-semibold">{ORIGIN[v.origin]}</h3>
        {current && <Badge tone="accent">current</Badge>}
        {v.applied && <Badge tone="green">live</Badge>}
        {status && <Badge tone={status[1]}>{status[0]}</Badge>}
        <span className="ml-auto text-xs text-muted">{[ago(v.created_at), v.model, v.effort].filter(Boolean).join(' · ')}</span>
      </header>
      <div className="space-y-4 p-4 sm:p-5">
        {v.verdict && <VerdictBanner v={v} limits={limits} />}
        <MeasureTiles v={v} limits={v.verdict ? limits : undefined} />
        {v.reason && (
          <section className="space-y-1">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Why this change</h4>
            <p className="max-w-4xl text-sm leading-relaxed">{v.reason}</p>
          </section>
        )}
        {v.note && <p className="text-sm text-muted">{v.note}</p>}
        <div className="space-y-2">
          {parent && v.status !== 'refused' && parent.instructions !== v.instructions && (
            <More title="What changed in the instructions">
              <DiffView items={collapseDiff(diffLines(parent.instructions, v.instructions))} />
            </More>
          )}
          <More title="Full instructions">
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap p-3 text-xs leading-relaxed">{v.instructions || '(none of its own)'}</pre>
          </More>
        </div>
      </div>
    </article>
  )
}

function More({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="rounded-xl border border-line">
      <summary className="cursor-pointer px-3 py-2.5 text-sm font-medium">{title}</summary>
      <div className="border-t border-line">{children}</div>
    </details>
  )
}
