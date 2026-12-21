// Admin > Settings > Spend: where Admin > Spend reads LiteLLM's spend log, with a guided setup.
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowRight, Check, ChevronDown, Copy, Database, KeyRound, Wallet } from 'lucide-react'
import { cx, copyText } from '@/lib/format'
import { toast } from '@/stores/toast'
import { CopyBlock } from '../Pipelines'
import { SettingsForm, testLine, TestConnection, useSettingsTest, type Draft } from './form'
import type { TestState } from './dialogKit'

const KIND = 'spend.source.kind'
const DSN = 'spend.source.dsn'
const LITELLM = 'litellm_postgres'

export const URL_FORMAT = 'postgres://USER:PASSWORD@HOST:5432/DBNAME'
export const HEADER = 'X-LiteLLM-Customer-Id'
// The columns internal/admin/spend.go reads, nothing more.
export const READ_ONLY_SQL = `CREATE ROLE kera_reader LOGIN PASSWORD 'change-me';
GRANT CONNECT ON DATABASE litellm TO kera_reader;  -- your database name
GRANT USAGE ON SCHEMA public TO kera_reader;
GRANT SELECT (end_user, model, "startTime", spend, prompt_tokens, completion_tokens)
  ON "LiteLLM_SpendLogs" TO kera_reader;`

export type StepState = 'done' | 'current' | 'todo'

/**
 * Where the admin is: 1 find the URL, 2 read-only user, 3 connect and test, 4 name people.
 * A URL counts once it is stored or typed; step 3 is done by a passed test, or by a saved
 * source and URL that no test on this visit has failed.
 */
export function setupSteps(s: { litellm: boolean; stored: boolean; typed: boolean; test: TestState }): { steps: StepState[]; connected: boolean } {
  const hasUrl = s.stored || s.typed
  const tested = s.test?.state === 'done' ? s.test.r.ok : undefined
  const connected = tested === true || (tested === undefined && s.litellm && s.stored && !s.typed)
  if (!hasUrl) return { steps: ['current', 'todo', 'todo', 'todo'], connected: false }
  if (!connected) return { steps: ['done', 'done', 'current', 'todo'], connected }
  return { steps: ['done', 'done', 'done', 'current'], connected }
}

export function SpendSourceTab() {
  const test = useSettingsTest('/api/v1/configs/spend/test')
  const body = (d: Draft) => (d.changed(DSN) ? { dsn: String(d.get(DSN) ?? '') } : {})
  return (
    <SettingsForm
      sections={[
        {
          title: 'Spend source',
          icon: Wallet,
          hint: (
            <>
              <Link to="/admin/spend" className="font-medium text-accent underline-offset-2 hover:underline dark:text-accent-bright">
                Admin &gt; Spend
              </Link>{' '}
              reads LiteLLM&apos;s spend log, read only.
            </>
          ),
          fields: [
            { key: KIND, kind: { select: [['', 'Off'], [LITELLM, 'LiteLLM database (Postgres)']] }, label: 'Source', icon: Database, hint: 'Where the spend figures come from.' },
            { key: DSN, kind: 'secret', label: 'Database URL', icon: KeyRound, hint: 'Write-only: the stored URL is never shown again.', when: (d) => d.get(KIND) === LITELLM },
          ],
          footer: (d) =>
            d.get(KIND) === LITELLM ? (
              <TestConnection test={test} body={() => body(d)} />
            ) : (
              <p className="border-t border-line px-5 py-3 text-sm text-muted">Off: Admin &gt; Spend shows nothing. Choose LiteLLM database to connect one.</p>
            ),
        },
      ]}
    >
      {(d) => <Setup d={d} test={test.state} />}
    </SettingsForm>
  )
}

