// Showing model or document text must not make the browser fetch what the text names.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import frame from '../../../../diagram-frame.html?raw'
import { Markdown, ownImage } from './Markdown'

const page = 'https://kera.test/c/abc'
const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

describe('ownImage', () => {
  it('allows stored files and bytes already in the page, as the browser resolves them', () => {
    expect(ownImage('/api/v1/files/f-1/content', page)).toBe('/api/v1/files/f-1/content')
    expect(ownImage('/api/v1/files/f-1/content/my%20chart.png?d=x', page)).toBe('/api/v1/files/f-1/content/my%20chart.png')
    expect(ownImage('https://KERA.test:443/api/v1/files/f1/content', page)).toBe('/api/v1/files/f1/content')
    expect(ownImage('../api/v1/files/f1/content', page)).toBe('/api/v1/files/f1/content')
    expect(ownImage('data:image/png;base64,AA==', page)).toBe('data:image/png;base64,AA==')
    expect(ownImage('blob:https://kera.test/1-2', page)).toBe('blob:https://kera.test/1-2')
  })
  it.each([
    'https://evil.test/p.png?d=secret',
    '//evil.test/api/v1/files/f1/content',
    '\\\\evil.test\\api\\v1\\files\\f1\\content',
    '/\\evil.test/api/v1/files/f1/content',
    '/\t/evil.test/api/v1/files/f1/content',
    'http:evil.test/api/v1/files/f1/content',
    'https://kera.test@evil.test/api/v1/files/f1/content',
    'http://kera.test/api/v1/files/f1/content',
    '/api/v1/favicon?domain=secret.evil.test',
    '/api/v1/files/../favicon?domain=evil.test',
    '/api/v1/files/%2e%2e/favicon?domain=evil.test',
    '/api/v1/files/f1/content/../../../favicon?domain=evil.test',
    '/api/v1/files/f1/content/..%2f..%2f..%2ffavicon?domain=evil.test',
    '/api/v1/files/f1/content/%252e%252e',
    '\\api\\v1\\favicon?domain=evil.test',
    'api/v1/files/f1/content', // from /c/abc this is /c/api/...
    '/api/v1/files/f1',
    'data:text/html,x',
  ])('refuses %s', (src) => expect(ownImage(src, page)).toBeUndefined())
})

describe('Markdown', () => {
  it('turns an outside image into a link that names the host', () => {
    const h = html('![chart](https://evil.test/p.png?d=secret) ![](//other.test/x.png)')
    expect(h).not.toContain('<img')
    expect(h).toContain('href="https://evil.test/p.png?d=secret"')
    expect(h).toContain('[image from evil.test: chart]</a>')
    expect(h).toContain('[image from other.test]</a>')
  })
  it('survives an address that does not parse', () => {
    expect(html('![bad](http://[)')).toContain('[image: bad]')
  })
  it('puts no link inside a link', () => {
    const h = html('[![ci](https://badges.test/ci.svg)](https://ci.test/)')
    expect(h.match(/<a /g)).toHaveLength(1)
    expect(h).toContain('[image from badges.test: ci]')
  })
  it('still shows stored files and data images', () => {
    expect(html('![c](/api/v1/files/f1/content)')).toContain('<img src="/api/v1/files/f1/content" alt="c"/>')
    expect(html('![d](data:image/png;base64,AA==)')).toContain('<img src="data:image/png;base64,AA=="')
  })
  it('drops script and data: links, and shows raw HTML as text', () => {
    const h = html('[a](javascript:alert(1)) [b](data:image/png;base64,AA==) <img src="https://evil.test/r.png">')
    expect(h).not.toContain('javascript:')
    expect(h).not.toContain('href="data:')
    expect(h).not.toContain('<img')
  })
})

describe('mermaid', () => {
  const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.*'], { query: '?raw', import: 'default', eager: true })

  it('is loaded only by the drawing frame', () => {
    const users = Object.keys(sources).filter((f) => /(from|import\()\s*['"]mermaid['"]/.test(sources[f]))
    expect(users).toEqual(['/src/features/chat/markdown/diagramFrame.ts'])
  })
  it('draws under a policy that loads nothing', () => {
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(frame)![1]
    expect(csp.split('; ')).toEqual(["default-src 'none'", "script-src 'self'", "style-src 'unsafe-inline'", 'img-src data:', 'font-src data:', "base-uri 'none'", "form-action 'none'"])
  })
})
