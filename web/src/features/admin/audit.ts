// The audit log's words: one sentence per event, built here from the action catalogue (tested in audit.test.ts).
// Every action the server records needs an entry below; internal/audit TestActionsHaveSentences checks that.

export type Outcome = 'ok' | 'denied' | 'failed'
export type ActorKind = 'user' | 'api_key' | 'service' | 'system' | 'anonymous'
export type Meta = Record<string, unknown>

export interface AuditEvent {
  id: string
  at: string
  actor_id: string
  actor_label: string
  actor_kind: ActorKind
  action: string
  target_type: string
  target_id: string
  target_label: string
  outcome: Outcome
  ip: string
  user_agent: string
  meta: Meta
}

export type Category = 'signin' | 'users' | 'secrets' | 'pipelines' | 'settings' | 'data' | 'other'

/** Filter choices, with the action prefixes each one asks the server for. */
export const categories: { key: Exclude<Category, 'other'>; label: string; prefixes: string[] }[] = [
  { key: 'signin', label: 'Sign-in', prefixes: ['auth.', 'apikey.'] },
  { key: 'users', label: 'Users and access', prefixes: ['user.', 'group.', 'permissions.', 'access.'] },
  { key: 'secrets', label: 'Secrets', prefixes: ['secret.'] },
  { key: 'pipelines', label: 'Pipelines', prefixes: ['pipeline.', 'runner.'] },
  {
    key: 'settings',
    label: 'Settings',
    prefixes: ['settings.', 'spend_source.', 'code_interpreter.', 'guardrails.', 'tool_server.', 'hook_server.', 'oauth_provider.', 'connection.', 'integration.', 'skill.', 'brand.', 'model.', 'config.apply', 'admin.'],
  },
  { key: 'data', label: 'Data', prefixes: ['knowledge.', 'chat.', 'artifact.', 'memory.', 'audit.', 'config.export'] },
]

export function categoryOf(action: string): Category {
  return categories.find((c) => c.prefixes.some((p) => action.startsWith(p)))?.key ?? 'other'
}

/**
 * A phrase in the base form ("delete the stored secret {t}"): {t} is where the target goes. The sentence puts the
 * verb in the past ("deleted"), or after "tried to" when the outcome was not ok. extra adds detail after it.
 */
type Phrase = string | ((m: Meta, e: AuditEvent) => string)
type Entry = { say: Phrase; extra?: (m: Meta, e: AuditEvent) => string }

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

/** "a", "a and b", "a, b and 2 more". */
export function names(items: string[], max = 3): string {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length <= max) return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
  return `${items.slice(0, max - 1).join(', ')} and ${items.length - max + 1} more`
}

const people = (m: Meta) => {
  const n = list(m.users).length
  return n ? plural(n, 'person', 'people') : 'people'
}

export const kinds: Record<string, string> = { model: 'model', knowledge: 'knowledge collection', tool_server: 'tool server', prompt: 'prompt', chat: 'chat', folder: 'folder', skill: 'skill' }

