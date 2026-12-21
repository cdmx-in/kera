// Tool servers, hook servers and OAuth providers: list + editor dialogs.
// Secrets are write-only (has_key / has_secret); saving makes a row UI-owned.
import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Copy, Pencil, Plus, Trash2 } from 'lucide-react'
import { api } from '@/api/client'
import { useModels } from '@/api/queries'
import { IconButton } from '@/ui/Dialog'
import { Switch } from '@/ui/misc'
import { toast } from '@/stores/toast'
import { AccessEditor } from '../Access'
import { displayName } from '../labels'
import { HookServerIcon, IconPicker, ProviderIcon, ToolServerIcon } from './serviceIcons'
import { providerTemplates } from './providerTemplates'
import { enc, useHookServers, useProviders, useToolServers, type HookServer, type OAuthProvider, type ToolServer } from '../api'
import { parseList } from '../lib'
import { attempt, Badge, Btn, Card, Check, Confirm, Field, inputCls, Loading, ManagedBadge, SecretInput } from '../ui'
import { Select } from '@/ui/Select'
import { bad, EditorDialog, useDraftTest, useFormErrors, VField } from './dialogKit'
import { validateHook, validateProvider, validateToolServer } from './validate'

/** List shell shared by the three tabs. */
function ServerList<T extends { id: string; managed: boolean }>(props: {
  q: { data?: T[]; isLoading: boolean; error: unknown }
  noun: string
  addLabel: string
  empty: string
  summary: (x: T) => ReactNode
  /** What it does, in a sentence; shown above the summary, which then turns quieter. */
  description?: (x: T) => string | undefined
  badges: (x: T) => ReactNode
  icon?: (x: T) => ReactNode
  toggle?: (x: T) => ReactNode
  path: string
  queryKey: string
  editor: (x: T | null, close: () => void) => ReactNode
  deleteBody: (x: T) => ReactNode
}) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState<T | null | 'new'>(null)
  const [deleting, setDeleting] = useState<T | null>(null)
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Btn variant="primary" onClick={() => setEditing('new')} data-testid={`new-${props.queryKey}`}>
          <Plus size={15} /> {props.addLabel}
        </Btn>
      </div>
      <Loading q={props.q} />
      {props.q.data && !props.q.data.length && <p className="text-sm text-muted">{props.empty}</p>}
      {props.q.data?.map((x) => (
        <Card key={x.id} className="p-4">
          <div className="flex flex-wrap items-center gap-3" data-testid={`${props.queryKey}-row`}>
            {props.icon?.(x)}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{displayName(x.id, (x as { name?: string }).name)}</span>
                <code className="text-xs text-muted">{x.id}</code>
                {props.badges(x)}
                {x.managed && <ManagedBadge />}
              </div>
              {props.description?.(x) ? (
                <>
                  <p className="mt-0.5 truncate text-sm text-fg/80" title={props.description(x)} data-testid={`${props.queryKey}-description`}>
                    {props.description(x)}
                  </p>
                  <p className="truncate font-mono text-xs text-muted">{props.summary(x)}</p>
                </>
              ) : (
                <p className="truncate text-sm text-muted">{props.summary(x)}</p>
              )}
            </div>
            {props.toggle?.(x)}
            <IconButton label={`Edit ${x.id}`} onClick={() => setEditing(x)}>
              <Pencil size={15} />
            </IconButton>
            <IconButton label={`Delete ${x.id}`} onClick={() => setDeleting(x)} className="hover:text-red-600">
              <Trash2 size={15} />
            </IconButton>
          </div>
        </Card>
      ))}
      {editing && props.editor(editing === 'new' ? null : editing, () => setEditing(null))}
      <Confirm
        open={!!deleting}
        title={`Delete ${props.noun}`}
        body={deleting && props.deleteBody(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          await api(`${props.path}/${enc(deleting!.id)}`, { method: 'DELETE' })
          await qc.invalidateQueries({ queryKey: ['admin', props.queryKey] })
        }}
      />
    </div>
  )
}

