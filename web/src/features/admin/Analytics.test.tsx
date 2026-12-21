// The Per user / Per model tabs shared by Analytics and Spend, and the model cell with its icon.
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { Model } from '@/api/types'
import { ModelCell, PerTabs } from './Analytics'

const tabs = (url: string) =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <PerTabs user={<p>USERS</p>} model={<p>MODELS</p>} />
    </MemoryRouter>,
  )

describe('PerTabs', () => {
  it('opens on Per user', () => {
    const h = tabs('/admin/analytics')
    expect(h).toContain('role="tablist"')
    expect(h).toMatch(/aria-selected="true"[^>]*data-testid="tab-user"/)
    expect(h).toMatch(/aria-selected="false"[^>]*data-testid="tab-model"/)
    expect(h).toContain('USERS')
    expect(h).not.toContain('MODELS')
  })
  it('shows Per model from ?tab=model, and ignores an unknown tab', () => {
    const h = tabs('/admin/spend?tab=model')
    expect(h).toMatch(/aria-selected="true"[^>]*data-testid="tab-model"/)
    expect(h).toContain('MODELS')
    expect(h).not.toContain('USERS')
    expect(tabs('/admin/spend?tab=nope')).toContain('USERS')
  })
})

describe('ModelCell', () => {
  const known = new Map<string, Model>([
    ['chat-large', { id: 'chat-large', name: 'Chat Large', profileImageUrl: '/icons/large.png' }],
    ['raw-id', { id: 'raw-id', name: 'raw-id' }],
  ])
  const cell = (id: string) => renderToStaticMarkup(<ModelCell id={id} known={known} />)
  it("shows the model's image and its display name under the id", () => {
    const h = cell('chat-large')
    expect(h).toContain('src="/icons/large.png"')
    expect(h).toContain('>chat-large<')
    expect(h).toContain('>Chat Large<')
  })
  it('falls back to the initial tile, and skips a name equal to the id', () => {
    const gone = cell('deleted-model')
    expect(gone).not.toContain('<img')
    expect(gone).toContain('>D<')
    expect(cell('raw-id').match(/raw-id/g)).toHaveLength(1)
    expect(cell('')).toContain('(none)')
  })
})
