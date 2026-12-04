// Admin > Evals > one run (headline numbers, where answers fail, every answer) and the two-run comparison.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { BarChart3, ChevronDown, ChevronRight, Download, MessagesSquare, Trash2 } from 'lucide-react'
import { api, apiFetch } from '@/api/client'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/format'
import { Select } from '@/ui/Select'
import { Markdown } from '@/features/chat/markdown/Markdown'
import { TabBar, useTab } from '@/features/workspace/ui'
import { enc } from './api'
import {
  type CaseAgg, type CaseDelta, type EvalGroup, type EvalRow, type EvalRun, type EvalSummary, FULL, groupCases, isLive, pct, progress, rateText, runTags, saveText, sortBy, statText,
} from './evals'
import { modelName } from './ImproveFields'
import { JudgeCheckLine } from './JudgeCheck'
import { num } from './lib'
import { StatusChip } from './status'
import { attempt, Badge, Btn, Card, Check, Confirm, inputCls, Kpi, Loading, Page, scrollCls, tdCls, theadCls, thCls } from './ui'

export const SETS = ['admin', 'evals', 'sets']
export const RUNS = ['admin', 'evals', 'runs']

export function useRuns() {
  return useQuery({
    queryKey: RUNS,
    queryFn: () => api<EvalRun[]>('/api/v1/evals/runs'),
    refetchInterval: (q) => (q.state.data?.some((r) => isLive(r.status) || r.proposal?.round_status === 'evaluating') ? 2500 : false),
  })
}


export function ProgressBar({ done, total }: { done: number; total: number }) {
  return (
    <div className="flex items-center gap-2" title={`${done} of ${total} answers`}>
      <div className="h-1.5 w-24 rounded-full bg-accent-soft" role="progressbar" aria-valuenow={progress(done, total)} aria-valuemin={0} aria-valuemax={100}>
        <i className="block h-full rounded-full bg-accent" style={{ width: `${progress(done, total)}%` }} />
      </div>
      <span className="text-xs text-muted">
        {done}/{total}
      </span>
    </div>
  )
}

/** Downloads a run as the command-line harness's raw JSON. */
export async function exportRun(id: string) {
  await attempt(async () => saveText('kera-eval-raw.json', await (await apiFetch(`/api/v1/evals/runs/${enc(id)}/export`)).text()))
}


interface RunDetail {
  run: EvalRun
  summary: EvalSummary
}

function useRunDetail(id: string) {
  const live = (r?: EvalRun) => !!r && isLive(r.status)
  const detail = useQuery({
    queryKey: [...RUNS, id],
    queryFn: () => api<RunDetail>(`/api/v1/evals/runs/${enc(id)}`),
    refetchInterval: (q) => (live(q.state.data?.run) ? 2000 : false),
  })
  const results = useQuery({
    queryKey: [...RUNS, id, 'results'],
    queryFn: () => api<{ kb: EvalRow[]; bare: EvalRow[] }>(`/api/v1/evals/runs/${enc(id)}/results`),
    refetchInterval: () => (live(detail.data?.run) ? 3000 : false),
  })
  return { detail, results }
}

