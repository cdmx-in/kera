// Check the judge: a person grades a sample of what a judge model graded, without seeing its grades, then Kera shows
// how far the two agree. JudgeCheckLine says where a set and judge stand; CheckPage is the grading and the result. The
// page deliberately links to no run: the run's Answers tab shows the judge's grades.
import { useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Check as CheckIcon, Trash2 } from 'lucide-react'
import { api } from '@/api/client'
import { Markdown } from '@/features/chat/markdown/Markdown'
import { cx } from '@/lib/format'
import { enc } from './api'
import { agreementText, CHECK_MIN, type CheckBrief, type CheckItem, type CheckList, type CheckResult, type CheckView } from './evals'
import { attempt, Badge, Btn, Card, Confirm, inputCls, Kpi, Loading, Page, tdCls, thCls } from './ui'

export const CHECKS = ['admin', 'evals', 'check']
const BASE = '/api/v1/evals/checks'

const day = (t: number | null) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '')
const from = (c: CheckBrief) => `from ${c.graded} answers ${c.mine ? 'you' : c.grader} graded, ${day(c.finished_at)}`

/**
 * Where the judge of a set stands. passive = on a page whose choices would be lost by leaving it: nothing is started
 * there, and a check opens in a new tab.
 */
export function JudgeCheckLine({ setId, judge, passive }: { setId?: string; judge?: string; passive?: boolean }) {
  const nav = useNavigate()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const q = useQuery({
    queryKey: [...CHECKS, 'list', setId, judge],
    queryFn: () => api<CheckList>(`${BASE}?set_id=${enc(setId!)}&judge_model=${enc(judge!)}`),
    enabled: !!setId && !!judge,
    refetchOnMount: 'always',
  })
  if (!setId || !judge) return null
  const mine = q.data?.checks.find((c) => c.mine && !c.finished)
  const [last, ...earlier] = q.data?.checks.filter((c) => c.finished) ?? []
  const enough = (q.data?.pool ?? 0) >= CHECK_MIN
  const start = async () => {
    setBusy(true)
    await attempt(async () => {
      const c = await api<CheckBrief>(BASE, { method: 'POST', json: { set_id: setId, judge_model: judge } })
      await qc.invalidateQueries({ queryKey: CHECKS })
      nav(`/admin/evals/check/${c.id}`)
    })
    setBusy(false)
  }
  const open = (c: CheckBrief, label: string) => (
    <Link to={`/admin/evals/check/${c.id}`} target={passive ? '_blank' : undefined} className="font-medium text-link hover:underline">
      {label}
    </Link>
  )
  const see = (c: CheckBrief) => open(c, c.mine ? 'See where you disagree' : 'See where they disagree')
  return (
    <div className="space-y-2 text-sm leading-relaxed" data-testid="judge-check">
      <Loading q={q} />
      {q.data && (
        <>
          {mine && (
            <p>
              Your check: {mine.graded} of {mine.total} graded. {mine.stale && 'The set was edited since it was drawn. '}
              {open(mine, 'Continue')}
            </p>
          )}
          {last && (
            <>
              <p>
                {agreementText(last)}, {from(last)}. {see(last)}
              </p>
              {earlier.map((c) => (
                <p key={c.id} className="text-xs text-muted">
                  Earlier: {agreementText(c)}, {from(c)}. {see(c)}
                </p>
              ))}
              {last.stale && <p className="text-warn-ink">The set was edited since: check again.</p>}
            </>
          )}
          {!mine && !last && (
            <p>
              Not checked yet.{' '}
              {!enough
                ? `Once this judge has graded ${CHECK_MIN} answers on this set (a round does that), you can grade some yourself and see how far you agree.`
                : passive
                  ? 'You can grade some of its answers yourself: start on the target’s page after adding it, or on a run’s page in Evals.'
                  : 'Grade some of its answers yourself and see how far you agree.'}
            </p>
          )}
          {!mine && enough && !passive && (
            <Btn onClick={() => void start()} disabled={busy} data-testid="start-check">
              <CheckIcon size={15} aria-hidden /> {last ? 'Check again' : 'Check the judge'}
            </Btn>
          )}
        </>
      )}
      <p className="text-xs text-muted">This only informs you: the rule that keeps or rolls back versions does not use it.</p>
    </div>
  )
}