/** Saves one row; throws on failure (dialogs show field errors inline, toggles toast). */
function useSaver<T>(path: string, queryKey: string) {
  const qc = useQueryClient()
  return async (body: unknown) => {
    await api<T>(path, { method: 'POST', json: body })
    await qc.invalidateQueries({ queryKey: ['admin', queryKey] })
    if (queryKey === 'tool_servers') await qc.invalidateQueries({ queryKey: ['tools'] })
  }
}

type Saver = (body: unknown) => Promise<void>

// ---- tool servers ----------------------------------------------------------------

const TOOLS = '/api/v1/configs/tool_servers'

export function ToolServersTab() {
  const q = useToolServers()
  const providers = useProviders()
  const save = useSaver<ToolServer>(TOOLS, 'tool_servers')
  return (
    <ServerList
      q={q}
      noun="tool server"
      addLabel="Add tool server"
      empty="No tool servers. Add an OpenAPI or MCP server to give models tools."
      path={TOOLS}
      queryKey="tool_servers"
      icon={(t) => <ToolServerIcon kind={t.kind} provider={t.auth.type === 'user_oauth' ? providers.data?.find((p) => p.id === t.auth.provider) : undefined} />}
      summary={(t) => (t.description ? t.url : `${t.name ? t.name + ' · ' : ''}${t.url}`)}
      description={(t) => t.description}
      badges={(t) => (
        <>
          <Badge>{t.kind === 'mcp' ? 'MCP' : 'OpenAPI'}</Badge>
          {t.auth.type !== 'none' && <Badge tone={t.auth.type === 'user_oauth' || t.auth.type === 'user_key' || t.auth.has_key ? 'green' : 'red'}>{t.auth.type === 'user_oauth' ? `OAuth: ${t.auth.provider}` : t.auth.type === 'user_key' ? 'Personal keys' : `${t.auth.type === 'bearer' ? 'Bearer' : 'Header'} auth`}</Badge>}
        </>
      )}
      toggle={(t) => <Switch checked={t.enabled} onChange={(on) => void attempt(() => save({ ...t, auth: { ...t.auth, key: undefined }, enabled: on }), 'Saved')} label={`Enable ${t.id}`} />}
      editor={(t, close) => <ToolEditor server={t} taken={q.data?.map((x) => x.id) ?? []} onClose={close} save={save} />}
      deleteBody={(t) => <p>Delete {t.id}? Models lose its tools and its access grants are removed.</p>}
    />
  )
}

const blankTool: ToolServer = {
  id: '',
  kind: 'openapi',
  name: '',
  description: '',
  url: '',
  spec_path: 'openapi.json',
  auth: { type: 'none', header: '', provider: '', has_key: false },
  enabled: true,
  name_filter: [],
  disabled_functions: [],
  max_result_chars: 0,
  auto_enable_when_connected: false,
  sort: 0,
  managed: false,
}

const toolFields = ['id', 'url', 'spec_path', 'max_result_chars', 'auth.type', 'auth.header', 'auth.key', 'auth.provider']

