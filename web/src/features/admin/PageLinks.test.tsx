// The admin list of links to pages: what a row says, that the list shows no page text, and that Revoke is its one action.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LinkRow, LinksTable, PublicNote, Reach, type PageLink, type PageLinks } from './PageLinks'

const link = (o: Partial<PageLink> = {}): PageLink => ({ id: 'k1', title: 'Timer', owner: 'Ann Lee', visibility: 'signed_in', created_at: '2026-12-18T09:00:00Z', updated_at: '2026-12-18T10:00:00Z', ...o })
const data = (items: PageLink[], o: Partial<PageLinks> = {}): PageLinks => ({ public_enabled: true, truncated: false, items, ...o })
const html = (d: PageLinks) => renderToStaticMarkup(<LinksTable data={d} onRevoke={() => {}} />)

describe('the list', () => {
  it('has a row per link: title as a link to open it, owner, who can open it, and Revoke', () => {
    const h = html(data([link(), link({ id: 'k2', title: 'Board', owner: 'bob@example.com', visibility: 'public' })]))
    expect(h).toContain('data-testid="page-link-k1"')
    expect(h).toContain('href="/a/k1"')
    expect(h).toContain('target="_blank"')
    expect(h).toContain('rel="noopener noreferrer"')
    expect(h).toContain('>Timer<')
    expect(h).toContain('Ann Lee')
    expect(h).toContain('bob@example.com')
    expect(h).toContain('aria-label="Revoke Timer"')
    expect(h).toContain('aria-label="Revoke Board"')
    for (const col of ['Page', 'Owner', 'Who can open it', 'Updated']) expect(h).toContain(`>${col}<`)
  })
  it('shows a title and an owner as text, never as markup', () => {
    const h = html(data([link({ title: '<img src=x onerror=alert(1)>', owner: '<b>Eve</b>' })]))
    expect(h).not.toContain('<img src=x')
    expect(h).not.toContain('<b>Eve')
    expect(h).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('says there are none, with no table', () => {
    const h = html(data([]))
    expect(h).toContain('No page links')
    expect(h).not.toContain('<table')
  })
  it('says when it holds only the newest links', () => {
    expect(html(data([link()], { truncated: true }))).toContain('Only the 1 most recently changed links are listed')
    expect(html(data([link()]))).not.toContain('most recently changed')
  })
  it('carries no page text even if the payload did', () => {
    const h = html(data([{ ...link(), content: '<script>steal()</script>' } as PageLink]))
    expect(h).not.toContain('steal')
  })
  it('asks before revoking: the dialog is not in the markup until it is opened', () => {
    expect(html(data([link()]))).not.toContain('Anyone who has the address')
  })
})

describe('who can open it', () => {
  const badge = (l: PageLink, on: boolean) => renderToStaticMarkup(<Reach link={l} publicEnabled={on} />)
  it('names a signed-in link', () => expect(badge(link(), true)).toContain('Signed in'))
  it('marks a public link while public links are on', () => {
    const h = badge(link({ visibility: 'public' }), true)
    expect(h).toContain('Public')
    expect(h).not.toContain('(off)')
  })
  it('marks a public link as off while public links are switched off', () => {
    const h = badge(link({ visibility: 'public' }), false)
    expect(h).toContain('Public (off)')
    expect(h).toContain('needs sign-in')
  })
})

describe('the note', () => {
  it('says whether public links are on, and that switching them off hides every one at once', () => {
    expect(renderToStaticMarkup(<PublicNote enabled />)).toContain('Public links are on')
    expect(renderToStaticMarkup(<PublicNote enabled />)).toContain('nothing is deleted')
    expect(renderToStaticMarkup(<PublicNote enabled={false} />)).toContain('Public links are off')
  })
})

describe('a row', () => {
  it('is one table row', () => {
    const h = renderToStaticMarkup(
      <table>
        <tbody>
          <LinkRow link={link()} publicEnabled onRevoke={() => {}} />
        </tbody>
      </table>,
    )
    expect(h.match(/<tr/g)).toHaveLength(1)
  })
})
