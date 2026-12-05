// The loss curve: how far the student still is from its examples, step by step, from the events the trainer posts.
// One SVG polyline. It draws itself in once when it first appears (stroke-dashoffset, app.css .ft-draw) and then
// simply grows as events arrive; a dot marks the newest point. The sentence under it says the same in words.
import { useMemo } from 'react'
import { curve, curveSummary, lossText, type Box, type EventItem } from './finetune'

const BOX: Box = { w: 640, h: 200, pad: [52, 12, 14, 28] }

export function LossCurve({ events, step, totalSteps, live }: { events: EventItem[]; step: number; totalSteps: number; live: boolean }) {
  const c = useMemo(() => curve(events, totalSteps, BOX), [events, totalSteps])
  const [pl, pr, pt, pb] = BOX.pad
  const label = curveSummary(c, step, totalSteps)
  const base = BOX.h - pb
  return (
    <figure className="space-y-2" data-testid="loss-curve" data-points={c.count}>
      <svg viewBox={`0 0 ${BOX.w} ${BOX.h}`} role="img" aria-label={label} className="h-auto w-full max-w-2xl">
        {/* the frame: a base line and a line at the top */}
        <line x1={pl} y1={base} x2={BOX.w - pr} y2={base} className="stroke-line" strokeWidth="1" />
        <line x1={pl} y1={pt} x2={pl} y2={base} className="stroke-line" strokeWidth="1" />
        <line x1={pl} y1={pt} x2={BOX.w - pr} y2={pt} className="stroke-line" strokeDasharray="3 5" strokeWidth="1" />
        {c.count > 0 && (
          <>
            <text x={pl - 6} y={pt + 4} textAnchor="end" className="fill-muted text-[17px] tabular-nums">{lossText(c.max)}</text>
            <text x={pl - 6} y={base} textAnchor="end" className="fill-muted text-[17px] tabular-nums">{lossText(c.min)}</text>
          </>
        )}
        <text x={pl} y={BOX.h - 7} className="fill-muted text-[17px]">step 0</text>
        <text x={BOX.w - pr} y={BOX.h - 7} textAnchor="end" className="fill-muted text-[17px] tabular-nums">{totalSteps > 0 ? `step ${totalSteps.toLocaleString('en-US')}` : 'steps'}</text>
        {c.points && (
          <>
            {/* pathLength 1 makes the dash one whole line, whatever its length */}
            <polyline points={c.points} pathLength={1} fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="ft-draw stroke-accent" />
            {c.last && <circle cx={c.last.x} cy={c.last.y} r="4" className="fill-accent" />}
            {live && c.last && <circle cx={c.last.x} cy={c.last.y} r="4" className="distill-ring fill-none stroke-accent" strokeWidth="2" />}
          </>
        )}
      </svg>
      <figcaption className="text-xs leading-relaxed text-muted" data-testid="curve-summary">
        {c.count ? label : 'The curve appears when the first loss arrives, a minute or two after training starts.'} Lower is better, and a fall is a good sign, not proof: the test decides.
      </figcaption>
    </figure>
  )
}
