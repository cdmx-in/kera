// Hook server cards and editor: the card shows the hook's icon and description, the editor saves both.
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { iconNames, namedIcon } from '@/lib/icons'
import type { HookServer } from '../api'
import { hookBody, HookServersTab } from './Servers'
import { IconPicker } from './serviceIcons'

const hook = (o: Partial<HookServer> = {}): HookServer => ({
  id: 'mask',
  name: 'Card masking',
  description: '',
  icon: '',
  url: 'http://hooks:8080/mask',
  has_key: false,
  events: ['inlet'],
  priority: 0,
  scope: 'global',
  model_ids: [],
  config: {},
  forward_oauth: [],
  timeout_ms: 10000,
  on_error: 'skip',
  enabled: true,
  managed: false,
  ...o,
})

const cards = (hooks: HookServer[]) => {
  const qc = new QueryClient()
  qc.setQueryData(['admin', 'hook_servers'], hooks)
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <HookServersTab />
    </QueryClientProvider>,
  )
}

describe('a hook server card', () => {
  it('shows the description, with the URL on a quieter line', () => {
    const h = cards([hook({ description: 'Masks card numbers before the model sees them' })])
    expect(h).toContain('data-testid="hook_servers-description"')
    expect(h).toContain('>Masks card numbers before the model sees them<')
    expect(h).toContain('font-mono text-xs text-muted">http://hooks:8080/mask<')
    expect(h).not.toContain('Card masking · http')
  })
  it('falls back to name · URL without a description', () => {
    const h = cards([hook()])
    expect(h).not.toContain('hook_servers-description')
    expect(h).toContain('Card masking · http://hooks:8080/mask')
  })
  it('draws the named icon, or a webhook when none or an unknown one is set', () => {
    expect(cards([hook({ icon: 'shield' })])).toContain('lucide-shield-check')
    expect(cards([hook()])).toContain('lucide-webhook')
    expect(cards([hook({ icon: 'no-such-icon' })])).toContain('lucide-webhook')
  })
  it('shows a description as text, never as markup', () => {
    const h = cards([hook({ description: '<img src=x onerror=alert(1)>' })])
    expect(h).not.toContain('<img src=x')
  })
})

describe('the editor', () => {
  it('saves the description (trimmed) and the icon', () => {
    const b = hookBody(hook({ description: '  Masks card numbers. ', icon: 'shield' }), '{"a":1}', 'google\n', null)
    expect(b).toMatchObject({ description: 'Masks card numbers.', icon: 'shield', config: { a: 1 }, forward_oauth: ['google'] })
    expect(b).not.toHaveProperty('key')
  })
  it('offers every icon once (the default is the webhook), with the chosen one checked', () => {
    const h = renderToStaticMarkup(<IconPicker label="Icon" value="filter" onChange={() => {}} />)
    expect(h.match(/role="radio"/g)).toHaveLength(iconNames.length) // webhook is the default, not a second choice
    expect(h).toContain('aria-checked="true" aria-label="filter"')
    expect(h).toContain('aria-label="Default"')
    expect(new Set(iconNames.map(namedIcon)).size).toBe(iconNames.length)
  })
  it('keeps an unknown icon from the config file as a choice', () => {
    const h = renderToStaticMarkup(<IconPicker label="Icon" value="rocket-ship" onChange={() => {}} />)
    expect(h).toContain('aria-checked="true" aria-label="rocket-ship"')
  })
})

describe('icon names', () => {
  it('ignore object prototype keys', () => {
    expect(namedIcon('constructor')).toBeUndefined()
    expect(namedIcon('toString')).toBeUndefined()
  })
})
