// A secret variable is write-only: no markup of the environment tab may carry its value.
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AddEnv, EnvRow, TokenAccess } from './PipelineEnv'
import { tabsFor } from './PipelineMasthead'
import { past } from './audit'
import { envBody, type EnvVar } from './pipelines'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

const var_ = (o: Partial<EnvVar>): EnvVar => ({ name: 'API_TOKEN', secret: true, value: null, updated_at: '2026-03-10T06:00:00Z', ...o })
const row = (v: EnvVar) =>
  renderToStaticMarkup(
    <table>
      <tbody>
        <EnvRow v={v} onSave={async () => {}} onDelete={() => {}} />
      </tbody>
    </table>,
  )

describe('EnvRow', () => {
  it('says a secret is set and offers Update, with no input open and no value', () => {
    const h = row(var_({}))
    expect(h).toContain('set')
    expect(h).toContain('aria-label="Update API_TOKEN"')
    expect(h).toContain('Secret')
    expect(h).not.toContain('<input')
  })
  it('never renders a secret value, even if a payload carries one', () => {
    const h = row(var_({ value: 'hunter2-the-real-value' }))
    expect(h).not.toContain('hunter2')
    expect(h).toContain('data-secret="true"')
  })
  it('shows a plain value and lets it be edited', () => {
    const h = row(var_({ name: 'REGION', secret: false, value: 'eu-west-1' }))
    expect(h).toContain('eu-west-1')
    expect(h).toContain('aria-label="Edit REGION"')
    expect(h).toContain('Plain')
  })
  it('says so when a plain value is empty', () => {
    expect(row(var_({ name: 'FLAG', secret: false, value: '' }))).toContain('(empty)')
  })
  it('names the delete button for the variable', () => {
    expect(row(var_({}))).toContain('aria-label="Delete API_TOKEN"')
  })
})

describe('AddEnv', () => {
  const h = renderToStaticMarkup(<AddEnv existing={['REGION']} onAdd={async () => {}} />)
  it('starts with Secret ticked and the value hidden', () => {
    expect(h).toMatch(/type="checkbox"[^>]*checked=""[^>]*\/>Secret/)
    expect(h).toContain('type="password"')
  })
  it('labels its inputs and says what KERA_ is for', () => {
    for (const l of ['Name', 'Value']) expect(h).toContain(l)
    expect(h).toContain('KERA_URL, KERA_PIPELINE, KERA_PIPELINE_TOKEN, KERA_RUN, KERA_MARK, KERA_SCRIPT_DIR and KERA_TEST are set by the runner.')
    expect(h).toContain('aria-label="Add variable"')
  })
})

describe('a variable that points at a stored secret', () => {
  const ref = var_({ name: 'API_KEY', secret_ref: 'shared-key' })
  const render = (v: EnvVar) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <table>
          <tbody>
            <EnvRow v={v} onSave={async () => {}} onDelete={() => {}} />
          </tbody>
        </table>
      </MemoryRouter>,
    )
  it('shows a "stored: <name>" chip that links to the Secrets page, and no value', () => {
    const h = render(ref)
    expect(h).toContain('stored: ')
    expect(h).toContain('shared-key')
    expect(h).toContain('href="/admin/pipelines?secrets"')
    expect(h).not.toContain('<input')
  })
  it('offers no Update: the value changes on the Secrets page', () => {
    const h = render(ref)
    expect(h).not.toContain('aria-label="Update API_KEY"')
    expect(h).toContain('aria-label="Delete API_KEY"')
  })
  it('never renders a value even if a payload carries one', () => {
    expect(render({ ...ref, value: 'leaked-value-123' })).not.toContain('leaked-value')
  })
})

describe('AddEnv with a stored secret', () => {
  it('offers Value and Stored secret, and a picker of the existing secret names', () => {
    const h = renderToStaticMarkup(
      <MemoryRouter>
        <AddEnv existing={[]} secrets={['alpha-token', 'beta.key']} initialKind="stored" onAdd={async () => {}} />
      </MemoryRouter>,
    )
    expect(h).toContain('Stored secret')
    expect(h).toContain('<option value="alpha-token">alpha-token</option>')
    expect(h).toContain('<option value="beta.key">beta.key</option>')
    expect(h).not.toContain('type="password"') // no value field in this mode
  })
  it('posts secret_ref for a stored secret and value + secret for a value', () => {
    expect(envBody({ name: ' API_KEY ', kind: 'stored', value: 'ignored', secret: true, ref: 'alpha-token' })).toEqual({ name: 'API_KEY', secret_ref: 'alpha-token' })
    expect(envBody({ name: 'REGION', kind: 'value', value: 'eu', secret: false, ref: '' })).toEqual({ name: 'REGION', value: 'eu', secret: false })
  })
})

describe('letting the pipeline token read the variables', () => {
  it('is an unticked box that says who can then read them', () => {
    const h = renderToStaticMarkup(<TokenAccess on={false} onChange={() => {}} />)
    expect(h).toContain('type="checkbox"')
    expect(h).not.toContain('checked=""')
    expect(h).toContain('secrets included')
  })
  it('is ticked when the pipeline shares them', () => {
    expect(renderToStaticMarkup(<TokenAccess on onChange={() => {}} />)).toContain('checked=""')
  })
  it('is reachable on a script that runs outside Kera, which has no Script tab', () => {
    expect(tabsFor(false).map(([k]) => k)).toEqual(['runs', 'env'])
    expect(tabsFor(true).map(([k]) => k)).toEqual(['runs', 'script', 'env'])
  })
})

describe('the audit line for a token reading the variables', () => {
  it('uses the past tense of read', () => {
    expect(past('read the variables')).toBe('read the variables')
  })
})
