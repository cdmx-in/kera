// The page behind a link: the frame it runs in, who sees the owner's controls, and what a missing link shows.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetUIConfig } from '@/lib/ui-config'
import { ArtifactScreen, type View } from './ArtifactPage'
import type { LinkedPage } from './links'
import routes from '@/app/router.tsx?raw'

const page = (o: Partial<LinkedPage> = {}): LinkedPage => ({ id: 'k1', title: 'Timer', content: '<script>fetch("https://evil.test")</script><p>hi</p>', owner: 'Ann Lee', mine: false, updated_at: 't', ...o })
const screen = (view: View, onRemove?: () => Promise<void>) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ArtifactScreen, { id: 'k1', view, onRemove })))
const ready = (o: Partial<LinkedPage> = {}, onRemove = async () => {}) => screen({ is: 'ready', page: page(o) }, onRemove)

beforeEach(() => vi.stubGlobal('location', { origin: 'https://kera.test', pathname: '/a/k1', search: '' }))
afterEach(() => {
  vi.unstubAllGlobals()
  resetUIConfig()
})
/** The page as the server served it: features.reportUrl is the admin setting artifacts.report_url. */
const served = (reportUrl?: string) => {
  vi.stubGlobal('location', { origin: 'https://kera.test', pathname: '/a/k1', search: '' })
  vi.stubGlobal('window', { __UI__: { features: { reportUrl } } })
  resetUIConfig()
}
const reportTag = (h: string) => /<a [^>]*>Report<\/a>/.exec(h)?.[0]

describe('the header', () => {
  it('names the page and its owner and warns about passwords', () => {
    const h = ready()
    expect(h).toContain('>Timer<')
    expect(h).toContain('Made with AI by Ann Lee')
    expect(h).toContain('Do not enter passwords here')
  })
  it('shows the title and owner as text, never as markup', () => {
    const h = ready({ title: '<img src=x onerror=alert(1)>', owner: '<b>Eve</b>' })
    expect(h).not.toContain('<img src=x')
    expect(h).not.toContain('<b>Eve')
    expect(h).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('has no Report link while the setting is empty', () => {
    for (const v of [undefined, '', '   ']) {
      served(v)
      expect(ready({ mine: true })).not.toMatch(/report/i)
      expect(ready({ mine: undefined })).not.toMatch(/report/i)
    }
  })
  it('has a Report link to an https address that opens in a new tab and keeps the opener to itself', () => {
    served('https://example.com/report?page=1&x=2')
    const a = reportTag(ready())!
    expect(a).toContain('href="https://example.com/report?page=1&amp;x=2"')
    expect(a).toContain('target="_blank"')
    expect(a).toContain('rel="noopener noreferrer"')
    expect(reportTag(ready({ mine: undefined }))).toBeDefined() // someone who is not signed in sees it too
  })
  it('has a Report link to a mailto address that stays in this tab', () => {
    served('mailto:abuse@example.com')
    const a = reportTag(ready())!
    expect(a).toContain('href="mailto:abuse@example.com"')
    expect(a).not.toContain('target=')
    expect(a).toContain('rel="noopener noreferrer"')
  })
  it('never links any other kind of address, even one the server should not have sent', () => {
    for (const v of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'http://example.com', '//example.com', '/report', 'https:example.com']) {
      served(v)
      expect(ready(), v).not.toMatch(/report/i)
    }
  })
  it('is only in the header of a page that is shown', () => {
    served('https://example.com/report')
    for (const v of [{ is: 'loading' }, { is: 'missing' }, { is: 'signin' }, { is: 'failed' }] as View[]) expect(screen(v)).not.toMatch(/>Report</)
  })
})

describe('the frame', () => {
  const frame = (h: string) => /<iframe[^>]*>/.exec(h)![0]
  it('is the panel\'s frame: scripts and dialogs only, the page as text, no address', () => {
    const f = frame(ready())
    expect(/ sandbox="([^"]*)"/.exec(f)![1]).toBe('allow-scripts allow-modals')
    expect(f).not.toContain('allow-same-origin')
    expect(f).not.toMatch(/\sallow="/)
    expect(f).toContain('referrerPolicy="no-referrer"')
    expect(f).toContain('srcDoc="&lt;!doctype html&gt;&lt;meta http-equiv=&quot;Content-Security-Policy&quot;')
    expect(f).not.toContain(' src=')
  })
  it('holds the page inside the policy, not beside it', () => {
    expect(ready()).not.toContain('<script>fetch') // the stored script is only ever inside the escaped srcDoc
    expect(frame(ready())).toContain('connect-src &#x27;none&#x27;')
  })
  it('is the only one on the page', () => {
    expect(ready().match(/<iframe/g)).toHaveLength(1)
  })
  it('does not exist in the other states', () => {
    for (const v of [{ is: 'loading' }, { is: 'missing' }, { is: 'signin' }, { is: 'failed' }] as View[]) expect(screen(v)).not.toContain('<iframe')
  })
})

describe('a public link opened by someone who is not signed in', () => {
  // the server leaves mine and visibility out of a signed-out answer
  const signedOut = () => ready({ mine: undefined, visibility: undefined })
  it('shows the same page behind the same sandboxed frame, with the header warning', () => {
    const h = signedOut()
    expect(h).toContain('Made with AI by Ann Lee')
    expect(h).toContain('Do not enter passwords here')
    const f = /<iframe[^>]*>/.exec(h)![0]
    expect(/ sandbox="([^"]*)"/.exec(f)![1]).toBe('allow-scripts allow-modals')
    expect(h.match(/<iframe/g)).toHaveLength(1)
  })
  it('has none of the owner controls, and does not ask for a sign-in', () => {
    const h = signedOut()
    expect(h).not.toContain('Copy link')
    expect(h).not.toContain('Remove link')
    expect(h).not.toContain('Sign in to open this page')
  })
  it('still asks a visitor to sign in when the server says 401 (a link that is not public)', () => {
    expect(screen({ is: 'signin' })).toContain('Sign in to open this page')
  })
})

describe('the owner controls', () => {
  it('are Copy link and Remove link, for the owner only', () => {
    const own = ready({ mine: true })
    expect(own).toContain('Copy link')
    expect(own).toContain('Remove link')
    const other = ready({ mine: false })
    expect(other).not.toContain('Copy link')
    expect(other).not.toContain('Remove link')
  })
  it('are not there without a way to remove the link', () => {
    expect(screen({ is: 'ready', page: page({ mine: true }) })).not.toContain('Remove link')
  })
  it('ask before removing', () => {
    expect(ready({ mine: true })).not.toContain('Anyone who has the link') // the dialog is closed until pressed
  })
})

describe('when there is no page', () => {
  it('a missing or removed link says it is not available', () => {
    const h = screen({ is: 'missing' })
    expect(h).toContain('This page is not available')
    expect(h).not.toContain('Remove link')
  })
  it('a signed-out visitor is offered sign-in that comes back to the link', () => {
    expect(screen({ is: 'signin' })).toContain('href="/auth?redirect=%2Fa%2Fk1"')
  })
  it('a failed load offers a reload', () => {
    expect(screen({ is: 'failed' })).toContain('Reload')
  })
})

describe('the route', () => {
  it('/a/:id is a page of its own, outside the app shell, and a chunk loaded on demand', () => {
    // top-level entries are indented two spaces; the shell's children four
    expect(routes).toMatch(/^ {2}\{ path: '\/a\/:id', lazy: page\(\(\) => import\('@\/features\/chat\/artifacts\/ArtifactPage'\)\)/m)
  })
})
