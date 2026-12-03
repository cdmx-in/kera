// Admin > Improvement: targets measured on an eval set, rounds, versions and the settings of the verdict rule.
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Play, Square, Trash2 } from 'lucide-react'
import { api } from '@/api/client'
import { useModels } from '@/api/queries'
import type { Model } from '@/api/types'
import { cx } from '@/lib/format'
import { Dialog, DialogHeader } from '@/ui/Dialog'
import { enc } from './api'
import { SETS } from './EvalRun'
import { DiffView } from './PipelineScript'
import { collapseDiff, diffLines } from './pipelines'
import type { EvalSet } from './evals'
import {
  deltaText, errorText, fromTo, keptNotLive, lowerIsBetter, MEASURE_LABEL, MEASURES, optional, proposalOf, questionWorth, roundText, roundTone, scoreText, verdictText,
  type Round, type Settings, type TargetPage, type TargetRow, type Version,
} from './improvement'
import { ago } from './lib'
import { attempt, Badge, Bar, Btn, Card, Check, Confirm, Field, inputCls, Loading, Page, scrollCls, tdCls, theadCls, thCls } from './ui'

const TARGETS = ['admin', 'improver', 'targets']
const BASE = '/api/v1/improver'

const useSets = () => useQuery({ queryKey: SETS, queryFn: () => api<EvalSet[]>('/api/v1/evals/sets') })
const chatModels = (models: Model[] | undefined) => (models ?? []).filter((m) => !m.kind || m.kind === 'chat')
const baseOf = (m: Model) => (m.info as { base_model_id?: string } | undefined)?.base_model_id ?? ''

export function ImprovementPage({ id }: { id?: string }) {
  return id ? <TargetDetail key={id} id={id} /> : <Targets />
}

