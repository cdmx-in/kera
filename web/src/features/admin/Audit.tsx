// Admin > Audit: who did what, when, to what. A ledger of plain sentences (audit.ts builds them), newest first,
// grouped by day; an event opens in a side panel with everything its row holds, laid out for a person.
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import { Braces, ChevronRight, CircleDot, Copy, Database, Download, History, KeyRound, LogIn, Monitor, Plug, ScrollText, Search, ShieldX, SlidersHorizontal, Smartphone, SquareTerminal, Tablet, TriangleAlert, UserX, Users, Workflow, X, type LucideIcon } from 'lucide-react'
import { api, apiFetch } from '@/api/client'
import { copyText, cx } from '@/lib/format'
import { toast } from '@/stores/toast'
import { Avatar } from '@/features/header/Header'
import { Dialog, DialogHeader, IconButton } from '@/ui/Dialog'
import { Select } from '@/ui/Select'
import { isMissing, Spinner } from '@/ui/misc'
import { enc, useGroups, useSettings, useSaveSettings, type AdminUser } from './api'
import {
  actorName,
  affected,
  auditQuery,
  categories,
  categoryOf,
  byDay,
  changes,
  dayLabel,
  describe,
  exactTime,
  kinds,
  metaRows,
  outcomeOptions,
  relative,
  rowTime,
  secretKey,
  targetName,
  unnamed,
  type AuditEvent,
  type Category,
  type Change,
  type Filters,
  type Person,
} from './audit'
import { clientText, parseUserAgent } from './useragent'
import { avatarURL, useDebounced } from './Users'
import { attempt, Badge, Btn, Card, inputAuto, inputCls, Loading, Page } from './ui'

const icons: Record<Category, LucideIcon> = { signin: LogIn, users: Users, secrets: KeyRound, pipelines: Workflow, settings: SlidersHorizontal, data: Database, other: CircleDot }
const catLabel = (c: Category) => categories.find((x) => x.key === c)?.label ?? 'Other'
const kindBadge: Record<string, string> = { api_key: 'API key', service: 'Integration', system: 'Command line' }
const kindLine: Record<string, string> = { user: 'Signed in', api_key: 'Signed in with an API key', service: 'An integration, acting on its own', system: 'The kera command on the server', anonymous: 'Not signed in' }
const outcomeWord = { ok: 'Succeeded', denied: 'Refused', failed: 'Failed' }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Colour belongs to the outcome alone: a refused event is red, a failed one amber, and each also says so in words. */
function OutcomeChip({ outcome, always }: { outcome: AuditEvent['outcome']; always?: boolean }) {
  if (outcome === 'ok' && !always) return null
  const Icon = outcome === 'denied' ? ShieldX : outcome === 'failed' ? TriangleAlert : null
  return (
    <span
      data-outcome={outcome}
      className={cx(
        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-bold uppercase leading-none tracking-[0.08em] ring-1 ring-inset ring-current/15',
        outcome === 'denied' ? 'bg-bad-soft text-bad-ink' : outcome === 'failed' ? 'bg-warn-soft text-warn-ink' : 'bg-ok-soft text-ok-ink',
      )}
    >
      {Icon && <Icon size={11} strokeWidth={2.5} aria-hidden />} {outcomeWord[outcome]}
    </span>
  )
}

/** A person's picture: their profile image, or their initial when there is none (a deleted user, no id). */
function PersonAvatar({ id, label, size }: { id: string; label: string; size: number }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="inline-block shrink-0 align-middle leading-none">
      {id && !failed ? (
        <img src={avatarURL(id)} alt="" loading="lazy" width={size} height={size} onError={() => setFailed(true)} className="rounded-full bg-surface-2 object-cover" style={{ width: size, height: size }} />
      ) : (
        <Avatar name={label.replace(/^[^\p{L}\p{N}]+/u, '') || '?'} size={size} />
      )}
    </span>
  )
}

