// The audit page shows names and outcomes, never a value, even if a payload carried one.
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { AuditDetails, AuditEmpty, AuditRow } from './Audit'
import type { AuditEvent } from './audit'

const event = (o: Partial<AuditEvent> = {}): AuditEvent => ({
  id: 'e1',
  at: '2026-03-10T10:32:00Z',
  actor_id: 'u1',
  actor_label: 'priya@example.com',
  actor_kind: 'user',
  action: 'secret.update',
  target_type: 'secret',
  target_id: 'read-token',
  target_label: 'read-token',
  outcome: 'ok',
  ip: '203.0.113.5',
  user_agent: 'Mozilla/5.0 Test',
  meta: { changed: ['value'], value: 'leaked-value-123', password: 'hunter2-pass', api_key: 'sk-leakedkey' },
  ...o,
})

const row = (e: AuditEvent) =>
  renderToStaticMarkup(
    <ol>
      <AuditRow e={e} onOpen={() => {}} />
    </ol>,
  )

const details = (e: AuditEvent) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <AuditDetails e={e} />
    </QueryClientProvider>,
  )

describe('AuditRow', () => {
  it('reads as one sentence with the actor and target, and a time with the exact moment on hover', () => {
    const h = row(event())
    expect(h).toContain('<strong class="font-semibold">priya@example.com</strong>')
    expect(h).toContain('replaced the value of the stored secret ')
    expect(h).toContain('<strong class="font-semibold">read-token</strong>')
    expect(h).toMatch(/<time datetime="2026-03-10T10:32:00Z" title="[^"]*2026[^"]*"/i)
    expect(h).toContain('aria-haspopup="dialog"')
    expect(h).toContain('<span>Secrets</span>')
    expect(h).toMatch(/<time[^>]*>\d{1,2}:\d{2} [AP]M<\/time>/)
  })

  it('never renders a value, in the list or the details', () => {
    for (const h of [row(event()), details(event()), details(event({ meta: { changes: { password: { from: 'old-pass-1', to: 'new-pass-2' } }, nested: { token: 'tok-leak' } } }))])
      for (const leak of ['leaked-value', 'hunter2', 'sk-leaked', 'old-pass-1', 'new-pass-2', 'tok-leak']) expect(h).not.toContain(leak)
  })

  it('marks refused and failed events in words, not only colour', () => {
    expect(row(event({ outcome: 'denied' }))).toContain('Refused')
    expect(row(event({ outcome: 'denied' }))).toContain('tried to replace the value')
    expect(row(event({ outcome: 'failed' }))).toContain('Failed')
    expect(row(event())).not.toContain('data-outcome')
  })

  it('says when an API key, an integration or the command line acted', () => {
    expect(row(event({ actor_kind: 'api_key' }))).toContain('API key')
    expect(row(event({ actor_kind: 'service', actor_label: 'Directory sync', action: 'user.disable', target_label: 'ann@example.com', meta: {} }))).toContain('Integration')
  })
})

describe('AuditDetails', () => {
  it('lays out who, what, the change and the source', () => {
    const h = details(event({ actor_kind: 'api_key' }))
    for (const want of ['secret.update', 'priya@example.com', 'Signed in with an API key · u1', 'read-token', '203.0.113.5', 'Mozilla/5.0 Test', 'Value', 'Replaced; values are never stored', 'Succeeded'])
      expect(h).toContain(want)
  })

  it('shows a role change as before and after, with the affected user', () => {
    const h = details(event({ action: 'user.role_change', target_type: 'user', target_id: 'u2', target_label: 'pat@example.com', meta: { from: 'user', to: 'admin' } }))
    expect(h).toMatch(/Before<\/span><span[^>]*>user<\/span><span[^>]*>After<\/span><span[^>]*>admin</)
    expect(h).toContain('Affected user')
    expect(h).toContain('/api/v1/users/u2/profile/image')
  })

  it('says when only the id of a deleted target is left, rather than guessing a name', () => {
    const h = details(event({ action: 'skill.delete', target_type: 'skill', target_id: '01a1a5c2-6262-7a29-9c6f-f3a4724d3a9f', target_label: '', meta: {} }))
    expect(h).toContain('01a1a5c2-6262-7a29-9c6f-f3a4724d3a9f')
    expect(h).toContain('Only its id was recorded, and this event deleted it')
  })

  it('reads the user agent for a person, keeps the raw string, and shows it as text only', () => {
    const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    expect(details(event({ user_agent: chrome }))).toContain('Chrome 131 on macOS')
    expect(details(event({ user_agent: chrome }))).toContain(chrome)
    const h = details(event({ user_agent: '<img src=x onerror=alert(1)>' }))
    expect(h).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(h).not.toContain('<img src=x')
    expect(details(event({ actor_kind: 'system', actor_id: '', actor_label: 'Kera command line', user_agent: '', ip: '' }))).toContain('The kera command on the server: no network request')
  })
})

describe('AuditEmpty', () => {
  it('tells a filtered empty list from an empty log', () => {
    expect(renderToStaticMarkup(<AuditEmpty filtered />)).toContain('No events match these filters')
    expect(renderToStaticMarkup(<AuditEmpty filtered={false} />)).toContain('Nothing recorded yet')
  })
})
