// Write or fix an eval set: question, reference answer, required facts, dev or held-out; or paste a question file.
// Used by Evals ("New set") and by the Improvement pages, in place of the list it was opened from.
import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { FlaskConical, Lock, Minus, Plus, Trash2, TriangleAlert, Upload } from 'lucide-react'
import { api, ApiError } from '@/api/client'
import { cx } from '@/lib/format'
import { toast } from '@/stores/toast'
import { IconButton } from '@/ui/Dialog'
import { enc } from './api'
import { SETS } from './EvalRun'
import type { EvalSet } from './evals'
import { countDrafts, parseFacts, setReasons, toCases, toDraft, type Draft, type Split } from './setdraft'
import { Btn, Field, inputCls, Loading } from './ui'

export interface SetEditorProps {
  /** the set to open; absent = a new one */
  setId?: string
  /** an improvement target measures against it: it can only be saved as a new set */
  inUse?: boolean
  onSaved: (set: EvalSet) => void | Promise<unknown>
  onCancel: () => void
}

export function SetEditor(props: SetEditorProps) {
  // read once when opened: a refetch must not replace what is being typed
  const q = useQuery({ queryKey: [...SETS, props.setId, 'edit'], queryFn: () => api<EvalSet>(`/api/v1/evals/sets/${enc(props.setId!)}`), enabled: !!props.setId, staleTime: Infinity, gcTime: 0 })
  if (props.setId && !q.data) return <Loading q={q} />
  return <Editor {...props} set={q.data} />
}

const SPLITS = [
  { value: '', label: 'Not used', icon: Minus, on: 'bg-surface-2 text-fg' },
  { value: 'dev', label: 'Dev', icon: FlaskConical, on: 'bg-accent-soft text-accent-ink' },
  { value: 'test', label: 'Held-out', icon: Lock, on: 'bg-ok-soft text-ok-ink' },
] as const

let keys = 0
const newKey = () => `d${++keys}`