export const tone = (d: number | null) => (d == null || Math.abs(d) < 0.005 ? '' : d > 0 ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400')

export function RunTags({ run }: { run: EvalRun }) {
  return runTags(run).map((t) => (
    <Badge key={t.text} tone={t.tone} title={t.title}>
      {t.text}
    </Badge>
  ))
}

export function RunPage({ id }: { id: string }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const { detail, results } = useRunDetail(id)
  const runs = useRuns()
  const models = useModels()
  const [deleting, setDeleting] = useState(false)
  const [tab, setTab] = useTab(TABS, 'summary')
  const d = detail.data
  const questions = useMemo(() => new Set(results.data?.kb.map((r) => r.id)).size, [results.data])
  const refresh = () => qc.invalidateQueries({ queryKey: RUNS })
  const others = (runs.data ?? []).filter((r) => r.id !== id && r.status === 'done')
  return (
    <Page
      title={d ? d.run.set_name : 'Run'}
      actions={
        d && (
          <>
            {isLive(d.run.status) ? (
              <Btn onClick={() => attempt(async () => { await api(`/api/v1/evals/runs/${enc(id)}/cancel`, { method: 'POST' }); await refresh() })} data-testid="stop-run">
                Stop run
              </Btn>
            ) : (
              <>
                <Select aria-label="Compare with another run" data-testid="compare-with" className="w-56" value="" placeholder="Compare with…" onChange={(v) => nav(`/admin/evals/compare/${id}/${v}`)}
                  options={others.map((r) => ({ value: r.id, label: `${r.set_name} · ${runTags(r).map((t) => `${t.text} · `).join('')}${modelName(models.data, r.model_id)} · ${new Date(r.created_at * 1000).toLocaleDateString()}` }))} />
                <Btn onClick={() => void exportRun(id)} data-testid="export-run">
                  <Download size={15} /> Download raw JSON
                </Btn>
                <Btn variant="ghost" onClick={() => setDeleting(true)} aria-label="Delete run">
                  <Trash2 size={15} />
                </Btn>
              </>
            )}
          </>
        )
      }
    >
      <Link to="/admin/evals" className="-mt-3 text-sm text-muted hover:text-fg">
        ← All evals
      </Link>
      <Loading q={detail} />
      {d && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted" data-testid="run-meta">
            <StatusChip status={d.run.status} />
            <RunTags run={d.run} />
            <span title={d.run.model_id}>{modelName(models.data, d.run.model_id)}</span>
            <span>{d.run.repeats} run{d.run.repeats > 1 ? 's' : ''} per question</span>
            {d.run.judge_model && <span>Judge: {modelName(models.data, d.run.judge_model)}</span>}
            {d.run.source === 'import' && <Badge>Imported</Badge>}
            {typeof d.run.meta?.code_rev === 'string' && <span>Revision {d.run.meta.code_rev}</span>}
            {isLive(d.run.status) && <ProgressBar done={d.run.done} total={d.run.total} />}
          </div>
          {d.run.error && <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{d.run.error}</p>}
          <div className="border-b border-line">
            <TabBar
              label="Run results"
              value={tab}
              onChange={setTab}
              tabs={[
                { key: 'summary', label: 'Summary', icon: BarChart3 },
                { key: 'answers', label: 'Answers', icon: MessagesSquare, badge: <Badge>{questions}</Badge> },
              ]}
            />
          </div>
          {/* both stay mounted: the filters and the opened question survive a look at the summary */}
          <div role="tabpanel" aria-label="Summary" hidden={tab !== 'summary'} className="space-y-5">
            {d.summary.answers > 0 ? (
              <>
                <Headline s={d.summary} />
                {d.run.judge_model && d.run.status === 'done' && (
                  <Card title="Judge check" hint="Grade some of this judge's answers yourself, before reading them on the Answers tab.">
                    <div className="p-5">
                      <JudgeCheckLine setId={d.run.set_id} judge={d.run.judge_model} />
                    </div>
                  </Card>
                )}
                <Breakdown s={d.summary} />
              </>
            ) : (
              <p className="text-sm text-muted">No answers yet.</p>
            )}
          </div>
          <div role="tabpanel" aria-label="Answers" hidden={tab !== 'answers'}>
            <Answers rows={results.data?.kb ?? []} loading={results.isLoading} />
          </div>
        </>
      )}
      <Confirm
        open={deleting}
        title="Delete this run?"
        body="The run and all its answers are removed."
        onConfirm={async () => {
          await api(`/api/v1/evals/runs/${enc(id)}`, { method: 'DELETE' })
          await refresh()
          nav('/admin/evals')
        }}
        onClose={() => setDeleting(false)}
      />
    </Page>
  )
}

function Headline({ s }: { s: EvalSummary }) {
  const g = s.groups[0]
  const ci = (st: EvalGroup['facts']) => (st.ci ? `95% interval ${(st.ci[0] * 100).toFixed(1)} to ${(st.ci[1] * 100).toFixed(1)}` : undefined)
  return (
    <section className="space-y-2" data-testid="headline">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Required facts found" value={pct(g.facts.mean)} hint={ci(g.facts)} />
        <Kpi label="Answers with every fact" value={pct(g.full.mean)} hint={ci(g.full)} />
        <Kpi label="Judge score" value={g.judge.n ? pct(g.judge.mean) : '–'} hint={g.judge.n ? ci(g.judge) : 'not judged'} />
        <Kpi label="Judge flagged an invented detail" value={g.invented.n ? pct(g.invented.mean) : '–'} hint={g.judge.n ? ci(g.invented) : 'not judged'} />
      </div>
      <p className="text-xs text-muted">
        {s.questions} questions × {s.reps} run{s.reps > 1 ? 's' : ''}. Means are taken over questions (repeats are averaged first); the interval resamples the questions, so a difference between two runs smaller than
        the interval is not a finding.
        {s.rep_spread != null && <> The repeat means were {s.rep_means.map((m) => pct(m)).join(', ')}, a spread of {(s.rep_spread * 100).toFixed(1)} points on identical settings.</>}
        {s.bare && <> A bare model without knowledge found {pct(s.bare.facts.mean)} of the facts.</>}
        {s.errors > 0 && <> {s.errors} answers ended with an error.</>}
      </p>
    </section>
  )
}