function Targets() {
  const nav = useNavigate()
  const targets = useQuery({ queryKey: TARGETS, queryFn: () => api<TargetRow[]>(`${BASE}/targets`) })
  const [adding, setAdding] = useState(false)
  return (
    <Page title="Improvement" actions={<Btn variant="primary" onClick={() => setAdding(true)} data-testid="new-target">Add target</Btn>}>
      <p className="max-w-3xl text-sm text-muted">
        A target is an assistant, or the instructions every Cowork task gets, and an eval set that says what a good answer is. A round measures it (the set's dev questions once, its held-out questions twice, graded by a judge), asks a model for a better version, and keeps it only if the held-out scores say so. Create the set in{' '}
        <Link to="/admin/evals" className="underline">Evals</Link> with questions marked <code>dev</code> and <code>test</code>.
      </p>
      <Card title="Targets">
        <Loading q={targets} />
        {targets.data && !targets.data.length && <p className="p-5 text-sm text-muted">Nothing to improve yet. Add a target.</p>}
        {!!targets.data?.length && (
          <div className={scrollCls}>
            <table className="w-full text-sm" data-testid="targets">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Target</th>
                  <th className={thCls}>Eval set</th>
                  <th className={thCls}>Last round</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {targets.data.map((t) => (
                  <tr key={t.id}>
                    <td className={tdCls}>
                      <Link to={`/admin/improvement/${t.id}`} className="font-medium hover:underline">{t.name}</Link>
                    </td>
                    <td className={tdCls}>{t.set_name}</td>
                    <td className={tdCls}>{t.round_status ? <Badge tone={roundTone(t.round_status)}>{roundText(t.round_status)}</Badge> : <span className="text-muted">none yet</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <NewTargetDialog open={adding} onClose={() => setAdding(false)} onCreated={(id) => nav(`/admin/improvement/${id}`)} />
    </Page>
  )
}

function NewTargetDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient()
  const models = useModels()
  const sets = useSets()
  const [kind, setKind] = useState<'assistant' | 'cowork'>('assistant')
  const [ref, setRef] = useState('')
  const [runModel, setRunModel] = useState('')
  const [setId, setSetId] = useState('')
  const [busy, setBusy] = useState(false)
  const assistants = chatModels(models.data).filter(baseOf)
  const chosen = ref || assistants[0]?.id || ''
  const cowork = kind === 'cowork'
  const runWith = runModel || assistants[0]?.id || chatModels(models.data)[0]?.id || ''
  const set = setId || sets.data?.[0]?.id || ''
  const create = async () => {
    setBusy(true)
    let id = ''
    const ok = await attempt(async () => {
      id = (await api<{ id: string }>(`${BASE}/targets`, { method: 'POST', json: cowork ? { kind, set_id: set, run_model: runWith } : { kind, ref: chosen, set_id: set } })).id
      await qc.invalidateQueries({ queryKey: TARGETS })
    })
    setBusy(false)
    if (ok) {
      onClose()
      onCreated(id)
    }
  }
  return (
    <Dialog open={open} onClose={onClose} label="Add target" className="w-[min(32rem,calc(100vw-2rem))]">
      <DialogHeader title="Add target" onClose={onClose} />
      <div className="space-y-3 p-4">
        <Field label="What to improve">
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} data-testid="target-kind">
            <option value="assistant">An assistant</option>
            <option value="cowork">Cowork prompt</option>
          </select>
        </Field>
        {cowork ? (
          <>
            <p className="rounded-lg bg-surface-2 p-3 text-sm">These instructions are part of every Cowork task of every user. A version that is kept changes all of them.</p>
            <Field label="Run the tasks with" hint="The assistant or model that answers the questions. It does not change.">
              <select className={inputCls} value={runWith} onChange={(e) => setRunModel(e.target.value)} data-testid="target-run-model">
                {chatModels(models.data).map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
              </select>
            </Field>
          </>
        ) : (
          <Field label="Assistant" hint={assistants.length ? 'A model with a base model: its instructions, base model and reasoning effort are what can change.' : 'Create an assistant under Settings > Models first.'}>
            <select className={inputCls} value={chosen} onChange={(e) => setRef(e.target.value)} data-testid="target-ref">
              {assistants.map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
            </select>
          </Field>
        )}
        <Field label="Eval set" hint={sets.data?.length ? 'It needs dev questions and held-out (test) questions, each with required facts.' : 'Create a set in Evals first.'}>
          <select className={inputCls} value={set} onChange={(e) => setSetId(e.target.value)} data-testid="target-set">
            {sets.data?.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.case_count} questions)</option>)}
          </select>
        </Field>
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={busy || !(cowork ? runWith : chosen) || !set} onClick={() => void create()} data-testid="create-target">Add target</Btn>
        </div>
      </div>
    </Dialog>
  )
}

function TargetDetail({ id }: { id: string }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const key = [...TARGETS, id]
  const q = useQuery({ queryKey: key, queryFn: () => api<TargetPage>(`${BASE}/targets/${enc(id)}`), refetchInterval: (s) => (s.state.data?.open_round ? 3000 : false) })
  const [deleting, setDeleting] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: TARGETS })
  const act = (path: string, json?: unknown) => attempt(async () => { await api(`${BASE}${path}`, { method: 'POST', json }) }).then(refresh)
  const t = q.data
  if (!t) return <Page title="Improvement"><Loading q={q} /></Page>
  const open = t.open_round
  const waiting = open?.status === 'awaiting_version' ? proposalOf(t.versions, open.id) : undefined
  const pending = keptNotLive(t)
  const cowork = t.kind === 'cowork'
  return (
    <Page
      title={t.name}
      actions={
        <>
          <Link to="/admin/improvement" className="text-sm text-muted hover:underline">All targets</Link>
          {open ? (
            <Btn onClick={() => void act(`/rounds/${open.id}/stop`)} data-testid="stop-round"><Square size={15} /> Stop</Btn>
          ) : (
            <>
              <Btn onClick={() => setDeleting(true)}><Trash2 size={15} /> Remove</Btn>
              <Btn variant="primary" disabled={!!t.problem} onClick={() => void act(`/targets/${t.id}/rounds`)} data-testid="start-round"><Play size={15} /> Start round</Btn>
            </>
          )}
        </>
      }
    >
      <p className="text-sm text-muted">
        Measured on <b>{t.set.name}</b>: {t.set.dev} dev and {t.set.test} held-out questions.{' '}
        {cowork && 'These instructions are part of every Cowork task of every user: a version that is kept changes all of them. '}
        {t.managed && `${cowork ? 'The prompt' : 'This assistant'} is managed by the config file, so Kera never writes it.`}
      </p>
      <p className="text-sm text-muted" data-testid="data-warning">
        The questions are asked as your account: answers can use your knowledge access, connected apps and earlier chats. The judge model receives every answer, and the improver model the instructions and the dev answers. If those models are hosted, that text leaves your servers.
      </p>
      {t.problem && <p role="alert" className="rounded-lg bg-surface-2 p-3 text-sm">{t.problem}</p>}
      {open && <OpenRound round={open} />}
      {waiting && (
        <Decision
          key={waiting.proposal.id}
          title="Proposed version"
          hint="Approving measures it. It is only used if the rule keeps it."
          reason={waiting.proposal.reason}
          before={waiting.from?.instructions ?? ''}
          after={waiting.proposal.instructions}
          approve={() => act(`/versions/${waiting.proposal.id}/approve`)}
          reject={(reason) => act(`/versions/${waiting.proposal.id}/reject`, { reason })}
        >
          {cowork ? 'If it is kept, every Cowork task of every user gets these instructions.' : `Base model: ${fromTo(waiting.from?.model ?? '', waiting.proposal.model)}. Reasoning effort: ${fromTo(waiting.from?.effort ?? '', waiting.proposal.effort)}.`}
        </Decision>
      )}
      {open?.status === 'awaiting_recipe' && (
        <Decision
          key={open.recipe_proposal}
          title="Proposed recipe"
          hint="The recipe is how the improver writes proposals. The next rounds of this target use it."
          reason={open.recipe_reason}
          before={open.recipe || t.builtin_recipe}
          after={open.recipe_proposal}
          approve={() => act(`/rounds/${open.id}/recipe/approve`)}
          reject={(reason) => act(`/rounds/${open.id}/recipe/reject`, { reason })}
        />
      )}
      {pending && (
        <Card title="Kept, not live: copy into your config" hint={`The config file manages ${cowork ? 'the Cowork prompt' : 'this assistant'}, so Kera does not write it. The next rounds build on this version.`}>
          <div className="space-y-2 p-5 text-sm" data-testid="kept-not-live">
            {cowork ? (
              <p>The text for <code>cowork.prompt</code> (or the file that <code>cowork.prompt_file</code> names):</p>
            ) : (
              <>
                <p>Base model (<code>base_model_id</code>): <code>{pending.model}</code></p>
                <p>Reasoning effort (<code>params.reasoning_effort</code>): <code>{pending.effort || '(not set)'}</code></p>
              </>
            )}
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-3 text-xs">{pending.instructions}</pre>
          </div>
        </Card>
      )}
      <Versions page={t} />
      <Card title="Rounds">
        {!t.rounds.length && <p className="p-5 text-sm text-muted">No rounds yet.</p>}
        <ul className="divide-y divide-line text-sm" data-testid="rounds">
          {t.rounds.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 px-5 py-2">
              <Badge tone={roundTone(r.status)}>{roundText(r.status)}</Badge>
              <span className="text-muted">{ago(r.created_at)} · {r.spent.toLocaleString()} tokens</span>
              {r.error && <span className="text-muted">{errorText(r.error)}</span>}
            </li>
          ))}
        </ul>
      </Card>
      <Card title="The rule" hint={questionWorth(t.set.test)}>
        <pre className="whitespace-pre-wrap p-5 text-xs leading-relaxed" data-testid="rule">{t.rule}</pre>
      </Card>
      <SettingsForm page={t} onSaved={refresh} />
      <Confirm
        open={deleting}
        title="Remove this target?"
        body="Its versions, scores and rounds are removed. What it measured stays as it is."
        onConfirm={async () => {
          await api(`${BASE}/targets/${enc(t.id)}`, { method: 'DELETE' })
          await refresh()
          nav('/admin/improvement')
        }}
        onClose={() => setDeleting(false)}
      />
    </Page>
  )
}

