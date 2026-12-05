// Admin > Fine-tuning: the jobs, newest first, and a friendly start for the first one.
// sub: undefined = the list, 'new' = the wizard, anything else = a job's id.
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Ban, Check, CircleX, Clock, Loader2, PackageCheck, Plus, Scale, Server, Upload, type LucideIcon } from 'lucide-react'
import { api } from '@/api/client'
import { cx } from '@/lib/format'
import { Pill } from '@/features/cowork/wizard/ui'
import { LocalityPill } from '../distill/DistillRun'
import { Glossary } from '../distill/Glossary'
import { Btn, Card, Loading, Page, scrollCls, tdCls, theadCls, thCls } from '../ui'
import { FinetuneNew } from './FinetuneNew'
import { FinetuneRun } from './FinetuneRun'
import { BASE, isOpen, JOBS, num, PAGE_PATH, statusLabel, statusTone, stepPct, type Job, type NewInfo, type Status } from './finetune'
import { GLOSSARY, HOW_IT_GOES, WHAT_IS } from './help'
import { Demo } from './Picture'

export function FinetunePage({ sub }: { sub?: string }) {
  if (sub === 'new') return <FinetuneNew />
  return sub ? <FinetuneRun key={sub} id={sub} /> : <Jobs />
}

const ICON: Record<Status, LucideIcon> = { waiting: Clock, training: Loader2, uploading: Upload, registering: Server, evaluating: Scale, ready: PackageCheck, deployed: Check, failed: CircleX, cancelled: Ban }

/** The status as a word with an icon on a wash: never colour alone. */
export function StatusPill({ job }: { job: Pick<Job, 'status' | 'verdict'> }) {
  const { status } = job
  const Icon = ICON[status]
  return (
    <Pill tone={statusTone(job)} testId="job-status">
      <Icon size={12} aria-hidden className={cx(status === 'training' && 'motion-safe:animate-spin')} />
      {statusLabel(job)}
    </Pill>
  )
}

/** Progress in words: steps while it trains, otherwise what it is doing. */
const progressText = (j: Pick<Job, 'status' | 'step' | 'total_steps'>) => (j.status === 'training' && j.total_steps > 0 ? `${num(j.step)}/${num(j.total_steps)} (${stepPct(j.step, j.total_steps)}%)` : j.status === 'waiting' ? 'Not started' : '')

function Jobs() {
  const nav = useNavigate()
  const jobs = useQuery({ queryKey: JOBS, queryFn: () => api<Job[]>(`${BASE}/jobs`), refetchInterval: (q) => (q.state.data?.some((j) => isOpen(j.status)) ? 3000 : false) })
  // the student's name, for the list
  const info = useQuery({ queryKey: [...JOBS, 'new'], queryFn: () => api<NewInfo>(`${BASE}/new`) })
  const studentName = (id: string) => info.data?.students.find((s) => s.id === id)?.name ?? id
  const add = (
    <Btn variant="primary" onClick={() => nav(`${PAGE_PATH}/new`)} data-testid="new-finetune">
      <Plus size={15} aria-hidden /> New fine-tune
    </Btn>
  )
  return (
    <Page title="Fine-tuning" actions={jobs.data?.length ? add : undefined}>
      <Loading q={jobs} />
      {jobs.data && !jobs.data.length && (
        <section className="grid items-center gap-6 rounded-2xl border border-line bg-surface p-6 lg:grid-cols-[1fr_auto]" data-testid="finetune-empty">
          <div className="max-w-2xl space-y-3">
            <h3 className="text-lg font-semibold tracking-tight">Teach a small model to answer like a strong one</h3>
            <p className="text-sm leading-relaxed text-muted">{WHAT_IS}</p>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
              {HOW_IT_GOES.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
            <p className="text-xs text-muted">
              It starts from a finished <Link to="/admin/distillation" className="underline">distillation job</Link>.
            </p>
            <div>{add}</div>
          </div>
          <div className="w-full lg:w-[28rem]" aria-hidden>
            <Demo />
          </div>
          <div className="lg:col-span-2">
            <Glossary terms={GLOSSARY} />
          </div>
        </section>
      )}
      {!!jobs.data?.length && (
        <Card title="Jobs">
          <div className={scrollCls}>
            <table className="w-full text-sm" data-testid="jobs">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Name</th>
                  <th className={thCls}>Status</th>
                  <th className={cx(thCls, 'max-lg:hidden')}>Progress</th>
                  <th className={cx(thCls, 'max-lg:hidden')}>Student</th>
                  <th className={cx(thCls, 'max-lg:hidden')}>Data</th>
                  <th className={cx(thCls, 'max-lg:hidden')}>Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {jobs.data.map((j) => (
                  <tr key={j.id} data-testid="job-row">
                    <td className={tdCls}>
                      <Link to={`${PAGE_PATH}/${j.id}`} className="font-medium hover:underline [overflow-wrap:anywhere]">
                        {j.name}
                      </Link>
                      {/* the columns that do not fit a phone live here instead */}
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted lg:hidden" data-testid="job-small">
                        <LocalityPill locality={j.locality} />
                        <span>{studentName(j.student)}</span>
                        {progressText(j) && <span className="tabular-nums">{progressText(j)}</span>}
                        <time dateTime={j.created_at}>{new Date(j.created_at).toLocaleDateString()}</time>
                      </span>
                    </td>
                    <td className={tdCls}>
                      <StatusPill job={j} />
                    </td>
                    <td className={cx(tdCls, 'max-lg:hidden')}>
                      <span className="tabular-nums">{progressText(j)}</span>
                    </td>
                    <td className={cx(tdCls, 'max-lg:hidden')}>{studentName(j.student)}</td>
                    <td className={cx(tdCls, 'max-lg:hidden')}>
                      <LocalityPill locality={j.locality} />
                    </td>
                    <td className={cx(tdCls, 'max-lg:hidden')}>
                      <time dateTime={j.created_at} className="text-muted">{new Date(j.created_at).toLocaleDateString()}</time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </Page>
  )
}
