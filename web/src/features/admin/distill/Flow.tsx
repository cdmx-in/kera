// The picture of a job: questions flow to the teacher, answers flow on to the dataset. It is driven by the job's real
// counters: one dot per answer in hand (never more than the parallel setting), one hop to the stack for each answer
// that arrives, bars of the stack lit by the share answered, numbers that count up. CSS only (app.css, .distill-*),
// and all of it stops under prefers-reduced-motion; the numbers under the picture say the same.
import { useEffect, useRef, useState } from 'react'
import { Check, Coins, MessageSquareText } from 'lucide-react'
import { cx } from '@/lib/format'
import { inflight, num, pct, remaining, stackLevel, tokensText, type Job } from './distill'

const BARS = 5

/** Counts from the last shown value to the target in about half a second; jumps at once for reduced motion. */
export function useCountUp(target: number): number {
  const [v, setV] = useState(target)
  const from = useRef(target)
  useEffect(() => {
    const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    if (calm || from.current === target) {
      from.current = target
      setV(target)
      return
    }
    const a = from.current
    const t0 = performance.now()
    let raf = 0
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 500)
      from.current = Math.round(a + (target - a) * (1 - (1 - p) ** 3))
      setV(from.current)
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target])
  return v
}

type Counters = Pick<Job, 'done' | 'total' | 'tokens' | 'status' | 'settings' | 'counts'>

/** `demo` loops two dots for the empty state: no real job behind it. */
export function Flow({ job, demo }: { job: Counters; demo?: boolean }) {
  const live = demo || job.status === 'running'
  const waiting = job.status === 'queued'
  const dots = demo ? 2 : inflight(job)
  const lit = demo ? 3 : stackLevel(job.done, job.total, BARS)
  const left = demo ? 3 : remaining(job)
  const label = demo
    ? 'Questions go to the teacher, and its answers fill a dataset.'
    : `${job.done} of ${job.total} questions answered, ${job.tokens} tokens used, ${job.counts.kept} answers kept${live ? '. The teacher is working.' : ''}`
  return (
    <div className="space-y-3" data-testid="flow" data-live={live || undefined}>
      <svg viewBox="0 0 640 150" role="img" aria-label={label} className="mx-auto h-auto max-h-72 w-full">
        {/* the lines */}
        <line x1="130" y1="75" x2="284" y2="75" className="stroke-line" strokeWidth="2" strokeDasharray="4 5" />
        <line x1="356" y1="75" x2="500" y2="75" className="stroke-line" strokeWidth="2" strokeDasharray="4 5" />

        {/* questions waiting: a small pile that thins as the teacher takes them */}
        <rect x="10" y="30" width="120" height="90" rx="14" className="fill-surface-2 stroke-line" />
        {[0, 1, 2].map((i) => (
          <rect key={i} x={26 + i * 6} y={44 + i * 6} width="64" height="12" rx="4" className="fill-accent-soft stroke-accent/40" opacity={demo || (job.total > 0 && left / job.total > i / 3) ? 1 : 0.25} />
        ))}
        <text x="70" y="106" textAnchor="middle" className="fill-current text-[12px] font-medium">Questions</text>

        {/* the teacher */}
        {live && <circle cx="320" cy="75" r="34" className="distill-ring fill-none stroke-accent" strokeWidth="2" />}
        <circle cx="320" cy="75" r="34" className={cx('stroke-accent', live ? 'fill-accent-soft' : 'fill-surface-2')} strokeWidth="2" />
        <text x="320" y="79" textAnchor="middle" className="fill-current text-[12px] font-medium">Teacher</text>

        {/* the dataset: a stack of bars, lit from the bottom as answers arrive */}
        {Array.from({ length: BARS }, (_, i) => {
          const on = i < lit
          return <rect key={i} x="510" y={102 - i * 18} width="120" height="13" rx="4" className={cx('distill-bar stroke-line', on ? 'fill-accent' : 'fill-surface-2')} opacity={on ? 1 : 0.7} />
        })}
        <text x="570" y="142" textAnchor="middle" className="fill-current text-[12px] font-medium">Dataset</text>

        {/* dots in flight: one per answer in hand */}
        {Array.from({ length: dots }, (_, i) => (
          <circle key={i} cx="130" cy="75" r="5" className="distill-fly fill-accent" style={{ '--i': i, '--d': '150px' } as React.CSSProperties} />
        ))}
        {/* one hop on to the dataset for each answer that arrives (the key restarts it) */}
        {live && (demo || job.done > 0) && <circle key={demo ? 'demo' : job.done} cx="356" cy="75" r="5" className={cx('distill-hop fill-ok', demo && 'distill-loop')} style={{ '--d': '146px' } as React.CSSProperties} />}
      </svg>
      <Stats job={job} demo={demo} waiting={waiting} />
    </div>
  )
}

function Stats({ job, demo, waiting }: { job: Counters; demo?: boolean; waiting: boolean }) {
  const done = useCountUp(demo ? 0 : job.done)
  const tokens = useCountUp(demo ? 0 : job.tokens)
  const kept = useCountUp(demo ? 0 : job.counts.kept)
  if (demo) return null
  const p = pct(job.done, job.total)
  return (
    <div className="space-y-2.5">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-accent-soft" role="progressbar" aria-label="Questions answered" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
        <i className="block h-full rounded-full bg-accent transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${p}%` }} />
      </div>
      <dl className="grid grid-cols-3 gap-3" data-testid="flow-stats">
        <Stat icon={MessageSquareText} label="Answered">
          <span data-testid="stat-done">{num(done)}</span>
          <span className="text-sm font-normal text-muted"> of {num(job.total)}</span>
          {waiting && <span className="ml-1.5 text-xs font-normal text-muted">waiting for its turn</span>}
        </Stat>
        <Stat icon={Coins} label="Tokens used">
          <span title={`${num(job.tokens)} tokens`} data-testid="stat-tokens">{tokensText(tokens)}</span>
          {job.settings.spend_limit > 0 && <span className="text-sm font-normal text-muted"> of {tokensText(job.settings.spend_limit)}</span>}
        </Stat>
        <Stat icon={Check} label="Kept">
          {/* a new value pops in, so a change is noticed without reading */}
          <span key={job.counts.kept} className="inline-block animate-pop-in" data-testid="stat-kept">{num(kept)}</span>
          <span className="text-sm font-normal text-muted">
            {' '}
            · {num(job.counts.dropped)} dropped
          </span>
        </Stat>
      </dl>
    </div>
  )
}

function Stat({ icon: Icon, label, children }: { icon: typeof Check; label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <dt className="flex items-center gap-1.5 text-xs font-medium text-muted">
        <Icon size={13} aria-hidden /> {label}
      </dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{children}</dd>
    </div>
  )
}
