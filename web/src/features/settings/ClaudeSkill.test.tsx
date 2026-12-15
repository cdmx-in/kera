import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ClaudeSkill, skillCommands } from './ClaudeSkill'

const ORIGIN = 'https://kera.example.com'

describe('skillCommands', () => {
  it('builds the macOS/Linux lines from the address', () => {
    const c = skillCommands(ORIGIN, 'unix')
    expect(c.install).toBe(`curl -fsSL ${ORIGIN}/downloads/kera-cowork-skill.zip -o /tmp/kera-cowork-skill.zip && unzip -qo /tmp/kera-cowork-skill.zip -d ~/.claude/skills/`)
    expect(c.connect).toBe(`python3 ~/.claude/skills/kera-cowork/scripts/kera_cowork.py setup --url ${ORIGIN}`)
    expect(c.update).toBe('python3 ~/.claude/skills/kera-cowork/scripts/kera_cowork.py update')
  })

  it('builds the PowerShell lines with Windows paths', () => {
    const c = skillCommands(ORIGIN, 'windows')
    expect(c.install).toContain(`iwr ${ORIGIN}/downloads/kera-cowork-skill.zip`)
    expect(c.install).toContain('Expand-Archive -Force')
    expect(c.install).toContain('$HOME\\.claude\\skills')
    expect(c.connect).toBe(`py -3 $HOME\\.claude\\skills\\kera-cowork\\scripts\\kera_cowork.py setup --url ${ORIGIN}`)
  })

  it('never carries a key, so nothing secret is copied or shown', () => {
    for (const shell of ['unix', 'windows'] as const) for (const line of Object.values(skillCommands(ORIGIN, shell))) expect(line).not.toMatch(/sk-/)
  })
})

describe('ClaudeSkill', () => {
  it('shows the steps, the commands and the server version', () => {
    const h = renderToStaticMarkup(<ClaudeSkill origin={ORIGIN} version="v9.9.9" />)
    expect(h).toContain('Claude Code skill')
    expect(h).toContain('Create an API key')
    expect(h).toContain(`setup --url ${ORIGIN}`)
    expect(h).toContain('version v9.9.9')
    expect(h).toContain('macOS / Linux')
    expect(h).toContain('Windows (PowerShell)')
    expect(h).toContain('curl -fsSL')
  })

  it('starts on the shell it is told to, and says nothing about a version it does not know', () => {
    const h = renderToStaticMarkup(<ClaudeSkill origin={ORIGIN} initialShell="windows" />)
    expect(h).toContain('Expand-Archive')
    expect(h).not.toContain('curl -fsSL')
    expect(h).not.toContain('hands out version')
  })
})
