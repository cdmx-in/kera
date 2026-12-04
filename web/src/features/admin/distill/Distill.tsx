// Admin > Distillation: the jobs, newest first, and a friendly start for the first one.
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Plus } from 'lucide-react'
import { api } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { modelName } from '../ImproveFields'
import { Btn, Card, Loading, Page, scrollCls, tdCls, theadCls, thCls } from '../ui'
import { DistillNew, Learns } from './DistillNew'
import { DistillRun, LocalityPill, StatusPill } from './DistillRun'
import { BASE, isLive, JOBS, num, pct, type Job } from './distill'
import { Flow } from './Flow'
import { Glossary } from './Glossary'
import { WHAT_IS } from './help'

/** sub: undefined = the list, 'new' = the wizard, anything else = a job's id. */
export function DistillationPage({ sub }: { sub?: string }) {
  if (sub === 'new') return <DistillNew />
  return sub ? <DistillRun key={sub} id={sub} /> : <Jobs />
}

const DEMO = { done: 2, total: 5, tokens: 0, status: 'running' as const, settings: { parallel: 2, drop_below: 0 as const, spend_limit: 0, val_percent: 10 }, counts: { pending: 0, kept: 0, dropped: 0 } }

function Jobs() {
  const nav = useNavigate()
  const models = useModels()
  const jobs = useQuery({ queryKey: JOBS, queryFn: () => api<Job[]>(`${BASE}/jobs`), refetchInterval: (q) => (q.state.data?.some((j) => isLive(j.status)) ? 3000 : false) })
  const add = (
    <Btn variant="primary" onClick={() => nav('/admin/distillation/new')} data-testid="new-distillation">
      <Plus size={15} aria-hidden /> New distillation
    </Btn>
  )
  return (
    <Page title="Distillation" actions={jobs.data?.length ? add : undefined}>
      <Loading q={jobs} />
      {jobs.data && !jobs.data.length && (
        <section className="grid items-center gap-6 rounded-2xl border border-line bg-surface p-6 lg:grid-cols-[1fr_auto]" data-testid="distill-empty">
          <div className="max-w-2xl space-y-3">
            <h3 className="text-lg font-semibold tracking-tight">Teach a smaller model what a strong one knows</h3>
            <p className="text-sm leading-relaxed text-muted">{WHAT_IS}</p>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
              <li>Choose the questions and a teacher.</li>
              <li>Watch the answers arrive, then keep the ones you trust.</li>
              <li>Download the dataset.</li>
            </ol>
            <div>{add}</div>
          </div>
          <div className="w-full lg:w-[28rem]" aria-hidden>
            <Flow job={DEMO} demo />
          </div>
          <div className="space-y-3 lg:col-span-2">
            <Learns />
            <Glossary />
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
                  <th className={thCls}>Progress</th>
                  <th className={cx(thCls, 'max-lg:hidden')}>Teacher</th>
                  <th className={cx(thCls, 'max-lg:hidden')}>Data</th>
                  <th className={cx(thCls, 'max-lg:hidden')}>Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {jobs.data.map((j) => (
                  <tr key={j.id} data-testid="job-row">
                    <td className={tdCls}>
                      <Link to={`/admin/distillation/${j.id}`} className="font-medium hover:underline">
                        {j.name}
                      </Link>
                      {/* the Teacher, Data and Created columns do not fit a phone: they live here instead */}
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted lg:hidden" data-testid="job-small">
                        <LocalityPill locality={j.locality} />
                        <span>{j.source.kind === 'import' ? 'Imported' : modelName(models.data, j.teacher_model)}</span>
                        <time dateTime={j.created_at}>{new Date(j.created_at).toLocaleDateString()}</time>
                      </span>
                    </td>
                    <td className={tdCls}>
                      <StatusPill status={j.status} />
                    </td>
                    <td className={tdCls}>
                      <span className="tabular-nums">
                        {num(j.done)}/{num(j.total)}
                      </span>
                      <span className="text-muted"> ({pct(j.done, j.total)}%)</span>
                      <span className="block text-xs text-muted">
                        {num(j.counts.kept)} kept, {num(j.counts.dropped)} dropped{j.flagged ? `, ${num(j.flagged)} flagged` : ''}
                      </span>
                    </td>
                    <td className={cx(tdCls, 'max-lg:hidden')}>{j.source.kind === 'import' ? <span className="text-muted">Imported</span> : modelName(models.data, j.teacher_model)}</td>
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
