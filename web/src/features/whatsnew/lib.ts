// When What's new opens by itself, and what is in it (WhatsNew.tsx). Pure: lib.test.ts pins it.
// "Seen" is the newest release a person has dismissed, kept in their own settings on the server
// (whats_new_seen), so it holds on every device they use.
import type { Me } from '@/api/types'
import { compareVersions } from '@/lib/semver'
import { canCowork, canSchedule } from '@/features/cowork/lib'
import type { Note, Release } from './releases'

/** "v1.3.0", "v1.3.0-4-gabc1234-dirty" (git describe) and "1.3.0" are 1.3.0; "" for "dev", a bare hash or nothing. */
export const baseVersion = (s: unknown): string => /^v?(\d+\.\d+\.\d+)(?:[-+]|$)/.exec(String(s ?? ''))?.[1] ?? ''

/** Whether this person can use what a note describes. */
export const shows = (n: Note, me: Me) =>
  !n.for || (n.for === 'admin' ? me.role === 'admin' : n.for === 'cowork' ? canCowork(me) : canSchedule(me))

/** Whether this person may open a page of the app; false for a page this file does not know. */
export function canOpen(to: string, me: Me): boolean {
  const u = new URL(to, 'http://x')
  if (u.pathname.startsWith('/admin/')) return me.role === 'admin'
  if (u.pathname === '/cowork' || u.pathname === '/cowork/new') {
    // the wizard with a schedule chosen, or the Scheduled tab; without the permission both quietly become something else
    return u.searchParams.has('when') || u.searchParams.get('tab') === 'scheduled' ? canSchedule(me) : canCowork(me)
  }
  return u.pathname === '/'
}

/** What this person may be told, newest first: nothing newer than the server runs, only notes for them, no empty release. */
export function releasesFor(all: Release[], running: string, me: Me): Release[] {
  return all
    .filter((r) => !running || compareVersions(r.version, running) <= 0)
    .map((r) => ({ ...r, items: r.items.filter((n) => shows(n, me)) }))
    .filter((r) => r.items.length > 0)
}

/** The release that may open by itself: the running version's own entry, when it has something for this person. */
export const dueRelease = (all: Release[], running: string, me: Me): string =>
  releasesFor(all, running, me).some((r) => r.version === running) ? running : ''

/**
 * Whether `due` still has to be shown. `seen` is null while it is unknown (settings not loaded or failed):
 * then never, or it would come back on every page load. No seen version at all means never seen: everyone,
 * existing and brand-new accounts alike, gets the running release once. A newer seen version (after a
 * rollback) counts as seen.
 */
export const unseen = (due: string, seen: string | null | undefined): boolean =>
  !!due && seen !== null && (!seen || compareVersions(seen, due) < 0)

export interface Screen {
  /** the tab is in the background */
  hidden: boolean
  /** another dialog or menu is open */
  dialog: boolean
  /** a field with something typed in it has the focus (an empty, autofocused message box does not count) */
  typing: boolean
}

/** Whether it may open by itself now. Held back is not seen: it is asked again. */
export const mayOpen = (s: Screen) => !s.hidden && !s.dialog && !s.typing