function ToolEditor({ server, taken, onClose, save }: { server: ToolServer | null; taken: string[]; onClose: () => void; save: Saver }) {
  const providers = useProviders().data ?? []
  const [t, setT] = useState(server ?? blankTool)
  const [key, setKey] = useState<string | null>(null)
  const [filter, setFilter] = useState(t.name_filter.join('\n'))
  const [disabled, setDisabled] = useState(t.disabled_functions.join('\n'))
  const [savedId, setSavedId] = useState(server?.id ?? '')
  const oauthProviders = providers.filter((p) => !p.login)
  const form = useFormErrors(validateToolServer(t, key, { isNew: !savedId, taken, providers: oauthProviders.map((p) => p.id) }), !!server)
  const test = useDraftTest(`${TOOLS}/test`, form)
  const auth = t.auth
  const setAuth = (a: Partial<ToolServer['auth']>, field: string) => {
    setT({ ...t, auth: { ...auth, ...a } })
    form.touch(field)
    test.clear()
  }
  const body = () => ({ ...t, auth: { type: auth.type, header: auth.header, provider: auth.provider, ...(key !== null ? { key } : {}) }, name_filter: parseList(filter), disabled_functions: parseList(disabled) })
  const submit = async () => {
    await save(body())
    toast('Saved')
    if (server) onClose()
    else {
      setSavedId(t.id) // stay open so access can be set on the new server
      toast('Now choose who can use it')
    }
  }
  return (
    <EditorDialog
      title={server ? `Edit ${displayName(server.id, server.name)}` : 'Add tool server'}
      managed={server?.managed}
      form={form}
      fields={toolFields}
      onClose={onClose}
      onSubmit={submit}
      test={test}
      onTest={() => void test.run(body())}
      wide
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <VField label="ID" error={form.err('id')}>
          <input name="id" value={t.id} disabled={!!savedId} onChange={(e) => setT({ ...t, id: e.target.value })} className={inputCls + bad(form.err('id'))} data-testid="server-id" />
        </VField>
        <Field label="Kind">
          <Select
            value={t.kind}
            onChange={(v) => {
              setT({ ...t, kind: v as ToolServer['kind'] })
              test.clear()
            }}
            aria-label="Kind"
            options={[
              { value: 'openapi', label: 'OpenAPI' },
              { value: 'mcp', label: 'MCP (streamable HTTP)' },
            ]}
          />
        </Field>
        <Field label="Name">
          <input value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} className={inputCls} />
        </Field>
      </div>
      <Field label="Description">
        <input value={t.description} onChange={(e) => setT({ ...t, description: e.target.value })} className={inputCls} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <VField label="URL" error={form.err('url')}>
          <input name="url" value={t.url} onChange={(e) => setT({ ...t, url: e.target.value })} placeholder="http://tools:8080" className={inputCls + bad(form.err('url'))} data-testid="server-url" />
        </VField>
        {t.kind === 'openapi' && (
          <VField label="Spec path" hint="Relative to the URL." error={form.err('spec_path')}>
            <input name="spec_path" value={t.spec_path} onChange={(e) => setT({ ...t, spec_path: e.target.value })} className={inputCls + bad(form.err('spec_path'))} />
          </VField>
        )}
      </div>
      <fieldset className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-2">
        <legend className="px-1 text-xs font-medium text-muted">Authentication</legend>
        <Field label="Type">
          <Select
            value={auth.type}
            onChange={(v) => setAuth({ type: v as ToolServer['auth']['type'] }, '')}
            aria-label="Authentication type"
            data-testid="auth-type"
            options={[
              { value: 'none', label: 'None' },
              { value: 'bearer', label: 'Bearer token' },
              { value: 'header', label: 'Custom header' },
              { value: 'user_oauth', label: 'Each user signs in (OAuth)' },
              { value: 'user_key', label: 'Each user pastes their own key' },
            ]}
          />
        </Field>
        {(auth.type === 'header' || auth.type === 'user_oauth') && (
          <VField label="Header name" hint={auth.type === 'user_oauth' ? "Optional: a service key sent next to the user's token." : undefined} error={form.err('auth.header')}>
            <input name="auth.header" value={auth.header} onChange={(e) => setT({ ...t, auth: { ...auth, header: e.target.value } })} placeholder="X-API-Key" className={inputCls + bad(form.err('auth.header'))} />
          </VField>
        )}
        {(auth.type === 'bearer' || auth.type === 'header' || (auth.type === 'user_oauth' && auth.header)) && (
          <VField label="Key" hint="Write-only." error={form.err('auth.key')} className="sm:col-span-2">
            <SecretInput
              has={auth.has_key}
              value={key}
              onChange={(v) => {
                setKey(v)
                form.touch('auth.key')
              }}
              label="Tool server key"
             error={form.err('auth.key')} />
          </VField>
        )}
        {auth.type === 'user_oauth' && (
          <VField label="OAuth provider" hint="Defined under OAuth providers." error={form.err('auth.provider')}>
            <Select
              value={auth.provider}
              placeholder="Choose…"
              aria-label="OAuth provider"
              onChange={(v) => setAuth({ provider: v }, 'auth.provider')}
              options={oauthProviders.map((p) => ({ value: p.id, label: p.name || p.id }))}
            />
          </VField>
        )}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name filter" hint="Only offer functions matching these names (one per line, * wildcards). Empty = all.">
          <textarea value={filter} rows={3} onChange={(e) => setFilter(e.target.value)} className={inputCls} />
        </Field>
        <Field label="Disabled functions" hint="Never offered (one per line).">
          <textarea value={disabled} rows={3} onChange={(e) => setDisabled(e.target.value)} className={inputCls} />
        </Field>
      </div>
      <div className="grid items-end gap-3 sm:grid-cols-3">
        <VField label="Max result characters" hint="0 = no limit." error={form.err('max_result_chars')}>
          <input
            name="max_result_chars"
            type="number"
            min={0}
            step={1}
            value={Number.isNaN(t.max_result_chars) ? '' : t.max_result_chars}
            onChange={(e) => setT({ ...t, max_result_chars: e.target.valueAsNumber })}
            className={inputCls + bad(form.err('max_result_chars'))}
          />
        </VField>
        <Check checked={t.auto_enable_when_connected} onChange={(v) => setT({ ...t, auto_enable_when_connected: v })}>
          Auto-enable once a user connects
        </Check>
        <Check checked={t.enabled} onChange={(v) => setT({ ...t, enabled: v })}>
          Enabled
        </Check>
      </div>
      <section className="space-y-2 border-t border-line pt-3">
        <h3 className="text-sm font-semibold">Who can use it</h3>
        {savedId ? <AccessEditor type="tool_server" id={savedId} /> : <p className="text-xs text-muted">Save the server first, then grant access. Without grants only admins can use it.</p>}
      </section>
    </EditorDialog>
  )
}