/** The catalogue. Keys are the server's action names. */
export const catalogue: Record<string, Entry> = {
  // sign-in and keys
  'auth.sign_in': { say: 'sign in', extra: (m) => (str(m.method) === 'password' ? ' with a password' : m.method ? ` through ${str(m.method)}` : '') },
  'auth.sign_in_failed': {
    say: (_m, e) => (e.target_id || e.target_label.includes('@') ? 'sign in as {t}' : e.target_label ? 'sign in with an unknown email' : 'sign in'),
    extra: (m) => (m.reason ? ` (${str(m.reason).replace(/_/g, ' ')})` : ''),
  },
  'auth.sign_out': { say: 'sign out' },
  'auth.password_change': { say: 'change their own password' },
  'auth.login_link': { say: 'make a sign-in link for {t}' },
  'apikey.create': { say: 'create the API key {t}' },
  'apikey.revoke': { say: (m) => (m.count != null ? 'revoke all their API keys' : 'revoke the API key {t}') },
  // users, groups, access
  'user.create': { say: 'add the user {t}', extra: (m) => (m.role ? ` as ${str(m.role)}` : '') },
  'user.update': { say: 'update the user {t}' },
  'user.rename': { say: 'rename the user {t}' },
  'user.role_change': { say: 'change the role of {t}', extra: (m) => (m.from && m.to ? ` from ${str(m.from)} to ${str(m.to)}` : m.to ? ` to ${str(m.to)}` : '') },
  'user.password_set': { say: 'set a new password for {t}', extra: (m) => (m.api_keys_revoked ? ' and revoked their API keys' : '') },
  'user.disable': { say: 'disable the user {t}', extra: (m) => (m.reason ? ` (${str(m.reason)})` : '') },
  'user.enable': { say: 'enable the user {t}' },
  'user.delete': { say: 'delete the user {t}' },
  'permissions.update': { say: 'change the default permissions' },
  'group.create': { say: 'create the group {t}' },
  'group.update': { say: 'update the group {t}' },
  'group.member_add': { say: (m) => `add ${people(m)} to the group {t}` },
  'group.member_remove': { say: (m) => `remove ${people(m)} from the group {t}` },
  'group.delete': { say: 'delete the group {t}' },
  'access.update': { say: (_m, e) => `change who can use the ${kinds[e.target_type] ?? e.target_type} {t}` },
  // settings and connected services
  'settings.update': { say: (m) => (list(m.settings).length === 1 ? 'change the setting {s}' : list(m.settings).length ? 'change the settings {s}' : 'change settings') },
  'guardrails.update': { say: 'change the guardrails', extra: (m) => (list(m.settings).length ? ` (${names(list(m.settings))})` : '') },
  'spend_source.test': { say: 'test the spend source database', extra: (m) => (m.ok === true ? ' (passed)' : m.ok === false ? ' (failed)' : '') },
  'code_interpreter.test': { say: 'test the code interpreter connection', extra: (m) => (m.ok === true ? ' (passed)' : m.ok === false ? ' (failed)' : '') },
  'tool_server.update': { say: 'save the tool server {t}' },
  'tool_server.test': { say: 'test a tool server connection' },
  'tool_server.delete': { say: 'delete the tool server {t}' },
  'hook_server.update': { say: 'save the hook server {t}' },
  'hook_server.test': { say: 'test a hook server connection' },
  'hook_server.delete': { say: 'delete the hook server {t}' },
  'oauth_provider.update': { say: 'save the sign-in provider {t}' },
  'oauth_provider.test': { say: 'test a sign-in provider' },
  'oauth_provider.delete': { say: 'delete the sign-in provider {t}' },
  'connection.update': { say: (m) => (list(m.connections).length === 1 ? `save the model connection ${list(m.connections)[0]}` : `save ${plural(list(m.connections).length, 'model connection')}`) },
  'connection.verify': { say: 'refresh the models of the connection {t}' },
  'connection.test': { say: 'test a model connection' },
  'connection.delete': { say: 'delete the model connection {t}' },
  'integration.run': { say: 'start the integration {t}' },
  'skill.import': { say: (m, e) => (targetName(e) ? 'import the skill {t}' : list(m.skills).length ? `import the skills ${names(list(m.skills))}` : 'import a skill') },
  'skill.update': { say: 'update the skill {t}' },
  'skill.delete': { say: 'delete the skill {t}' },
  'brand.asset_upload': { say: 'upload a brand image' },
  'brand.asset_delete': { say: 'delete the brand image {t}' },
  'model.create': { say: 'create the model {t}' },
  'model.update': { say: 'update the model {t}' },
  'model.toggle': { say: (m) => (m.active ? 'turn on the model {t}' : 'turn off the model {t}') },
  'model.delete': { say: 'delete the model {t}' },
  'config.apply': {
    say: 'apply the config file',
    extra: (m) => (typeof m.created === 'number' ? ` (${m.created} created, ${Number(m.updated)} updated, ${Number(m.deleted)} deleted)` : ''),
  },
  // stored secrets
  'secret.create': { say: 'create the stored secret {t}', extra: (m) => (m.copied_from ? ` from the variable ${str(m.copied_from)}` : '') },
  'secret.update': {
    say: (m) => {
      const c = list(m.changed)
      if (c.includes('value')) return c.includes('description') ? 'replace the value and description of the stored secret {t}' : 'replace the value of the stored secret {t}'
      return c.includes('description') ? 'edit the description of the stored secret {t}' : 'update the stored secret {t}'
    },
  },
  'secret.delete': { say: 'delete the stored secret {t}' },
  // pipelines and runners
  'runner.create': { say: 'add the runner {t}' },
  'runner.token_rotate': { say: 'rotate the token of the runner {t}' },
  'runner.delete': { say: 'remove the runner {t}' },
  'pipeline.create': { say: 'create the pipeline {t}' },
  'pipeline.update': {
    say: 'update the pipeline {t}',
    extra: (m) => (m.env_shared === true ? ' (its token may now read its variables)' : m.env_shared === false ? ' (its token may no longer read its variables)' : ''),
  },
  'pipeline.delete': { say: 'delete the pipeline {t}' },
  'pipeline.token_rotate': { say: 'rotate the token of the pipeline {t}' },
  'pipeline.override': { say: 'change the one-time overrides of the pipeline {t}', extra: (m) => (m.mass_delete ? ' (mass delete allowed)' : '') },
  'pipeline.schedule_change': { say: 'change the schedule of the pipeline {t}' },
  'pipeline.stages_update': { say: 'change the stages of the pipeline {t}' },
  'pipeline.script_save': { say: 'save the script of the pipeline {t}' },
  'pipeline.env_set': {
    say: (m) => (m.variable ? `set the variable ${str(m.variable)} of the pipeline {t}` : 'set a variable of the pipeline {t}'),
    extra: (m) => (m.secret_ref ? ` to the stored secret ${str(m.secret_ref)}` : ''),
  },
  'pipeline.env_read': { say: 'read the variables of the pipeline {t}' },
  'pipeline.env_delete': { say: (m) => (m.var ? `delete the variable ${str(m.var)} of the pipeline {t}` : 'delete a variable of the pipeline {t}') },
  'pipeline.check': { say: 'check the pipeline {t}' },
  'pipeline.run': { say: 'run the pipeline {t}' },
  'pipeline.run_cancel': { say: 'cancel a run of the pipeline {t}' },
  'pipeline.run_close': { say: 'close a run of the pipeline {t}' },
  'pipeline.notebook_start': { say: 'open a notebook on the pipeline {t}' },
  'pipeline.notebook_close': { say: 'close a notebook on the pipeline {t}' },
  'pipeline.notebook_run': { say: 'run a notebook cell of the pipeline {t}' },
  'pipeline.notebook_stop': { say: 'stop a notebook cell of the pipeline {t}' },
  // distillation
  'distill.create': {
    say: 'create the distillation job {t}',
    extra: (m) => (typeof m.examples === 'number' ? ` (${plural(m.examples, 'question')}${typeof m.removed === 'number' && m.removed > 0 ? `, ${m.removed} held-out removed` : ''})` : ''),
  },
  'distill.delete': { say: 'delete the distillation job {t}' },
  'distill.start': { say: 'start the distillation job {t}' },
  'distill.cancel': { say: 'cancel the distillation job {t}' },
  'distill.finish': { say: 'finish the review of the distillation job {t}', extra: (m) => (typeof m.kept === 'number' ? ` (${m.kept} kept)` : '') },
  'distill.review': { say: 'review an example of a distillation job' },
  'distill.export': { say: 'export the distillation job {t}', extra: (m) => (typeof m.examples === 'number' ? ` (${plural(m.examples, 'example')})` : '') },
  // fine-tuning
  'finetune.create': {
    say: 'start the fine-tune {t}',
    extra: (m) => (typeof m.train === 'number' ? ` (${plural(m.train, 'training example')}${typeof m.blocked === 'number' && m.blocked > 0 ? `, ${m.blocked} held-out removed` : ''})` : ''),
  },
  'finetune.private_override': { say: 'send private data to a remote trainer for the fine-tune {t}', extra: (m) => (typeof m.train === 'number' ? ` (${plural(m.train, 'example')})` : '') },
  'finetune.token': { say: 'make a new trainer command for the fine-tune {t}' },
  'finetune.cancel': { say: 'cancel the fine-tune {t}' },
  'finetune.delete': { say: 'delete the fine-tune {t}' },
  'finetune.evaluate': { say: 'ask the test questions again for the fine-tune {t}' },
  'finetune.deploy': { say: 'deploy the tuned model of the fine-tune {t}' },
  // data
  'knowledge.delete': { say: 'delete the knowledge collection {t}' },
  'knowledge.file_remove': { say: 'remove a file from the knowledge collection {t}' },
  'chat.share': { say: 'share a chat' },
  'chat.unshare': { say: 'stop sharing a chat' },
  'artifact.publish': { say: 'publish a page' },
  'artifact.update': { say: (m) => (m.visibility === 'public' ? 'make a published page public' : m.visibility === 'signed_in' ? 'make a published page signed-in only' : 'update a published page') },
  'artifact.unpublish': { say: 'unpublish a page' },
  'memory.clear': { say: 'clear their memories' },
  'config.export': { say: 'export the config' },
  'audit.export': { say: 'export the audit log', extra: (m) => (typeof m.rows === 'number' ? ` (${plural(m.rows, 'event')})` : '') },
  // an admin route the catalogue does not name
  'admin.request': { say: 'make an admin change', extra: (m) => (m.route ? ` (${str(m.method)} ${str(m.route)})` : '') },
}

