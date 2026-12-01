import { describe, expect, it } from 'vitest'
import type { Me } from '@/api/types'
import { compareVersions } from '@/lib/semver'
import { RELEASES, type Release } from './releases'
import { baseVersion, canOpen, dueRelease, mayOpen, releasesFor, shows, unseen } from './lib'
import adminPage from '../admin/AdminPage.tsx?raw'

const person = (role: 'admin' | 'user', features: Record<string, boolean> = {}): Me => ({ id: role, name: role, email: `${role}@example.com`, role, permissions: { features } })
const viewers = {
  admin: person('admin'),
  scheduler: person('user', { cowork: true, cowork_schedule: true }),
  coworker: person('user', { cowork: true }),
  plain: person('user', { cowork: false }),
}

describe('the release notes', () => {
  const adminSections = new Set([...adminPage.matchAll(/\['([a-z]+)', '[A-Z][A-Za-z ]+'\],/g)].map((m) => m[1]))

  it('read the admin sections', () => expect(adminSections).toContain('audit'))

  it.each(RELEASES.map((r, i) => [r.version, r, i] as const))('%s is well formed', (_, r, i) => {
    expect(r.version).toMatch(/^\d+\.\d+\.\d+$/)
    if (i > 0) expect(compareVersions(RELEASES[i - 1].version, r.version), 'newest first, each version once').toBe(1)
    if (i > 0 || r.date !== undefined) expect(r.date ?? '', 'only the newest entry may be undated').toMatch(/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
    expect(r.items.length).toBeGreaterThan(0)
    expect(new Set(r.items.map((n) => n.title)).size, 'two notes with one title').toBe(r.items.length)
    for (const n of r.items) {
      const words = [n.title, n.text, ...(n.examples ?? []), ...(n.limits ?? []), n.link?.label ?? '']
      for (const w of words) expect(w, `${n.title}: plain text, no markdown or HTML`).not.toMatch(/\*\*|`|<[a-z/]|\]\(/i)
      expect(n.title.trim() && n.text.trim()).toBeTruthy()
      if (!n.link) continue
      expect(n.link.label.trim()).toBeTruthy()
      const admin = n.link.to.match(/^\/admin\/([a-z]+)/)
      if (admin) expect(adminSections, `${n.title}: no admin page ${n.link.to}`).toContain(admin[1])
      // a person who is shown the note can open its page: nobody is pointed at a page that refuses them
      for (const [who, me] of Object.entries(viewers)) if (shows(n, me)) expect(canOpen(n.link.to, me), `${n.title}: ${who} cannot open ${n.link.to}`).toBe(true)
    }
  })

  // The tag being released: release.yml sets KERA_RELEASE, and `make test` sets it to the tag HEAD carries (deploy.sh runs make test).
  const tag = (import.meta.env as Record<string, string | undefined>).KERA_RELEASE ?? ''
  const released = baseVersion(tag)
  const oldest = RELEASES.at(-1)!.version
  it.runIf(released && compareVersions(released, oldest) >= 0)(`the release ${tag} has a dated entry`, () => {
    const own = RELEASES.find((r) => r.version === released)
    expect(own, `${tag} has no entry in src/features/whatsnew/releases.ts: write the release's notes`).toBeDefined()
    expect(own!.date, `${tag}: set its date`).toMatch(/^20\d\d-\d\d-\d\d$/)
  })
})

describe('versions', () => {
  it.each([
    ['v1.3.0', '1.3.0'],
    ['1.3.0', '1.3.0'],
    ['v1.2.1-98-gd5ca20b', '1.2.1'],
    ['v1.3.0-4-gabc1234-dirty', '1.3.0'],
    ['v1.10.0+meta', '1.10.0'],
    ['dev', ''],
    ['ci', ''],
    ['d5ca20b', ''],
    ['v1.3', ''],
    ['1.3.0.1', ''],
    ['', ''],
  ])('%s is %s', (raw, want) => expect(baseVersion(raw)).toBe(want))
  it('no answer yet', () => expect(baseVersion(undefined)).toBe(''))
})

describe('who is told what', () => {
  const item = (title: string, f?: 'admin' | 'cowork' | 'schedule') => ({ icon: (() => null) as never, title, text: 't', for: f })
  const notes: Release[] = [
    { version: '1.4.0', items: [item('later')] },
    { version: '1.3.0', items: [item('all'), item('cowork', 'cowork'), item('schedule', 'schedule'), item('admin', 'admin')] },
    { version: '1.2.0', date: '2026-01-01', items: [item('only admin', 'admin')] },
    { version: '1.1.0', date: '2026-01-01', items: [item('old')] },
  ]
  const told = (running: string, me: Me) => releasesFor(notes, running, me).map((r) => `${r.version}:${r.items.map((n) => n.title).join('+')}`)

  it('filters by permission and never shows a version newer than the server runs', () => {
    expect(told('1.3.0', viewers.admin)).toEqual(['1.3.0:all+cowork+schedule+admin', '1.2.0:only admin', '1.1.0:old'])
    expect(told('1.3.0', viewers.scheduler)).toEqual(['1.3.0:all+cowork+schedule', '1.1.0:old'])
    expect(told('1.3.0', viewers.coworker)).toEqual(['1.3.0:all+cowork', '1.1.0:old'])
    expect(told('1.3.0', viewers.plain)).toEqual(['1.3.0:all', '1.1.0:old'])
    expect(told('', viewers.admin)).toHaveLength(4) // a version that could not be read hides nothing
  })
  it('opens by itself only for the running version, when it has something for this person', () => {
    expect(dueRelease(notes, '1.3.0', viewers.plain)).toBe('1.3.0')
    expect(dueRelease(notes, '1.2.0', viewers.admin)).toBe('1.2.0')
    expect(dueRelease(notes, '1.2.0', viewers.plain)).toBe('') // and an older one is not opened instead
    expect(dueRelease(notes, '1.5.0', viewers.admin)).toBe('') // no entry
    expect(dueRelease(notes, '', viewers.admin)).toBe('') // a development build without a version
  })
  it('admins hold every permission; cowork_schedule needs cowork', () => {
    expect(canOpen('/cowork/new?when=weekdays', viewers.coworker)).toBe(false)
    expect(canOpen('/cowork?tab=scheduled', viewers.scheduler)).toBe(true)
    expect(canOpen('/cowork/new', viewers.plain)).toBe(false)
    expect(canOpen('/admin/audit', viewers.scheduler)).toBe(false)
    expect(canOpen('/admin/audit', viewers.admin)).toBe(true)
    expect(canOpen('/cowork/new?when=daily', person('user', { cowork_schedule: true }))).toBe(false)
    expect(canOpen('/somewhere-else', viewers.admin)).toBe(false)
  })
})

describe('seen', () => {
  it('once per release, on the server', () => {
    expect(unseen('1.3.0', undefined)).toBe(true) // never dismissed anything: existing and new accounts alike
    expect(unseen('1.3.0', '')).toBe(true)
    expect(unseen('1.3.0', '1.2.1')).toBe(true) // the next release is new again
    expect(unseen('1.3.0', '1.3.0')).toBe(false)
    expect(unseen('1.3.0', '1.4.0')).toBe(false) // a rollback does not bring an older release back
    expect(unseen('1.3.0', null)).toBe(false) // settings not loaded or failed: it cannot remember, so it does not open
    expect(unseen('', undefined)).toBe(false)
  })
  it('never in the way', () => {
    const free = { hidden: false, dialog: false, typing: false }
    expect(mayOpen(free)).toBe(true)
    for (const k of ['hidden', 'dialog', 'typing'] as const) expect(mayOpen({ ...free, [k]: true }), k).toBe(false)
  })
})
