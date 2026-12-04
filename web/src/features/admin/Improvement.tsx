// Admin > Improvement: targets measured on an eval set, rounds, versions and the settings of the verdict rule.
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { History, Play, SlidersHorizontal, Square, Trash2 } from 'lucide-react'
import { api, ApiError } from '@/api/client'
import { useModels } from '@/api/queries'
import { TabBar, useTab } from '@/features/workspace/ui'
import { cx } from '@/lib/format'
import { enc } from './api'
import { DiffView } from './PipelineScript'
import { collapseDiff, diffLines } from './pipelines'
import {
  deltaText, errorText, fromTo, keptNotLive, localProblems, MEASURE_LABEL, MEASURES, proposalOf, questionWorth, roundAnswers, roundText, roundTone, scoreText, tokensText, verdictText,
  type NewTarget, type Round, type Settings, type TargetPage, type TargetRow, type Version,
} from './improvement'
import { chatModels, type FieldErrors, ModelSettings, RuleSettings, RunModelField, SetChooser, SpendSettings, useSetChoices } from './ImproveFields'
import { NewTargetPage } from './ImproveNew'
import { JudgeCheckLine } from './JudgeCheck'
import { ago } from './lib'
import { attempt, Badge, Bar, Btn, Card, Confirm, Field, inputCls, Loading, Page, scrollCls, tdCls, theadCls, thCls } from './ui'

const TARGETS = ['admin', 'improver', 'targets']
const BASE = '/api/v1/improver'
const TABS = ['runs', 'versions', 'settings'] as const

export function ImprovementPage({ id }: { id?: string }) {
  if (id === 'new') return <NewTargetPage />
  return id ? <TargetDetail key={id} id={id} /> : <Targets />
}