// ---- hook servers ------------------------------------------------------------------

const HOOKS = '/api/v1/configs/hook_servers'

export function HookServersTab() {
  const q = useHookServers()
  const save = useSaver<HookServer>(HOOKS, 'hook_servers')
  return (
    <ServerList
      q={q}
      noun="hook server"
      addLabel="Add hook server"
      empty="No hook servers. Hooks see and may change requests (inlet) and replies (outlet)."
      path={HOOKS}
      queryKey="hook_servers"
      icon={(h) => <HookServerIcon icon={h.icon} />}
      summary={(h) => (h.description ? h.url : `${h.name ? h.name + ' · ' : ''}${h.url}`)}
      description={(h) => h.description}
      badges={(h) => (
        <>
          {h.events.map((e) => (
            <Badge key={e}>{e}</Badge>
          ))}
          <Badge tone={h.scope === 'global' ? 'amber' : 'grey'}>{h.scope === 'global' ? 'All models' : `${h.model_ids.length} ${h.model_ids.length === 1 ? 'model' : 'models'}`}</Badge>
        </>
      )}
      toggle={(h) => <Switch checked={h.enabled} onChange={(on) => void attempt(() => save({ ...h, enabled: on }), 'Saved')} label={`Enable ${h.id}`} />}
      editor={(h, close) => <HookEditor hook={h} taken={q.data?.map((x) => x.id) ?? []} onClose={close} save={save} />}
      deleteBody={(h) => <p>Delete hook server {h.id}?</p>}
    />
  )
}

const blankHook: HookServer = { id: '', name: '', description: '', icon: '', url: '', has_key: false, events: ['inlet'], priority: 0, scope: 'models', model_ids: [], config: {}, forward_oauth: [], timeout_ms: 10000, on_error: 'skip', enabled: true, managed: false }

/** The saved shape of the hook editor: the form plus its text boxes. */
export function hookBody(h: HookServer, config: string, forward: string, key: string | null) {
  return { ...h, description: h.description.trim(), config: JSON.parse(config || '{}'), forward_oauth: parseList(forward), ...(key !== null ? { key } : {}) }
}

const hookFields = ['id', 'icon', 'url', 'key', 'events', 'priority', 'timeout_ms', 'model_ids', 'config', 'scope', 'on_error']

