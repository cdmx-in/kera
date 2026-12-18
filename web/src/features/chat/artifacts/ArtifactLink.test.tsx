// When the panel offers "Get link" (only the chat's owner, in a saved chat, holding chat.share), and what it shows once
// the page has one. Rendered on the server side of React: effects do not run, so the link list comes from the cache.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Me, Message } from '@/api/types'
import { useChat } from '@/stores/chat'
import { ArtifactHost, ArtifactPanel } from './ArtifactPanel'
import { resetUIConfig } from '@/lib/ui-config'
import { PublicWarning } from './ArtifactLink'
import { linksKey, type LinkSummary } from './links'

const CODE = '<title>Timer</title><p>hi</p>'
const message: Message = { id: 'm1', parentId: null, childrenIds: [], role: 'assistant', createdAt: 1, status: 'done', parts: [{ type: 'text', text: '```html\n' + CODE + '\n```' }], files: [], sources: [], pendingCalls: [] }
const user = (share: boolean, role: Me['role'] = 'user') => ({ id: 'u1', name: 'Ann', email: 'ann@example.com', role, permissions: { chat: { share } } }) as Me
// A server render reads zustand's initial state, not what setState puts in, so the tests patch that object.
const initial = useChat.getInitialState()
const saved = { ...initial }
const setStore = (patch: Partial<typeof initial>) => Object.assign(initial, patch)
const link: LinkSummary = { id: 'k1', title: 'Timer', message_id: 'm1', visibility: 'signed_in', updated_at: '2026-12-18T10:00:00Z' }
const publicLink: LinkSummary = { ...link, visibility: 'public' }

// m2 is the reply to "change the page": the same page, a second version
const m2: Message = { ...message, id: 'm2', parentId: 'm1', parts: [{ type: 'text', text: '```html\n<title>Timer 2</title><p>v2</p>\n```' }] }
const CODE2 = '<title>Timer 2</title><p>v2</p>'

function panel(o: { me?: Me; owner?: boolean; temporary?: boolean; chatId?: string | null; links?: LinkSummary[]; kind?: 'html' | 'svg'; name?: string; two?: boolean }) {
  const qc = new QueryClient()
  if (o.me) qc.setQueryData(['me'], o.me)
  qc.setQueryData(linksKey('c1'), o.links ?? [])
  setStore({ chatId: o.chatId === undefined ? 'c1' : o.chatId, temporary: o.temporary ?? false, messages: o.two ? { m1: { ...message, childrenIds: ['m2'] }, m2 } : { m1: message }, currentId: o.two ? 'm2' : 'm1' })
  const shown = { kind: o.kind ?? ('html' as const), code: o.two ? CODE2 : CODE, ...(o.name && { name: o.name }) }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(ArtifactPanel, { shown, onShow: () => {}, onClose: () => {}, owner: o.owner ?? true })))
}

beforeEach(() => vi.stubGlobal('location', { origin: 'https://kera.test', pathname: '/c/c1', search: '' }))
afterEach(() => {
  vi.unstubAllGlobals()
  resetUIConfig()
  setStore(saved)
})
/** The page as the server served it: the admin setting artifacts.public is what features.publicLinks says. */
const served = (publicLinks: boolean) => {
  vi.stubGlobal('window', { __UI__: { features: { publicLinks } } })
  resetUIConfig()
}

describe('Get link', () => {
  it('is offered to the owner of a saved chat who may share', () => {
    const h = panel({ me: user(true) })
    expect(h).toContain('Get link')
    expect(h).toContain('anyone signed in to Kera') // who can open it
    expect(panel({ me: user(false, 'admin') })).toContain('Get link') // admins hold every permission
  })
  it('is hidden in a temporary chat, and in a chat that has no id', () => {
    expect(panel({ me: user(true), temporary: true })).not.toContain('Get link')
    expect(panel({ me: user(true), chatId: 'temp:abc' })).not.toContain('Get link')
    expect(panel({ me: user(true), chatId: null })).not.toContain('Get link')
  })
  it('is hidden on a shared chat page: its host never says owner', () => {
    expect(panel({ me: user(true), owner: false })).not.toContain('Get link')
    // the shared page (SharePage) and the chat page differ in this one word
    const sources = import.meta.glob<string>(['/src/features/share/SharePage.tsx', '/src/features/chat/ChatPage.tsx'], { query: '?raw', import: 'default', eager: true })
    expect(sources['/src/features/share/SharePage.tsx']).toContain('<ArtifactHost>')
    expect(sources['/src/features/chat/ChatPage.tsx']).toContain('<ArtifactHost owner>')
    expect(renderToStaticMarkup(createElement(ArtifactHost, null, 'x'))).not.toContain('Get link')
  })
  it('is hidden without chat.share, and until the user is known', () => {
    expect(panel({ me: user(false) })).not.toContain('Get link')
    expect(panel({})).not.toContain('Get link')
  })
  it('is hidden for a picture, a file, and a page that is in no message of the chat', () => {
    expect(panel({ me: user(true), kind: 'svg' })).not.toContain('Get link')
    expect(panel({ me: user(true), name: 'report.html' })).not.toContain('Get link')
    setStore({ messages: {}, currentId: null })
    const qc = new QueryClient()
    qc.setQueryData(['me'], user(true))
    qc.setQueryData(linksKey('c1'), [])
    const h = renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(ArtifactPanel, { shown: { kind: 'html', code: CODE }, onShow: () => {}, onClose: () => {}, owner: true })))
    expect(h).not.toContain('Get link')
  })
})

