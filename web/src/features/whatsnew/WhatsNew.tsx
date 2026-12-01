// The What's new dialog: once per release to each person, by itself on their next page load (a sign-in is
// not needed), and from the account menu at any time. The notes are releases.ts, the rules lib.ts.
import { useEffect, useState, type CSSProperties } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Sparkles } from 'lucide-react'
import { api } from '@/api/client'
import { useMe, useUserSettings, useVersion, type UserSettings } from '@/api/queries'
import type { Me } from '@/api/types'
import { useUI } from '@/stores/ui'
import { uiConfig } from '@/lib/ui-config'
import { cx } from '@/lib/format'
import { Dialog, DialogHeader } from '@/ui/Dialog'
import { RELEASES, type Release } from './releases'
import { baseVersion, canOpen, dueRelease, mayOpen, releasesFor, unseen, type Screen } from './lib'

// How long after the page loads, and then how often, it looks for a free moment.
const LOOK_MS = 2000

function screen(): Screen {
  const a = document.activeElement
  return {
    hidden: document.hidden,
    dialog: !!document.querySelector('dialog[open], [role=dialog], [role=alertdialog], [role=menu], [aria-modal=true]'),
    // .value is '' for an empty field (the chat box has the focus on load); a contenteditable has none, so its text counts
    typing: !!a?.matches('input, textarea, select, [contenteditable=true]') && !!((a as HTMLInputElement).value ?? a.textContent),
  }
}

