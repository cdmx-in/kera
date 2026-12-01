import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import Notice from './Notice'

describe('Notice', () => {
  it('lists the lines under a note, as text', () => {
    const html = renderToStaticMarkup(<Notice block={{ type: 'notice', kind: 'grounding', text: 'Source check: 2 statements to verify.', items: ['first <b>one</b>', 'second', 7] }} />)
    expect(html).toContain('Source check: 2 statements to verify.')
    expect(html.match(/<li>/g)).toHaveLength(2) // what is not a string is left out
    expect(html).toContain('first &lt;b&gt;one&lt;/b&gt;')
  })

  it('stays one line without them', () => {
    const html = renderToStaticMarkup(<Notice block={{ type: 'notice', text: 'Redacted: 1 email' }} />)
    expect(html).toMatch(/^<p /)
    expect(html).not.toContain('<ul')
  })
})
