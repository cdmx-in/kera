// Admin > Evals > one question set: what it holds, filters, and every question with its reference answer and required facts.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { Check, ChevronDown, FlaskConical, History, ListChecks, Lock, Pencil, Play, Search, ShieldQuestion, TriangleAlert, type LucideIcon } from 'lucide-react'
import { api } from '@/api/client'
import { cx } from '@/lib/format'
import { Markdown } from '@/features/chat/markdown/Markdown'
import { enc } from './api'
import { SETS } from './EvalRun'
import { type CaseFilter, type EvalCase, type EvalSet, filtering, filterCases, NO_FILTER, setStats, type SplitKey, splitOf, toggle } from './evals'
import { Chip, IconTile, type Tone } from './ImproveFields'
import { SetEditor } from './SetEditor'
import { Btn, Card, inputCls, Loading, Page } from './ui'

export function SetPage({ id }: { id: string }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const q = useQuery({ queryKey: [...SETS, id], queryFn: () => api<EvalSet>(`/api/v1/evals/sets/${enc(id)}`) })
  const [editing, setEditing] = useState(false)
  const [filter, setFilter] = useState<CaseFilter>(NO_FILTER)
  const [open, setOpen] = useState<string[]>([])
  const set = q.data
  const cases = useMemo(() => set?.cases ?? [], [set])
  const stats = useMemo(() => setStats(cases), [cases])
  const shown = useMemo(() => filterCases(cases, filter), [cases, filter])

  if (editing)
    return (
      <Page title={set?.name ?? 'Question set'}>
        <SetEditor
          setId={id}
          onCancel={() => setEditing(false)}
          onSaved={async () => {
            await qc.invalidateQueries({ queryKey: SETS })
            setEditing(false)
          }}
        />
      </Page>
    )

  const runnable = stats.questions > 0 && stats.withFacts === stats.questions
  const allOpen = shown.length > 0 && shown.every((c) => open.includes(c.id))
  return (
    <Page
      title={set?.name ?? 'Question set'}
      actions={
        set && (
          <>
            <Btn onClick={() => setEditing(true)} data-testid="edit-set">
              <Pencil size={15} /> Edit questions
            </Btn>
            <Btn variant="primary" disabled={!runnable} onClick={() => nav(`/admin/evals/new?set=${enc(id)}`)} data-testid="run-set" title={runnable ? undefined : 'Every question needs required facts before a run can score it'}>
              <Play size={15} /> New run
            </Btn>
          </>
        )
      }
    >
      <Link to="/admin/evals" className="-mt-3 mb-1 text-sm text-muted hover:text-fg">
        ← All evals
      </Link>
      <Loading q={q} />
      {set && (
        <>
          {set.description && <p className="max-w-3xl text-sm text-muted">{set.description}</p>}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" data-testid="set-stats">
            <Tile icon={ListChecks} label="Questions" value={stats.questions} />
            <Tile icon={FlaskConical} tone="accent" label="Dev" value={stats.dev} about="The improver learns from these." />
            <Tile icon={Lock} tone="ok" label="Held-out" value={stats.test} about="These decide, and the improver never sees them." />
            <Tile icon={Check} tone={stats.withFacts === stats.questions ? 'ok' : 'warn'} label="With required facts" value={stats.withFacts} about="Answers are scored against these." />
            <Tile icon={ShieldQuestion} tone="warn" label="Not in the KB" value={stats.abstain} about="Questions whose right answer is that the knowledge base does not say: the assistant should say so, and who would know." />
            <Tile icon={History} tone="grey" label="Runs" value={set.run_count} />
          </dl>
          {!runnable && stats.questions > 0 && (
            <Notice>
              {stats.withFacts === 0 ? 'No question has required facts, so this set cannot be run (it probably came from an imported run).' : `${stats.questions - stats.withFacts} of ${stats.questions} questions have no required facts, so this set cannot be run.`} Use{' '}
              <b>Edit questions</b> to add them.
            </Notice>
          )}
          {stats.questions > 0 && !stats.dev && !stats.test && <Notice>No question is marked dev or held-out, so Improvement cannot use this set.</Notice>}

          <Card title="Questions" hint={filtering(filter) ? undefined : 'Open a question to read its reference answer and the facts an answer must contain.'}>
            <Filters cases={cases} stats={stats} filter={filter} onChange={setFilter} />
            <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-2.5 text-xs text-muted" role="status" data-testid="shown">
              <span>
                Showing {shown.length} of {cases.length} questions
              </span>
              {filtering(filter) && (
                <button type="button" className="font-medium text-accent underline" onClick={() => setFilter(NO_FILTER)}>
                  Clear filters
                </button>
              )}
              {!!shown.length && (
                <button type="button" className="ml-auto font-medium hover:text-fg" onClick={() => setOpen(allOpen ? [] : shown.map((c) => c.id))}>
                  {allOpen ? 'Collapse all' : 'Expand all'}
                </button>
              )}
            </div>
            {!shown.length ? (
              <p className="p-5 text-sm text-muted">{cases.length ? 'No question matches these filters.' : 'This set has no questions yet.'}</p>
            ) : (
              <ul className="space-y-2 p-3 sm:p-4" data-testid="questions">
                {shown.map((c) => (
                  <QuestionCard key={c.id} c={c} open={open.includes(c.id)} onToggle={() => setOpen((o) => toggle(o, c.id))} />
                ))}
              </ul>
            )}
          </Card>
          {set.system && (
            <details className="rounded-xl border border-line p-3 text-sm">
              <summary className="cursor-pointer font-medium">System prompt for the no-knowledge baseline</summary>
              <p className="mt-2 whitespace-pre-wrap text-muted">{set.system}</p>
            </details>
          )}
        </>
      )}
    </Page>
  )
}