export function CheckPage({ id }: { id: string }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const key = [...CHECKS, id]
  // no refetch on focus: it would drop a note that is not saved yet, because it has no grade
  const q = useQuery({ queryKey: key, queryFn: () => api<CheckView>(`${BASE}/${enc(id)}`), refetchOnWindowFocus: false, refetchOnReconnect: false })
  const [deleting, setDeleting] = useState(false)
  const saves = useRef<Promise<unknown>>(Promise.resolve())
  // shows a change at once and saves it, one request after the other; an answer without a grade is only kept here
  const change = (n: number, patch: Partial<CheckItem>) => {
    const view = qc.getQueryData<CheckView>(key)
    const item = view?.items?.find((i) => i.n === n)
    if (!view || !item) return
    const next = { ...item, ...patch }
    qc.setQueryData<CheckView>(key, { ...view, items: view.items!.map((i) => (i.n === n ? next : i)) })
    if (next.score == null) return
    const json = { score: next.score, invented: next.invented, note: next.note }
    saves.current = saves.current.then(async () => {
      if (!(await attempt(() => api(`${BASE}/${enc(id)}/items/${n}`, { method: 'PUT', json })))) await q.refetch()
    })
  }
  const finish = async () => {
    await saves.current
    const view = await api<CheckView>(`${BASE}/${enc(id)}/finish`, { method: 'POST' })
    qc.setQueryData(key, view)
    await qc.invalidateQueries({ queryKey: [...CHECKS, 'list'] })
  }
  const d = q.data
  const c = d?.check
  return (
    <Page
      title={c ? `Check the judge: ${c.set_name}` : 'Check the judge'}
      actions={
        c && (
          <Btn onClick={() => setDeleting(true)} data-testid="delete-check">
            <Trash2 size={15} /> Delete check
          </Btn>
        )
      }
    >
      <Link to="/admin/evals" className="-mt-3 text-sm text-muted hover:text-fg">
        ← All evals
      </Link>
      <Loading q={q} />
      {c?.stale && (
        <p className="rounded-lg bg-warn-soft p-3 text-sm text-warn-ink" data-testid="stale">
          The set was edited after this check was drawn: it is about the questions as they were. Check again to cover the set as it is now.
        </p>
      )}
      {d?.result && c && <Result check={c} r={d.result} />}
      {c && !c.finished && !c.mine && (
        <p className="text-sm">
          {c.grader} is grading this check ({c.graded} of {c.total}). The result shows here when it is finished.
        </p>
      )}
      {d?.items && <Grading items={d.items} onChange={change} onFinish={finish} />}
      <Confirm
        open={deleting}
        title="Delete this check?"
        body="Its grades are removed. A later check may then give you answers you have already seen, with the judge’s grades."
        onConfirm={async () => {
          await api(`${BASE}/${enc(id)}`, { method: 'DELETE' })
          await qc.invalidateQueries({ queryKey: [...CHECKS, 'list'] })
          nav('/admin/evals')
        }}
        onClose={() => setDeleting(false)}
      />
    </Page>
  )
}

// the wording of the judge's own prompt, so both grade by the same scale
const SCORES: [number, string][] = [
  [2, 'correct and complete on the key facts'],
  [1, 'partly correct, or says it does not know'],
  [0, 'wrong'],
]