function OpenRound({ round }: { round: Round }) {
  return (
    <Card title={roundText(round.status)} hint={`${round.spent.toLocaleString()} of ${round.settings.spend_limit.toLocaleString()} tokens spent`}>
      <div className="space-y-1 px-5 py-3" data-testid="open-round">
        <Bar value={Math.min(round.spent, round.settings.spend_limit)} max={round.settings.spend_limit} />
        <p className="text-xs text-muted">Judge: {round.settings.judge_model}. Improver: {round.settings.improver_model}. Runs also show in Evals.</p>
      </div>
    </Card>
  )
}

/** A change that waits for an admin: why, what differs, approve or say why not. Nothing here can be edited. */
function Decision(p: {
  title: string
  hint: string
  reason: string
  before: string
  after: string
  children?: ReactNode
  approve: () => Promise<unknown>
  reject: (reason: string) => Promise<unknown>
}) {
  const [why, setWhy] = useState('')
  const [busy, setBusy] = useState(false)
  const run = (what: () => Promise<unknown>) => {
    setBusy(true)
    void what().finally(() => setBusy(false))
  }
  return (
    <Card title={p.title} hint={p.hint}>
      <div className="space-y-3 p-5" data-testid="decision">
        {p.reason && <p className="text-sm">{p.reason}</p>}
        {p.children && <p className="text-sm text-muted">{p.children}</p>}
        <div className="rounded-lg border border-line">
          <DiffView items={collapseDiff(diffLines(p.before, p.after))} />
        </div>
        <Field label="Why not (needed to reject)" hint="The improver reads this. Do not quote held-out questions or their answers.">
          <textarea className={inputCls} rows={2} maxLength={4000} value={why} onChange={(e) => setWhy(e.target.value)} data-testid="reject-reason" />
        </Field>
        <div className="flex justify-end gap-2">
          <Btn disabled={busy || !why.trim()} onClick={() => run(() => p.reject(why))} data-testid="reject">Reject</Btn>
          <Btn variant="primary" disabled={busy} onClick={() => run(p.approve)} data-testid="approve">Approve</Btn>
        </div>
      </div>
    </Card>
  )
}

