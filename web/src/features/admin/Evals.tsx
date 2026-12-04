// Admin > Evals: question sets, runs against a model, results with intervals, compare, import and export.
import { Fragment, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Play, Trash2, Upload } from 'lucide-react'
import { api } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Dialog, DialogHeader, IconButton } from '@/ui/Dialog'
import { Select } from '@/ui/Select'
import { enc } from './api'
import { ComparePage, ProgressBar, RUNS, RunPage, RunTags, SETS, tone, useRuns } from './EvalRun'
import { CheckPage } from './JudgeCheck'
import { modelName } from './ImproveFields'
import { changeOf, MEASURE_LABEL, outcome, type RunProposal, valueText } from './improvement'
import { SetEditor } from './SetEditor'
import { StatusChip } from './status'
import { CHANGE } from './VersionCards'
import { type EvalRun, type EvalSet, isLive, passOf, plannedCalls, pct, vsCurrent } from './evals'
import { ago } from './lib'
import { attempt, Badge, Btn, Card, Check, Confirm, Field, inputCls, Loading, Page, scrollCls, tdCls, theadCls, thCls } from './ui'

export function EvalsPage({ sub, item, item2 }: { sub?: string; item?: string; item2?: string }) {
  if (sub === 'run' && item) return <RunPage id={item} />
  if (sub === 'check' && item) return <CheckPage key={item} id={item} />
  if (sub === 'compare' && item && item2) return <ComparePage a={item} b={item2} />
  return <EvalsHome />
}

