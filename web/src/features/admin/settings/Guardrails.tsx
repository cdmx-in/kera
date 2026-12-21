// Guardrails: settings over guardrails.* plus the recent audit events.
import { useState } from 'react'
import { Ban, Bot, EyeOff, Gavel, HardDrive, IdCard, MessageSquareReply, MessageSquareText, Scale, Server, ShieldCheck, Syringe } from 'lucide-react'
import { cx } from '@/lib/format'
import { useAdmin } from '../api'
import { Badge, Card, Loading, scrollCls, tdCls, theadCls, thCls } from '../ui'
import { SettingsForm, type Draft, type FieldSpec } from './form'
import { Select } from '@/ui/Select'

const f = (key: string, kind: FieldSpec['kind'], hint?: string, label?: string, icon?: FieldSpec['icon'], placeholder?: string): FieldSpec => ({ key, kind, hint, label, icon, placeholder })

const modeLabels: Record<string, string> = { off: 'Off', log: 'Log only', redact: 'Redact', block: 'Block' }

/** off (or unset) = grey, log only = amber (sees but lets through), redact or block = green (protects). */
export function modeTone(mode: unknown): 'grey' | 'amber' | 'green' {
  return mode === 'log' ? 'amber' : mode === 'redact' || mode === 'block' ? 'green' : 'grey'
}

const dotCls = { grey: 'bg-muted/60', amber: 'bg-amber-500', green: 'bg-green-500' }
const modeText = { grey: 'text-muted', amber: 'text-amber-700 dark:text-amber-300', green: 'text-green-700 dark:text-green-300' }

function Dot({ tone }: { tone: keyof typeof dotCls }) {
  return <span aria-hidden className={cx('inline-block size-2 shrink-0 rounded-full', dotCls[tone])} />
}

const modes = (...keys: string[]) => ({ select: keys.map((k): [string, string, React.ReactNode] => [k, modeLabels[k], <Dot key={k} tone={modeTone(k)} />]) })
const inputModes = modes('off', 'log', 'redact', 'block')
const outputModes = modes('off', 'log', 'redact')
const blockModes = modes('off', 'log', 'block')

/** The five protections with their current mode; a blocklist with entries counts as Block. */
export function protections(get: (key: string) => unknown): { label: string; mode: string }[] {
  const list = get('guardrails.blocklist')
  const entries = (Array.isArray(list) ? list : String(list ?? '').split('\n')).filter((l) => String(l).trim()).length
  return [
    { label: 'Personal data', mode: String(get('guardrails.pii') || 'off') },
    { label: 'Prompt injection', mode: String(get('guardrails.injection') || 'off') },
    { label: entries ? `Blocklist (${entries})` : 'Blocklist', mode: entries ? 'block' : 'off' },
    { label: 'Personal data in replies', mode: String(get('guardrails.output_pii') || 'off') },
    { label: 'Moderation', mode: String(get('guardrails.moderation') || 'off') },
  ]
}