function Targets() {
  const nav = useNavigate()
  const targets = useQuery({ queryKey: TARGETS, queryFn: () => api<TargetRow[]>(`${BASE}/targets`) })
  return (
    <Page title="Improvement" actions={<Btn variant="primary" onClick={() => nav('/admin/improvement/new')} data-testid="new-target">Add target</Btn>}>
      <p className="max-w-3xl text-sm text-muted">
        A target is an assistant, or the instructions every Cowork task gets, and an eval set that says what a good answer is. A round measures it (the set's dev questions once, its held-out questions twice, graded by a judge), asks a model for a better version, and keeps it only if the held-out scores say so. <b>Add target</b> walks you through it, and you can write the questions there or in{' '}
        <Link to="/admin/evals" className="underline">Evals</Link>.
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
    </Page>
  )
}

function TargetDetail({ id }: { id: string }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const key = [...TARGETS, id]
  const q = useQuery({ queryKey: key, queryFn: () => api<TargetPage>(`${BASE}/targets/${enc(id)}`), refetchInterval: (s) => (s.state.data?.open_round ? 3000 : false) })
  const [deleting, setDeleting] = useState(false)
  const [tab, setTab] = useTab(TABS, 'runs')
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
              <Btn variant="primary" disabled={!!t.problem} onClick={() => void act(`/targets/${t.id}/rounds`).then(() => setTab('runs'))} data-testid="start-round"><Play size={15} /> Start round</Btn>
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
      {!open && (
        <p className="text-sm text-muted" data-testid="data-warning">
          The questions are asked as your account: answers can use your knowledge access, connected apps and earlier chats. The judge model receives every answer, and the improver model the instructions and the dev answers. If those models are hosted, that text leaves your servers.
        </p>
      )}
      {t.problem && <p role="alert" className="rounded-lg bg-surface-2 p-3 text-sm">{t.problem}</p>}
      {!open && t.round_tokens > t.settings.spend_limit && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-warn-soft p-3 text-sm text-warn-ink" data-testid="budget-warning">
          <p className="min-w-60 flex-1">
            Going by what one answer has cost so far, the next round needs about {tokensText(t.round_tokens)} tokens and the limit is {tokensText(t.settings.spend_limit)}: it is likely to stop before it can keep or roll back anything.
          </p>
          <Btn onClick={() => setTab('settings')}>Change the limit</Btn>
        </div>
      )}
      <div className="border-b border-line">
        <TabBar
          label="Target"
          value={tab}
          onChange={setTab}
          tabs={[
            { key: 'runs', label: 'Runs', icon: Play, badge: open?.status.startsWith('awaiting') ? <Badge tone="amber">needs you</Badge> : undefined },
            { key: 'versions', label: 'Versions', icon: History, badge: <Badge>{t.versions.length}</Badge> },
            { key: 'settings', label: 'Settings', icon: SlidersHorizontal },
          ]}
        />
      </div>
      {/* all stay mounted: unsaved settings and a half-written reason survive a look at another tab */}
      <div role="tabpanel" aria-label="Runs" hidden={tab !== 'runs'} className="space-y-5">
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
      </div>
      <div role="tabpanel" aria-label="Versions" hidden={tab !== 'versions'} className="space-y-5">
        <JudgeCheckLine setId={t.set_id} judge={t.settings.judge_model || t.judge} />
        <Versions page={t} />
      </div>
      <div role="tabpanel" aria-label="Settings" hidden={tab !== 'settings'} className="space-y-5">
        <SettingsForm page={t} onSaved={refresh} />
        <Card title="The rule" hint={questionWorth(t.set.test)}>
          <pre className="whitespace-pre-wrap p-5 text-xs leading-relaxed" data-testid="rule">{t.rule}</pre>
        </Card>
      </div>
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
  const sets = useSetChoices()
  const [setId, setSetId] = useState(page.set_id)
  const [s, setS] = useState<Settings>(page.settings)
  const run = s.run_model ?? ''
  const defaults = useQuery({
    queryKey: ['admin', 'improver', 'new', page.kind, page.ref, run],
    queryFn: () => api<NewTarget>(`${BASE}/new?kind=${page.kind}&ref=${enc(page.ref)}&run_model=${enc(run)}`),
    placeholderData: (old) => old,
  })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [editing, setEditing] = useState(false)
  const chat = chatModels(models.data)
  const measured = page.kind === 'cowork' ? run : page.ref
  const clash = defaults.data ? localProblems(s, !!chat.find((m) => m.id === measured)?.local, defaults.data.default_judge, chat) : {}
  const change = (next: Settings) => (setS(next), setErrors({}))
  const save = () => attempt(async () => {
    setErrors({})
    try {
      await api(`${BASE}/targets/${enc(page.id)}`, { method: 'PUT', json: { set_id: setId, settings: s } })
    } catch (e) {
      if (e instanceof ApiError && e.field) setErrors({ [e.field]: e.message })
      throw e
    }
    await onSaved()
  }, 'Settings saved')
  return (
    <Card title="Settings" hint="A round keeps the settings it started with. Changing the set or the judge starts the scores over.">
      <div className="space-y-6 p-4 sm:p-5">
        <Section title="Eval set">
          <SetChooser value={setId} onChange={setSetId} error={errors.set_id} onEditing={setEditing} />
        </Section>
        <Section title="Keep or roll back">
          {defaults.data ? (
            <RuleSettings value={s.measures} onChange={(measures) => change({ ...s, measures })} defaults={defaults.data.settings.measures} test={sets.data?.find((x) => x.id === setId)?.test ?? 0} error={errors.measures} />
          ) : (
            <Loading q={defaults} />
          )}
        </Section>
        <Section title="Models">
          {page.kind === 'cowork' && <RunModelField value={s.run_model ?? ''} onChange={(run_model) => change({ ...s, run_model })} models={chat} error={errors.run_model} />}
          <ModelSettings value={s} onChange={change} models={chat} cowork={page.kind === 'cowork'} errors={{ ...clash, ...errors }} />
        </Section>
        <Section title="Spending">
          <SpendSettings value={s.spend_limit} onChange={(spend_limit) => change({ ...s, spend_limit })} min={defaults.data?.min_spend_limit ?? 10000} error={errors.spend_limit} need={setId === page.set_id ? page.round_tokens : 0} answers={roundAnswers(page.set)} />
        </Section>
        {!editing && (
          <div className="flex justify-end">
            <Btn variant="primary" disabled={!!Object.keys(clash).length} onClick={() => void save()} data-testid="save-settings">Save settings</Btn>
          </div>
        )}
      </div>
    </Card>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h4 className="text-sm font-semibold">{title}</h4>
      {children}
    </section>
  )
}