const irregular: Record<string, string> = { do: 'did', read: 'read', run: 'ran', set: 'set', stop: 'stopped', make: 'made', cancel: 'cancelled', open: 'opened' }

/** The past tense of a base-form phrase: its first word changes. */
export function past(phrase: string): string {
  const [verb, ...rest] = phrase.split(' ')
  const done = irregular[verb] ?? (verb.endsWith('e') ? verb + 'd' : /[^aeiou]y$/.test(verb) ? verb.slice(0, -1) + 'ied' : verb + 'ed')
  return [done, ...rest].join(' ')
}

/** Who did it, as the sentence names them. */
export function actorName(e: AuditEvent): string {
  if (e.actor_kind === 'anonymous') return 'Someone'
  return e.actor_label || e.actor_id || (e.actor_kind === 'system' ? 'The command line' : 'Kera')
}

/** What it was done to, as the sentence names it. */
export const targetName = (e: AuditEvent) => e.target_label || e.target_id

export interface Part {
  text: string
  /** actor or target: shown stronger */
  strong?: boolean
  /** a target known only by its id: text is the id cut short, id the whole of it */
  id?: string
  /** a remark in a quieter voice: "(name not recorded)" */
  note?: boolean
}

/** A target with an opaque id and no recorded name: older events, and events whose target was never named. */
export const unnamed = (e: AuditEvent) => !e.target_label && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(e.target_id)