function HookEditor({ hook, taken, onClose, save }: { hook: HookServer | null; taken: string[]; onClose: () => void; save: Saver }) {
  const models = useModels().data ?? []
  const [h, setH] = useState(hook ?? blankHook)
  const [key, setKey] = useState<string | null>(null)
  const [config, setConfig] = useState(JSON.stringify(h.config ?? {}, null, 2))
  const [forward, setForward] = useState(h.forward_oauth.join('\n'))
  const form = useFormErrors(validateHook(h, config, { isNew: !hook, taken }), !!hook)
  const test = useDraftTest(`${HOOKS}/test`, form)
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...list.filter((x) => x !== v), v] : list.filter((x) => x !== v))
  const body = () => hookBody(h, config, forward, key)
  const submit = async () => {
    await save(body())
    toast('Saved')
    onClose()
  }
  const num = (v: number) => (Number.isNaN(v) ? '' : v)
  return (
    <EditorDialog
      title={hook ? `Edit ${displayName(hook.id, hook.name)}` : 'Add hook server'}
      managed={hook?.managed}
      form={form}
      fields={hookFields}
      onClose={onClose}
      onSubmit={submit}
      test={test}
      onTest={() => void test.run(body())}
      wide
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <VField label="ID" error={form.err('id')}>
          <input name="id" value={h.id} disabled={!!hook} onChange={(e) => setH({ ...h, id: e.target.value })} className={inputCls + bad(form.err('id'))} />
        </VField>
        <Field label="Name">
          <input value={h.name} onChange={(e) => setH({ ...h, name: e.target.value })} className={inputCls} />
        </Field>
      </div>
      <Field label="Description" hint="What the hook does, in a sentence. Shown on its card.">
        <input name="description" value={h.description} onChange={(e) => setH({ ...h, description: e.target.value })} placeholder="Masks card numbers before the model sees them" className={inputCls} />
      </Field>
      <VField label="Icon" error={form.err('icon')}>
        <IconPicker label="Icon" value={h.icon} onChange={(icon) => setH({ ...h, icon })} />
      </VField>
      <VField label="URL" hint="Kera calls {URL}/inlet and {URL}/outlet; Test tries {URL}/health first." error={form.err('url')}>
        <input name="url" value={h.url} onChange={(e) => setH({ ...h, url: e.target.value })} placeholder="http://hooks:8080" className={inputCls + bad(form.err('url'))} />
      </VField>
      <VField label="Key" hint="Sent as a bearer token. Write-only." error={form.err('key')}>
        <SecretInput has={h.has_key} value={key} onChange={setKey} label="Hook key" error={form.err('key')} />
      </VField>
      <div>
        <div className="flex flex-wrap gap-5">
          <span className={'flex flex-wrap gap-5 rounded-lg' + (form.err('events') ? ' outline outline-offset-4 outline-red-500' : '')}>
            {['inlet', 'outlet'].map((e) => (
              <Check key={e} checked={h.events.includes(e)} onChange={(on) => (setH({ ...h, events: toggle(h.events, e, on) }), form.touch('events'))}>
                {e === 'inlet' ? 'Inlet (before the model)' : 'Outlet (after the reply)'}
              </Check>
            ))}
          </span>
          <Check checked={h.enabled} onChange={(v) => setH({ ...h, enabled: v })}>
            Enabled
          </Check>
        </div>
        {form.err('events') && (
          <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
            {form.err('events')}
          </p>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Scope">
          <Select
            value={h.scope}
            onChange={(v) => (setH({ ...h, scope: v as HookServer['scope'] }), form.touch('model_ids'))}
            aria-label="Scope"
            options={[
              { value: 'models', label: 'Selected models' },
              { value: 'global', label: 'All models' },
            ]}
          />
        </Field>
        <VField label="Priority" hint="Lower runs first." error={form.err('priority')}>
          <input name="priority" type="number" step={1} value={num(h.priority)} onChange={(e) => setH({ ...h, priority: e.target.valueAsNumber })} className={inputCls + bad(form.err('priority'))} />
        </VField>
        <VField label="Timeout (ms)" hint="1000–120000." error={form.err('timeout_ms')}>
          <input name="timeout_ms" type="number" min={1000} max={120000} step={500} value={num(h.timeout_ms)} onChange={(e) => setH({ ...h, timeout_ms: e.target.valueAsNumber })} className={inputCls + bad(form.err('timeout_ms'))} />
        </VField>
        <Field label="On error">
          <Select
            value={h.on_error}
            onChange={(v) => setH({ ...h, on_error: v as HookServer['on_error'] })}
            aria-label="On error"
            options={[
              { value: 'skip', label: 'Skip the hook' },
              { value: 'abort', label: 'Fail the request' },
            ]}
          />
        </Field>
      </div>
      {h.scope === 'models' && (
        <VField label="Models" error={form.err('model_ids')}>
          <div className={'flex max-h-40 flex-wrap gap-x-5 gap-y-2 overflow-y-auto rounded-lg border border-line p-2' + bad(form.err('model_ids'))}>
            {models.map((m) => (
              <Check key={m.id} checked={h.model_ids.includes(m.id)} onChange={(on) => (setH({ ...h, model_ids: toggle(h.model_ids, m.id, on) }), form.touch('model_ids'))}>
                {m.name || m.id}
              </Check>
            ))}
          </div>
        </VField>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <VField label="Config (JSON)" hint="Sent to the hook with every call." error={form.err('config')}>
          <textarea name="config" value={config} rows={4} onChange={(e) => setConfig(e.target.value)} className={inputCls + ' font-mono text-xs' + bad(form.err('config'))} />
        </VField>
        <Field label="Forward OAuth tokens" hint="Provider ids whose user token the hook receives (one per line).">
          <textarea value={forward} rows={4} onChange={(e) => setForward(e.target.value)} className={inputCls} />
        </Field>
      </div>
    </EditorDialog>
  )
}

// ---- OAuth providers -------------------------------------------------------------------

const PROVIDERS = '/api/v1/configs/oauth_providers'

export function OAuthTab() {
  const q = useProviders()
  const save = useSaver<OAuthProvider>(PROVIDERS, 'oauth_providers')
  return (
    <ServerList
      q={q}
      noun="OAuth provider"
      addLabel="Add provider"
      empty="No OAuth providers."
      path={PROVIDERS}
      queryKey="oauth_providers"
      icon={(p) => <ProviderIcon p={p} />}
      summary={(p) => (
        <span className="inline-flex max-w-full items-center gap-1.5">
          <span className="truncate">
            Redirect URI <code className="text-xs">{p.redirect_uri}</code>
          </span>
          <CopyInline text={p.redirect_uri} />
        </span>
      )}
      badges={(p) => (
        <>
          <Badge tone={p.login ? 'accent' : 'grey'}>{p.login ? 'Sign-in' : 'Tool server'}</Badge>
          {!p.has_secret && <Badge tone="amber">No secret</Badge>}
        </>
      )}
      editor={(p, close) => <ProviderEditor provider={p} taken={q.data?.map((x) => x.id) ?? []} onClose={close} save={save} />}
      deleteBody={(p) => <p>Delete {p.id}? {p.login ? 'People can no longer sign in with it.' : 'Users connected through it must reconnect if it comes back.'}</p>}
    />
  )
}

const blankProvider: OAuthProvider = {
  id: '',
  name: '',
  login: false,
  issuer: '',
  authorization_endpoint: '',
  token_endpoint: '',
  revocation_endpoint: '',
  userinfo_endpoint: '',
  client_id: '',
  has_secret: false,
  scope: '',
  pkce: true,
  send_resource: false,
  managed: false,
  redirect_uri: '',
}

/** What the provider console must list; the server's value wins once saved (it uses KERA_URL). */
export function redirectPreview(p: OAuthProvider, origin: string): string {
  if (p.redirect_uri) return p.redirect_uri
  if (!p.id) return ''
  const id = encodeURIComponent(p.id).replace(/%3A/gi, ':')
  return p.login ? `${origin}/oauth/${id}/callback` : `${origin}/oauth/clients/${id}/callback`
}

const providerFields = ['id', 'client_id', 'client_secret', 'issuer', 'authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'revocation_endpoint', 'scope']

function ProviderEditor({ provider, taken, onClose, save }: { provider: OAuthProvider | null; taken: string[]; onClose: () => void; save: Saver }) {
  const [p, setP] = useState(provider ?? blankProvider)
  const [template, setTemplate] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const form = useFormErrors(validateProvider(p, { isNew: !provider, taken }), !!provider)
  const test = useDraftTest(`${PROVIDERS}/test`, form)
  const uri = redirectPreview(provider && provider.login === p.login ? p : { ...p, redirect_uri: '' }, location.origin)
  const text = (k: keyof OAuthProvider, label: string, hint?: string) => (
    <VField label={label} hint={hint} error={form.err(k)}>
      <input name={k} value={String(p[k] ?? '')} onChange={(e) => setP({ ...p, [k]: e.target.value })} className={inputCls + bad(form.err(k))} />
    </VField>
  )
  const submit = async () => {
    await save({ ...p, ...(secret !== null ? { client_secret: secret } : {}) })
    toast('Saved')
    onClose()
  }
  return (
    <EditorDialog
      title={provider ? `Edit ${displayName(provider.id, provider.name)}` : 'Add OAuth provider'}
      managed={provider?.managed}
      form={form}
      fields={providerFields}
      onClose={onClose}
      onSubmit={submit}
      test={test}
      onTest={() => void test.run(p)} // the client secret is never sent to a test
      wide
    >
      {!provider && (
        <Field label="Start from" hint="Fills in the endpoints and scopes; you add the client ID and secret.">
          <Select
            aria-label="Provider template"
            value={template}
            placeholder="Choose a provider…"
            onChange={(k) => {
              setTemplate(k)
              const t = providerTemplates.find((x) => x.key === k)
              if (t) setP({ ...blankProvider, ...t.values })
              test.clear()
            }}
            options={providerTemplates.map((t) => ({
              value: t.key,
              label: t.label,
              description: t.description,
              icon: t.key === 'custom' ? undefined : <ProviderIcon p={{ ...t.values }} size="sm" />,
            }))}
          />
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <VField label="ID" hint="For a tool server's per-user sign-in, use the tool server's id." error={form.err('id')}>
          <input name="id" value={p.id} disabled={!!provider} onChange={(e) => setP({ ...p, id: e.target.value })} className={inputCls + bad(form.err('id'))} />
        </VField>
        {text('name', 'Name')}
      </div>
      <div className="flex flex-wrap gap-5">
        <Check checked={p.login} onChange={(v) => (setP({ ...p, login: v }), form.touch('scope'))}>
          Offer on the sign-in page
        </Check>
        <Check checked={p.pkce} onChange={(v) => setP({ ...p, pkce: v })}>
          PKCE
        </Check>
        <Check checked={p.send_resource} onChange={(v) => setP({ ...p, send_resource: v })}>
          Send resource indicator
        </Check>
      </div>
      <div className="rounded-lg border border-line bg-bg-soft p-3 text-sm">
        <div className="mb-1 text-xs font-medium text-muted">Redirect URI to register with the provider</div>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 break-all text-xs" data-testid="redirect-uri">
            {uri || <span className="font-sans text-muted">Enter an ID to see the redirect URI.</span>}
          </code>
          {uri && (
            <IconButton label="Copy redirect URI" onClick={() => void navigator.clipboard?.writeText(uri).then(() => toast('Copied'))}>
              <Copy size={14} />
            </IconButton>
          )}
        </div>
      </div>
      {text('issuer', 'Issuer', 'Test compares the endpoints with its discovery document.')}
      <div className="grid gap-3 sm:grid-cols-2">
        {text('authorization_endpoint', 'Authorization endpoint', p.login ? "Leave both empty to use Google's." : undefined)}
        {text('token_endpoint', 'Token endpoint')}
        {text('userinfo_endpoint', 'Userinfo endpoint')}
        {text('revocation_endpoint', 'Revocation endpoint', 'Called when a user disconnects.')}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <VField label="Client ID" error={form.err('client_id')}>
          <input name="client_id" value={p.client_id} onChange={(e) => setP({ ...p, client_id: e.target.value })} className={inputCls + bad(form.err('client_id'))} />
        </VField>
        <VField label="Client secret" hint="Write-only. Never sent by Test." error={form.err('client_secret')}>
          <SecretInput has={p.has_secret} value={secret} onChange={setSecret} label="Client secret" error={form.err('client_secret')} />
        </VField>
      </div>
      {text('scope', 'Scope', p.login ? 'Space-separated; sign-in needs openid or email.' : 'Space-separated.')}
    </EditorDialog>
  )
}

/** Small copy-to-clipboard button for inline values such as redirect URIs. */
function CopyInline({ text }: { text: string }) {
  return (
    <IconButton label="Copy" className="size-6" onClick={() => void navigator.clipboard?.writeText(text).then(() => toast('Copied'))}>
      <Copy size={12} />
    </IconButton>
  )
}