function Setup({ d, test }: { d: Draft; test: TestState }) {
  const s = d.settings?.get(DSN)
  const typed = d.changed(DSN) && String(d.get(DSN) ?? '') !== ''
  const { steps, connected } = setupSteps({ litellm: d.get(KIND) === LITELLM, stored: !!s?.set && !(d.changed(DSN) && d.get(DSN) === ''), typed, test })
  const failed = test?.state === 'done' && !test.r.ok
  // open while there is work to do; the admin's own toggle wins until the next test
  const [open, setOpen] = useState<boolean | null>(null)
  useEffect(() => setOpen(null), [test])
  const panelId = useId()
  const isOpen = open ?? !connected
  const status = failed
    ? { tone: 'red', text: 'Connection failed' }
    : test?.state === 'done'
      ? { tone: 'green', text: typed ? 'Connected: save to use it' : 'Connected' }
      : connected
        ? { tone: 'green', text: 'Configured: URL stored' }
        : steps[0] === 'current'
          ? { tone: 'amber', text: 'Not configured' }
          : { tone: 'amber', text: d.get(KIND) === LITELLM ? 'Not tested yet' : 'Source is Off' }
  const toneCls = {
    red: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
    green: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
    amber: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  }[status.tone]
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04)]" data-testid="spend-setup">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
        <h3 className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={isOpen}
            aria-controls={panelId}
            onClick={() => setOpen(!isOpen)}
            className="-mx-1 inline-flex items-center gap-2 rounded-md px-1 py-0.5 text-[15px] font-semibold tracking-tight outline-none hover:text-accent focus-visible:ring-3 focus-visible:ring-accent-soft"
            data-testid="spend-setup-toggle"
          >
            <ChevronDown size={16} className={cx('text-muted transition-transform', !isOpen && '-rotate-90')} aria-hidden />
            Set up in 4 steps
          </button>
        </h3>
        <span className={cx('rounded-full px-2.5 py-0.5 text-xs font-medium', toneCls)} data-testid="spend-status">
          {status.text}
        </span>
        {connected && (
          <Link to="/admin/spend" className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90" data-testid="open-spend">
            Open Spend <ArrowRight size={14} aria-hidden />
          </Link>
        )}
      </header>
      <ol id={panelId} hidden={!isOpen} className="border-t border-line px-5 py-4">
        <Step n={1} state={steps[0]} title="Find LiteLLM's database URL">
          <p>
            It is LiteLLM's <code className="text-xs">DATABASE_URL</code> setting (its environment, or the Postgres container it uses). The format:
          </p>
          <CopyChip text={URL_FORMAT} label="URL format" />
          <ul className="list-disc space-y-0.5 pl-5">
            <li>Use a host name Kera can reach: the Docker service name when both run in one Compose network, not localhost.</li>
            <li>
              Add <code className="text-xs">?sslmode=require</code> for a database on another machine.
            </li>
          </ul>
        </Step>
        <Step n={2} state={steps[1]} title="Recommended: a read-only user for Kera">
          <p>Kera only ever reads the spend log. Run this as a database owner, then use kera_reader and its password in the URL.</p>
          <CopyBlock text={READ_ONLY_SQL} label="SQL for a read-only user" />
        </Step>
        <Step n={3} state={steps[2]} title="Connect and test">
          <p>Choose LiteLLM database as the Source below, paste the URL into Database URL and press Test connection. Save when it passes.</p>
          {test?.state === 'done' && (
            <p className={cx('font-medium', test.r.ok ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400')} data-testid="step-test-result">
              {test.r.ok ? 'Passed: ' : 'Failed: '}
              {testLine(test.r)}
            </p>
          )}
        </Step>
        <Step n={4} state={steps[3]} title="Optional: show people instead of ids" last>
          <p>
            Forward each user's email in this header: <Link to="/admin/settings/connections" className="font-medium text-accent underline-offset-2 hover:underline dark:text-accent-bright">Settings &gt; Connections</Link>, your LiteLLM connection, Forward the user as headers.
          </p>
          <CopyChip text={HEADER} label="header name" />
        </Step>
      </ol>
    </section>
  )
}

const stateText: Record<StepState, string> = { done: 'done', current: 'next', todo: 'to do' }

function Step({ n, state, title, last, children }: { n: number; state: StepState; title: string; last?: boolean; children: ReactNode }) {
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0" data-testid={`step-${n}`} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
      {!last && <span aria-hidden className={cx('absolute left-3.5 top-8 bottom-1 w-px', state === 'done' ? 'bg-accent/50' : 'bg-line')} />}
      <span
        aria-hidden
        className={cx(
          'grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold',
          state === 'done' && 'bg-accent text-white',
          state === 'current' && 'border-2 border-accent bg-accent-soft text-accent dark:text-accent-bright',
          state === 'todo' && 'border border-line bg-surface-2 text-muted',
        )}
      >
        {state === 'done' ? <Check size={14} strokeWidth={3} /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2 pt-0.5 text-sm text-muted">
        <h4 className={cx('font-medium', state === 'todo' ? 'text-muted' : 'text-fg')}>
          {title} <span className="sr-only">({stateText[state]})</span>
        </h4>
        {children}
      </div>
    </li>
  )
}

function CopyChip({ text, label }: { text: string; label: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-lg border border-line bg-surface-2/60 py-0.5 pl-2.5 pr-0.5">
      <code className="min-w-0 break-all text-xs text-fg">{text}</code>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        title={`Copy ${label}`}
        onClick={async () => (await copyText(text)) && toast('Copied')}
        className="grid size-7 shrink-0 place-items-center rounded-md text-muted hover:bg-surface hover:text-fg"
      >
        <Copy size={13} aria-hidden />
      </button>
    </span>
  )
}