/** The event as sentence parts: actor, verb, target, detail. */
export function describe(e: AuditEvent): Part[] {
  const m = e.meta ?? {}
  const entry = catalogue[e.action]
  let phrase: string
  let extra = ''
  if (entry) {
    phrase = typeof entry.say === 'string' ? entry.say : entry.say(m, e)
    extra = entry.extra?.(m, e) ?? ''
  } else {
    // unknown action (a newer server): name it as it is
    phrase = `do ${e.action}` + (targetName(e) ? ' on {t}' : '')
  }
  phrase = phrase.replace('{s}', names(list(m.settings)))
  const verb = e.outcome === 'ok' ? past(phrase) : `tried to ${phrase}`
  const [before, after = ''] = verb.split('{t}')
  const parts: Part[] = [{ text: actorName(e), strong: e.actor_kind !== 'anonymous' }, { text: ' ' + before }]
  if (verb.includes('{t}') && unnamed(e)) parts.push({ text: e.target_id.slice(0, 8) + '…', strong: true, id: e.target_id }, { text: ' (name not recorded)', note: true }, { text: after })
  else if (verb.includes('{t}')) parts.push({ text: targetName(e) || 'something', strong: true }, { text: after })
  if (extra) parts.push({ text: extra })
  return parts.filter((p) => p.text)
}

