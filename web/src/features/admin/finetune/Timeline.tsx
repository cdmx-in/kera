// The six phases of a job in order. The node that is working glows (CSS, off for reduced motion); each node also says
// its state in words, so colour and motion are never the only signal. Two cards to a row from `sm`, three from `xl`, six from `2xl` (the admin sidebar takes a quarter of the width), one below `sm`.
import { Check, CircleX, TriangleAlert, Cpu, Flag, Rocket, Scale, Upload, Server, type LucideIcon } from 'lucide-react'
import { cx } from '@/lib/format'
import { NODE_ABOUT, NODE_LABEL, NODES, nodeStates, nodeWord, type Job, type Node, type NodeState } from './finetune'

const ICON: Record<Node, LucideIcon> = { prepare: Flag, train: Cpu, upload: Upload, register: Server, evaluate: Scale, deploy: Rocket }

export function Timeline({ job }: { job: Pick<Job, 'status' | 'phase' | 'verdict'> }) {
  const states = nodeStates(job)
  return (
    <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6 2xl:gap-3" aria-label="Phases of the job" data-testid="timeline">
      {NODES.map((n, i) => (
        <NodeCard key={n} node={n} state={states[i]} index={i} status={job.status} />
      ))}
    </ol>
  )
}

function NodeCard({ node, state, index, status }: { node: Node; state: NodeState; index: number; status: Job['status'] }) {
  const Icon = ICON[node]
  const stopped = state === 'stopped'
  const untested = state === 'untested'
  return (
    <li data-testid={`node-${node}`} data-state={state} aria-current={state === 'active' ? 'step' : undefined} className="flex min-w-0 items-start gap-3 rounded-xl border border-line bg-surface p-3 2xl:flex-col 2xl:gap-2">
      {/* the bar on top joins the cards in a row: full when the node is done or working */}
      <span aria-hidden className={cx('hidden h-1 w-full rounded-full 2xl:block', state === 'done' || state === 'active' ? 'bg-accent' : stopped ? 'bg-bad' : untested ? 'bg-warn' : 'bg-line')} />
      <span
        aria-hidden
        className={cx(
          'grid size-9 shrink-0 place-items-center rounded-full border-2',
          state === 'done' && 'border-accent bg-accent text-white',
          state === 'active' && 'ft-glow border-accent bg-accent-soft text-accent-ink',
          state === 'stopped' && 'border-bad bg-bad-soft text-bad-ink',
          untested && 'border-warn bg-warn-soft text-warn-ink',
          state === 'todo' && 'border-line text-muted',
        )}
      >
        {state === 'done' ? <Check size={16} strokeWidth={3} /> : stopped ? <CircleX size={16} /> : untested ? <TriangleAlert size={16} /> : <Icon size={16} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-semibold">
            <span className="text-xs font-normal text-muted tabular-nums">{index + 1}. </span>
            {NODE_LABEL[node]}
          </span>
          <span className={cx('text-xs font-medium', state === 'active' ? 'text-accent-ink' : stopped ? 'text-bad-ink' : untested ? 'text-warn-ink' : 'text-muted')}>{nodeWord(node, state, status)}</span>
        </span>
        <span className="mt-0.5 block text-xs leading-snug text-muted">{NODE_ABOUT[node]}</span>
      </span>
    </li>
  )
}