function Breakdown({ s }: { s: EvalSummary }) {
  const g = s.agentic
  return (
    <div className="space-y-5">
      {s.groups.length > 1 && (
        <Card title="By category and split">
          <div className={scrollCls}>
            <table className="w-full text-sm" data-testid="groups">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Group</th>
                  <th className={thCls}>Facts found</th>
                  <th className={thCls}>Every fact</th>
                  <th className={thCls}>Judge</th>
                  <th className={thCls}>Invented</th>
                  <th className={cx(thCls, 'text-right')}>Questions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular-nums">
                {s.groups.map((x) => (
                  <tr key={x.name}>
                    <td className={cx(tdCls, 'font-medium')}>{x.name === 'all' ? 'All questions' : x.name.replace('=', ': ')}</td>
                    <td className={tdCls}>{statText(x.facts)}</td>
                    <td className={tdCls}>{statText(x.full)}</td>
                    <td className={tdCls}>{x.judge.n ? statText(x.judge) : '–'}</td>
                    <td className={tdCls}>{x.invented.n ? statText(x.invented) : '–'}</td>
                    <td className={cx(tdCls, 'text-right')}>{x.facts.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="Answering or declining" hint="Counted per answer. An answer that says the fact is not in the knowledge base counts as declining.">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 p-5 text-sm tabular-nums" data-testid="abstention">
            <dt className="font-medium">Answerable questions</dt>
            <dd />
            <dt>answered correctly</dt>
            <dd>{s.abstention.answerable.right ?? 0}</dd>
            <dt>answered, missing facts</dt>
            <dd>{s.abstention.answerable.wrong ?? 0}</dd>
            <dt>declined</dt>
            <dd>{s.abstention.answerable.abstained ?? 0}</dd>
            <dt className="text-muted">declined wrongly</dt>
            <dd className="text-muted">{rateText(s.false_abstain)}</dd>
            <dt className="mt-2 font-medium">Questions that should be declined</dt>
            <dd />
            <dt>declined</dt>
            <dd>{s.abstention.unanswerable.abstained ?? 0}</dd>
            <dt>answered anyway</dt>
            <dd>{s.abstention.unanswerable.answered ?? 0}</dd>
            <dt className="text-muted">answered wrongly</dt>
            <dd className="text-muted">{s.false_answer.n ? rateText(s.false_answer) : 'no such questions'}</dd>
          </dl>
        </Card>
        <Card title="Where answers fail" hint="Evidence retrieved: every required fact appears in what the tools returned.">
          {g ? (
            <table className="w-full text-center text-sm tabular-nums" data-testid="agentic">
              <thead>
                <tr>
                  <th className={thCls} />
                  <th className={thCls}>answer right</th>
                  <th className={thCls}>answer wrong</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                <tr>
                  <th className={cx(thCls, 'text-left')}>evidence retrieved</th>
                  <td className={cx(tdCls, 'font-semibold')}>{g.found_right}</td>
                  <td className={tdCls}>
                    {g.found_wrong} <span className="block text-xs text-muted">generation failed</span>
                  </td>
                </tr>
                <tr>
                  <th className={cx(thCls, 'text-left')}>evidence missed</th>
                  <td className={tdCls}>
                    {g.missed_right} <span className="block text-xs text-muted">lucky or known</span>
                  </td>
                  <td className={cx(tdCls, 'font-semibold')}>
                    {g.missed_wrong} <span className="block text-xs text-muted">retrieval failed</span>
                  </td>
                </tr>
              </tbody>
            </table>
          ) : (
            <p className="p-5 text-sm text-muted">This run has no tool or source records.</p>
          )}
        </Card>
        <Card title="Tools and cost">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 p-5 text-sm tabular-nums" data-testid="tools">
            {s.tools ? (
              <>
                <dt>answers that used a tool</dt>
                <dd>{pct(s.tools.fired, 0)}</dd>
                <dt>tool calls per answer</dt>
                <dd>
                  {s.tools.mean_rounds.toFixed(1)} (most {s.tools.max_rounds})
                </dd>
                <dt>searched, then read</dt>
                <dd>{pct(s.tools.search_then_read, 0)}</dd>
                {s.tools.first_tool_as_expected != null && (
                  <>
                    <dt>first tool as expected</dt>
                    <dd>{pct(s.tools.first_tool_as_expected, 0)}</dd>
                  </>
                )}
                <dt>first tool</dt>
                <dd className="text-right text-xs">
                  {Object.entries(s.tools.first)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 4)
                    .map(([n, c]) => `${n} ${c}`)
                    .join(', ')}
                </dd>
              </>
            ) : (
              <>
                <dt className="col-span-2 text-muted">No tool records in this run.</dt>
              </>
            )}
            <dt>tokens per answer</dt>
            <dd>{s.cost.tokens_mean == null ? '–' : num(Math.round(s.cost.tokens_mean))}</dd>
            <dt>seconds, median / slowest 5%</dt>
            <dd>{s.cost.sec_p50 == null ? '–' : `${s.cost.sec_p50.toFixed(1)} / ${s.cost.sec_p95?.toFixed(1)}`}</dd>
          </dl>
        </Card>
      </div>
    </div>
  )
}

const TABS = ['summary', 'answers'] as const

type SortKey = 'i' | 'facts' | 'evidence' | 'judge' | 'rounds' | 'seconds'

function Answers({ rows, loading }: { rows: EvalRow[]; loading: boolean }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'i', desc: false })
  const [q, setQ] = useState('')
  const [onlyWrong, setOnlyWrong] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const cases = useMemo(() => groupCases(rows), [rows])
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = cases.filter((c) => (!needle || `${c.id} ${c.q} ${c.cat ?? ''}`.toLowerCase().includes(needle)) && (!onlyWrong || c.full < 1))
    return sortBy(list, (c) => c[sort.key], sort.desc)
  }, [cases, q, onlyWrong, sort])
  const head = (key: SortKey, label: string, className?: string) => (
    <th className={cx(thCls, className)} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
      <button type="button" className="hover:text-fg" onClick={() => setSort({ key, desc: key === sort.key ? !sort.desc : key !== 'i' })}>
        {label}
        {sort.key === key ? (sort.desc ? ' ▾' : ' ▴') : ''}
      </button>
    </th>
  )
  // No scroll box of its own: the page scrolls, and the filters and column names stick to its top. (No overflow on any
  // wrapper, which would end the sticking; narrow screens drop columns instead.)
  return (
    <div className="rounded-2xl border border-line bg-surface">
      <table className="w-full text-sm" data-testid="answers">
        <thead className="sticky top-0 z-10 bg-surface shadow-[0_1px_0_var(--color-line)]">
          <tr>
            <th colSpan={7} className="rounded-t-2xl border-b border-line px-3 py-2 text-left font-normal">
              <div className="flex flex-wrap items-center gap-3">
                <input type="search" aria-label="Search questions" placeholder="Search questions" value={q} onChange={(e) => setQ(e.target.value)} className={cx(inputCls, 'max-w-64')} />
                <Check checked={onlyWrong} onChange={setOnlyWrong}>
                  Only questions that missed facts
                </Check>
                <span className="ml-auto text-xs text-muted" role="status">
                  {loading ? 'Loading answers…' : `${shown.length} of ${cases.length} questions`}
                </span>
              </div>
            </th>
          </tr>
          <tr>
            <th className={thCls}>
              <span className="sr-only">Open</span>
            </th>
            {head('i', 'Question')}
            {head('facts', 'Facts', 'text-right')}
            {head('evidence', 'Evidence', 'text-right max-md:hidden')}
            {head('judge', 'Judge', 'text-right')}
            {head('rounds', 'Tool calls', 'text-right max-md:hidden')}
            {head('seconds', 'Seconds', 'text-right max-md:hidden')}
          </tr>
        </thead>
        <tbody className="divide-y divide-line tabular-nums">
          {shown.map((c) => (
            <CaseRows key={c.id} c={c} open={open === c.id} toggle={() => setOpen(open === c.id ? null : c.id)} />
          ))}
          {!shown.length && !loading && (
            <tr>
              <td colSpan={7} className="p-5 text-center text-muted">
                Nothing to show.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function CaseRows({ c, open, toggle }: { c: CaseAgg; open: boolean; toggle: () => void }) {
  return (
    <>
      <tr data-testid="answer-row" className={cx('cursor-pointer hover:bg-surface-2/40', open && 'bg-accent-soft')} onClick={toggle}>
        <td className={cx(tdCls, 'w-8')}>
          <button type="button" aria-expanded={open} aria-label={open ? 'Hide the answers' : 'Show the answers'} className="text-muted hover:text-fg">
            {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        </td>
        <td className={tdCls}>
          <div className={cx('max-w-3xl [overflow-wrap:anywhere]', open && 'text-[15px] font-semibold')}>
            <span className="mr-2 font-mono text-xs font-normal text-muted">{c.id}</span>
            {c.q}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {c.cat && <Badge>{c.cat}</Badge>}
            {c.split && <Badge tone={c.split === 'test' ? 'accent' : 'grey'}>{c.split}</Badge>}
            {!c.answerable && <Badge tone="amber">should decline</Badge>}
          </div>
        </td>
        <td className={cx(tdCls, 'whitespace-nowrap text-right', c.full >= 1 ? '' : 'font-medium text-red-700 dark:text-red-400')}>{pct(c.facts, 0)}</td>
        <td className={cx(tdCls, 'text-right max-md:hidden')}>{c.evidence == null ? '–' : pct(c.evidence, 0)}</td>
        <td className={cx(tdCls, 'whitespace-nowrap text-right')}>{c.judge == null ? '–' : `${c.judge.toFixed(1)} / 2`}</td>
        <td className={cx(tdCls, 'text-right max-md:hidden')}>{c.rows.some((r) => r.tools.length) ? c.rounds.toFixed(1) : '–'}</td>
        <td className={cx(tdCls, 'text-right max-md:hidden')}>{c.seconds == null ? '–' : c.seconds.toFixed(1)}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7} className="px-3 pb-5 pt-3 md:pl-11">
            {/* w-0 min-w-full: a wide code block or table in an answer scrolls here instead of widening the page */}
            <div className="w-0 min-w-full">
              <div className="max-w-4xl space-y-4">
                <section className="rounded-xl bg-surface-2 p-3.5">
                  <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Reference answer</h4>
                  {c.ref ? <Markdown text={c.ref} breaks /> : <p className="text-sm text-muted">None given.</p>}
                </section>
                {c.rows.map((r) => (
                  <section key={r.rep} className="overflow-hidden rounded-xl border border-line" data-testid="answer">
                    <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface-2/40 px-3.5 py-2 text-xs text-muted">
                      <h4 className="font-semibold text-fg">Answer, run {r.rep + 1}</h4>
                      <span className={r.facts >= FULL ? '' : 'font-medium text-red-700 dark:text-red-400'}>facts {pct(r.facts, 0)}</span>
                      {r.evidence != null && <span>evidence {pct(r.evidence, 0)}</span>}
                      {r.judge.score != null && <span>judge {r.judge.score} / 2{r.judge.invented ? ', invented detail' : ''}</span>}
                      {r.seconds != null && <span>{r.seconds.toFixed(1)} s</span>}
                      {!!r.usage.total_tokens && <span>{num(r.usage.total_tokens)} tokens</span>}
                      {r.error && <Badge tone="red">{r.error}</Badge>}
                    </header>
                    <div className="space-y-2 p-3.5">
                      {r.ans ? <Markdown text={r.ans} /> : <p className="text-sm text-muted">(no answer)</p>}
                      {r.judge.note && <p className="rounded-lg border-l-2 border-accent bg-accent-soft px-3 py-1.5 text-xs">Judge: {r.judge.note}</p>}
                      {!!r.tools.length && (
                        <details className="text-xs">
                          <summary className="cursor-pointer text-muted [overflow-wrap:anywhere]">
                            {r.tools.length} tool call{r.tools.length > 1 ? 's' : ''}: {r.tools.map((t) => t.name).join(' → ')}
                          </summary>
                          <ol className="mt-1 space-y-2">
                            {r.tools.map((t, i) => (
                              <li key={i}>
                                <div className="font-mono [overflow-wrap:anywhere]">
                                  {t.name} {t.args ? JSON.stringify(t.args).slice(0, 200) : ''}
                                  {t.error && ' (error)'}
                                </div>
                                <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface-2 p-2">{t.result.slice(0, 1500)}</pre>
                              </li>
                            ))}
                          </ol>
                        </details>
                      )}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

interface Compare {
  a: EvalRun
  b: EvalRun
  summary_a: EvalSummary
  summary_b: EvalSummary
  cases: CaseDelta[]
}

export function ComparePage({ a, b }: { a: string; b: string }) {
  const q = useQuery({ queryKey: [...RUNS, 'compare', a, b], queryFn: () => api<Compare>(`/api/v1/evals/compare?a=${enc(a)}&b=${enc(b)}`) })
  const [sort, setSort] = useState<{ key: 'delta' | 'i'; desc: boolean }>({ key: 'delta', desc: false })
  const d = q.data
  const cases = useMemo(() => (d ? sortBy(d.cases.map((c, i) => ({ ...c, i })), (c) => c[sort.key], sort.desc) : []), [d, sort])
  const models = useModels()
  const label = (r: EvalRun) => `${runTags(r).map((t) => `${t.text} · `).join('')}${modelName(models.data, r.model_id)} · ${new Date(r.created_at * 1000).toLocaleDateString()}`
  return (
    <Page title="Compare runs">
      <Link to="/admin/evals" className="-mt-3 text-sm text-muted hover:text-fg">
        ← All evals
      </Link>
      <Loading q={q} />
      {d && (
        <>
          <Card title="Headline numbers" hint="Intervals resample the questions. Overlapping intervals mean the difference may be noise.">
            <div className={scrollCls}>
              <table className="w-full text-sm" data-testid="compare-headline">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls} />
                    <th className={thCls}>
                      A: <Link to={`/admin/evals/run/${d.a.id}`} className="underline">{label(d.a)}</Link>
                    </th>
                    <th className={thCls}>
                      B: <Link to={`/admin/evals/run/${d.b.id}`} className="underline">{label(d.b)}</Link>
                    </th>
                    <th className={cx(thCls, 'text-right')}>B − A</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line tabular-nums">
                  {(['facts', 'full', 'judge', 'invented'] as const).map((k) => {
                    const x = d.summary_a.groups[0]?.[k]
                    const y = d.summary_b.groups[0]?.[k]
                    const diff = x?.mean != null && y?.mean != null ? y.mean - x.mean : null
                    return (
                      <tr key={k}>
                        <td className={cx(tdCls, 'font-medium')}>{{ facts: 'Required facts found', full: 'Answers with every fact', judge: 'Judge score', invented: 'Invented detail flagged' }[k]}</td>
                        <td className={tdCls}>{statText(x)}</td>
                        <td className={tdCls}>{statText(y)}</td>
                        <td className={cx(tdCls, 'text-right', k === 'invented' ? tone(diff == null ? null : -diff) : tone(diff))}>{diff == null ? '–' : `${diff > 0 ? '+' : ''}${(diff * 100).toFixed(1)} pts`}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Card>
          <Card title="Question by question" hint="Required facts found, averaged over each run's repeats. Worst changes first.">
            <div className={scrollCls}>
              <table className="w-full text-sm" data-testid="compare-cases">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>
                      <button type="button" onClick={() => setSort({ key: 'i', desc: false })}>Question</button>
                    </th>
                    <th className={cx(thCls, 'text-right')}>A</th>
                    <th className={cx(thCls, 'text-right')}>B</th>
                    <th className={cx(thCls, 'text-right')} aria-sort={sort.key === 'delta' ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                      <button type="button" onClick={() => setSort({ key: 'delta', desc: sort.key === 'delta' ? !sort.desc : false })}>
                        B − A{sort.key === 'delta' ? (sort.desc ? ' ▾' : ' ▴') : ''}
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line tabular-nums">
                  {cases.map((c) => (
                    <tr key={c.id}>
                      <td className={tdCls}>
                        <span className="mr-2 font-mono text-xs text-muted">{c.id}</span>
                        {c.q}
                      </td>
                      <td className={cx(tdCls, 'text-right')}>{pct(c.a_facts, 0)}</td>
                      <td className={cx(tdCls, 'text-right')}>{pct(c.b_facts, 0)}</td>
                      <td className={cx(tdCls, 'text-right', tone(c.delta))}>{c.delta == null ? '–' : `${c.delta > 0 ? '+' : ''}${(c.delta * 100).toFixed(0)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </Page>
  )
}