/** The event as one plain sentence. */
export const sentence = (e: AuditEvent) => describe(e).map((p) => p.text).join('').replace(/\s+/g, ' ').trim()

const secretWords = ['password', 'passwd', 'pwd', 'secret', 'token', 'key', 'credential', 'cookie', 'authorization', 'dsn', 'value', 'content', 'body', 'message', 'prompt', 'text']

/** Same rule as the server (internal/audit secretKey): a key that would hold a value is never shown. */
export function secretKey(k: string): boolean {
  const s = k.toLowerCase().replace(/s$/, '')
  return secretWords.some((w) => s.endsWith(w))
}

/** Meta as label/value rows for the details: secret-looking keys left out, and the keys in skip (shown as changes). */
export function metaRows(m: Meta, skip: Set<string> = new Set()): [string, unknown][] {
  return Object.entries(m ?? {})
    .filter(([k]) => !secretKey(k) && !skip.has(k))
    .map(([k, v]) => [k.replace(/_/g, ' '), v])
}

const pad = (n: number) => String(n).padStart(2, '0')
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** "3:04 PM" in the viewer's time zone; with seconds "3:04:05 PM". */
export function clock(d: Date, seconds = false): string {
  const h = d.getHours()
  return `${h % 12 || 12}:${pad(d.getMinutes())}${seconds ? ':' + pad(d.getSeconds()) : ''} ${h < 12 ? 'AM' : 'PM'}`
}

/** The time on a row, under its day's heading: "just now", "12 min ago", then "3:04 PM". */
export function rowTime(iso: string, now = new Date()): string {
  const s = (now.getTime() - new Date(iso).getTime()) / 1000
  if (s >= 0 && s < 60) return 'just now'
  if (s >= 0 && s < 3600) return `${Math.floor(s / 60)} min ago`
  return clock(new Date(iso))
}

/** A day's heading: "Today", "Yesterday", "Monday, 30 November", "Monday, 3 November 2025". */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const days = Math.round((dayStart(now) - dayStart(d)) / 86400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return longDate(d, d.getFullYear() !== now.getFullYear())
}

/** "Tuesday, 10 March 2026", built from its parts: ICU puts the comma in some versions and not others. */
const longDate = (d: Date, year = true) =>
  `${d.toLocaleDateString('en-GB', { weekday: 'long' })}, ${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'long' })}${year ? ' ' + d.getFullYear() : ''}`

/** Events (newest first) under their local day: [[day, events], ...]. */
export function byDay(list: AuditEvent[]): [string, AuditEvent[]][] {
  const out: [string, AuditEvent[]][] = []
  for (const e of list) {
    const day = new Date(dayStart(new Date(e.at))).toISOString()
    if (out.at(-1)?.[0] === day) out.at(-1)![1].push(e)
    else out.push([day, [e]])
  }
  return out
}

/** The exact moment, in the viewer's time zone: "Tuesday, 10 March 2026, 3:04:05 PM GMT+5:30". */
export function exactTime(iso: string): string {
  const d = new Date(iso)
  const zone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value
  return `${longDate(d)}, ${clock(d, true)}${zone ? ' ' + zone : ''}`
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** "12 minutes ago", "yesterday", "3 months ago". */
export function relative(iso: string, now = new Date()): string {
  const s = (new Date(iso).getTime() - now.getTime()) / 1000
  for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(s) >= size) return rtf.format(Math.round(s / size), unit)
  }
  return 'just now'
}

