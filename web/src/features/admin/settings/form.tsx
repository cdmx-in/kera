// Forms over runtime settings (GET/POST /api/v1/configs/settings).
import { useState, type ReactNode } from 'react'
import { CheckCircle2, PlugZap, RotateCcw, XCircle, type LucideIcon } from 'lucide-react'
import { useModels } from '@/api/queries'
import { api } from '@/api/client'
import { Spinner, Switch } from '@/ui/misc'
import { cx } from '@/lib/format'
import { useConnections, useSettings, useSaveSettings, type Setting } from '../api'
import { humanize } from '../lib'
import { attempt, Btn, Card, inputCls, Loading, ManagedBadge, managedWarning } from '../ui'
import { Select } from '@/ui/Select'
import { ModelIcon } from '@/features/header/ModelPicker'
import { LongText } from './LongText'
import type { ProbeResult, TestState } from './dialogKit'

/** A select option is [value, label] or [value, label, icon]. */
export type Kind = 'bool' | 'int' | 'float' | 'text' | 'textarea' | 'json' | 'lines' | 'secret' | 'model' | 'connection' | { select: [string, string, ReactNode?][] }

export interface FieldSpec {
  key: string
  label?: string
  hint?: string
  kind: Kind
  icon?: LucideIcon
  placeholder?: string
  /** The row is left out while this is false (a URL whose source is off). */
  when?: (d: Draft) => boolean
}

export interface Section {
  title: string
  hint?: ReactNode
  icon?: LucideIcon
  fields: FieldSpec[]
  footer?: ReactNode | ((d: Draft) => ReactNode)
  /** Short fields side by side, label above control (one column on phones). */
  columns?: boolean
}

export interface Draft {
  settings?: Map<string, Setting>
  isLoading: boolean
  error: unknown
  get(key: string): unknown
  set(key: string, v: unknown): void
  dirty: boolean
  changed(key: string): boolean
  /** Posts the changed keys; number fields listed in kinds are converted first. */
  save(kinds?: Map<string, Kind>): Promise<void>
  discard(): void
  reset(key: string): Promise<void>
}

/** Edits a set of settings locally until save(); only changed keys are posted. */
export function useDraft(): Draft {
  const q = useSettings()
  const saveSettings = useSaveSettings()
  const [draft, setDraft] = useState<Record<string, unknown>>({})
  return {
    settings: q.data,
    isLoading: q.isLoading,
    error: q.error,
    get: (key) => (key in draft ? draft[key] : q.data?.get(key)?.value),
    set: (key, v) => setDraft((d) => ({ ...d, [key]: v })),
    dirty: Object.keys(draft).length > 0,
    changed: (key) => key in draft,
    discard: () => setDraft({}),
    save: async (kinds) => {
      if (await attempt(() => saveSettings(Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, kinds?.has(k) ? coerce(kinds.get(k)!, v, k) : v]))), 'Settings saved')) setDraft({})
    },
    reset: async (key) => {
      if (await attempt(() => saveSettings({ [key]: null }), `${key} reset to default`)) setDraft(({ [key]: _, ...rest }) => rest)
    },
  }
}

/** Converts number fields typed as text; throws on invalid input. */
export function coerce(kind: Kind, v: unknown, key: string): unknown {
  if (kind === 'lines') return typeof v === 'string' ? v.split('\n').map((l) => l.trim()).filter(Boolean) : v
  if (kind === 'json') {
    if (typeof v !== 'string') return v
    try {
      return JSON.parse(v)
    } catch {
      throw new Error(`${key} must be valid JSON`)
    }
  }
  if (kind !== 'int' && kind !== 'float') return v
  const n = typeof v === 'number' ? v : Number(String(v).trim())
  if (String(v).trim() === '' || !Number.isFinite(n) || (kind === 'int' && !Number.isInteger(n))) throw new Error(`${key} must be a ${kind === 'int' ? 'whole number' : 'number'}`)
  return n
}

export function SettingsForm({ sections, children, single }: { sections: Section[]; children?: (d: Draft) => ReactNode; single?: boolean }) {
  const d = useDraft()
  const kinds = new Map(sections.flatMap((s) => s.fields.map((f) => [f.key, f.kind] as const)))
  // a lone card takes the full width; a col-span in a one-column grid would make a second column
  const twoCols = !single && sections.length > 1
  if (d.isLoading || d.error) return <Loading q={d} />
  return (
    <div className="space-y-4">
      {children?.(d)}
      {/* Two columns of cards on wide screens; a card holding a text area spans both. */}
      <div className={cx('grid items-start gap-4', twoCols && 'xl:grid-cols-2')}>
        {sections.map((s) => {
          const fields = s.fields.filter((f) => !f.when || f.when(d))
          // one labelled badge in the header when the config file owns the whole card, instead of one per row
          const allManaged = fields.length > 1 && fields.every((f) => d.settings?.get(f.key)?.managed)
          return (
            <Card
              key={s.title}
              title={<SectionTitle icon={s.icon}>{s.title}</SectionTitle>}
              hint={s.hint}
              actions={allManaged ? <ManagedBadge /> : undefined}
              className={cx(twoCols && s.fields.some((f) => f.kind === 'textarea' || f.kind === 'json') && 'xl:col-span-2')}
            >
              <div className={cx(s.columns ? 'grid sm:grid-cols-2' : 'divide-y divide-line')}>
                {fields.map((f, i) =>
                  s.columns ? (
                    <div key={f.key} className={cx('border-line', i > 0 && 'max-sm:border-t', i % 2 === 1 && 'sm:border-l', i > 1 && 'sm:border-t')}>
                      <SettingField spec={f} d={d} stacked hideManaged={allManaged} />
                    </div>
                  ) : (
                    <SettingField key={f.key} spec={f} d={d} hideManaged={allManaged} />
                  ),
                )}
              </div>
              {typeof s.footer === 'function' ? s.footer(d) : s.footer}
            </Card>
          )
        })}
      </div>
      <SaveBar d={d} onSave={() => d.save(kinds)} />
    </div>
  )
}

