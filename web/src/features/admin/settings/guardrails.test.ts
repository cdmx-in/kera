import { describe, expect, it } from 'vitest'
import { modeTone, protections, ruleLabel } from './Guardrails'

describe('ruleLabel', () => {
  it('names rules for people', () => {
    expect(ruleLabel('pii.card')).toBe('Card number')
    expect(ruleLabel('output.pii.email')).toBe('Email address (reply)')
    expect(ruleLabel('moderation.violence/graphic')).toBe('Moderation: violence graphic')
    expect(ruleLabel('blocklist')).toBe('Blocklist')
    expect(ruleLabel('custom')).toBe('custom')
  })
})

describe('modeTone', () => {
  it('greys off, ambers log only, greens what protects', () => {
    expect(modeTone('off')).toBe('grey')
    expect(modeTone(undefined)).toBe('grey')
    expect(modeTone('log')).toBe('amber')
    expect(modeTone('redact')).toBe('green')
    expect(modeTone('block')).toBe('green')
  })
})

describe('protections', () => {
  it('reads each mode and counts blocklist entries, saved or typed', () => {
    const saved: Record<string, unknown> = { 'guardrails.pii': 'log', 'guardrails.blocklist': ['a', 'b'], 'guardrails.moderation': 'block' }
    expect(protections((k) => saved[k])).toEqual([
      { label: 'Personal data', mode: 'log' },
      { label: 'Prompt injection', mode: 'off' },
      { label: 'Blocklist (2)', mode: 'block' },
      { label: 'Personal data in replies', mode: 'off' },
      { label: 'Moderation', mode: 'block' },
    ])
    expect(protections((k) => (k === 'guardrails.blocklist' ? 'x\n\n  \n' : undefined))[2]).toEqual({ label: 'Blocklist (1)', mode: 'block' })
    expect(protections(() => undefined)[2]).toEqual({ label: 'Blocklist', mode: 'off' })
  })
})