function Summary({ d }: { d: Draft }) {
  const list = protections(d.get)
  const active = list.filter((p) => p.mode !== 'off').length
  return (
    <section aria-label="Guardrails at a glance" className="flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgb(0_0_0/0.04)] sm:p-5 lg:flex-row lg:items-center" data-testid="guardrail-status">
      <div className="flex items-center gap-3">
        <span className={cx('grid size-11 shrink-0 place-items-center rounded-xl', active ? 'bg-accent-soft text-accent dark:text-accent-bright' : 'bg-surface-2 text-muted')} aria-hidden>
          <ShieldCheck size={22} />
        </span>
        <div>
          <p className="text-base font-semibold">
            <span className="tabular-nums">{active}</span> of {list.length} protections on
          </p>
          <p className="text-xs text-muted">Block and Redact stop the data; Log only lets it through and records the hit.{d.get('guardrails.local_exempt') ? ' Local models are exempt.' : ''}</p>
        </div>
      </div>
      <ul className="flex flex-wrap gap-2 lg:ml-auto lg:justify-end">
        {list.map((p) => {
          const tone = modeTone(p.mode)
          return (
            <li key={p.label} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-2/40 px-2.5 py-1 text-xs">
              <Dot tone={tone} />
              <span className="font-medium">{p.label}</span>
              <span className={modeText[tone]}>{modeLabels[p.mode] ?? p.mode}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

interface GuardEvent {
  id: number
  user_id: string
  user_name: string
  user_email: string
  via_api_key: boolean
  model_id: string
  rule: string
  action: string
  count: number
  created_at: number
}
interface GuardSummary {
  rule: string
  action: string
  events: number
  hits: number
}

const ruleLabels: Record<string, string> = {
  'pii.email': 'Email address',
  'pii.phone': 'Phone number',
  'pii.card': 'Card number',
  'pii.pan': 'PAN',
  'pii.aadhaar': 'Aadhaar',
  'pii.iban': 'IBAN',
  'pii.ssn': 'SSN',
  'pii.nino': 'UK NINO',
  injection: 'Prompt injection',
  blocklist: 'Blocklist',
  'moderation.unavailable': 'Moderation unavailable',
  'moderation.error': 'Moderation failed',
}

/** "output.pii.card" -> "Card number (reply)", "moderation.violence" -> "Moderation: violence". */
export function ruleLabel(rule: string): string {
  if (rule.startsWith('output.')) return `${ruleLabel(rule.slice(7))} (reply)`
  if (ruleLabels[rule]) return ruleLabels[rule]
  if (rule.startsWith('moderation.')) return `Moderation: ${rule.slice(11).replace(/[/_-]/g, ' ')}`
  return rule
}

const actionTone: Record<string, 'grey' | 'amber' | 'red'> = { log: 'grey', redact: 'amber', block: 'red' }

export function GuardrailsTab() {
  return (
    <div className="space-y-4">
      <SettingsForm
        sections={[
          {
            title: 'Input',
            icon: MessageSquareText,
            hint: 'Everything sent to a model: messages, tool results, background tasks and embeddings. A blocked call fails with "guardrail_blocked".',
            fields: [
              f('guardrails.pii', inputModes, 'Email, phone, card number (Luhn-checked), PAN, Aadhaar, IBAN, SSN. Redact swaps each for a placeholder like [card].', 'Personal data', IdCard),
              f('guardrails.injection', blockModes, 'Text that tries to override the system prompt, such as "ignore previous instructions".', 'Prompt injection', Syringe),
              f('guardrails.blocklist', 'lines', 'Regular expressions, one per line, case-insensitive. A match in a user message always blocks it.', 'Blocklist', Ban, 'e.g. \\bproject\\s+falcon\\b'),
            ],
          },
          {
            title: 'Reply',
            icon: MessageSquareReply,
            hint: "The model's answer, checked as it streams.",
            fields: [f('guardrails.output_pii', outputModes, 'Redact holds back a short tail of the stream, so a value split across chunks is still caught.', 'Personal data in replies', EyeOff)],
          },
          {
            title: 'Moderation',
            icon: Scale,
            hint: 'The latest user message, classified by a moderation model on the same connection (OpenAI /v1/moderations or a gateway that routes one). Local models have none.',
            fields: [f('guardrails.moderation', blockModes, 'Act on messages the moderation model flags.', 'Moderation', Gavel), f('guardrails.moderation.model', 'text', 'Model name the connection serves for moderation.', 'Moderation model', Bot, 'omni-moderation-latest')],
          },
          {
            title: 'Scope',
            icon: Server,
            hint: 'A model preset can override any of these with features.guardrails, e.g. {pii: off}.',
            fields: [f('guardrails.local_exempt', 'bool', 'Skip every check for local (Ollama) models: nothing leaves the server.', 'Exempt local models', HardDrive)],
          },
        ]}
        single
      >
        {(d) => <Summary d={d} />}
      </SettingsForm>
      <Events />
    </div>
  )
}

function Events() {
  const [days, setDays] = useState('7')
  const summary = useAdmin<GuardSummary[]>(['guardrails', 'summary', days], `/api/v1/admin/guardrails/summary?days=${days}`)
  const events = useAdmin<GuardEvent[]>(['guardrails', 'events', days], `/api/v1/admin/guardrails/events?days=${days}&limit=200`)
  return (
    <Card
      title="Recent events"
      hint="What the guardrails saw. Only rule names and counts are recorded, never the matched text."
      actions={
        <Select
          value={days}
          onChange={setDays}
          className="w-40"
          aria-label="Period"
          options={[
            { value: '1', label: 'Last day' },
            { value: '7', label: 'Last 7 days' },
            { value: '30', label: 'Last 30 days' },
            { value: '90', label: 'Last 90 days' },
          ]}
        />
      }
    >
      <Loading q={summary} />
      {summary.data && summary.data.length > 0 && (
        <div className="flex flex-wrap gap-2 border-b border-line px-5 py-3" data-testid="guardrail-summary">
          {summary.data.map((s) => (
            <Badge key={s.rule + s.action} tone={actionTone[s.action] ?? 'grey'} title={`${s.events} ${s.events === 1 ? 'event' : 'events'}`}>
              {ruleLabel(s.rule)} · {s.action} · {s.hits}
            </Badge>
          ))}
        </div>
      )}
      {events.data && events.data.length === 0 && <p className="px-5 py-6 text-sm text-muted">No events in this period.</p>}
      {events.data && events.data.length > 0 && (
        <div className={scrollCls}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>When</th>
                <th className={thCls}>User</th>
                <th className={thCls}>Model</th>
                <th className={thCls}>Rule</th>
                <th className={thCls}>Action</th>
                <th className={thCls + ' text-right'}>Hits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {events.data.map((e) => (
                <tr key={e.id} data-testid="guardrail-event">
                  <td className={tdCls + ' whitespace-nowrap text-muted'}>{new Date(e.created_at * 1000).toLocaleString()}</td>
                  <td className={tdCls}>
                    {e.user_name || e.user_email || <span className="text-muted" title="A background task (title, tags, memory) or a call without a signed-in user">Background</span>}
                    {e.via_api_key && (
                      <span className="ml-1 text-xs text-muted" title="Called through an API key">
                        (API key)
                      </span>
                    )}
                  </td>
                  <td className={tdCls}>
                    <code className="text-xs">{e.model_id}</code>
                  </td>
                  <td className={tdCls}>{ruleLabel(e.rule)}</td>
                  <td className={tdCls}>
                    <Badge tone={actionTone[e.action] ?? 'grey'}>{e.action}</Badge>
                  </td>
                  <td className={tdCls + ' text-right tabular-nums'}>{e.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
