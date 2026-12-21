import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { NoSpendData, SpendEmpty } from './Spend'

const routed = (el: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>)

describe('SpendEmpty', () => {
  const html = routed(<SpendEmpty />)
  it('says in plain words where the figures come from', () => {
    expect(html).toContain('Spend tracking is not set up')
    expect(html).toContain('LiteLLM&#x27;s spend log')
  })
  it('lists the setup steps and links the guide', () => {
    expect(html).toContain('docker compose --profile litellm up -d')
    expect(html).toContain('Admin &gt; Settings &gt; Spend')
    expect(html).toContain('href="https://github.com/cdmx-in/kera/blob/main/docs/litellm.md"')
  })
  it('links the guided setup when there is no source, and when a source has no data', () => {
    expect(html).toContain('href="/admin/settings/spend"')
    expect(html).toContain('Set up spend tracking')
    const none = routed(<NoSpendData />)
    expect(none).toContain('No spend data in this period yet.')
    expect(none).toContain('href="/admin/settings/spend"')
  })
})
