import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolServer } from '@/api/types'
import { groupTools, toolStatus } from '@/features/cowork/wizard/tools'
import { defaultToolIds } from '@/features/chat/model-select'
import { resetUIConfig, uiConfig } from '@/lib/ui-config'
import { useComposer } from '@/stores/composer'
import { saveKey } from './key'
import { IntegrationSlots } from './registry'

const notes: ToolServer = { id: 'notes', name: 'Notes', kind: 'openapi', auth_type: 'user_key', provider: 'key:notes', authenticated: false }
const fetched = vi.fn(async () => new Response('{"ok":true}'))

const integrations = (autoEnable?: boolean) => {
  vi.stubGlobal('window', {
    __UI__: {
      integrations: [
        { id: 'notes', kind: 'oauthToolServer', toolServerId: 'notes', label: 'My notes', keyUrl: 'https://notes.example/keys', autoEnable, showInPlusMenu: true },
        { id: 'crm', kind: 'oauthToolServer', toolServerId: 'crm', label: 'Team CRM', showInPlusMenu: true },
      ],
    },
  })
  resetUIConfig()
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetched)
  fetched.mockClear()
  useComposer.setState({ toolIds: ['sheets'] })
})
afterEach(() => {
  vi.unstubAllGlobals()
  resetUIConfig()
})

describe('saving a personal key', () => {
  it('sends the trimmed key and leaves the app off by default', async () => {
    integrations()
    await saveKey(notes, '  abc123 \n')
    const [path, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/v1/tools/notes/key')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body as string)).toEqual({ key: 'abc123' })
    expect(useComposer.getState().toolIds).toEqual(['sheets'])
    // nor does it switch on later, in a new chat
    expect(defaultToolIds({ id: 'm', name: 'M' }, [{ ...notes, authenticated: true }], uiConfig().integrations)).toEqual([])
  })
  it('switches it on when the integration says autoEnable', async () => {
    integrations(true)
    await saveKey(notes, 'abc123')
    expect(useComposer.getState().toolIds).toEqual(['sheets', 'notes'])
  })
  it('switches it on when the server says auto_enable', async () => {
    integrations()
    await saveKey({ ...notes, auto_enable: true }, 'abc123')
    expect(useComposer.getState().toolIds).toEqual(['sheets', 'notes'])
  })
  it('does not switch on a refused key', async () => {
    integrations(true)
    fetched.mockImplementationOnce(async () => new Response('{"detail":"no","code":"key_rejected"}', { status: 400 }))
    await expect(saveKey(notes, 'bad')).rejects.toThrow('no')
    expect(useComposer.getState().toolIds).toEqual(['sheets'])
  })
})

describe('an app connected with a personal key', () => {
  const settings = (tools: ToolServer[]) => {
    const qc = new QueryClient()
    qc.setQueryData(['tools'], tools)
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <IntegrationSlots slot="SettingsRow" />
      </QueryClientProvider>,
    )
  }
  it('shows Connect (a button, not an OAuth link) before the key, and only for apps in the person’s list', () => {
    integrations()
    const html = settings([notes])
    expect(html).toContain('My notes')
    expect(html).toContain('Not connected')
    expect(html).toMatch(/<button[^>]*>Connect<\/button>/)
    expect(html).not.toContain('/oauth/clients/')
    expect(html).not.toContain('Team CRM')
  })
  it('keeps the OAuth link for a sign-in app', () => {
    integrations()
    const html = settings([{ id: 'crm', name: 'CRM', auth_type: 'user_oauth', provider: 'crm', authenticated: false }])
    expect(html).toContain('href="/oauth/clients/crm/authorize?next=%2F%3Ftools%3Dcrm"')
    expect(html).not.toContain('My notes')
  })
  it('is one of the person’s own accounts in a Cowork task', () => {
    expect(toolStatus(notes, false)).toMatchObject({ state: 'connect', connect: 'Connect' })
    expect(toolStatus({ ...notes, authenticated: true, error: 'unavailable' }, false)).toMatchObject({ state: 'error', connect: 'Reconnect' })
    expect(groupTools([notes]).map((g) => g.id)).toEqual(['accounts'])
  })
})