/** Who acted: a person's picture, or an icon for the command line, an integration, a token or nobody signed in. */
function ActorAvatar({ e, size }: { e: AuditEvent; size: number }) {
  const Icon = ({ system: SquareTerminal, service: Plug, anonymous: UserX } as Record<string, LucideIcon>)[e.actor_kind] ?? (e.actor_id ? null : KeyRound)
  if (!Icon) return <PersonAvatar id={e.actor_id} label={actorName(e)} size={size} />
  return (
    <span
      className={cx('grid shrink-0 place-items-center rounded-full ring-1 ring-inset', e.actor_kind === 'anonymous' ? 'bg-surface-2 text-muted ring-line' : 'bg-accent-soft text-accent-ink ring-accent/25')}
      style={{ width: size, height: size }}
    >
      <Icon size={Math.round(size * 0.5)} aria-hidden />
    </span>
  )
}

/** The kind of event as an icon; its name is always written next to it. */
function CategoryIcon({ cat, size = 15, className }: { cat: Category; size?: number; className?: string }) {
  const Icon = icons[cat]
  return (
    <span aria-hidden className={cx('grid shrink-0 place-items-center text-accent-ink', className)}>
      <Icon size={size} />
    </span>
  )
}

/** The event as a sentence: actor and target stronger, a target user with their picture, an unnamed target as its id. */
function Sentence({ e }: { e: AuditEvent }) {
  const userTarget = e.target_type === 'user' && !!e.target_id
  return (
    <>
      {describe(e).map((p, i) =>
        p.note ? (
          <span key={i} className="text-muted">
            {p.text}
          </span>
        ) : p.strong ? (
          <strong key={i} className={cx('font-semibold', p.id && 'font-mono text-[0.9em]')} title={p.id}>
            {i > 0 && userTarget && !p.id ? (
              <>
                {/* the picture and the name's first letter never part at a line end */}
                <span className="whitespace-nowrap">
                  <span className="mr-1 inline-block align-[-3px]">
                    <PersonAvatar id={e.target_id} label={p.text} size={17} />
                  </span>
                  {[...p.text][0]}
                </span>
                {[...p.text].slice(1).join('')}
              </>
            ) : (
              p.text
            )}
          </strong>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  )
}

function Time({ at, className }: { at: string; className?: string }) {
  return (
    <time dateTime={at} title={exactTime(at)} className={cx('whitespace-nowrap tabular-nums', className)}>
      {rowTime(at)}
    </time>
  )
}

/** One event: who (picture with the kind of event on it), the sentence, how it ended, and when; it opens the details. */
export function AuditRow({ e, selected, onOpen }: { e: AuditEvent; selected?: boolean; onOpen: () => void }) {
  const bad = e.outcome !== 'ok'
  const cat = categoryOf(e.action)
  return (
    <li className={cx('relative', selected ? 'bg-accent-soft/50' : bad && (e.outcome === 'denied' ? 'bg-bad-soft/35' : 'bg-warn-soft/35'))} data-testid="audit-row">
      {(bad || selected) && <span aria-hidden className={cx('absolute inset-y-0 left-0 w-1', selected ? 'bg-accent' : e.outcome === 'denied' ? 'bg-bad' : 'bg-warn')} />}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-current={selected || undefined}
        onClick={onOpen}
        className="group flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-5"
      >
        <span className="relative mt-0.5 shrink-0">
          <ActorAvatar e={e} size={34} />
          <CategoryIcon cat={cat} size={10} className="absolute -bottom-1 -right-1 size-[18px] rounded-full bg-surface ring-2 ring-surface" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm leading-relaxed text-fg [overflow-wrap:anywhere]">
            <Sentence e={e} />
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <Time at={e.at} className="sm:hidden" />
            <span>{catLabel(cat)}</span>
            <OutcomeChip outcome={e.outcome} />
            {kindBadge[e.actor_kind] && <Badge>{kindBadge[e.actor_kind]}</Badge>}
          </span>
        </span>
        {/* on a phone the time moves under the sentence, which keeps the width */}
        <span className="flex shrink-0 items-center gap-1 pt-0.5 text-xs text-muted">
          <Time at={e.at} className="hidden sm:inline" />
          <ChevronRight size={15} aria-hidden className="transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </span>
      </button>
    </li>
  )
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{title}</h3>
      {children}
    </section>
  )
}

const dlCls = 'grid grid-cols-[minmax(5.5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm'

function Row({ k, children }: { k: ReactNode; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="pt-0.5 text-xs text-muted">{k}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

/** A face, a name and a line under it. */
function PersonRow({ avatar, name, sub }: { avatar: ReactNode; name: ReactNode; sub?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {avatar}
      <div className="min-w-0">
        <div className="font-medium [overflow-wrap:anywhere]">{name}</div>
        {sub && <div className="text-xs text-muted [overflow-wrap:anywhere]">{sub}</div>}
      </div>
    </div>
  )
}

/** A user known by id only: their account now, or that it no longer exists. */
function useUser(id: string, enabled = true) {
  const q = useQuery({ queryKey: ['admin', 'users', 'one', id], queryFn: () => api<AdminUser>(`/api/v1/users/${enc(id)}`), enabled: !!id && enabled, retry: false, staleTime: 300_000 })
  return { user: q.data, gone: isMissing(q.error), loading: q.isLoading }
}

function AffectedPerson({ p }: { p: Person }) {
  const { user, gone, loading } = useUser(p.id, !p.label)
  const name = p.label || user?.email || ''
  return (
    <PersonRow
      avatar={<PersonAvatar id={p.id} label={name} size={32} />}
      name={name || (gone ? 'A deleted user' : loading ? 'Loading…' : 'Unknown user')}
      sub={p.id && <code className="text-[11px]">{p.id}</code>}
    />
  )
}

/** A grant as people read it: "pat@example.com · can read", "Finance (group) · can edit", "Everyone · can read". */
function Principal({ p }: { p: string }) {
  const m = p.match(/^(?:(user|group):)?(\S+) (read|write)$/)
  const user = useUser(m?.[1] === 'user' && m[2] !== '*' ? m[2] : '')
  const groups = useGroups()
  if (!m) return <>{p}</>
  const [, type, id, perm] = m
  const can = perm === 'write' ? 'can edit' : 'can read'
  if (id === '*') return <>Everyone · {can}</>
  if (type === 'group') {
    const g = groups.data?.find((x) => x.id === id)
    return (
      <span className="inline-flex items-center gap-1.5">
        <Users size={13} aria-hidden className="text-muted" /> {g ? g.name : groups.isLoading ? id : 'A deleted group'} · {can}
      </span>
    )
  }
  const label = user.user?.email ?? (user.gone ? 'A deleted user' : id)
  return (
    <span className="inline-flex items-center gap-1.5">
      <PersonAvatar id={id} label={label} size={16} /> {label} · {can}
    </span>
  )
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A recorded value, readable: words for yes and no, chips for lists, an indented outline for objects, long text in a scroll box. */
function Value({ v }: { v: unknown }) {
  if (v === undefined) return <span className="italic text-muted">not recorded</span>
  if (v === null || v === '') return <span className="italic text-muted">empty</span>
  if (typeof v === 'boolean') return <>{v ? 'Yes' : 'No'}</>
  if (typeof v === 'number') return <span className="tabular-nums">{v.toLocaleString('en-US')}</span>
  if (Array.isArray(v))
    return v.length ? (
      <ul className="flex flex-wrap gap-1">
        {v.map((x, i) => (
          <li key={i} className="max-w-full rounded-md bg-surface-2 px-1.5 py-0.5 text-xs ring-1 ring-inset ring-line [overflow-wrap:anywhere]">
            <Value v={x} />
          </li>
        ))}
      </ul>
    ) : (
      <span className="italic text-muted">none</span>
    )
  if (isObj(v))
    return (
      <dl className="space-y-1 border-l-2 border-line pl-3">
        {Object.entries(v)
          .filter(([k]) => !secretKey(k))
          .map(([k, x]) => (
            <div key={k} className="flex flex-wrap gap-x-2">
              <dt className="text-muted">{k.replace(/_/g, ' ')}</dt>
              <dd className="min-w-0">
                <Value v={x} />
              </dd>
            </div>
          ))}
      </dl>
    )
  const text = String(v)
  return text.length > 160 ? <span className="block max-h-32 overflow-auto whitespace-pre-wrap rounded-md bg-bg-soft p-2 font-mono text-xs">{text}</span> : <>{text}</>
}

const tagCls = 'mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none tracking-[0.06em]'

/** Before and after: two tinted lines for a value, one line per item for a list (added, removed, kept), key by key for objects. */
function Diff({ from, to, item }: { from: unknown; to: unknown; item?: (x: unknown) => ReactNode }) {
  if (Array.isArray(from) || Array.isArray(to)) {
    const was = Array.isArray(from) ? from : null
    const now = Array.isArray(to) ? to : []
    const has = (xs: unknown[], x: unknown) => xs.some((y) => same(x, y))
    const lines: [string, unknown][] = was
      ? [...was.filter((x) => !has(now, x)).map((x): [string, unknown] => ['removed', x]), ...now.filter((x) => !has(was, x)).map((x): [string, unknown] => ['added', x]), ...now.filter((x) => has(was, x)).map((x): [string, unknown] => ['kept', x])]
      : now.map((x): [string, unknown] => ['now', x])
    return (
      <ul className="space-y-1">
        {!was && <li className="text-xs italic text-muted">The list before was not recorded. After:</li>}
        {lines.map(([how, x], i) => (
          <li key={i} className={cx('flex items-start gap-2 rounded-md px-2 py-1', how === 'removed' && 'bg-bad-soft/60 text-bad-ink', how === 'added' && 'bg-ok-soft/60 text-ok-ink')}>
            <span aria-hidden className="w-3 shrink-0 font-mono font-semibold">
              {how === 'removed' ? '−' : how === 'added' ? '+' : ''}
            </span>
            <span className="sr-only">{how === 'now' ? '' : how + ': '}</span>
            <span className={cx('min-w-0 [overflow-wrap:anywhere]', how === 'kept' && 'text-muted')}>{item ? item(x) : <Value v={x} />}</span>
          </li>
        ))}
        {!lines.length && <li className="italic text-muted">none before or after</li>}
      </ul>
    )
  }
  if (isObj(from) && isObj(to))
    return (
      <dl className="space-y-1.5">
        {[...new Set([...Object.keys(from), ...Object.keys(to)])]
          .filter((k) => !secretKey(k))
          .map((k) => (
            <div key={k}>
              <dt className={cx('text-xs', same(from[k], to[k]) ? 'text-muted' : 'font-medium')}>{k.replace(/_/g, ' ')}</dt>
              <dd className="mt-0.5 min-w-0 pl-3">{same(from[k], to[k]) ? <Value v={to[k]} /> : <Diff from={from[k]} to={to[k]} />}</dd>
            </div>
          ))}
      </dl>
    )
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1.5">
      <span className={cx(tagCls, 'bg-bad-soft text-bad-ink')}>Before</span>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <Value v={from} />
      </span>
      <span className={cx(tagCls, 'bg-ok-soft text-ok-ink')}>After</span>
      <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
        <Value v={to} />
      </span>
    </div>
  )
}

function Changes({ list }: { list: Change[] }) {
  return (
    <ul className="divide-y divide-line/70 overflow-hidden rounded-xl border border-line">
      {list.map((c, i) => (
        <li key={i} className="px-3 py-2.5 text-sm">
          <div className="mb-1.5 text-xs font-semibold [overflow-wrap:anywhere]">{c.field.includes('.') ? <code>{c.field}</code> : cap(c.field.replace(/_/g, ' '))}</div>
          {c.note ? <p className="text-xs text-muted">{cap(c.note)}</p> : <Diff from={c.from} to={c.to} item={c.field === 'grants' ? (x) => <Principal p={String(x)} /> : undefined} />}
        </li>
      ))}
    </ul>
  )
}

/** Where the request came from: the client in words with an icon, and the raw string, which its sender controls. */
function Client({ e }: { e: AuditEvent }) {
  if (!e.user_agent)
    return <span className="text-muted">{e.actor_kind === 'system' ? 'The kera command on the server: no network request' : e.actor_kind === 'service' ? 'Kera itself, during an integration run' : 'Not recorded'}</span>
  const c = parseUserAgent(e.user_agent)
  const Icon = !c ? null : c.kind === 'browser' ? { phone: Smartphone, tablet: Tablet, desktop: Monitor }[c.device ?? 'desktop'] : c.kind === 'library' ? Braces : SquareTerminal
  return (
    <div className="space-y-1">
      {c && Icon && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Icon size={16} aria-hidden className="text-accent-ink" />
          <span className="font-medium">{clientText(c)}</span>
          <Badge>{c.kind === 'browser' ? cap(c.device ?? 'desktop') + ' browser' : c.kind === 'library' ? 'Library' : 'Command line'}</Badge>
        </p>
      )}
      <div className="flex items-start gap-1">
        <code className={cx('min-w-0 flex-1 pt-1.5 [overflow-wrap:anywhere]', c ? 'text-[11px] text-muted' : 'text-xs')}>{e.user_agent}</code>
        <IconButton label="Copy the user agent" onClick={async () => (await copyText(e.user_agent)) && toast('Copied')}>
          <Copy size={14} />
        </IconButton>
      </div>
    </div>
  )
}

/** Everything one event holds, for a person: what happened, when, who, to whom, what changed, and from where. Never a value. */
export function AuditDetails({ e, onActor }: { e: AuditEvent; onActor?: (e: AuditEvent) => void }) {
  const cat = categoryOf(e.action)
  const diff = changes(e)
  const people = affected(e)
  const skip = new Set(diff.used)
  if (e.meta?.id === e.target_id) skip.add('id') // the route's id, which the target shows
  if (e.action.startsWith('group.member_')) skip.add('users') // shown as affected users
  const extra = metaRows(e.meta, skip)
  const type = kinds[e.target_type] ?? e.target_type.replace(/_/g, ' ')
  return (
    <div className="space-y-6 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft ring-1 ring-inset ring-accent/20">
          <CategoryIcon cat={cat} size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] leading-relaxed [overflow-wrap:anywhere]">
            <Sentence e={e} />
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <OutcomeChip outcome={e.outcome} always />
            <Badge>{catLabel(cat)}</Badge>
          </div>
        </div>
      </div>

      <Section title="When">
        <time dateTime={e.at} className="block text-sm">
          {exactTime(e.at)}
        </time>
        <span className="text-xs text-muted">{cap(relative(e.at))}, in your time zone</span>
      </Section>

      <Section title="Who">
        <PersonRow avatar={<ActorAvatar e={e} size={36} />} name={actorName(e)} sub={[kindLine[e.actor_kind], e.actor_id].filter(Boolean).join(' · ')} />
        {onActor && e.actor_id && (
          <Btn variant="ghost" className="mt-1 -ml-3" onClick={() => onActor(e)}>
            <History size={14} aria-hidden /> Everything by {actorName(e)}
          </Btn>
        )}
      </Section>

      {people.length > 0 && (
        <Section title={people.length === 1 ? 'Affected user' : `Affected users (${people.length})`}>
          <ul className="space-y-2.5">
            {people.map((p) => (
              <li key={p.id || p.label}>
                <AffectedPerson p={p} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="What">
        <dl className={dlCls}>
          <Row k="Action">
            <code className="rounded bg-surface-2 px-1 py-0.5 text-xs">{e.action}</code>
          </Row>
          {(e.target_id || e.target_label) && (
            <Row k={cap(type || 'target')}>
              {unnamed(e) ? (
                <>
                  <code className="text-xs">{e.target_id}</code>
                  <p className="mt-1 text-xs text-muted">
                    Only its id was recorded{e.action.endsWith('.delete') && e.outcome === 'ok' ? ', and this event deleted it, so its name cannot be looked up' : ''}.
                  </p>
                </>
              ) : (
                <>
                  <span className="font-medium">{targetName(e)}</span>
                  {e.target_label && e.target_id && e.target_id !== e.target_label && <code className="block text-[11px] text-muted">{e.target_id}</code>}
                </>
              )}
            </Row>
          )}
        </dl>
      </Section>

      {diff.list.length > 0 && (
        <Section title="Changes">
          <Changes list={diff.list} />
        </Section>
      )}

      {extra.length > 0 && (
        <Section title="Details">
          <dl className={dlCls}>
            {extra.map(([k, v]) => (
              <Row key={k} k={cap(k)}>
                <Value v={v} />
              </Row>
            ))}
          </dl>
        </Section>
      )}

      <Section title="Source">
        <dl className={dlCls}>
          <Row k="IP address">{e.ip ? <code className="text-xs">{e.ip}</code> : <span className="text-muted">Not recorded</span>}</Row>
          <Row k="Browser or client">
            <Client e={e} />
          </Row>
        </dl>
      </Section>

      <p className="border-t border-line pt-3 text-[11px] text-muted">
        Event <code>{e.id}</code>
      </p>
    </div>
  )
}

/** The details in a side panel: Esc, the close button or a click outside closes it, and focus goes back to the row. */
function DetailsPanel({ e, onClose, onActor }: { e: AuditEvent | null; onClose: () => void; onActor: (e: AuditEvent) => void }) {
  return (
    <Dialog open={!!e} onClose={onClose} drawer label="Event details" testId="audit-details">
      {e && (
        <div className="flex h-full flex-col">
          <DialogHeader title="Event details" onClose={onClose} />
          <div className="flex-1 overflow-y-auto">
            <AuditDetails e={e} onActor={onActor} />
          </div>
        </div>
      )}
    </Dialog>
  )
}

/** A text filter typed into freely; the URL follows after a pause. */
function TextFilter({ value, onChange, label, placeholder, icon }: { value: string; onChange: (v: string) => void; label: string; placeholder: string; icon?: boolean }) {
  const [draft, setDraft] = useState(value)
  const settled = useDebounced(draft, 350)
  useEffect(() => {
    if (settled !== value) onChange(settled) // only a settled draft moves the URL
  }, [settled])
  return (
    <label className="relative block min-w-0">
      <span className="sr-only">{label}</span>
      {icon && <Search size={15} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />}
      <input type="search" value={draft} onChange={(ev) => setDraft(ev.target.value)} placeholder={placeholder} className={cx(inputCls, icon && 'pl-8')} />
    </label>
  )
}

const today = () => new Date().toISOString().slice(0, 10)

/** Saves text as a file through a temporary link. */
function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  Object.assign(document.createElement('a'), { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function AuditPage() {
  const [params, setParams] = useSearchParams()
  const f: Filters = { actor: params.get('actor') ?? '', category: params.get('cat') ?? '', outcome: params.get('outcome') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', q: params.get('q') ?? '' }
  const actorChip = params.get('name') // set by the Users page's Activity link: actor holds an id
  const set = (patch: Record<string, string>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(patch)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
        return next
      },
      { replace: true },
    )
  const [reset, setReset] = useState(0) // remounts the text filters when everything is cleared
  const [open, setOpen] = useState<AuditEvent | null>(null)
  const qs = auditQuery(f).toString()
  const events = useInfiniteQuery({
    queryKey: ['admin', 'audit', qs],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<{ events: AuditEvent[]; next: string }>(`/api/v1/admin/audit?${qs}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (last) => last.next || undefined,
  })
  const list = events.data?.pages.flatMap((p) => p.events) ?? []
  const byActor = (x: AuditEvent) => (setOpen(null), set({ actor: x.actor_id, name: x.actor_label || x.actor_id }), setReset((n) => n + 1))
  const filtered = Object.values(f).some(Boolean)
  const [exporting, setExporting] = useState(false)
  const exportCsv = async () => {
    setExporting(true)
    await attempt(async () => saveFile(`kera-audit-${today()}.csv`, await (await apiFetch(`/api/v1/admin/audit/export?${qs}`)).text()))
    setExporting(false)
  }

  return (
    <Page
      title="Audit log"
      actions={
        <Btn onClick={() => void exportCsv()} disabled={exporting} data-testid="audit-export" title="Times in the file are UTC, written as RFC 3339 (2026-03-10T15:04:05Z), so scripts and spreadsheets read them the same anywhere">
          {exporting ? <Spinner /> : <Download size={15} aria-hidden />} Export CSV
        </Btn>
      }
    >
      <p className="-mt-3 max-w-3xl text-sm text-muted">
        Who did what, and when: sign-ins, admin changes, stored secrets, pipelines and sharing. Names of what changed are kept; secret values, passwords and message content never are.
      </p>

      <div role="search" aria-label="Filter the audit log" className="grid grid-cols-2 gap-2 md:grid-cols-[minmax(12rem,1.2fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_auto] xl:grid-cols-[minmax(12rem,1.1fr)_minmax(9rem,0.9fr)_minmax(9rem,0.9fr)_auto_minmax(12rem,1.4fr)]" key={reset}>
        <div className="col-span-2 md:col-span-1">
          {actorChip ? (
            <span className="flex h-full min-h-8 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent-soft py-1 pl-2.5 pr-1 text-sm text-accent-ink">
              <History size={14} aria-hidden className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                Activity of <b className="font-semibold">{actorChip}</b>
              </span>
              <button type="button" aria-label={`Stop showing only ${actorChip}`} onClick={() => set({ actor: '', name: '' })} className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-accent">
                <X size={14} aria-hidden />
              </button>
            </span>
          ) : (
            <TextFilter value={f.actor} onChange={(v) => set({ actor: v })} label="Who: email or name" placeholder="Who: email or name" />
          )}
        </div>
        <Select value={f.category} onChange={(v) => set({ cat: v })} aria-label="What" options={[{ value: '', label: 'Everything' }, ...categories.map((c) => ({ value: c.key, label: c.label }))]} />
        <Select value={f.outcome} onChange={(v) => set({ outcome: v })} aria-label="Outcome" options={outcomeOptions} />
        <div className="col-span-2 flex min-w-0 items-center gap-1.5 md:col-span-1">
          <input type="date" aria-label="From day" value={f.from} max={f.to || undefined} onChange={(ev) => set({ from: ev.target.value })} className={cx(inputAuto, 'min-w-0 flex-1')} />
          <span className="text-xs text-muted" aria-hidden>
            to
          </span>
          <input type="date" aria-label="To day" value={f.to} min={f.from || undefined} onChange={(ev) => set({ to: ev.target.value })} className={cx(inputAuto, 'min-w-0 flex-1')} />
        </div>
        <div className="col-span-2 md:col-span-3 xl:col-span-1">
          <TextFilter value={f.q} onChange={(v) => set({ q: v })} label="Search the audit log" placeholder="Search" icon />
        </div>
      </div>

      <Card
        title={<span className="flex items-center gap-2">Events {events.data && <span className="text-xs font-normal text-muted">{list.length ? `${list.length}${events.hasNextPage ? '+' : ''} shown, newest first` : ''}</span>}</span>}
        actions={
          filtered && (
            <Btn variant="ghost" onClick={() => (setParams({}, { replace: true }), setReset((n) => n + 1))}>
              <X size={14} aria-hidden /> Clear filters
            </Btn>
          )
        }
      >
        {events.isLoading || events.error ? (
          <div className="p-4">
            <Loading q={events} />
          </div>
        ) : list.length ? (
          <div aria-label="Audit events" role="group">
            {byDay(list).map(([day, evs]) => (
              <section key={day} aria-label={dayLabel(evs[0].at)}>
                <h4 className="border-b border-line/70 bg-surface-2/50 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted sm:px-5">{dayLabel(evs[0].at)}</h4>
                <ol className="divide-y divide-line/70 border-b border-line/70 last:border-b-0">
                  {evs.map((e) => (
                    <AuditRow key={e.id} e={e} selected={open?.id === e.id} onOpen={() => setOpen(e)} />
                  ))}
                </ol>
              </section>
            ))}
          </div>
        ) : (
          <AuditEmpty filtered={filtered} />
        )}
        {events.hasNextPage && (
          <div className="flex justify-center border-t border-line/70 p-3">
            <Btn onClick={() => void events.fetchNextPage()} disabled={events.isFetchingNextPage}>
              {events.isFetchingNextPage && <Spinner />} Load more
            </Btn>
          </div>
        )}
      </Card>
      <p className="sr-only" aria-live="polite">
        {events.data ? `${list.length} events shown` : ''}
      </p>
      <Retention />
      <DetailsPanel e={open} onClose={() => setOpen(null)} onActor={byActor} />
    </Page>
  )
}

export function AuditEmpty({ filtered }: { filtered: boolean }) {
  return (
    <div className="mx-auto max-w-md space-y-2 px-6 py-12 text-center" data-testid="audit-empty">
      <ScrollText size={30} aria-hidden className="mx-auto text-muted" />
      <h4 className="text-sm font-semibold">{filtered ? 'No events match these filters' : 'Nothing recorded yet'}</h4>
      <p className="text-sm text-muted">{filtered ? 'Widen the dates or clear a filter.' : 'Sign-ins and changes made in the admin console appear here as they happen.'}</p>
    </div>
  )
}

/** audit.retention_days, edited in place. */
function Retention() {
  const settings = useSettings()
  const save = useSaveSettings()
  const stored = settings.data?.get('audit.retention_days')
  const current = Number(stored?.value ?? stored?.default ?? 365)
  const [draft, setDraft] = useState<string | null>(null)
  const id = useId()
  if (!stored) return null
  const value = draft ?? String(current)
  const n = Number(value)
  const valid = value.trim() !== '' && Number.isInteger(n) && n >= 0
  return (
    <form
      className="flex flex-wrap items-center gap-2 text-sm text-muted"
      onSubmit={async (ev) => {
        ev.preventDefault()
        if (valid && (await attempt(() => save({ 'audit.retention_days': n }), 'Retention saved'))) setDraft(null)
      }}
    >
      <label htmlFor={id}>Keep events for</label>
      <input id={id} type="number" min={0} step={1} inputMode="numeric" value={value} onChange={(ev) => setDraft(ev.target.value)} aria-invalid={!valid} className={cx(inputCls.replace('w-full ', 'w-24 '), 'tabular-nums')} />
      <span>days, then delete them ({current === 0 ? 'now kept forever' : '0 keeps them forever'}).</span>
      {draft !== null && draft !== String(current) && (
        <Btn type="submit" variant="primary" disabled={!valid}>
          Save
        </Btn>
      )}
    </form>
  )
}