/** One line of the before/after view. from or to undefined: not recorded; note says why there is no value. */
export interface Change {
  field: string
  from?: unknown
  to?: unknown
  note?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * What changed, from what the event recorded: changes ({field: {from, to}}, written since the audit page showed
 * them), the older shapes (user.role_change from/to, single switches, lists of field or setting names), and
 * nothing else. used names the meta keys this took, so the details do not show them twice.
 */
export function changes(e: AuditEvent): { list: Change[]; used: Set<string> } {
  const m = e.meta ?? {}
  const out: Change[] = []
  const used = new Set<string>()
  const take = (k: string, c: Change) => (used.add(k), out.push(c))
  if (isObj(m.changes)) {
    used.add('changes')
    for (const [field, v] of Object.entries(m.changes)) if (isObj(v) && !secretKey(field)) out.push({ field, from: v.from, to: v.to })
  }
  if (e.action === 'user.role_change' && (m.from || m.to)) (used.add('from'), take('to', { field: 'role', from: m.from || undefined, to: m.to || undefined }))
  if (e.action === 'model.toggle' && typeof m.active === 'boolean') take('active', { field: 'active', to: m.active })
  // recorded only when it changed (pipeline/http.go), so the value before is the other one
  if (e.action === 'pipeline.update' && typeof m.env_shared === 'boolean') take('env_shared', { field: 'its token may read its variables', from: !m.env_shared, to: m.env_shared })
  if (e.action === 'pipeline.override') for (const k of ['adopt', 'mass_delete']) if (k in m) take(k, { field: k.replace(/_/g, ' '), to: m[k] })
  if (e.action === 'access.update' && Array.isArray(m.grants)) take('grants', { field: 'grants', to: m.grants })
  if (m.name_changed === true && !out.some((c) => c.field === 'name')) take('name_changed', { field: 'name', note: 'changed; the old and new names were not recorded' })
  for (const f of list(m.changed)) {
    used.add('changed')
    if (!out.some((c) => c.field === f)) out.push({ field: f, note: f === 'value' || secretKey(f) ? 'replaced; values are never stored' : 'saved; the value is not recorded' })
  }
  for (const f of list(m.settings)) (used.add('settings'), out.push({ field: f, note: 'changed; setting values are not recorded' }))
  return { list: out, used }
}

/** A user an event acted on, other than the actor: by id when known, with the name or email recorded then. */
export interface Person {
  id: string
  label: string
}

/** The users an event affected: its target when that is a user, the members a group change named, the users a grant names. */
export function affected(e: AuditEvent): Person[] {
  const m = e.meta ?? {}
  const out: Person[] = []
  const add = (id: string, label = '') => {
    if ((id || label) && (!id || id !== e.actor_id) && !out.some((p) => (id ? p.id === id : p.label === label))) out.push({ id, label })
  }
  if (e.target_type === 'user' && (e.target_id || e.target_label.includes('@'))) add(e.target_id, e.target_label)
  if (e.action.startsWith('group.member_')) for (const id of list(m.users)) add(id)
  if (e.action === 'apikey.create' && str(m.owner)) add('', str(m.owner))
  const grants = isObj(m.changes) && isObj(m.changes.grants) ? [...list(m.changes.grants.from), ...list(m.changes.grants.to)] : list(m.grants)
  for (const g of grants) {
    const id = g.match(/^user:(\S+)/)?.[1]
    if (id && id !== '*') add(id)
  }
  return out
}

export interface Filters {
  actor: string
  category: string
  outcome: string
  from: string
  to: string
  q: string
}

export const outcomeOptions = [
  { value: '', label: 'Any outcome' },
  { value: 'denied,failed', label: 'Refused or failed' },
  { value: 'denied', label: 'Refused' },
  { value: 'failed', label: 'Failed' },
  { value: 'ok', label: 'Succeeded' },
]

/** The query string the list and the export share. Days are local: they become the instants of local midnight. */
export function auditQuery(f: Filters): URLSearchParams {
  const p = new URLSearchParams()
  if (f.actor.trim()) p.set('actor', f.actor.trim())
  const cat = categories.find((c) => c.key === f.category)
  if (cat) p.set('action', cat.prefixes.join(','))
  if (f.outcome) p.set('outcome', f.outcome)
  if (f.from) p.set('from', new Date(`${f.from}T00:00:00`).toISOString())
  if (f.to) {
    const end = new Date(`${f.to}T00:00:00`)
    end.setDate(end.getDate() + 1)
    p.set('to', end.toISOString())
  }
  if (f.q.trim()) p.set('q', f.q.trim())
  return p
}