function Editor({ set, inUse, onSaved, onCancel }: SetEditorProps & { set?: EvalSet }) {
  const qc = useQueryClient()
  const [mode, setMode] = useState<'form' | 'json'>('form')
  const [name, setName] = useState(set ? (inUse ? `${set.name} 2` : set.name) : '')
  const [drafts, setDrafts] = useState<Draft[]>(() => (set?.cases?.length ? set.cases.map((c) => toDraft(c, newKey())) : [toDraft(undefined, newKey())]))
  const [json, setJson] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ field?: string; message: string; key?: string }>()
  const file = useRef<HTMLInputElement>(null)
  const counts = countDrafts(drafts)
  const reasons = setReasons(counts)
  const change = (key: string, patch: Partial<Draft>) => setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...patch } : d)))

  const save = async (asNew: boolean) => {
    setBusy(true)
    setError(undefined)
    const { cases, keyOf } = toCases(drafts)
    try {
      const headers = { 'Content-Type': 'application/json' }
      let saved: EvalSet
      if (mode === 'json') saved = await api<EvalSet>(`/api/v1/evals/sets${name.trim() ? `?name=${enc(name.trim())}` : ''}`, { method: 'POST', body: json, headers })
      else {
        const body = JSON.stringify({ name: name.trim(), description: set?.description ?? '', system: set?.system ?? '', cases })
        saved = await api<EvalSet>(set && !asNew ? `/api/v1/evals/sets/${enc(set.id)}` : '/api/v1/evals/sets', { method: set && !asNew ? 'PUT' : 'POST', body, headers })
      }
      await qc.invalidateQueries({ queryKey: SETS })
      await qc.invalidateQueries({ queryKey: ['admin', 'improver', 'sets'] })
      toast(set && !asNew ? 'Set saved' : 'Set created')
      await onSaved(saved)
    } catch (e) {
      const message = (e as Error).message
      const key = keyOf[/question (\S+?)(?::| needs)/.exec(message)?.[1] ?? '']
      setError({ field: e instanceof ApiError ? e.field : undefined, message, key })
      if (key) document.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: 'center' })
    } finally {
      setBusy(false)
    }
  }

  const bad = ' border-red-500!'
  const nameError = error && (error.field === 'name' || /already exists/.test(error.message)) ? error.message : undefined
  const tab = (m: typeof mode, label: string) => (
    <button type="button" aria-pressed={mode === m} onClick={() => (setMode(m), setError(undefined))} className={cx('rounded-md px-3 py-1 text-sm font-medium', mode === m ? 'bg-surface shadow-sm' : 'text-muted hover:text-fg')}>
      {label}
    </button>
  )
  return (
    <section aria-label={set ? `Edit ${set.name}` : 'New eval set'} className="rounded-2xl border border-line bg-surface" data-testid="set-editor">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 sm:px-5">
        <h3 className="min-w-0 flex-1 text-[15px] font-semibold [overflow-wrap:anywhere]">{set ? `Questions of “${set.name}”` : 'New question set'}</h3>
        {!set && (
          <div className="flex gap-1 rounded-lg bg-surface-2 p-1">
            {tab('form', 'Write them here')}
            {tab('json', 'Paste or open JSON')}
          </div>
        )}
      </header>

      <div className="space-y-4 p-4 sm:p-5">
        {set && inUse && <Note>An improvement target measures against this set, so it cannot be changed. Save your edits as a new set.</Note>}
        {set && !inUse && !!set.run_count && <Note>{`This set has ${set.run_count} ${set.run_count === 1 ? 'run' : 'runs'}. Their scores stay as they are, but they will show the questions as you save them. To leave them untouched, save as a new set.`}</Note>}
        <Field label="Name" error={nameError} hint={mode === 'json' ? "Optional: the file's title is used when empty." : undefined} className="max-w-md">
          <input className={inputCls + (nameError ? bad : '')} value={name} onChange={(e) => setName(e.target.value)} data-testid="set-name" />
        </Field>

        {mode === 'json' ? (
          <>
            <p className="text-sm text-muted">
              A JSON file: <code className="[overflow-wrap:anywhere]">{'{"title": "…", "cases": [{"id", "q", "ref", "facts": [["regex", …], …], "answerable", "cat", "split"}]}'}</code>. A question can also be a list{' '}
              <code>[question, reference, facts]</code>. Patterns use Go regular expression syntax and ignore case.
            </p>
            <input ref={file} type="file" accept=".json,application/json" hidden onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) setJson(await f.text())
            }} />
            <Btn onClick={() => file.current?.click()}>
              <Upload size={15} /> Open file
            </Btn>
            <Field label="Questions (JSON)">
              <textarea className={cx(inputCls, 'h-56 font-mono text-xs')} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} data-testid="set-json" />
            </Field>
          </>
        ) : (
          <>
            <div className="rounded-xl bg-surface-2 p-3 text-xs leading-relaxed text-muted">
              <b className="text-fg">Required facts</b> are what a right answer must contain. Write one fact per line, with <code>|</code> between ways of saying it, for example <code>20 days | twenty days</code>. Words are matched as written, capitals ignored. A part written as{' '}
              <code>/…/</code> is a regular expression (Go syntax). <b className="text-fg">Dev</b> questions are what changes are made from; <b className="text-fg">held-out</b> questions decide. Both need facts.
            </div>
            <ol className="space-y-3">
              {drafts.map((d, i) => {
                const needs = !!d.split && !parseFacts(d.facts, d.orig?.facts ?? []).length
                return (
                  <li key={d.key} data-key={d.key} data-testid="question" className={cx('rounded-xl border p-3', error?.key === d.key ? 'border-red-500' : needs ? 'border-warn' : 'border-line')}>
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 text-sm font-semibold">
                        Question {i + 1}
                        {d.orig?.answerable === false && <span className="ml-2 text-xs font-normal text-muted">should be declined</span>}
                        {needs && (
                          <span className="ml-2 inline-flex items-center gap-1 text-xs font-medium text-warn-ink">
                            <TriangleAlert size={12} aria-hidden /> needs facts
                          </span>
                        )}
                      </span>
                      <fieldset className="flex gap-0.5 rounded-lg border border-line p-0.5">
                        <legend className="sr-only">Use of question {i + 1}</legend>
                        {SPLITS.map((s) => (
                          <label key={s.value} className={cx('inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent', d.split === s.value ? s.on : 'text-muted hover:text-fg')}>
                            <input type="radio" className="sr-only" name={`split-${d.key}`} checked={d.split === s.value} onChange={() => change(d.key, { split: s.value as Split })} />
                            <s.icon size={12} aria-hidden /> {s.label}
                          </label>
                        ))}
                      </fieldset>
                      <IconButton label={`Remove question ${i + 1}`} onClick={() => setDrafts((all) => all.filter((x) => x.key !== d.key))}>
                        <Trash2 size={15} />
                      </IconButton>
                    </div>
                    <div className="grid gap-3 lg:grid-cols-3">
                      <Field label="Question">
                        <textarea className={cx(inputCls, 'min-h-20 resize-y')} rows={3} value={d.q} onChange={(e) => change(d.key, { q: e.target.value })} data-testid="q-text" />
                      </Field>
                      <Field label="Reference answer">
                        <textarea className={cx(inputCls, 'min-h-20 resize-y')} rows={3} value={d.ref} onChange={(e) => change(d.key, { ref: e.target.value })} data-testid="q-ref" />
                      </Field>
                      <Field label="Required facts, one per line">
                        <textarea className={cx(inputCls, 'min-h-20 resize-y font-mono text-xs')} rows={3} spellCheck={false} value={d.facts} onChange={(e) => change(d.key, { facts: e.target.value })} data-testid="q-facts" />
                      </Field>
                    </div>
                    {error?.key === d.key && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400" data-testid="field-error">{error.message}</p>}
                  </li>
                )
              })}
            </ol>
            <Btn onClick={() => setDrafts((all) => [...all, toDraft(undefined, newKey())])} data-testid="add-question">
              <Plus size={15} /> Add question
            </Btn>
          </>
        )}
      </div>

      <footer className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-b-2xl border-t border-line bg-surface px-4 py-3 sm:px-5">
        <div className="min-w-0 flex-1 basis-60 text-xs" role="status">
          {error && !error.key && !nameError ? (
            <p className="text-red-600 dark:text-red-400" data-testid="field-error">{error.message}</p>
          ) : (
            mode === 'form' && (
              <>
                <p className="font-medium">
                  {counts.questions} questions · {counts.dev} dev · {counts.test} held-out · {counts.with_facts} with facts
                </p>
                <p className={reasons.length ? 'text-warn-ink' : 'text-ok-ink'}>{reasons.length ? `Not ready for Improvement: ${reasons.join(' ')}` : 'Ready for Improvement.'}</p>
              </>
            )
          )}
        </div>
        <Btn onClick={onCancel}>Cancel</Btn>
        {set && !inUse && (
          <Btn disabled={busy || name.trim() === set.name} title={name.trim() === set.name ? 'Give it another name first' : undefined} onClick={() => void save(true)} data-testid="save-set-new">
            Save as new set
          </Btn>
        )}
        <Btn variant="primary" disabled={busy || (mode === 'json' ? !json.trim() : !counts.questions || !name.trim())} onClick={() => void save(!!inUse)} data-testid="save-set">
          {!set ? 'Create set' : inUse ? 'Save as new set' : 'Save changes'}
        </Btn>
      </footer>
    </section>
  )
}

function Note({ children }: { children: string }) {
  return (
    <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink">
      <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  )
}