describe('a page that already has a link', () => {
  it('shows the address with Copy, Update link and Remove link, and no Get link', () => {
    const h = panel({ me: user(true), links: [link] })
    expect(h).toContain('value="https://kera.test/a/k1"')
    expect(h).toContain('Copy')
    expect(h).toContain('Update link')
    expect(h).toContain('Remove link')
    expect(h).not.toContain('Get link')
  })
  it('belongs to the message: a link of another message does not count', () => {
    const h = panel({ me: user(true), links: [{ ...link, message_id: 'other' }] })
    expect(h).toContain('Get link')
    expect(h).not.toContain('/a/k1')
  })
  it('follows the page: the link of an earlier version shows on a later one, to be updated', () => {
    const h = panel({ me: user(true), links: [link], two: true }) // the link is on m1, the version on screen is m2
    expect(h).toContain('value="https://kera.test/a/k1"')
    expect(h).toContain('Update link')
    expect(h).not.toContain('Get link')
  })
  it('does not follow a link of another page of the chat', () => {
    expect(panel({ me: user(true), links: [{ ...link, message_id: 'elsewhere' }], two: true })).toContain('Get link')
  })
  it('asks before removing: the dialog holds nothing until it is opened', () => {
    expect(panel({ me: user(true), links: [link] })).not.toContain('Anyone who has the link')
  })
})

describe('Anyone with the link', () => {
  it('is not offered while the admin setting is off, whoever asks', () => {
    served(false)
    const h = panel({ me: user(true), links: [link] })
    expect(h).not.toContain('Anyone with the link')
    expect(h).not.toContain('artifact-public')
    expect(panel({ me: user(false, 'admin'), links: [link] })).not.toContain('Anyone with the link')
    // without a served config at all (dev server, tests) it is off too
    resetUIConfig()
    vi.unstubAllGlobals()
    vi.stubGlobal('location', { origin: 'https://kera.test', pathname: '/c/c1', search: '' })
    expect(panel({ me: user(true), links: [link] })).not.toContain('Anyone with the link')
  })
  it('is a switch, off, once the setting is on and the page has a link', () => {
    served(true)
    const h = panel({ me: user(true), links: [link] })
    expect(h).toContain('data-testid="artifact-public"')
    expect(h).toContain('role="switch"')
    expect(h).toContain('aria-checked="false"')
    expect(h).toContain('only people signed in to Kera can open it')
  })
  it('is not offered before there is a link to make public', () => {
    served(true)
    const h = panel({ me: user(true), links: [] })
    expect(h).toContain('Get link')
    expect(h).not.toContain('Anyone with the link')
  })
  it('is not offered to someone who cannot make a link at all', () => {
    served(true)
    expect(panel({ me: user(false), links: [publicLink] })).not.toContain('Anyone with the link')
    expect(panel({ me: user(true), links: [publicLink], owner: false })).not.toContain('Anyone with the link')
  })
  it('shows a public link as on', () => {
    served(true)
    const h = panel({ me: user(true), links: [publicLink] })
    expect(h).toContain('aria-checked="true"')
    expect(h).toContain('Opens without signing in.')
  })
  it('says so when the link is public but the setting is off, and offers to close it', () => {
    served(false)
    const h = panel({ me: user(true), links: [publicLink] })
    expect(h).toContain('public links are switched off')
    expect(h).toContain('Make it signed-in only')
    expect(h).not.toContain('role="switch"')
  })
  it('asks before opening the page to everyone: the warning is not on screen until the switch is pressed', () => {
    served(true)
    expect(panel({ me: user(true), links: [link] })).not.toContain('without signing in</strong>')
  })
  it('warns plainly, and says not to ask for a password', () => {
    const h = renderToStaticMarkup(createElement(PublicWarning))
    expect(h).toContain('Anyone who has the link can open this page without signing in')
    expect(h).toContain('outside your company')
    expect(h).toContain('Do not put anything private on it')
    expect(h).toContain('Never ask anyone for a password')
    expect(h).toContain('switch it off at any time')
  })
})
