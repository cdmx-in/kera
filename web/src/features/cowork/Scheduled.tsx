// The Scheduled tab of Cowork: saved tasks the server starts by itself. Each run is an ordinary task on the Tasks tab.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, CircleAlert, ListChecks, Pause, Link2, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { api } from '@/api/client'
import { useMe, useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { toast } from '@/stores/toast'
import { copyShareLink } from '@/features/chat/actions'
import { IconButton } from '@/ui/Dialog'
import { LoadFailed, Spinner, Switch } from '@/ui/misc'
import { Card, Confirm } from '@/features/admin/ui'
import { tabCls } from '@/features/admin/Frame'
import { ModelIcon } from '@/features/header/ModelPicker'
import { Empty, btn, btnPrimary } from '@/features/workspace/ui'
import { StatusBadge, TopBar } from './TaskPage'
import { scheduleWhen, windowText, type Schedule } from './lib'

const when = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const nextAt = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
/** "in 14 hours", "tomorrow": how far off an epoch-seconds time is, in the largest whole unit. */
const away = (sec: number) => {
  const d = sec - Date.now() / 1000
  const a = Math.abs(d)
  return a < 3600 ? rtf.format(Math.round(d / 60), 'minute') : a < 86400 ? rtf.format(Math.round(d / 3600), 'hour') : rtf.format(Math.round(d / 86400), 'day')
}

/** Row grid shared by the header and the rows: Task, Schedule, Next run, Last run, actions. */
const cols = 'sm:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_11rem_minmax(0,1.3fr)_14rem]'
const head = 'text-[11px] font-semibold uppercase tracking-wider text-muted'
/** Primary and secondary buttons of this tab: h-8 because the optical label is trimmed to cap height and no longer props the height up. */
const primary = cx(btnPrimary, 'h-8')
const secondary = cx(btn, 'h-8')

/** Tasks | Scheduled with live counts: the Workspace/Admin tab strip, shown only to people who may schedule. */
export function CoworkTabs({ active }: { active: 'tasks' | 'scheduled' }) {
  const tasks = useQuery({ queryKey: ['chats', 'cowork'], queryFn: () => api<{ status: string }[]>('/api/v1/cowork') })
  const jobs = useQuery({ queryKey: schedulesKey(false), queryFn: () => loadSchedules(false) })
  const busy = tasks.data?.filter((t) => t.status === 'running' || t.status === 'needs_input').length ?? 0
  const tab = (to: string, label: string, Icon: typeof ListChecks, on: boolean, id: string, count: number, hot = false) => (
    <Link to={to} data-testid={id} aria-current={on ? 'page' : undefined} className={cx(tabCls({ isActive: on }), 'inline-flex items-center gap-1.5')}>
      <Icon size={15} aria-hidden className={on ? 'text-accent dark:text-accent-bright' : ''} />
      {label}
      {count > 0 && (
        <span data-testid={`${id}-count`} className={cx('rounded-full px-1.5 py-px text-xs font-medium tabular-nums', hot ? 'bg-accent-soft text-accent dark:text-accent-bright' : 'bg-surface-2 text-muted')}>
          {count}
        </span>
      )}
    </Link>
  )
  return (
    <nav aria-label="Cowork sections" className="flex flex-wrap gap-x-1 border-b border-line px-3">
      {tab('/cowork', 'Tasks', ListChecks, active === 'tasks', 'tab-tasks', busy, true)}
      {tab('/cowork?tab=scheduled', 'Scheduled', CalendarClock, active === 'scheduled', 'tab-scheduled', jobs.data?.length ?? 0)}
    </nav>
  )
}

export const schedulesKey = (all: boolean) => ['cowork', 'schedules', all] as const
export const loadSchedules = (all: boolean) => api<Schedule[]>(`/api/v1/cowork/schedules${all ? '?all=1' : ''}`)

export default function Scheduled() {
  const me = useMe()
  const models = useModels()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [all, setAll] = useState(false)
  const [doomed, setDoomed] = useState<Schedule | null>(null)
  const [busy, setBusy] = useState('')
  const admin = me.data?.role === 'admin'
  const jobs = useQuery({
    queryKey: schedulesKey(all),
    queryFn: () => loadSchedules(all),
    refetchInterval: (q) => (q.state.data?.some((j) => j.last_status === 'running') ? 5000 : false),
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['cowork', 'schedules'] })

  const toggle = async (j: Schedule, enabled: boolean) => {
    try {
      await api(`/api/v1/cowork/schedules/${j.id}`, { method: 'PUT', json: { enabled } })
      await refresh()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not change the task', 'error')
    }
  }
  const runNow = async (j: Schedule) => {
    setBusy(j.id)
    try {
      const r = await api<{ chat_id: string }>(`/api/v1/cowork/schedules/${j.id}/run`, { method: 'POST' })
      await refresh()
      navigate(`/cowork/${r.chat_id}`)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start the task', 'error')
    } finally {
      setBusy('')
    }
  }
  const remove = async () => {
    if (!doomed) return
    try {
      await api(`/api/v1/cowork/schedules/${doomed.id}`, { method: 'DELETE' })
      await refresh()
      setDoomed(null)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not delete the task', 'error')
    }
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar>
        <h1 className="flex-1 text-[15px] font-semibold">Cowork</h1>
        <Link to="/cowork/new?when=daily" data-testid="new-scheduled-task" className={primary}>
          <Plus size={15} aria-hidden />
          <span className="optical">New scheduled task</span>
        </Link>
      </TopBar>
      <CoworkTabs active="scheduled" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[100rem] space-y-3 p-4 sm:p-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1">
            <p className="text-sm text-muted">Tasks the assistant starts by itself. Each run appears under Tasks.</p>
            {admin && (
              <label className="flex items-center gap-2 text-sm text-muted">
                All users
                <Switch checked={all} onChange={setAll} label="Show every user's scheduled tasks" testId="schedules-all" />
              </label>
            )}
          </div>
          {jobs.isPending ? (
            <div className="grid place-items-center py-10 text-muted">
              <Spinner size={20} />
            </div>
          ) : jobs.isError ? (
            <LoadFailed what="list of scheduled tasks" />
          ) : !jobs.data.length ? (
            <Empty
              icon={CalendarClock}
              title={all ? 'Nobody has scheduled a task yet' : 'No scheduled tasks yet'}
              action={
                !all && (
                  <Link to="/cowork/new?when=daily" className={primary}>
                    <Plus size={15} aria-hidden />
                    <span className="optical">New scheduled task</span>
                  </Link>
                )
              }
            >
              {all ? 'Scheduled tasks from every user show up here.' : 'Save a task with a schedule and the assistant runs it by itself, using your connected apps. Each run appears under Tasks.'}
            </Empty>
          ) : (
            <Card>
              <div className={cx('hidden gap-x-4 border-b border-line bg-surface-2/50 px-5 py-2.5 sm:grid', cols)} aria-hidden>
                <span className={head}>Task</span>
                <span className={head}>Schedule</span>
                <span className={head}>Next run</span>
                <span className={head}>Last run</span>
                <span className={cx(head, 'text-right')}>Actions</span>
              </div>
              <ul className="divide-y divide-line">
                {jobs.data.map((j) => {
                  const m = models.data?.find((x) => x.id === j.model_id)
                  return (
                    <li key={j.id} data-testid="schedule-row" data-id={j.id} data-enabled={j.enabled} className={cx('grid gap-x-4 gap-y-2.5 px-5 py-4 transition-colors hover:bg-surface-2/40 sm:items-center', cols)}>
                      <div className={cx('flex min-w-0 items-center gap-3.5', !j.enabled && 'opacity-60')}>
                        {m ? (
                          <ModelIcon m={m} size="md" />
                        ) : (
                          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 text-muted">
                            <CalendarClock size={16} aria-hidden />
                          </span>
                        )}
                        <span className="min-w-0">
                          <span className="line-clamp-2 break-words font-medium leading-snug" title={j.title}>
                            {j.title}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-muted">{[m?.name ?? j.model_id, j.owner && (j.owner.name || j.owner.email)].filter(Boolean).join(' · ')}</span>
                        </span>
                      </div>
                      <div className={cx('min-w-0', !j.enabled && 'opacity-60')}>
                        <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-surface-2 px-2.5 text-xs font-medium">
                          <CalendarClock size={13} className="text-muted" aria-hidden />
                          <span className="optical">{scheduleWhen(j)}</span>
                        </span>
                        {windowText(j) && (
                          <span data-testid="schedule-window" className="mt-1 block pl-1 text-xs text-muted">
                            Only {windowText(j)}
                          </span>
                        )}
                        <span className="mt-1 block truncate pl-1 text-xs text-muted">{j.timezone}</span>
                      </div>
                      <div className="text-sm">
                        {j.enabled ? (
                          <>
                            <span className="block">
                              <span className="text-muted sm:hidden">Next </span>
                              {nextAt(j.next_run_at)}
                            </span>
                            <span className="block text-xs text-muted">{away(j.next_run_at)}</span>
                          </>
                        ) : (
                          <span className="inline-flex h-6 items-center gap-1 rounded-full bg-amber-500/15 px-2.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                            <Pause size={12} aria-hidden />
                            <span className="optical">Paused</span>
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 text-sm">
                        {j.last_chat_id && j.last_run_at ? (
                          <Link to={`/cowork/${j.last_chat_id}`} data-testid="last-run" className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-muted hover:text-fg">
                            <span>
                              <span className="sm:hidden">Last run </span>
                              {when(j.last_run_at)}
                            </span>
                            {j.last_status && <StatusBadge status={j.last_status} />}
                          </Link>
                        ) : (
                          <span className="text-muted">Never run</span>
                        )}
                        {!j.owner && j.share_runs && (
                          <div className="mt-1 text-xs">
                            {j.last_share_id ? (
                              <button type="button" data-testid="copy-share-link" onClick={() => void copyShareLink(j.last_share_id!)} className="inline-flex items-center gap-1 text-muted hover:text-fg">
                                <Link2 size={12} aria-hidden />
                                Copy share link
                              </button>
                            ) : (
                              <span data-testid="share-pending" className="text-muted">Shared: the link appears after the next run finishes</span>
                            )}
                          </div>
                        )}
                      </div>
                      {!j.owner ? (
                        <div className="flex items-center gap-1.5 sm:justify-end">
                          <Switch checked={j.enabled} onChange={(v) => void toggle(j, v)} label={`${j.enabled ? 'Pause' : 'Resume'} ${j.title}`} testId="schedule-enabled" />
                          <button type="button" className={cx(secondary, 'ml-1')} disabled={busy === j.id || j.last_status === 'running'} onClick={() => void runNow(j)} data-testid="run-now">
                            <Play size={14} aria-hidden />
                            <span className="optical">Run now</span>
                          </button>
                          <Link to={`/cowork/new?schedule=${j.id}`} aria-label={`Edit ${j.title}`} title="Edit" data-testid="edit-schedule" className="inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg">
                            <Pencil size={15} />
                          </Link>
                          <IconButton label={`Delete ${j.title}`} onClick={() => setDoomed(j)} data-testid="delete-schedule">
                            <Trash2 size={15} />
                          </IconButton>
                        </div>
                      ) : (
                        <span />
                      )}
                      {j.last_error && (
                        <p data-testid="last-error" className="flex items-start gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 sm:col-span-full dark:text-red-400">
                          <CircleAlert size={14} className="mt-px shrink-0" aria-hidden />
                          <span className="min-w-0 break-words">{j.last_error}</span>
                        </p>
                      )}
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}
        </div>
      </div>
      <Confirm open={!!doomed} title={`Delete “${doomed?.title ?? ''}”?`} body="It stops running. Tasks it already ran stay on the Tasks tab." onConfirm={remove} onClose={() => setDoomed(null)} />
    </div>
  )
}
