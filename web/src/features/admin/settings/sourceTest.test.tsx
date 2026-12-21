// The Test connection button of Settings > Spend and Code interpreter, the Spend setup steps and the long-text editor.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { testLine, TestConnection, type useSettingsTest } from './form'
import { setupSteps } from './SpendSource'
import { textCount } from './LongText'
import type { ProbeResult, TestState } from './dialogKit'

const ok: ProbeResult = { ok: true, ms: 41, checks: [{ name: 'Database', ok: true, detail: 'connected' }, { name: 'Spend log', ok: true, detail: '2 spend rows, latest entry 2026-12-20' }] }
const bad: ProbeResult = { ok: false, ms: 9, error: 'Password rejected' }
const html = (state: TestState) => renderToStaticMarkup(<TestConnection test={{ state, run: async () => {} } as ReturnType<typeof useSettingsTest>} body={() => ({})} />)

describe('TestConnection', () => {
  it('is a button with an empty live region before a test', () => {
    const h = html(null)
    expect(h).toContain('Test connection')
    expect(h).toContain('role="status"')
    expect(h).toContain('aria-live="polite"')
    expect(h).not.toContain('disabled=""')
  })
  it('spins and disables the button while running', () => {
    const h = html({ state: 'running' })
    expect(h).toContain('Testing…')
    expect(h).toContain('disabled=""')
  })
  it('says what it found, or the short reason', () => {
    expect(html({ state: 'done', r: ok })).toContain('Connected · 2 spend rows, latest entry 2026-12-20 · 41 ms')
    expect(html({ state: 'done', r: ok })).toContain('data-ok="true"')
    const h = html({ state: 'done', r: bad })
    expect(h).toContain('Password rejected')
    expect(h).toContain('Failed: ')
    expect(h).toContain('data-ok="false"')
  })
})

describe('testLine', () => {
  it('joins the details of a pass and gives the error of a failure', () => {
    expect(testLine({ ok: true, ms: 3, checks: [{ name: 'Jupyter', ok: true, detail: 'reachable, 1 kernel running' }] })).toBe('Reachable, 1 kernel running · 3 ms')
    expect(testLine({ ok: true, ms: 3 })).toBe('OK · 3 ms')
    expect(testLine({ ok: false, ms: 0 })).toBe('Failed')
  })
})

describe('setupSteps', () => {
  const base = { litellm: true, stored: false, typed: false, test: null as TestState }
  it('starts at finding the URL', () => {
    expect(setupSteps(base)).toEqual({ steps: ['current', 'todo', 'todo', 'todo'], connected: false })
  })
  it('moves to connect and test once a URL is typed', () => {
    expect(setupSteps({ ...base, typed: true })).toEqual({ steps: ['done', 'done', 'current', 'todo'], connected: false })
  })
  it('stays on connect and test while the test fails, even with a stored URL', () => {
    expect(setupSteps({ ...base, stored: true, test: { state: 'done', r: bad } })).toEqual({ steps: ['done', 'done', 'current', 'todo'], connected: false })
  })
  it('is connected after a passed test, or with a saved source no test has failed', () => {
    expect(setupSteps({ ...base, typed: true, test: { state: 'done', r: ok } })).toEqual({ steps: ['done', 'done', 'done', 'current'], connected: true })
    expect(setupSteps({ ...base, stored: true })).toEqual({ steps: ['done', 'done', 'done', 'current'], connected: true })
  })
  it('wants the source chosen and a typed URL tested', () => {
    expect(setupSteps({ ...base, litellm: false, stored: true }).connected).toBe(false)
    expect(setupSteps({ ...base, stored: true, typed: true }).connected).toBe(false)
  })
})

describe('textCount', () => {
  it('counts lines and characters', () => {
    expect(textCount('')).toBe('0 lines · 0 characters')
    expect(textCount('a\nbc')).toBe('2 lines · 4 characters')
    expect(textCount('x')).toBe('1 line · 1 character')
  })
})