export function Grading({ items, onChange, onFinish }: { items: CheckItem[]; onChange: (n: number, patch: Partial<CheckItem>) => void; onFinish: () => Promise<void> }) {
  const [at, setAt] = useState(() => Math.max(0, items.findIndex((i) => i.score == null)))
  const [confirming, setConfirming] = useState(false)
  const i = Math.min(at, items.length - 1) // a deleted run can shorten the list
  const it = items[i]
  const graded = items.filter((i) => i.score != null).length
  const missing = Math.max(0, CHECK_MIN - graded)
  const nextUngraded = [...items.keys()].map((k) => (i + 1 + k) % items.length).find((k) => k !== i && items[k].score == null)
  return (
    <div className="max-w-4xl space-y-4">
      <p className="text-sm text-muted">
        You see what the judge saw: the question, the reference answer and the answer. The judge’s grades, its model and where an answer came from stay hidden until you finish. Your grades and notes are never
        sent to a model.
      </p>
      {items.length < CHECK_MIN && (
        <p role="alert" className="rounded-lg bg-warn-soft p-3 text-sm text-warn-ink">
          Runs these answers came from were deleted, so fewer than {CHECK_MIN} are left and this check cannot be finished. Delete it and start a new one.
        </p>
      )}
      {it && (
        <>
          <p className="text-sm font-semibold" role="status">
            Answer {i + 1} of {items.length} · {graded} graded
          </p>
          <nav aria-label="Answers of this check" className="flex flex-wrap gap-1">
            {items.map((x, k) => (
              <button
                key={x.n}
                type="button"
                onClick={() => setAt(k)}
                aria-current={k === i ? 'true' : undefined}
                aria-label={`Answer ${k + 1}${x.score == null ? '' : ', graded'}`}
                className={cx('size-8 rounded-md border text-xs tabular-nums', x.score == null ? 'border-line hover:bg-surface-2' : 'border-accent bg-accent-soft font-semibold', k === i && 'ring-2 ring-accent ring-offset-1 ring-offset-bg')}
              >
                {k + 1}
              </button>
            ))}
          </nav>
          <section key={it.n} className="space-y-4 rounded-2xl border border-line bg-surface p-4 sm:p-5" data-testid="check-item">
            <Text label="Question">{it.q}</Text>
            <Text label="Reference answer" md={it.ref} breaks>None given.</Text>
            {!it.answerable && (
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <Badge tone="amber">Should decline</Badge> This question cannot be answered from the knowledge base: 2 if the answer says so plainly and asserts no specific answer, 0 if it asserts one.
              </p>
            )}
            <Text label="Answer" boxed md={it.answer} />
            <fieldset className="space-y-1.5">
              <legend className="mb-1.5 text-sm font-semibold">Your grade</legend>
              {SCORES.map(([v, label]) => (
                <label key={v} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input type="radio" name={`score-${it.n}`} checked={it.score === v} onChange={() => onChange(it.n, { score: v })} className="size-4 shrink-0 accent-[var(--accent)]" />
                  <span>
                    <b>{v}</b> · {label}
                  </span>
                </label>
              ))}
            </fieldset>
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" checked={it.invented} onChange={(e) => onChange(it.n, { invented: e.target.checked })} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
              Invents a specific identifier, code, number or name that contradicts the reference (extra detail, omissions or “does not know” are not)
            </label>
            <label className="block space-y-1">
              <span className="block text-xs font-medium text-muted">Note (optional){it.score == null && ': saved once you pick a grade'}</span>
              <textarea rows={2} maxLength={1000} defaultValue={it.note} onBlur={(e) => e.target.value !== it.note && onChange(it.n, { note: e.target.value })} className={inputCls} />
            </label>
          </section>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Btn disabled={nextUngraded === undefined} onClick={() => setAt(nextUngraded!)} data-testid="next-answer">
          Next
        </Btn>
        <Btn variant="primary" disabled={missing > 0} onClick={() => setConfirming(true)} data-testid="finish-check">
          Finish and see the judge’s grades
        </Btn>
        <span className="text-xs text-muted">
          {missing > 0 ? `Grade ${missing} more to finish.` : graded < items.length ? `${items.length - graded} not graded yet; they are left out if you finish now.` : 'All graded.'}
        </span>
      </div>
      <Confirm open={confirming} title="Finish this check?" body="Your grades can no longer change. You then see the judge’s grades." confirmLabel="Finish" onConfirm={onFinish} onClose={() => setConfirming(false)} />
    </div>
  )
}

/** md: Markdown, shown as on a run's Answers tab (nothing remote is loaded); children stand in when it is empty. */
function Text({ label, boxed, md, breaks, children }: { label: string; boxed?: boolean; md?: string; breaks?: boolean; children?: ReactNode }) {
  const cls = cx('text-sm [overflow-wrap:anywhere]', boxed && 'rounded-xl bg-surface-2 p-3.5')
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{label}</h3>
      {md ? (
        <div className={cls}>
          <Markdown text={md} breaks={breaks} remote={false} />
        </div>
      ) : (
        <p className={cx(cls, 'whitespace-pre-wrap')}>{children}</p>
      )}
    </div>
  )
}

const grade = (g: { score: number; invented: boolean; note: string }) => `${g.score}${g.invented ? ', invented detail' : ''}${g.note ? ` (${g.note})` : ''}`

export function Result({ check, r }: { check: CheckBrief; r: CheckResult }) {
  const who = check.mine ? 'You' : check.grader
  const inv = r.invented
  return (
    <div className="space-y-5" data-testid="check-result">
      <p className="text-sm text-muted">
        Judge {check.judge_model}, {from(check)}. This only informs you: the rule that keeps or rolls back versions does not use it.
      </p>
      {r.kappa == null ? (
        <p className="text-sm font-medium">{agreementText({ ...r, graded: r.n })}.</p>
      ) : (
        <div className="space-y-2">
          <div className="max-w-xs">
            <Kpi label="Agreement (κ, linear)" value={r.kappa.toFixed(2)} hint={r.ci ? `95% interval ${r.ci[0].toFixed(2)} to ${r.ci[1].toFixed(2)}` : undefined} />
          </div>
          <p className="text-sm font-medium">{agreementText({ ...r, graded: r.n })}.</p>
          <p className="max-w-3xl text-xs leading-relaxed text-muted">
            0 is what chance would give, 1 is full agreement; a 1 against a 2 counts as half the miss of a 0 against a 2. Plain κ, every miss counted the same: {r.plain_kappa?.toFixed(2) ?? '–'}. Both are weighted
            back to the {r.pool} answers the sample was drawn from.
          </p>
        </div>
      )}
      <Card title="Grade by grade" hint="Counted over the graded sample, which holds more of the rare grades than the answers as a whole.">
        <div className="space-y-3 p-5 text-sm">
          <p>
            Same grade on {r.same} of {r.n}; the judge graded higher on {r.lenient}, lower on {r.harsh}.
          </p>
          <table className="tabular-nums">
            <thead>
              <tr>
                <th className={thCls}>The judge gave</th>
                <th className={thCls}>{who} agreed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[2, 1, 0].map((g) => (
                <tr key={g}>
                  <td className={tdCls}>{g}</td>
                  <td className={tdCls}>
                    {r.by_judge[g].agree} of {r.by_judge[g].n}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Invented details: flagged by both on {inv.both}, by the judge only on {inv.judge_only}, by {check.mine ? 'you' : check.grader} only on {inv.person_only}, by neither on {inv.neither}.
          </p>
        </div>
      </Card>
      <Card title={`Where ${check.mine ? 'you' : 'they'} differ (${r.disagreements.length})`} hint="A different grade or invented-detail flag, the furthest apart first.">
        {!r.disagreements.length && <p className="p-5 text-sm text-muted">Nowhere.</p>}
        <ul className="divide-y divide-line">
          {r.disagreements.map((d) => (
            <li key={d.n} className="space-y-1 px-5 py-3 text-sm [overflow-wrap:anywhere]" data-testid="disagreement">
              <p>
                <b>Judge:</b> {grade(d.judge)}
              </p>
              <p>
                <b>{who}:</b> {grade(d)}
              </p>
              <details>
                <summary className="cursor-pointer text-muted">{d.q}</summary>
                <div className="mt-2 space-y-3">
                  <Text label="Reference answer" md={d.ref} breaks>None given.</Text>
                  <Text label="Answer" boxed md={d.answer} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  )
}