function Tile({ icon, tone = 'grey', label, value, about }: { icon: LucideIcon; tone?: Tone; label: string; value: number; about?: string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3.5" title={about}>
      <IconTile icon={icon} tone={tone} />
      <div className="min-w-0">
        <dd className="text-xl font-semibold leading-none tabular-nums">{value}</dd>
        <dt className="mt-1 text-xs leading-snug text-muted">{label}</dt>
      </div>
    </div>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-2 rounded-xl bg-warn-soft p-3 text-sm text-warn-ink">
      <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  )
}

// ---- filters ----------------------------------------------------------------------------------------------------

function Toggle({ on, count, onClick, children }: { on: boolean; count: number; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx('inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors', on ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line bg-surface hover:bg-surface-2')}
    >
      {on && <Check size={12} strokeWidth={3} aria-hidden />}
      {children}
      <span className="tabular-nums text-muted">{count}</span>
    </button>
  )
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="mr-1 text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</span>
      {children}
    </div>
  )
}

const SPLITS: [SplitKey, string][] = [
  ['dev', 'Dev'],
  ['test', 'Held-out'],
  ['none', 'No split'],
]

/** Search, and choices that can be combined: inside a group they are alternatives, groups all have to hold. */
function Filters({ cases, stats, filter, onChange }: { cases: EvalCase[]; stats: ReturnType<typeof setStats>; filter: CaseFilter; onChange: (f: CaseFilter) => void }) {
  const set = (p: Partial<CaseFilter>) => onChange({ ...filter, ...p })
  const splitCount: Record<SplitKey, number> = { dev: stats.dev, test: stats.test, none: stats.unsplit }
  const kindCount = (k: string) => cases.filter((c) => c.cat === k).length
  return (
    <div className="space-y-3 border-b border-line px-5 py-4" data-testid="filters">
      <div className="relative max-w-md">
        <Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <input className={cx(inputCls, 'pl-9')} type="search" placeholder="Search id, question or reference answer" aria-label="Search questions" value={filter.search} onChange={(e) => set({ search: e.target.value })} />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2.5">
        <Group label="Questions">
          {SPLITS.filter(([k]) => splitCount[k] > 0 || filter.splits.includes(k)).map(([k, label]) => (
            <Toggle key={k} on={filter.splits.includes(k)} count={splitCount[k]} onClick={() => set({ splits: toggle(filter.splits, k) })}>
              {label}
            </Toggle>
          ))}
        </Group>
        {!!stats.abstain && (
          <Group label="Right answer">
            <Toggle on={filter.expects.includes('answer')} count={stats.questions - stats.abstain} onClick={() => set({ expects: toggle(filter.expects, 'answer') })}>
              An answer
            </Toggle>
            <Toggle on={filter.expects.includes('abstain')} count={stats.abstain} onClick={() => set({ expects: toggle(filter.expects, 'abstain') })}>
              Not in the KB
            </Toggle>
          </Group>
        )}
        {!!stats.kinds.length && (
          <Group label="Kind">
            {stats.kinds.map((k) => (
              <Toggle key={k} on={filter.kinds.includes(k)} count={kindCount(k)} onClick={() => set({ kinds: toggle(filter.kinds, k) })}>
                {k}
              </Toggle>
            ))}
          </Group>
        )}
      </div>
    </div>
  )
}

