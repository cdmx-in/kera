// The calls behind a link (what is sent where) and the rule for when a chat offers one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '@/api/types'
import { redirectToAuth } from '@/api/client'
import { canLink, getLinked, linkPath, listLinks, publishPage, removePage, updatePage } from './links'

const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
let fetchMock: ReturnType<typeof reply>
const sent = () => {
  const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
  return { path, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined }
}
const stub = (f: ReturnType<typeof reply>) => vi.stubGlobal('fetch', (fetchMock = f))

beforeEach(() => stub(reply({})))
afterEach(() => vi.unstubAllGlobals())

describe('the calls', () => {
  it('publish posts the chat, the message, the title and the page', async () => {
    stub(reply({ id: 'k1', title: 'Timer', message_id: 'm1', updated_at: 't' }))
    const out = await publishPage({ chat_id: 'c1', message_id: 'm1', title: 'Timer', content: '<p>x</p>' })
    expect(sent()).toEqual({ path: '/api/v1/artifacts', method: 'POST', body: { chat_id: 'c1', message_id: 'm1', title: 'Timer', content: '<p>x</p>' } })
    expect(out.id).toBe('k1')
  })
  it('update posts the version now shown to the link', async () => {
    await updatePage('k 1', { title: 'T2', content: '<p>v2</p>' })
    expect(sent()).toEqual({ path: '/api/v1/artifacts/k%201', method: 'POST', body: { title: 'T2', content: '<p>v2</p>' } })
  })
  it('remove deletes the link', async () => {
    stub(reply(true))
    await removePage('k1')
    expect(sent()).toMatchObject({ path: '/api/v1/artifacts/k1', method: 'DELETE', body: undefined })
  })
  it('the list is asked for one chat; reading one link is a GET', async () => {
    stub(reply([]))
    await listLinks('c/1')
    expect(sent()).toMatchObject({ path: '/api/v1/artifacts?chat_id=c%2F1', method: undefined })
    stub(reply({ id: 'k1' }))
    await getLinked('k1')
    expect(sent().path).toBe('/api/v1/artifacts/k1')
  })
  it('a refusal reaches the caller with its message and status', async () => {
    stub(reply({ detail: 'The page is larger than 1 MiB', code: 'too_large' }, 413))
    await expect(publishPage({ chat_id: 'c1', message_id: 'm1', title: '', content: 'x' })).rejects.toMatchObject({ status: 413, message: 'The page is larger than 1 MiB' })
  })
  it('the address of a link is /a/<id>', () => {
    expect(linkPath('abc')).toBe('/a/abc')
  })
})

describe('canLink', () => {
  const holder = { id: 'u', name: '', email: '', role: 'user', permissions: { chat: { share: true } } } as Me
  const ok = { me: holder, chatId: 'c1', temporary: false, shown: { kind: 'html' as const, code: '<p/>' }, messageId: 'm1' }
  it('is true for a saved chat, a person who may share, and an html block of a message', () => {
    expect(canLink(ok)).toBe(true)
    expect(canLink({ ...ok, me: { ...holder, role: 'admin', permissions: {} } })).toBe(true)
  })
  it('is false without chat.share, or before the user is known', () => {
    expect(canLink({ ...ok, me: { ...holder, permissions: { chat: { share: false } } } })).toBe(false)
    expect(canLink({ ...ok, me: { ...holder, permissions: {} } })).toBe(false)
    expect(canLink({ ...ok, me: undefined })).toBe(false)
  })
  it('is false in a temporary chat, or one that has no id', () => {
    expect(canLink({ ...ok, temporary: true })).toBe(false)
    expect(canLink({ ...ok, chatId: null })).toBe(false)
    expect(canLink({ ...ok, chatId: 'temp:abc' })).toBe(false)
  })
  it('is false for a file, a picture, or a block we cannot place in a message', () => {
    expect(canLink({ ...ok, shown: { kind: 'html', code: '<p/>', name: 'report.html' } })).toBe(false)
    expect(canLink({ ...ok, shown: { kind: 'svg', code: '<svg/>' } })).toBe(false)
    expect(canLink({ ...ok, messageId: undefined })).toBe(false)
  })
})

describe('a signed-out visit to a linked page', () => {
  it('is left on the page (it offers sign-in itself), like a shared chat; any other page goes to sign-in', () => {
    const assign = vi.fn()
    for (const [path, goes] of [['/a/abc', false], ['/s/abc', false], ['/auth', false], ['/c/abc', true], ['/', true]] as const) {
      assign.mockClear()
      vi.stubGlobal('location', { pathname: path, search: '', assign })
      redirectToAuth()
      expect([path, assign.mock.calls.length > 0]).toEqual([path, goes])
    }
  })
})