const when = (r: Release) => (r.date ? new Date(`${r.date}T00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '') // T00:00: local midnight, not UTC

const label = 'text-xs font-medium uppercase tracking-wide text-muted'

function Cards({ release, me, onFollow, animate }: { release: Release; me: Me; onFollow: () => void; animate?: boolean }) {
  return (
    <ul className="grid gap-2.5 sm:grid-cols-2">
      {release.items.map((n, i) => (
        <li
          key={n.title}
          data-testid="whats-new-note"
          // a note with examples or limits has more to say: the full width
          // a phone stacks the icon above the text, which then has the card's whole width
          className={cx('flex min-w-0 flex-col gap-2.5 rounded-xl border border-line bg-surface p-3.5 sm:flex-row sm:gap-3', (n.examples || n.limits) && 'sm:col-span-2', animate && 'motion-safe:animate-rise')}
          style={animate ? { animationDelay: `${90 + i * 45}ms` } : undefined}
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink sm:size-10">
            <n.icon size={20} aria-hidden />
          </span>
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <h4 className="text-sm font-semibold leading-snug">{n.title}</h4>
            <p className="mt-1 text-sm leading-relaxed text-muted">{n.text}</p>
            {n.examples && (
              <div className="mt-3">
                <p className={label}>For example</p>
                <ul className="mt-1.5 space-y-1.5">
                  {n.examples.map((e) => (
                    <li key={e} className="rounded-lg bg-surface-2 px-2.5 py-1.5 text-sm">
                      “{e}”
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {n.limits && (
              <div className="mt-3">
                <p className={label}>Good to know</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted marker:text-accent">
                  {n.limits.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </div>
            )}
            {n.link && canOpen(n.link.to, me) && (
              <Link to={n.link.to} onClick={onFollow} className="mt-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-medium text-white hover:opacity-90">
                {n.link.label} <ArrowRight size={15} aria-hidden />
              </Link>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

// Confetti: pieces that burst from one point and fall, once per opening (app.css, .confetti). Where each one
// goes comes from its number, not from chance, so a re-render cannot move a piece in flight.
const COLOURS = ['var(--accent)', 'var(--accent-bright)', 'var(--ok)', 'var(--warn)', 'var(--bad)']
const PIECES = Array.from({ length: 28 }, (_, i) => {
  const angle = i * 2.4 // the golden angle: every direction, no two alike
  const reach = 0.5 + ((i * 7) % 11) / 20 // 0.5 to 1
  return {
    '--c': COLOURS[i % COLOURS.length],
    '--x': `${(Math.cos(angle) * reach * 46).toFixed(1)}cqw`,
    '--up': `${(Math.sin(angle) * reach * 22).toFixed(1)}cqh`,
    '--fall': `${40 + ((i * 17) % 33)}cqh`,
    '--turn': `${(i % 2 ? 1 : -1) * (150 + ((i * 47) % 260))}deg`,
    '--delay': `${((i * 7) % 10) * 30}ms`,
  } as CSSProperties
})
// The last piece lands 2.67 s after opening; then they leave the page.
const CONFETTI_MS = 3000

function Confetti() {
  const [over, setOver] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setOver(true), CONFETTI_MS)
    return () => clearTimeout(id)
  }, [])
  if (over) return null
  return (
    <div className="confetti" aria-hidden>
      {PIECES.map((p, i) => (
        <span key={i} style={p} />
      ))}
    </div>
  )
}

export function WhatsNew() {
  const me = useMe().data
  const version = useVersion().data?.version ?? ''
  const settings = useUserSettings()
  const qc = useQueryClient()
  const open = useUI((s) => s.whatsNewOpen)
  const setOpen = useUI((s) => s.setWhatsNew)
  const [dismissed, setDismissed] = useState(false)
  const running = baseVersion(version)
  const due = me ? dueRelease(RELEASES, running, me) : ''
  const seen = settings.isSuccess ? (settings.data?.whats_new_seen ?? '') : null
  const pending = unseen(due, seen) && !dismissed

  // By itself: this release, not seen yet, at the first look that finds the screen free.
  useEffect(() => {
    if (!pending || open) return
    const id = setInterval(() => mayOpen(screen()) && setOpen(true), LOOK_MS)
    return () => clearInterval(id)
  }, [pending, open, setOpen])

  // The button, Esc, the close icon, the backdrop and following a link all end here.
  const dismiss = () => {
    setOpen(false)
    setDismissed(true)
    if (!unseen(due, seen ?? '')) return
    qc.setQueryData<UserSettings | null>(['user-settings'], (s) => ({ ...(s ?? {}), whats_new_seen: due }))
    // ponytail: a failed save is not retried; `dismissed` keeps it shut on this page and it opens once more on the next load.
    void api('/api/v1/users/user/settings/update', { method: 'POST', json: { whats_new_seen: due } }).catch(() => undefined)
  }

  const [latest, ...earlier] = me ? releasesFor(RELEASES, running, me) : []
  const brand = uiConfig().brand.name
  return (
    <Dialog open={open && !!me} onClose={dismiss} label="What’s new" testId="whats-new" className="w-[min(46rem,calc(100vw-2rem))]">
      <DialogHeader title="What’s new" onClose={dismiss} />
      <div className="space-y-4 p-4 sm:p-5">
        {!latest || !me ? (
          <p className="text-sm text-muted">There are no release notes for this version yet.</p>
        ) : (
          <>
            <div className="flex items-center gap-3.5 rounded-xl border border-accent/25 bg-linear-to-br from-accent-soft via-surface to-surface p-4">
              <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-ink motion-safe:animate-tada">
                <Sparkles size={24} aria-hidden />
              </span>
              <div className="min-w-0">
                <h3 className="text-lg font-semibold tracking-tight">
                  {brand} {latest.version}
                </h3>
                {/* accent-ink: the text colour that reads at 4.5:1 on the accent-soft end of the gradient */}
                <p className="text-sm text-accent-ink">
                  {when(latest) && `${when(latest)} · `}Here is what is new for you.
                </p>
              </div>
            </div>
            <Cards release={latest} me={me} onFollow={dismiss} animate />
            {earlier.length > 0 && <h3 className={cx(label, 'pt-1')}>Earlier releases</h3>}
            {earlier.map((r) => (
              <details key={r.version} className="border-t border-line pt-2">
                <summary className="cursor-pointer py-1.5 text-sm font-semibold">
                  {brand} {r.version}
                  <span className="ml-2 font-normal text-muted">
                    {when(r) && `${when(r)} · `}
                    {r.items.length} {r.items.length === 1 ? 'change' : 'changes'}
                  </span>
                </summary>
                <div className="mt-2">
                  <Cards release={r} me={me} onFollow={dismiss} />
                </div>
              </details>
            ))}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-4 py-3">
        <p className="min-w-0 flex-1 text-xs text-muted">
          Find this again in the account menu.
          {version && <span className="block truncate" data-testid="whats-new-version">Version {version}</span>}
        </p>
        <button type="button" onClick={dismiss} data-testid="whats-new-done" className="inline-flex min-h-9 items-center justify-center rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90 max-sm:w-full">
          Got it
        </button>
      </div>
      {latest && <Confetti />}
    </Dialog>
  )
}