// ---- one question -----------------------------------------------------------------------------------------------

function QuestionCard({ c, open, onToggle }: { c: EvalCase; open: boolean; onToggle: () => void }) {
  const split = splitOf(c)
  return (
    <li className="overflow-hidden rounded-xl border border-line bg-surface" data-testid="question">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2/60">
        <code className="mt-0.5 w-20 shrink-0 text-xs text-muted [overflow-wrap:anywhere]">{c.id}</code>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium leading-snug [overflow-wrap:anywhere]">{c.q}</span>
          <span className="mt-2 flex flex-wrap items-center gap-1.5">
            {split === 'dev' && (
              <Chip icon={FlaskConical} tone="accent">
                Dev
              </Chip>
            )}
            {split === 'test' && (
              <Chip icon={Lock} tone="ok">
                Held-out
              </Chip>
            )}
            {c.cat && <Chip>{c.cat}</Chip>}
            {!c.answerable && (
              <Chip icon={ShieldQuestion} tone="warn">
                Not in the KB
              </Chip>
            )}
            {c.facts.length ? (
              <Chip icon={ListChecks}>
                {c.facts.length} required {c.facts.length === 1 ? 'fact' : 'facts'}
              </Chip>
            ) : (
              <Chip icon={TriangleAlert} tone="warn">
                No required facts
              </Chip>
            )}
          </span>
        </span>
        <ChevronDown size={16} aria-hidden className={cx('mt-1 shrink-0 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-4 border-t border-line bg-surface-2/30 px-4 py-4 sm:pl-[6.5rem]">
          <section className="space-y-1">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Reference answer</h4>
            {c.ref ? <Markdown text={c.ref} breaks /> : <p className="text-sm text-muted">None given.</p>}
          </section>
          <section className="space-y-1.5">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Required facts</h4>
            {c.facts.length ? (
              <>
                <p className="text-xs text-muted">An answer must contain each fact; any one of its alternatives counts.</p>
                <ol className="space-y-1.5">
                  {c.facts.map((alts, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="w-12 shrink-0 font-medium text-muted">Fact {i + 1}</span>
                      {alts.map((a, j) => (
                        <span key={j} className="contents">
                          {j > 0 && <span className="text-muted">or</span>}
                          <code className="rounded-md bg-surface-2 px-1.5 py-0.5 [overflow-wrap:anywhere]">{a}</code>
                        </span>
                      ))}
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <p className="text-sm text-muted">None yet: answers to this question cannot be scored.</p>
            )}
          </section>
        </div>
      )}
    </li>
  )
}