const ORIGIN = { live: 'First version', outside: 'Changed by a person', improver: 'Proposed' } as const

function Versions({ page }: { page: TargetPage }) {
  return (
    <Card title="Versions" hint="Scores are means in points from 0 to 100; tokens are per answer.">
      <div className={scrollCls}>
        <table className="w-full text-sm" data-testid="versions">
          <thead className={theadCls}>
            <tr>
              <th className={thCls}>Version</th>
              {MEASURES.map((m) => <th key={m} className={cx(thCls, 'text-right')}>{MEASURE_LABEL[m]}<br />dev / held-out</th>)}
              <th className={thCls}>Verdict</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line tabular-nums">
            {page.versions.map((v) => <VersionRow key={v.id} v={v} current={v.id === page.current_version_id} />)}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function VersionRow({ v, current }: { v: Version; current: boolean }) {
  return (
    <tr data-testid="version-row">
      <td className={tdCls}>
        <details>
          <summary className="cursor-pointer font-medium">{ORIGIN[v.origin]}</summary>
          <pre className="mt-1 max-h-60 max-w-md overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-2 text-xs">{v.instructions || '(none of its own)'}</pre>
        </details>
        <div className="flex flex-wrap items-center gap-1 text-xs text-muted">
          {current && <Badge tone="accent">current</Badge>}
          {v.applied && <Badge tone="green">live</Badge>}
          <span>{[ago(v.created_at), v.model, v.effort].filter(Boolean).join(' · ')}</span>
        </div>
        {v.reason && <div className="max-w-md text-xs text-muted">{v.reason}</div>}
        {v.note && <div className="max-w-md text-xs text-muted">{v.note}</div>}
      </td>
      {MEASURES.map((m) => <td key={m} className={cx(tdCls, 'whitespace-nowrap text-right')}>{scoreText(v.dev, m)} / {scoreText(v.test, m)}</td>)}
      <td className={cx(tdCls, 'text-xs')}>
        {v.verdict ? (
          <>
            <div>{v.origin === 'outside' ? 'Advice only: ' : ''}{verdictText(v.verdict)}</div>
            <div className="text-muted">{v.verdict.measures.map((c) => `${MEASURE_LABEL[c.name]} ${deltaText(c)}`).join(' · ')}</div>
          </>
        ) : (
          <span className="text-muted">{v.status.replace('_', ' ')}</span>
        )}
      </td>
    </tr>
  )
}

function SettingsForm({ page, onSaved }: { page: TargetPage; onSaved: () => Promise<unknown> }) {
  const models = useModels()
  const sets = useSets()
  const [setId, setSetId] = useState(page.set_id)
  const [s, setS] = useState<Settings>(page.settings)
  const chat = chatModels(models.data)
  const base = chat.filter((m) => !baseOf(m) || s.models_allowed.includes(m.id))
  const measure = (name: (typeof MEASURES)[number], patch: object) => setS({ ...s, measures: { ...s.measures, [name]: { ...s.measures[name], ...patch } } })
  const save = () => attempt(async () => {
    await api(`${BASE}/targets/${enc(page.id)}`, { method: 'PUT', json: { set_id: setId, settings: s } })
    await onSaved()
  }, 'Settings saved')
  const modelSelect = (label: string, value: string, set: (v: string) => void, hint: string) => (
    <Field label={label} hint={hint}>
      <select className={inputCls} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">Task model, else the base model of what is measured</option>
        {chat.map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
      </select>
    </Field>
  )
  return (
    <Card title="Settings" hint="A round keeps the settings it started with. Changing the set or the judge starts the scores over.">
      <div className="space-y-4 p-5">
        <Field label="Eval set">
          <select className={inputCls} value={setId} onChange={(e) => setSetId(e.target.value)}>
            {sets.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={thCls}>Measure</th>
                <th className={thCls}>Noise</th>
                <th className={thCls}>Tolerance</th>
                <th className={thCls}>Objective (optional)</th>
              </tr>
            </thead>
            <tbody>
              {MEASURES.map((m) => (
                <tr key={m}>
                  <td className={tdCls}>{MEASURE_LABEL[m]}{m === 'tokens' && ' (noise and tolerance in %)'}</td>
                  <td className={tdCls}><input aria-label={`${MEASURE_LABEL[m]} noise`} type="number" min={0} className={inputCls} value={s.measures[m].noise} onChange={(e) => measure(m, { noise: Number(e.target.value) })} /></td>
                  <td className={tdCls}><input aria-label={`${MEASURE_LABEL[m]} tolerance`} type="number" min={0} className={inputCls} value={s.measures[m].tolerance} onChange={(e) => measure(m, { tolerance: Number(e.target.value) })} /></td>
                  <td className={tdCls}>
                    <input aria-label={`${MEASURE_LABEL[m]} objective`} type="number" min={0} className={inputCls} placeholder={lowerIsBetter(m) ? 'at most' : 'at least'}
                      value={(lowerIsBetter(m) ? s.measures[m].max : s.measures[m].min) ?? ''} onChange={(e) => measure(m, { [lowerIsBetter(m) ? 'max' : 'min']: optional(e.target.value) })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Field label="Spending limit per round (tokens)" hint="A round that reaches it stops. Answers and grades count.">
          <input type="number" min={10000} step={10000} className={inputCls} value={s.spend_limit} onChange={(e) => setS({ ...s, spend_limit: Number(e.target.value) })} />
        </Field>
        {page.kind === 'cowork' ? (
          <Field label="Run the tasks with" hint="Changing it starts the scores over.">
            <select className={inputCls} value={s.run_model} onChange={(e) => setS({ ...s, run_model: e.target.value })}>
              {chat.map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
            </select>
          </Field>
        ) : (
          <fieldset className="space-y-1">
            <legend className="text-xs font-medium text-muted">Models a proposal may use. With only the current one, models do not change.</legend>
            <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-auto">
              {base.map((m) => (
                <Check key={m.id} checked={s.models_allowed.includes(m.id)} onChange={(on) => setS({ ...s, models_allowed: on ? [...s.models_allowed, m.id] : s.models_allowed.filter((x) => x !== m.id) })}>
                  {m.name || m.id}
                </Check>
              ))}
            </div>
          </fieldset>
        )}
        {modelSelect('Judge model', s.judge_model, (v) => setS({ ...s, judge_model: v }), 'Grades every answer against the reference. Prefer a different model from the assistant’s.')}
        {modelSelect('Improver model', s.improver_model, (v) => setS({ ...s, improver_model: v }), 'Writes the proposals.')}
        <div className="flex justify-end">
          <Btn variant="primary" onClick={() => void save()} data-testid="save-settings">Save settings</Btn>
        </div>
      </div>
    </Card>
  )
}
