import { describe, expect, it } from 'vitest'
import type { Message } from '@/api/types'
import { PAGE_CSP, blockedLabel, blockedNotice, fences, pageDoc, pageFileName, pageTitle, svgFile, versionsOf } from './page'

const msg = (id: string, parentId: string | null, role: 'user' | 'assistant', text: string, status: Message['status'] = 'done'): Message => ({
  id,
  parentId,
  childrenIds: [],
  role,
  createdAt: 1,
  status,
  parts: [{ type: 'text', text }],
  files: [],
  sources: [],
  pendingCalls: [],
})
const tree = (...ms: Message[]) => Object.fromEntries(ms.map((m) => [m.id, m]))
const html = (title: string) => '```html\n<!doctype html><title>' + title + '</title><p>x</p>\n```'

describe('pageDoc', () => {
  const policy = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`

  it('starts with our doctype and then the policy, before anything the page has', () => {
    const docs = [
      '<p>just a fragment</p>',
      '<!DOCTYPE html><html><head><title>t</title></head><body>b</body></html>',
      '<html lang="en"><body>no head</body></html>',
      '<script>fetch("https://evil.test/?d=1")</script><html><head></head><body></body></html>', // a script written ahead of <head>
      '<!-- note --><!doctype html><head><meta charset="utf-8"></head>',
      '',
    ]
    for (const d of docs) {
      const out = pageDoc(d)
      expect(out.startsWith(`<!doctype html>${policy}`), d).toBe(true)
      // nothing of the page comes before the policy, and only the report script (ours) sits between
      expect(out.lastIndexOf(d) >= out.indexOf(policy) + policy.length, d).toBe(true)
      expect(out.endsWith(d), d).toBe(true)
    }
  })
  it('keeps standards mode: the first doctype is always ours, even when the page has none', () => {
    expect(pageDoc('<p>x</p>').toLowerCase().indexOf('<!doctype')).toBe(0)
    expect(pageDoc('<!doctype html5><p>x</p>').match(/<!doctype/gi)).toHaveLength(2) // the page's own is ignored by the parser
  })
  it('allows no network at all', () => {
    expect(PAGE_CSP.split('; ')).toEqual([
      "default-src 'none'",
      "script-src 'unsafe-inline'",
      "style-src 'unsafe-inline'",
      'img-src data: blob:',
      'font-src data:',
      'media-src data: blob:',
      "connect-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
    ])
  })
  it('reports what the policy blocks to the parent', () => {
    expect(pageDoc('')).toMatch(/securitypolicyviolation[^<]*parent\.postMessage\(\{kera:'blocked',uri:String\(e\.blockedURI\)\},'\*'\)/)
  })
})

describe('blocked notice', () => {
  it('names the host, not the address', () => {
    expect(blockedLabel('https://evil.test/p.png?d=secret')).toBe('evil.test')
    expect(blockedLabel('eval')).toBe('eval')
    expect(blockedLabel('inline')).toBe('inline')
  })
  it('says pages cannot use the network', () => {
    expect(blockedNotice(['evil.test', 'cdn.test'])).toBe('This page tried to load evil.test, cdn.test; pages cannot use the network.')
    expect(blockedNotice(['eval'])).toBe('This page tried to run code with eval, which is not allowed.')
  })
})

describe('page helpers', () => {
  it('reads the title', () => {
    expect(pageTitle('<head><TITLE lang="en">Tom &amp;  Jerry\n</TITLE></head>')).toBe('Tom & Jerry')
    expect(pageTitle('<p>none</p>')).toBe('')
  })
  it('names the download', () => {
    expect(pageFileName('Pomodoro timer!', 'html')).toBe('Pomodoro-timer.html')
    expect(pageFileName('', 'html')).toBe('page.html')
    expect(pageFileName('', 'svg')).toBe('picture.svg')
  })
  it('adds the namespace an <img> needs', () => {
    expect(svgFile('<svg viewBox="0 0 1 1"></svg>')).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>')
    expect(svgFile('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).toBe('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  })
})

describe('fences', () => {
  it('reads ``` and ~~~ blocks, longer fences, and one left open', () => {
    const text = ['intro', '```HTML title=x', '<p>a</p>', '```', '~~~svg', '<svg/>', '~~~', '````md', '```', 'inner', '```', '````', '```js', 'open'].join('\n')
    expect(fences(text)).toEqual([
      { lang: 'html', code: '<p>a</p>' },
      { lang: 'svg', code: '<svg/>' },
      { lang: 'md', code: '```\ninner\n```' },
      { lang: 'js', code: 'open' },
    ])
  })
  it('does not take inline code for a fence', () => {
    expect(fences('```not a fence``` and more')).toEqual([])
  })
})

describe('versionsOf', () => {
  const a = msg('a', null, 'user', 'make a page')
  const b = msg('b', 'a', 'assistant', `Here:\n${html('One')}`)
  const c = msg('c', 'b', 'user', 'add a button')
  const d = msg('d', 'c', 'assistant', `${html('Two')}\nand a picture\n\`\`\`svg\n<svg/>\n\`\`\``)
  const e = msg('e', 'd', 'user', 'again')
  const f = msg('f', 'e', 'assistant', html('Three'), 'streaming')
  const other = msg('x', 'c', 'assistant', html('Other branch'))

  it('lists the html blocks of the branch, newest first', () => {
    const v = versionsOf(tree(a, b, c, d, other), 'd', 'html')
    expect(v.map((x) => x.label)).toEqual(['v2 · Two', 'v1 · One'])
    expect(v.map((x) => x.id)).toEqual(['d:0', 'b:0'])
  })
  it('leaves out the other branch and a message still streaming', () => {
    expect(versionsOf(tree(a, b, c, d, e, f, other), 'f', 'html').map((x) => x.label)).toEqual(['v2 · Two', 'v1 · One'])
    expect(versionsOf(tree(a, b, c, d, other), 'x', 'html').map((x) => x.label)).toEqual(['v2 · Other branch', 'v1 · One'])
  })
  it('keeps pictures apart from pages', () => {
    expect(versionsOf(tree(a, b, c, d), 'd', 'svg').map((x) => x.label)).toEqual(['v1 · Picture'])
  })
})
