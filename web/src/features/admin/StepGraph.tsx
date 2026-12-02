// The step graph: the steps a script declared may follow each other, drawn as one row of nodes, with the way the run
// went drawn bold. Only for a run whose script declared edges; the waterfall below stays the timeline.
import { useId } from 'react'
import { Workflow } from 'lucide-react'
import { cx } from '@/lib/format'
import { stageTitle, type Run, type Stage, type Step, type StepStatus } from './pipelines'
import { graphBox, graphLayout, graphText, stepGraph, type GraphEdge } from './runview'
import { StatusChip } from './status'

/** Taken edges are bold, declared ones that were not taken thin, taken ones nobody declared bold and dashed. */
const look = (e: GraphEdge) => (!e.declared ? 'undeclared' : e.taken ? 'taken' : 'idle')
const stroke = { taken: 'stroke-accent', idle: 'stroke-muted/60', undeclared: 'stroke-warn' }
const fill = { taken: 'fill-accent', idle: 'fill-muted/60', undeclared: 'fill-warn' }

function Sample({ kind, label }: { kind: keyof typeof stroke; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <svg width="26" height="8" aria-hidden className="overflow-visible">
        <line x1="0" y1="4" x2="26" y2="4" className={stroke[kind]} strokeWidth={kind === 'idle' ? 1.25 : 2.5} strokeDasharray={kind === 'undeclared' ? '5 3' : undefined} />
      </svg>
      {label}
    </span>
  )
}

export function StepGraph({ run, steps, stages }: { run: Run; steps: Step[]; stages: Stage[] | undefined }) {
  const id = `graph${useId().replace(/[^A-Za-z0-9]/g, '')}` // marker ids go into url(#...)
  const g = stepGraph(steps, run.edges ?? [])
  const box = graphLayout(g)
  const title = (name: string) => stageTitle({ name, kera: false }, stages)
  const off = (e: GraphEdge) => `${id}-${look(e)}`
  const odd = g.edges.some((e) => !e.declared)
  return (
    <section data-testid="step-graph" aria-labelledby={`${id}-title`} className="overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-1 pt-3.5">
        <span className="grid size-6 place-items-center rounded-md bg-surface-2 text-muted">
          <Workflow size={13} aria-hidden />
        </span>
        <h3 id={`${id}-title`} className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-muted">
          Step graph
        </h3>
        <span aria-hidden className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <Sample kind="taken" label="taken" />
          <Sample kind="idle" label="not taken" />
          {odd && <Sample kind="undeclared" label="taken, not declared" />}
        </span>
      </header>
      <div className="overflow-x-auto px-4 pb-3 pt-1">
        <div aria-hidden className="relative" style={{ width: box.width, height: box.height }}>
          <svg width={box.width} height={box.height} className="absolute inset-0 overflow-visible">
            <defs>
              {(['taken', 'idle', 'undeclared'] as const).map((k) => (
                <marker key={k} id={`${id}-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto" markerUnits="userSpaceOnUse">
                  <path d="M0 0 L10 5 L0 10 z" className={fill[k]} />
                </marker>
              ))}
            </defs>
            {/* the taken edges last, so they sit on top */}
            {g.edges
              .map((e, i) => ({ e, d: box.paths[i] }))
              .sort((a, b) => Number(a.e.taken) - Number(b.e.taken))
              .map(({ e, d }) => (
                <path
                  key={`${e.from}-${e.to}`}
                  d={d}
                  fill="none"
                  data-edge={`${g.nodes[e.from].name}>${g.nodes[e.to].name}`}
                  data-look={look(e)}
                  className={stroke[look(e)]}
                  strokeWidth={e.taken ? 2.5 : 1.25}
                  strokeDasharray={e.declared ? undefined : '5 3'}
                  markerEnd={`url(#${off(e)})`}
                />
              ))}
          </svg>
          {g.nodes.map((n, i) => {
            const status: StepStatus = n.step?.status ?? (run.status === 'running' ? 'pending' : 'skipped')
            const ran = n.runs > 0
            return (
              <div
                key={n.name}
                data-testid="graph-node"
                data-ran={ran}
                className={cx('absolute flex flex-col justify-between rounded-xl border bg-surface px-2.5 py-2', ran ? 'border-fg/25 shadow-[0_1px_2px_rgb(0_0_0/0.06)]' : 'border-dashed border-line opacity-60')}
                style={{ left: box.nodes[i].x, top: box.nodes[i].y, width: graphBox.w, height: graphBox.h }}
              >
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className={cx('min-w-0 truncate text-[13px] font-semibold', ran ? 'text-fg' : 'text-muted')} title={title(n.name)}>
                    {title(n.name)}
                  </span>
                  {n.runs > 1 && <span className="shrink-0 rounded bg-accent-soft px-1 text-[11px] font-semibold tabular-nums text-accent-ink">×{n.runs}</span>}
                </span>
                <StatusChip status={status} bare />
              </div>
            )
          })}
        </div>
      </div>
      <div className="sr-only">
        <ul>
          {graphText(g, title).map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>
    </section>
  )
}