function EvalsHome() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const runs = useRuns()
  const models = useModels()
  const sets = useQuery({ queryKey: SETS, queryFn: () => api<EvalSet[]>('/api/v1/evals/sets') })
  const [dialog, setDialog] = useState<'run' | null>(null)
  // the set being written or fixed takes the page's place: '' = a new one
  const [editing, setEditing] = useState<string | null>(null)
  const [view, setView] = useState<EvalSet | null>(null)
  const [deleting, setDeleting] = useState<{ kind: 'set' | 'run'; id: string; name: string } | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: RUNS }), qc.invalidateQueries({ queryKey: SETS })])

  const importRun = async (f: File) => {
    setBusy(true)
    let id = ''
    const ok = await attempt(async () => {
      const run = await api<EvalRun>('/api/v1/evals/runs/import', { method: 'POST', body: await f.text(), headers: { 'Content-Type': 'application/json' } })
      id = run.id
      await refresh()
    }, 'Run imported')
    setBusy(false)
    if (ok) nav(`/admin/evals/run/${id}`)
  }
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id].slice(-2)))

  if (editing !== null) {
    const done = () => setEditing(null)
    return (
      <Page title="Evals">
        <SetEditor key={editing} setId={editing || undefined} onCancel={done} onSaved={done} />
      </Page>
    )
  }
  return (
    <Page
      title="Evals"
      actions={
        <>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void importRun(f)
          }} />
          <Btn disabled={busy} onClick={() => file.current?.click()} data-testid="import-run">
            <Upload size={15} /> Import run
          </Btn>
          <Btn onClick={() => setEditing('')} data-testid="new-set">
            New set
          </Btn>
          <Btn variant="primary" disabled={!sets.data?.length} onClick={() => setDialog('run')} data-testid="new-run">
            <Play size={15} /> New run
          </Btn>
        </>
      }
    >
      <p className="max-w-3xl text-sm text-muted">
        An eval set is a list of questions with the facts a correct answer must contain. A run asks one model or assistant every question, as an API call would, and scores each answer. Results contain
        what the knowledge base returned: only admins see them, and a run can be deleted when you are done.
      </p>

      <Card
        title="Runs"
        hint="Import a raw results file from the command line to see it here. Pick two runs to compare them."
        actions={
          <Btn disabled={picked.length !== 2} onClick={() => nav(`/admin/evals/compare/${picked[0]}/${picked[1]}`)} data-testid="compare">
            Compare selected
          </Btn>
        }
      >
        <Loading q={runs} />
        {runs.data && !runs.data.length && <p className="p-5 text-sm text-muted">No runs yet. Create a set, then start a run, or import a results file.</p>}
        {!!runs.data?.length && (
          <div className={scrollCls}>
            <table className="w-full text-sm" data-testid="runs">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls} />
                  <th className={thCls}>Set</th>
                  <th className={thCls}>Model</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Judge grade</th>
                  <th className={thCls}>Facts found</th>
                  <th className={thCls}>Started</th>
                  <th className={thCls} />
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular-nums">
                {runs.data.map((r, i) => (
                  <Fragment key={r.id}>
                    {/* above the newest run of a proposal */}
                    {r.proposal && runs.data.findIndex((x) => x.proposal && x.version_id === r.version_id) === i && <ProposalRow p={r.proposal} />}
                    <tr data-testid="run-row">
                      <td className={tdCls}>
                        <input type="checkbox" aria-label={`Select run of ${r.set_name} for comparison`} checked={picked.includes(r.id)} onChange={() => toggle(r.id)} className="size-4 accent-[var(--accent)]" />
                      </td>
                      <td className={cx(tdCls, 'min-w-72')}>
                        <Link to={`/admin/evals/run/${r.id}`} className="font-medium hover:underline">
                          {r.set_name}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
                          <RunTags run={r} />
                        {(() => {
                          const pass = passOf(r, runs.data)
                          return pass && (
                            <span className="font-medium text-fg/80" title="The same questions asked again, to average out chance. The rule uses the average of the passes, not the newest one.">
                              Pass {pass.n} of {pass.of}
                            </span>
                          )
                        })()}
                          <span>
                            {r.repeats} run{r.repeats > 1 ? 's' : ''} per question{r.judge_model ? `, judged by ${modelName(models.data, r.judge_model)}` : ''}
                            {r.source === 'import' && ' · imported'}
                          </span>
                        </div>
                      </td>
                      <td className={cx(tdCls, 'whitespace-nowrap')} title={r.model_id}>{modelName(models.data, r.model_id)}</td>
                      <td className={tdCls}>
                        <StatusChip status={r.status} title={r.error} />
                        <div className="mt-1 whitespace-nowrap text-xs text-muted">{r.status === 'done' ? `${r.done}/${r.total} answers` : <ProgressBar done={r.done} total={r.total} />}</div>
                      </td>
                      <Score run={r} runs={runs.data} of="judge" />
                      <Score run={r} runs={runs.data} of="facts" />
                      <td className={cx(tdCls, 'whitespace-nowrap')}>
                        {ago(r.started_at ?? r.created_at)}
                        <div className="text-xs text-muted">{new Date((r.started_at ?? r.created_at) * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</div>
                      </td>
                      <td className={cx(tdCls, 'text-right')}>
                        {isLive(r.status) ? (
                          <Btn onClick={() => attempt(async () => { await api(`/api/v1/evals/runs/${r.id}/cancel`, { method: 'POST' }); await refresh() })}>Stop</Btn>
                        ) : (
                          <IconButton label="Delete run" onClick={() => setDeleting({ kind: 'run', id: r.id, name: r.set_name })}>
                            <Trash2 size={15} />
                          </IconButton>
                        )}
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Sets">
        <Loading q={sets} />
        {sets.data && !sets.data.length && <p className="p-5 text-sm text-muted">No sets yet. Write one, or import a question file, with New set.</p>}
        {!!sets.data?.length && (
          <div className={scrollCls}>
            <table className="w-full text-sm" data-testid="sets">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Name</th>
                  <th className={cx(thCls, 'text-right')}>Questions</th>
                  <th className={cx(thCls, 'text-right')}>Runs</th>
                  <th className={thCls}>Updated</th>
                  <th className={thCls} />
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular-nums">
                {sets.data.map((s) => (
                  <tr key={s.id} data-testid="set-row">
                    <td className={tdCls}>
                      <button type="button" className="text-left font-medium hover:underline" onClick={() => setView(s)}>
                        {s.name}
                      </button>
                      {s.description && <div className="max-w-xl truncate text-xs text-muted">{s.description}</div>}
                    </td>
                    <td className={cx(tdCls, 'text-right')}>{s.case_count}</td>
                    <td className={cx(tdCls, 'text-right')}>{s.run_count}</td>
                    <td className={tdCls}>{ago(s.updated_at)}</td>
                    <td className={cx(tdCls, 'text-right')}>
                      <IconButton label="Delete set" onClick={() => setDeleting({ kind: 'set', id: s.id, name: s.name })}>
                        <Trash2 size={15} />
                      </IconButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <NewRunDialog open={dialog === 'run'} sets={sets.data ?? []} onClose={() => setDialog(null)} onStarted={async (id) => { await refresh(); nav(`/admin/evals/run/${id}`) }} />
      <SetDialog set={view} onClose={() => setView(null)} onEdit={(id) => (setView(null), setEditing(id))} />
      <Confirm
        open={!!deleting}
        title={deleting?.kind === 'set' ? 'Delete this set?' : 'Delete this run?'}
        body={deleting?.kind === 'set' ? `“${deleting?.name}” and its questions are removed. A set with runs cannot be deleted.` : `The run of “${deleting?.name}” and all its answers are removed.`}
        onConfirm={async () => {
          if (!deleting) return
          await api(`/api/v1/evals/${deleting.kind}s/${enc(deleting.id)}`, { method: 'DELETE' })
          setPicked((p) => p.filter((x) => x !== deleting.id))
          await refresh()
        }}
        onClose={() => setDeleting(null)}
      />
    </Page>
  )
}

/** The averages the rule compared and what it decided: each run of the proposal below is only one of those averaged. */
function ProposalRow({ p }: { p: RunProposal }) {
  const o = outcome(p)
  return (
    <tr className="bg-surface-2/60" data-testid="proposal-row">
      <td colSpan={8} className={cx(tdCls, 'py-3')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge tone={o.tone}>{o.word}</Badge>
          <span className="font-semibold">Proposal from the round of {new Date(p.started * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
          {o.why && <span className="text-muted">{o.why}</span>}
          <Link to={`/admin/improvement/${p.target_id}`} className="text-xs underline">
            Open in Improvement
          </Link>
        </div>
        {p.verdict && (
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
            <span className="text-muted">Held-out average, current → proposed</span>
            {p.verdict.measures.map((c) => {
              const ch = changeOf(c, p.limits[c.name])
              return (
                ch && (
                  <span key={c.name} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    {MEASURE_LABEL[c.name]}
                    <b>
                      {valueText(c.cur, c.name)} → {valueText(c.cand, c.name)}
                    </b>
                    <span className={cx('rounded-full px-2 py-0.5 font-medium', CHANGE[ch.tone])}>
                      {ch.text}
                      {ch.word && ` · ${ch.word}`}
                    </span>
                  </span>
                )
              )
            })}
          </div>
        )}
      </td>
    </tr>
  )
}

/** A mean score, and under a proposal's run how it stands against what was current. */
function Score({ run, runs, of }: { run: EvalRun; runs: EvalRun[]; of: 'facts' | 'judge' }) {
  const c = vsCurrent(run, runs, of)
  return (
    <td className={cx(tdCls, 'whitespace-nowrap')} title={c ? `What was current averaged ${pct(c.base)} on the same questions` : undefined}>
      {pct(run.summary?.groups?.[0]?.[of]?.mean)}
      {c && (
        <div className={cx('text-xs font-medium', tone(c.delta) || 'text-muted')}>
          {c.delta > 0 ? '▲ +' : c.delta < 0 ? '▼ ' : ''}
          {(c.delta * 100).toFixed(1)} vs current
        </div>
      )}
    </td>
  )
}

function NewRunDialog({ open, sets, onClose, onStarted }: { open: boolean; sets: EvalSet[]; onClose: () => void; onStarted: (id: string) => Promise<void> }) {
  const models = useModels()
  const [setId, setSetId] = useState('')
  const [modelId, setModelId] = useState('')
  const [repeats, setRepeats] = useState(1)
  const [judge, setJudge] = useState(false)
  const [judgeModel, setJudgeModel] = useState('')
  const [busy, setBusy] = useState(false)
  const chat = useMemo(() => (models.data ?? []).filter((m) => !m.kind || m.kind === 'chat'), [models.data])
  const set = sets.find((s) => s.id === (setId || sets[0]?.id))
  const calls = plannedCalls(set?.case_count ?? 0, repeats, judge)
  const start = async () => {
    if (!set) return
    setBusy(true)
    let id = ''
    const ok = await attempt(async () => {
      id = (await api<EvalRun>('/api/v1/evals/runs', { method: 'POST', json: { set_id: set.id, model_id: modelId || chat[0]?.id, repeats, judge, judge_model: judgeModel.trim() } })).id
    })
    setBusy(false)
    if (ok) {
      onClose()
      await onStarted(id)
    }
  }
  return (
    <Dialog open={open} onClose={onClose} label="New eval run" className="w-[min(32rem,calc(100vw-2rem))]">
      <DialogHeader title="New eval run" onClose={onClose} />
      <div className="space-y-3 p-4">
        <Field label="Set">
          <Select value={set?.id ?? ''} onChange={setSetId} data-testid="run-set" aria-label="Set" options={sets.map((s) => ({ value: s.id, label: `${s.name} (${s.case_count} questions)` }))} />
        </Field>
        <Field label="Model or assistant" hint="The run goes through the same path as a chat from an API client, with this model's own prompt, knowledge and tools. Tools that may change things are not offered.">
          <Select value={modelId || chat[0]?.id || ''} onChange={setModelId} data-testid="run-model" aria-label="Model or assistant" options={chat.map((m) => ({ value: m.id, label: m.name || m.id }))} />
        </Field>
        <Field label="Runs per question" hint="Repeating shows how much the answers vary.">
          <Select value={String(repeats)} onChange={(v) => setRepeats(Number(v))} data-testid="run-repeats" aria-label="Runs per question" className="w-24" options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))} />
        </Field>
        <Check checked={judge} onChange={setJudge}>
          Grade each answer with a judge model
        </Check>
        {judge && (
          <Field label="Judge model" hint="The judge is sent each question, reference and answer. Empty uses the task model (Settings > Tasks): the local one for a local model. Use a different model from the one under test.">
            <input className={inputCls} value={judgeModel} onChange={(e) => setJudgeModel(e.target.value)} placeholder="task model" />
          </Field>
        )}
        <p className="rounded-lg bg-surface-2 p-3 text-sm" data-testid="call-note">
          This makes <b>{calls.answers}</b> answer runs{judge ? <> and <b>{calls.judges}</b> judge calls ({calls.total} model calls)</> : ''}. Only one run executes at a time; the others wait.
        </p>
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={busy || !set || !chat.length} onClick={() => void start()} data-testid="start-run">
            Start run
          </Btn>
        </div>
      </div>
    </Dialog>
  )
}

function SetDialog({ set, onClose, onEdit }: { set: EvalSet | null; onClose: () => void; onEdit: (id: string) => void }) {
  const full = useQuery({ queryKey: [...SETS, set?.id], queryFn: () => api<EvalSet>(`/api/v1/evals/sets/${enc(set!.id)}`), enabled: !!set })
  return (
    <Dialog open={!!set} onClose={onClose} label="Eval set" className="w-[min(56rem,calc(100vw-2rem))]">
      <DialogHeader title={set?.name ?? ''} onClose={onClose}>
        <Btn onClick={() => set && onEdit(set.id)} data-testid="edit-set">Edit questions</Btn>
      </DialogHeader>
      <div className="max-h-[70vh] space-y-3 overflow-auto p-4">
        <Loading q={full} />
        {full.data?.system && <p className="text-xs text-muted">System prompt for a no-knowledge baseline: {full.data.system}</p>}
        {full.data?.cases && (
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Id</th>
                <th className={thCls}>Question</th>
                <th className={thCls}>Kind</th>
                <th className={cx(thCls, 'text-right')}>Facts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {full.data.cases.map((c) => (
                <tr key={c.id}>
                  <td className={cx(tdCls, 'whitespace-nowrap font-mono text-xs')}>{c.id}</td>
                  <td className={tdCls}>
                    {c.q}
                    <div className="text-xs text-muted">{c.ref}</div>
                  </td>
                  <td className={cx(tdCls, 'whitespace-nowrap text-xs text-muted')}>
                    {[c.cat, c.split, c.answerable ? '' : 'should abstain'].filter(Boolean).join(' · ')}
                  </td>
                  <td className={cx(tdCls, 'text-right tabular-nums')}>{c.facts.length || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Dialog>
  )
}