export function SaveBar({ d, onSave }: { d: Pick<Draft, 'dirty' | 'discard' | 'save'>; onSave?: () => Promise<void> }) {
  if (!d.dirty) return null
  return (
    <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-end gap-2 rounded-xl border border-line bg-surface/95 p-3 shadow-pop backdrop-blur" data-testid="save-bar">
      <span className="flex-1 text-sm text-muted">Unsaved changes</span>
      <Btn onClick={d.discard}>Discard</Btn>
      <Btn variant="primary" onClick={() => void (onSave ? onSave() : d.save())} data-testid="save-settings">
        Save
      </Btn>
    </div>
  )
}

export function SectionTitle({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  if (!Icon) return <>{children}</>
  return (
    <span className="flex items-center gap-2.5">
      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent dark:text-accent-bright" aria-hidden>
        <Icon size={15} />
      </span>
      {children}
    </span>
  )
}

/** Label column (icon, name, config-file badge, reset, hint) and a control column of one fixed width. */
export function SettingRow({ k, label, hint, d, children, wide, icon: Icon, hideManaged }: { k: string; label?: string; hint?: ReactNode; d: Draft; children: ReactNode; wide?: boolean; icon?: LucideIcon; hideManaged?: boolean }) {
  const s = d.settings?.get(k)
  const changed = d.changed(k)
  return (
    <div
      className={cx(
        'relative gap-x-6 gap-y-2 px-5 py-3.5 transition-colors hover:bg-surface-2/40',
        wide ? 'space-y-2.5' : 'flex flex-wrap items-center justify-between sm:flex-nowrap',
        changed && 'before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-accent',
      )}
      data-testid={`setting-${k}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {Icon && (
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-surface-2/60 text-muted" aria-hidden>
            <Icon size={16} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* The raw key stays available as a tooltip for admins who edit the config file. */}
            <span className="text-sm font-medium" title={k}>
              {label ?? humanize(k.split('.').slice(-1)[0])}
            </span>
            {s?.managed && !hideManaged && <ManagedBadge />}
            {s?.set && !s.secret && (
              <button
                type="button"
                onClick={() => void d.reset(k)}
                title="Reset to the default"
                className="inline-flex items-center gap-1 rounded px-1 text-xs text-muted underline-offset-2 hover:text-fg hover:underline"
              >
                <RotateCcw size={11} aria-hidden /> Reset
              </button>
            )}
          </div>
          {hint && <p className="mt-0.5 text-[13px] leading-snug text-muted">{hint}</p>}
          {s?.managed && changed && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{managedWarning}</p>}
        </div>
      </div>
      <div className={cx(wide ? 'w-full' : 'w-full sm:w-80 sm:shrink-0', !wide && 'sm:flex sm:justify-end')}>{children}</div>
    </div>
  )
}

/** Runs a /test endpoint for a settings card; the result stays until the next run. */
export function useSettingsTest(path: string) {
  const [state, setState] = useState<TestState>(null)
  const run = async (body: unknown) => {
    setState({ state: 'running' })
    try {
      setState({ state: 'done', r: await api<ProbeResult>(path, { method: 'POST', json: body }) })
    } catch (e) {
      setState({ state: 'done', r: { ok: false, ms: 0, error: (e as Error).message } })
    }
  }
  return { state, run }
}

/** "Connected · 2 spend rows · 40 ms": the details of a passed test, else its reason. */
export function testLine(r: ProbeResult): string {
  if (!r.ok) return r.error || 'Failed'
  const text = (r.checks ?? []).map((c) => c.detail).filter(Boolean).join(' · ') || 'OK'
  return `${text[0].toUpperCase()}${text.slice(1)} · ${r.ms} ms`
}

/** A Test connection button with its result beside it, announced to screen readers. */
export function TestConnection({ test, body, disabled, label = 'Test connection' }: { test: ReturnType<typeof useSettingsTest>; body: () => unknown; disabled?: boolean; label?: string }) {
  const st = test.state
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line bg-surface-2/30 px-5 py-3">
      <Btn onClick={() => void test.run(body())} disabled={disabled || st?.state === 'running'} data-testid="test-connection">
        <PlugZap size={14} aria-hidden /> {label}
      </Btn>
      <span role="status" aria-live="polite" className="min-w-0 flex-1 text-sm" data-testid="test-line" data-ok={st?.state === 'done' ? st.r.ok : undefined}>
        {st?.state === 'running' && (
          <span className="inline-flex items-center gap-2 text-muted">
            <Spinner size={14} /> Testing…
          </span>
        )}
        {st?.state === 'done' && (
          <span className={cx('inline-flex items-start gap-1.5 font-medium', st.r.ok ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400')}>
            {st.r.ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" aria-hidden /> : <XCircle size={16} className="mt-0.5 shrink-0" aria-hidden />}
            <span className="min-w-0 break-words">
              <span className="sr-only">{st.r.ok ? 'Passed: ' : 'Failed: '}</span>
              {testLine(st.r)}
            </span>
          </span>
        )}
      </span>
    </div>
  )
}

function SettingField({ spec, d, stacked, hideManaged }: { spec: FieldSpec; d: Draft; stacked?: boolean; hideManaged?: boolean }) {
  const { key, kind } = spec
  const v = d.get(key)
  const s = d.settings?.get(key)
  const label = spec.label ?? key
  const wide = stacked || kind === 'textarea' || kind === 'json' || kind === 'lines'
  let control: ReactNode
  if (kind === 'bool') control = <Switch checked={!!v} onChange={(x) => d.set(key, x)} label={label} />
  else if (kind === 'textarea') control = <LongText value={String(v ?? '')} onChange={(x) => d.set(key, x)} label={label} placeholder={spec.placeholder} />
  else if (kind === 'json')
    control = <LongText value={typeof v === 'string' ? v : JSON.stringify(v ?? null, null, 2)} onChange={(x) => d.set(key, x)} label={label} placeholder={spec.placeholder} />
  else if (kind === 'lines') {
    const text = typeof v === 'string' ? v : Array.isArray(v) ? v.join('\n') : ''
    control = <LongText value={text} onChange={(x) => d.set(key, x)} label={label} placeholder={spec.placeholder ?? 'One per line'} />
  } else if (kind === 'secret')
    control = (
      // Clear sits inside the field so the control keeps the column's width
      <div className="relative w-full">
        <input
          type="password"
          autoComplete="new-password"
          data-1p-ignore
          data-lpignore="true"
          aria-label={label}
          value={d.changed(key) ? String(v ?? '') : ''}
          placeholder={d.changed(key) && v === '' ? 'Will be removed on save' : s?.set ? '•••••• stored, type to replace' : 'Not set'}
          onChange={(e) => d.set(key, e.target.value)}
          className={cx(inputCls, s?.set && 'pr-16')}
        />
        {s?.set && (
          <button
            type="button"
            title="Remove the stored value on save"
            aria-label={`Clear ${label}`}
            onClick={() => d.set(key, '')}
            className="absolute inset-y-1 right-1 rounded-md px-2 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg"
          >
            Clear
          </button>
        )}
      </div>
    )
  else if (kind === 'model') control = <ModelSelect value={String(v ?? '')} onChange={(x) => d.set(key, x)} label={label} />
  else if (kind === 'connection') control = <ConnectionSelect value={String(v ?? '')} onChange={(x) => d.set(key, x)} label={label} />
  else if (typeof kind === 'object')
    control = (
      <Select value={String(v ?? '')} onChange={(x) => d.set(key, x)} aria-label={label} showIcon={kind.select.some((o) => o[2])} options={kind.select.map(([value, text, icon]) => ({ value, label: text, icon }))} />
    )
  else
    control = (
      <input
        type={kind === 'text' ? 'text' : 'number'}
        step={kind === 'float' ? 'any' : 1}
        value={v == null ? '' : String(v)}
        onChange={(e) => d.set(key, e.target.value)}
        aria-label={label}
        placeholder={spec.placeholder}
        className={inputCls}
      />
    )
  return (
    <SettingRow k={key} label={spec.label} hint={spec.hint} d={d} wide={wide} icon={spec.icon} hideManaged={hideManaged}>
      {control}
    </SettingRow>
  )
}

export function ModelSelect({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const models = useModels().data ?? []
  const known = models.some((m) => m.id === value)
  return (
    <Select
      value={value}
      onChange={onChange}
      aria-label={label}
      options={[
        { value: '', label: '(none)' },
        ...(!known && value ? [{ value, label: value }] : []),
        ...models.map((m) => ({ value: m.id, label: (m.name || m.id) + (m.hidden ? ' (hidden)' : ''), icon: <ModelIcon m={m} size="sm" /> })),
      ]}
    />
  )
}

function ConnectionSelect({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const conns = useConnections().data?.connections ?? []
  return (
    <Select
      value={value}
      onChange={onChange}
      aria-label={label}
      options={[
        { value: '', label: '(none)' },
        ...(!conns.some((c) => c.id === value) && value ? [{ value, label: value }] : []),
        ...conns.map((c) => ({ value: c.id, label: `${c.id} (${c.kind})` })),
      ]}
    />
  )
}
