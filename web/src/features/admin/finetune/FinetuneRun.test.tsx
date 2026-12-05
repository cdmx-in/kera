// The job page and the list, one status at a time. Static markup, with the data the page would have fetched.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Model } from '@/api/types'
import { CommandBox } from './CommandBox'
import { FinetunePage } from './Finetune'
import { deleteNote, eventsKey, JOBS, NODES, STATUS_WORD, type EventItem, type Events, type Job, type NewInfo, type Status } from './finetune'
import { LossCurve } from './LossCurve'
import { ScoreBar, TrainerBadge } from './FinetuneRun'
import { Demo, Wire } from './Picture'
import { Timeline } from './Timeline'
import { DELETE_BODY } from './help'

vi.mock('@/ui/Select', () => import('@/ui/selectMock'))

// what the backend would hand out once, on create or on a new token
const MOCK_COMMAND = 'docker run --rm --gpus all -e KERA_URL=https://kera.example -e KERA_JOB=j1 -e KERA_TOKEN=tok_mock_123 ghcr.io/cdmx-in/kera-trainer:v1.12.0'

const info = { students: [{ id: 'small', name: 'Small 1B', hf_id: 'o/s', ollama_base: 's:1b', params_b: 1, vram_gb: 8, note: '' }], presets: [], kera_url: '', trainer_image: '', min_examples: 200, override_phrase: 'p' } satisfies NewInfo
const job = (o: Partial<Job> = {}): Job => ({
  id: 'j1', name: 'Support, Small 1B', status: 'training', phase: 'train', distill_job_id: 'd1', distill_job_name: 'Support answers', student: 'small', preset: 'balanced', where: 'remote', locality: 'public', private_override: false,
  examples: { train: 270, val: 30 }, blocked: 0, assistant_id: 'assistant', eval_set_id: 'set1', trainer: { connected: true, gpu: 'NVIDIA RTX 4090', vram_gb: 24, last_seen: new Date().toISOString() },
  step: 40, total_steps: 100, loss: 1.234, eta_seconds: 600, model_name: '', adapter_only: true, verdict: '', scores: { base: null, tuned: null, n: 0 }, eval_run_ids: { base: '', tuned: '' }, error: '',
  created_by: 'u', created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:05:00Z', ...o,
})
const ev = (n: number, step: number, loss: number | null, o: Partial<EventItem> = {}): EventItem => ({ n, at: `2026-12-05T10:${String(n).padStart(2, '0')}:00Z`, phase: 'train', step, total_steps: 100, loss, lr: 0.0002, message: '', ...o })
const events: Events = { items: [ev(1, 10, 2.4), ev(2, 20, 1.9), ev(3, 40, 1.234)], next: 3 }
const models = [{ id: 'assistant', name: 'Support assistant', local: true }] as unknown as Model[]

function render(j: Job, o: { sub?: string; state?: unknown; events?: Events } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['models'], models)
  qc.setQueryData([...JOBS, 'new'], info)
  qc.setQueryData([...JOBS, 'j1'], j)
  qc.setQueryData(eventsKey('j1'), o.events ?? events)
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[{ pathname: '/admin/finetune/j1', state: o.state }]}>
        <FinetunePage sub={o.sub ?? 'j1'} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
const has = (h: string, id: string) => h.includes(`data-testid="${id}"`)
const ready = (o: Partial<Job> = {}) => job({ status: 'ready', phase: 'evaluate', step: 100, model_name: 'kera-support-1', verdict: 'better', scores: { base: 50, tuned: 62, n: 12, ci_base: [42, 58], ci_tuned: [54, 70] }, ...o })

describe('waiting for the trainer', () => {
  const w = job({ status: 'waiting', phase: '', step: 0, total_steps: 0, loss: null, eta_seconds: null, trainer: { connected: false, gpu: '', vram_gb: 0, last_seen: null } })
  it('shows the command once, with copy, a way to make a new one, and the animated wait', () => {
    const h = render(w, { state: { command: MOCK_COMMAND } })
    expect(has(h, 'waiting')).toBe(true)
    expect(text(h)).toContain(MOCK_COMMAND)
    expect(has(h, 'copy-command')).toBe(true)
    expect(has(h, 'new-command')).toBe(true)
    expect(text(h)).toContain('Show a new command')
    expect(h).toMatch(/data-testid="wire"[^>]*data-state="waiting"|data-state="waiting"[^>]*data-testid="wire"/)
    expect(h).toContain('distill-ring')
    expect(text(h)).toContain('Waiting for the trainer to connect')
    // no training card, no curve before it starts
    expect(has(h, 'loss-curve')).toBe(false)
    expect(has(h, 'train-stats')).toBe(false)
    expect(has(h, 'cancel-job')).toBe(true)
    expect(has(h, 'delete-job')).toBe(false)
  })
  it('after a reload the command is gone and only a new one can be made', () => {
    const h = render(w)
    expect(h).not.toContain('tok_mock')
    expect(has(h, 'command')).toBe(false)
    expect(has(h, 'copy-command')).toBe(false)
    expect(text(h)).toContain('The command is not shown again')
    expect(has(h, 'new-command')).toBe(true)
  })
  it('the cost hint and the data note are there, with no price table', () => {
    const t = text(render(w))
    expect(t).toContain('billed by the hour')
    expect(t).toContain('The examples leave this server')
    expect(t).not.toMatch(/[$€£]\s?\d/)
  })
  it('the first phase waits, and the status is said in a polite live region', () => {
    const h = render(w)
    expect(h).toMatch(/data-testid="node-prepare"[^>]*data-state="active"/)
    expect(text(h)).toContain('Waiting for the trainer')
    expect(h).toMatch(/role="status" aria-live="polite"[^>]*data-testid="status-text"|data-testid="status-text"[^>]*aria-live="polite"/)
  })
})

describe('a job in progress', () => {
  const h = render(job())
  it('shows the trainer badge with the GPU and its memory', () => {
    expect(has(h, 'trainer-badge')).toBe(true)
    expect(text(h)).toContain('Trainer connected: NVIDIA RTX 4090, 24 GB')
    expect(h).toContain('motion-safe:animate-beacon')
  })
  it('shows step x of y, the loss, the ETA and the examples', () => {
    expect(h).toMatch(/role="progressbar"[^>]*aria-valuenow="40"/)
    expect(text(h)).toContain('Training: step 40 of 100.')
    expect(h).toMatch(/data-testid="stat-step">40</)
    expect(h).toMatch(/data-testid="stat-loss">1\.23</)
    expect(h).toMatch(/data-testid="stat-eta">about 10 minutes left</)
    expect(h).toMatch(/data-testid="stat-examples">270</)
  })
  it('draws the curve from the events, with a draw-in line and a dot on the newest point', () => {
    expect(has(h, 'loss-curve')).toBe(true)
    expect(h).toContain('data-points="3"')
    expect(h).toMatch(/<polyline points="[^"]+" pathLength="1"[^>]*class="ft-draw stroke-accent"/)
    expect(h).toContain('The loss fell from 2.40 to 1.23 by step 40 of 100.')
    expect(h).toContain('distill-ring')
  })
  it('puts the active node on Train and offers Cancel, not Deploy or Delete', () => {
    expect(h).toMatch(/data-testid="node-train"[^>]*data-state="active"/)
    expect(h).toMatch(/data-testid="node-prepare"[^>]*data-state="done"/)
    expect(has(h, 'cancel-job')).toBe(true)
    expect(has(h, 'deploy-job')).toBe(false)
    expect(has(h, 'delete-job')).toBe(false)
  })
  it('warns when the trainer has gone quiet', () => {
    const quiet = render(job({ trainer: { connected: true, gpu: 'g', vram_gb: 24, last_seen: new Date(Date.now() - 600_000).toISOString() } }))
    expect(has(quiet, 'silent-note')).toBe(true)
    expect(has(h, 'silent-note')).toBe(false)
  })
  it('names what Kera is doing in the status sentence', () => {
    expect(text(render(job({ status: 'registering', phase: 'register' }), { events: { items: [ev(4, 100, 1, { phase: 'register', message: 'pulling base model' })], next: 4 } }))).toContain('pulling base model')
  })
  it('names the left-out questions, and the private override that was typed', () => {
    const t = text(render(job({ blocked: 3, locality: 'private', private_override: true })))
    expect(t).toContain('3 kept questions were left out')
    expect(t).toContain('sent to a rented machine on purpose')
    expect(has(render(job({ private_override: true })), 'override-note')).toBe(true)
    expect(has(h, 'override-note')).toBe(false)
    expect(has(h, 'blocked-note')).toBe(false)
  })
})

describe('every status renders', () => {
  it('has its word, the phase timeline and a status sentence', () => {
    for (const s of Object.keys(STATUS_WORD) as Status[]) {
      const h = render(job({ status: s, phase: s === 'training' ? 'train' : '', error: s === 'failed' ? 'boom' : '', verdict: s === 'ready' || s === 'deployed' ? 'better' : '' }))
      expect(text(h)).toContain(STATUS_WORD[s])
      expect(has(h, 'timeline')).toBe(true)
      expect(has(h, 'status-text')).toBe(true)
    }
  })
  it('a failed job shows its error, what to try and a way on, and can be deleted', () => {
    const h = render(job({ status: 'failed', phase: 'train', error: 'CUDA out of memory' }))
    expect(has(h, 'job-error')).toBe(true)
    expect(h).toContain('role="alert"')
    expect(text(h)).toContain('CUDA out of memory')
    expect(text(h)).toContain('What to try')
    expect(text(h)).toContain('ran out of memory')
    expect(text(h)).toContain('Start a new fine-tune')
    expect(h).toMatch(/data-testid="node-train"[^>]*data-state="stopped"/)
    expect(has(h, 'delete-job')).toBe(true)
    expect(has(h, 'cancel-job')).toBe(false)
    expect(text(render(job({ status: 'failed', error: '' })))).toContain('No reason was given.')
  })
  it('a cancelled job says to check a rented machine, and can be deleted', () => {
    const h = render(job({ status: 'cancelled' }))
    expect(has(h, 'cancelled-note')).toBe(true)
    expect(text(h)).toContain('it bills until it is shut down')
    expect(has(h, 'delete-job')).toBe(true)
  })
  it('uploading, registering and evaluating put the active node on their own phase', () => {
    expect(render(job({ status: 'uploading', phase: 'upload' }))).toMatch(/data-testid="node-upload"[^>]*data-state="active"/)
    expect(render(job({ status: 'registering', phase: 'register' }))).toMatch(/data-testid="node-register"[^>]*data-state="active"/)
    expect(render(job({ status: 'evaluating', phase: 'evaluate' }))).toMatch(/data-testid="node-evaluate"[^>]*data-state="active"/)
    expect(has(render(job({ status: 'evaluating', phase: 'evaluate' })), 'cancel-job')).toBe(true)
  })
})

describe('a job that is ready', () => {
  it('shows both scores with their ranges, the verdict in words and a Deploy button', () => {
    const h = render(ready())
    const t = text(h)
    expect(has(h, 'result')).toBe(true)
    expect(has(h, 'score-base') && has(h, 'score-tuned')).toBe(true)
    expect(t).toContain('The assistant as it is')
    expect(t).toContain('With the tuned model')
    expect(t).toContain('(range 42 to 58)')
    expect(t).toContain('(range 54 to 70)')
    expect(h).toMatch(/aria-label="With the tuned model: 62 out of 100, range 54 to 70"/)
    expect(h).toMatch(/class="ft-grow [^"]*" style="width:62%"/)
    expect(h).toMatch(/data-verdict="better"/)
    expect(t).toContain('Better +12')
    expect(t).toContain('good sign, not a promise')
    expect(t).toContain('The two ranges overlap')
    expect(has(h, 'deploy-result')).toBe(true)
    expect(has(h, 'deploy-job')).toBe(true)
    expect(t).toContain('Nothing is live until you press Deploy')
    expect(h).toMatch(/data-testid="node-deploy"[^>]*data-state="active"/)
    expect(t).toContain('Waiting for you')
  })
  it("says can't tell and worse in their own words, and never calls them better", () => {
    const c = text(render(ready({ verdict: 'cant_tell', scores: { base: 50, tuned: 52, n: 12 } })))
    expect(c).toContain("Can't tell")
    expect(c).toContain('too small to tell from chance')
    expect(c).not.toContain('Better')
    const w = text(render(ready({ verdict: 'worse', scores: { base: 60, tuned: 50, n: 12 } })))
    expect(w).toContain('Worse -10')
    expect(w).toContain('10 points lower')
  })
  it('a deployed job says where the model is and has no Deploy button', () => {
    const h = render(ready({ status: 'deployed' }))
    expect(has(h, 'deployed-note')).toBe(true)
    expect(text(h)).toContain('kera-support-1')
    expect(text(h)).toContain('never on a hosted one')
    expect(has(h, 'deploy-job')).toBe(false)
    expect(has(h, 'delete-job')).toBe(true)
    expect(Object.values(NODES).length).toBe(6)
  })
})

describe('the phase message and re-evaluating', () => {
  it('shows the job message while registering and evaluating, over a stale event message', () => {
    const stale: Events = { items: [ev(4, 100, 1, { phase: 'upload', message: 'chunk 3 of 3' })], next: 4 }
    const r = text(render(job({ status: 'registering', phase: 'register', message: 'Pulling the base model' }), { events: stale }))
    expect(r).toContain('Pulling the base model')
    expect(r).not.toContain('chunk 3 of 3')
    expect(text(render(job({ status: 'evaluating', phase: 'evaluate', message: 'Question 5 of 12' })))).toContain('Question 5 of 12')
    expect(text(render(job({ status: 'training', message: 'Merging the adapter' })))).toContain('Merging the adapter')
  })
  it('keeps showing the last known step during a heartbeat-only stretch', () => {
    const h = render(job({ status: 'training', phase: 'export', step: 100, total_steps: 100, message: 'Converting' }))
    expect(text(h)).toContain('Training: step 100 of 100.')
    expect(h).toMatch(/data-testid="node-train"[^>]*data-state="active"/)
  })
  it('offers Re-evaluate on a ready job and on a failed one that holds its model, not otherwise', () => {
    expect(has(render(ready()), 'reevaluate-job')).toBe(true)
    expect(text(render(ready()))).toContain('Re-evaluate')
    const f = render(job({ status: 'failed', phase: 'evaluate', model_name: 'kera-support-1', error: 'the eval set has no test split' }))
    expect(has(f, 'reevaluate-job')).toBe(true)
    expect(has(f, 'registered-note')).toBe(true)
    expect(text(f)).toContain('training is not lost')
    expect(has(render(job({ status: 'failed', error: 'boom' })), 'reevaluate-job')).toBe(false)
    expect(has(render(ready({ status: 'deployed' })), 'reevaluate-job')).toBe(false)
    expect(has(render(job()), 'reevaluate-job')).toBe(false)
    // nothing to show before it is pressed
    expect(has(render(ready()), 'reeval-error')).toBe(false)
  })
  it('a ready job with a score that fell is not called better in words', () => {
    const t = text(render(ready({ verdict: 'worse', scores: { base: 60, tuned: 53, n: 12, ci_base: [50, 70], ci_tuned: [43, 63] } })))
    expect(t).toContain('7 points lower')
    expect(t).not.toContain('points higher')
    expect(t).toContain('Worse -7')
  })
})

describe('round 2 of the job page', () => {
  it('says just "connected" before a GPU is reported', () => {
    const t = text(render(job({ trainer: { connected: true, gpu: '', vram_gb: 0, last_seen: new Date().toISOString() } })))
    expect(t).toContain('Trainer connected')
    expect(t).not.toContain('a GPU')
    expect(t).not.toContain('Trainer connected:')
  })
  it('puts the job name in a heading that can take focus', () => {
    expect(render(job())).toMatch(/<h2[^>]*tabindex="-1"[^>]*data-job-title[^>]*>Support, Small 1B</)
  })
  it('a deployed job says admins can use it and where to give others access', () => {
    const h = render(ready({ status: 'deployed' }))
    const t = text(h)
    expect(t).toContain('available to admins now')
    expect(t).toContain('Other people cannot use it until you give them, or a group, access')
    expect(h).toContain('href="/admin/settings/models"')
    expect(t).not.toContain('visible in the model list')
  })
  it('after a trainer restart only the new run is drawn', () => {
    const e: Events = { items: [ev(1, 10, 3), ev(2, 90, 1.5), ev(3, 5, 3.1), ev(4, 20, 2.4)], next: 4 }
    const h = render(job({ step: 20, total_steps: 100 }), { events: e })
    expect(h).toContain('data-points="2"')
    expect(text(h)).toContain('The loss fell from 3.10 to 2.40 by step 20 of 100.')
    expect(text(h)).toContain('Training: step 20 of 100.')
  })
})

describe('an untested ready job and deleting', () => {
  const untestedJob = () => ready({ verdict: '', scores: { base: null, tuned: null, n: 0 } })
  it('offers Re-evaluate, not Deploy, and says it was not tested', () => {
    const h = render(untestedJob())
    expect(has(h, 'deploy-job')).toBe(false)
    expect(has(h, 'deploy-result')).toBe(false)
    expect(has(h, 'reevaluate-job')).toBe(true)
    expect(has(h, 'untested-note')).toBe(true)
    expect(text(h)).toContain('was not tested')
    expect(text(h)).toContain('The model is added but has not been tested')
    expect(text(h)).not.toContain('Nothing is live until you press Deploy')
    // the node for Deploy is still waiting, but nothing says the test found anything
    expect(text(h)).not.toContain('found the tuned model better')
  })
  it('a tested ready job still offers both', () => {
    const h = render(ready())
    expect(has(h, 'deploy-job') && has(h, 'deploy-result') && has(h, 'reevaluate-job')).toBe(true)
    expect(has(h, 'untested-note')).toBe(false)
  })
  it('the delete dialog says a model that was never deployed goes from the model server too', () => {
    expect(DELETE_BODY).toContain('A model that was never deployed is removed from the model server too.')
    expect(DELETE_BODY).toContain('A model already deployed stays.')
  })
  it('hands the note of a delete to the admin, and nothing when there is none', () => {
    expect(deleteNote({ ok: true, note: ' The model server was not reachable: remove kera-x-1 by hand. ' })).toBe('The model server was not reachable: remove kera-x-1 by hand.')
    expect(deleteNote({ ok: true })).toBe('')
    expect(deleteNote(undefined)).toBe('')
    expect(deleteNote(null)).toBe('')
  })
})

describe('the status badge of a ready job', () => {
  const list = (jobs: Job[]) => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    qc.setQueryData(JOBS, jobs)
    qc.setQueryData([...JOBS, 'new'], info)
    return renderToStaticMarkup(<QueryClientProvider client={qc}><MemoryRouter><FinetunePage /></MemoryRouter></QueryClientProvider>)
  }
  it('says Not tested on the job page and in the list when there is no verdict, and Ready to deploy only with one', () => {
    const none = ready({ verdict: '', scores: { base: null, tuned: null, n: 0 } })
    const pill = (h: string) => text(h.match(/<span[^>]*data-testid="job-status"[^>]*>.*?<\/span>/)![0]).trim()
    expect(pill(render(none))).toBe('Not tested')
    expect(pill(list([none]))).toBe('Not tested')
    expect(pill(render(ready()))).toBe('Ready to deploy')
    expect(pill(list([ready()]))).toBe('Ready to deploy')
    expect(text(render(none))).not.toContain('Ready to deploy')
  })
})

describe('the last small round', () => {
  const untestedJob = () => ready({ verdict: '', scores: { base: null, tuned: null, n: 0 } })
  it('an untested ready job reads Not tested in the timeline, with Re-evaluate as the main action', () => {
    const h = render(untestedJob())
    expect(h).toMatch(/data-testid="node-evaluate"[^>]*data-state="untested"/)
    expect(text(h)).toContain('Not tested')
    expect(h).toMatch(/data-testid="node-deploy"[^>]*data-state="todo"/)
    expect(h).toMatch(/class="[^"]*bg-accent[^"]*"[^>]*data-testid="reevaluate-job"|data-testid="reevaluate-job"[^>]*class="[^"]*bg-accent/)
    // the headline no longer says the test is finished
    expect(text(h)).toContain('has not been tested')
    expect(text(h)).not.toContain('The test is finished')
    expect(has(h, 'deploy-job')).toBe(false)
    expect(text(h)).not.toContain('Evaluate Done')
  })
  it('a tested ready job keeps Evaluate done and Re-evaluate as a plain button', () => {
    const h = render(ready())
    expect(h).toMatch(/data-testid="node-evaluate"[^>]*data-state="done"/)
    expect(h).not.toMatch(/bg-accent[^>]*data-testid="reevaluate-job"/)
  })
  it('the title and the buttons stack below lg (the admin sidebar takes a quarter of the width), so the title wraps normally', () => {
    const h = render(ready())
    expect(h).toMatch(/<div class="flex flex-col gap-3 lg:flex-row lg:items-center"><h2/)
    expect(h).toMatch(/<h2[^>]*class="min-w-0 [^"]*lg:flex-1"/)
    expect(h).toMatch(/<div class="flex flex-wrap items-center gap-2" data-testid="actions">/)
  })
  it('a disk-full message is a warning with an icon and words, not small grey text', () => {
    const msg = 'Waiting for free disk space on this server (need 12 GiB)'
    const h = render(job({ status: 'uploading', phase: 'upload', message: msg }))
    expect(has(h, 'disk-note')).toBe(true)
    expect(h).toContain('role="alert"')
    expect(text(h)).toContain('Waiting for disk space.')
    expect(text(h)).toContain('need 12 GiB).')
    expect(has(h, 'phase-message')).toBe(false)
    // any other message stays quiet
    const q = render(job({ status: 'registering', phase: 'register', message: 'Pulling the base model' }))
    expect(has(q, 'disk-note')).toBe(false)
    expect(has(q, 'phase-message')).toBe(true)
    expect(text(q)).toContain('Pulling the base model.')
  })
  it('a failed job shows the server error as a sentence, and the disk hint only for a disk error', () => {
    const sha = text(render(job({ status: 'failed', error: 'bad_artifact: sha256 mismatch' })))
    expect(sha).toContain('damaged on its way')
    expect(sha).not.toContain('free disk space')
    const disk = text(render(job({ status: 'failed', error: 'no space left on device' })))
    expect(disk).toContain('free disk space')
  })
})

describe('the pieces', () => {
  it('the command box shows the mocked command with copy and a new one, and a warning that it is a secret', () => {
    const h = renderToStaticMarkup(<CommandBox command={MOCK_COMMAND} canRotate connected={false} onRotate={async () => {}} />)
    expect(h).toContain(MOCK_COMMAND)
    expect(h).toMatch(/<pre[^>]*tabindex="0"[^>]*data-testid="command"|<pre[^>]*data-testid="command"/)
    expect(h).toContain('Copy the command')
    expect(h).toContain('Show a new command')
    expect(h).toContain('Treat it like a password')
    expect(h).toContain('break-all')
  })
  it('the command box leaves the command out when it is not held, and hides the new-command button when the job cannot rotate', () => {
    const h = renderToStaticMarkup(<CommandBox canRotate={false} connected={false} onRotate={async () => {}} />)
    expect(h).not.toContain('docker run')
    expect(h).not.toContain('Copy the command')
    expect(h).not.toContain('Show a new command')
  })
  it('the trainer badge says so in words when none is connected, and nothing for an ended job that never connected', () => {
    const none = { connected: false, gpu: '', vram_gb: 0, last_seen: null }
    expect(text(renderToStaticMarkup(<TrainerBadge job={{ status: 'waiting', trainer: none }} />))).toContain('No trainer connected')
    expect(renderToStaticMarkup(<TrainerBadge job={{ status: 'cancelled', trainer: none }} />)).toBe('')
  })
  it('the timeline has six phases, in order, each with its state in words', () => {
    const h = renderToStaticMarkup(<Timeline job={{ status: 'evaluating', phase: 'evaluate', verdict: '' }} />)
    const order = ['Prepare', 'Train', 'Upload', 'Register', 'Evaluate', 'Deploy'].map((w) => h.indexOf(`>${w}<`))
    expect(order.every((i) => i > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(h.match(/ft-glow/g)).toHaveLength(1)
    expect(h).toContain('aria-current="step"')
    expect(text(h)).toContain('In progress')
    expect(text(h)).toContain('Not yet')
  })
  it('the curve has no polyline before the first loss, and says so', () => {
    const h = renderToStaticMarkup(<LossCurve events={[]} step={0} totalSteps={100} live={false} />)
    expect(h).not.toContain('<polyline')
    expect(h).toContain('data-points="0"')
    expect(text(h)).toContain('The curve appears when the first loss arrives')
  })
  it('a score bar clamps to the bar and names its score for a screen reader', () => {
    const h = renderToStaticMarkup(<ScoreBar label="X" score={140} tone="tuned" />)
    expect(h).toContain('width:100%')
    expect(h).toContain('aria-label="X: 140 out of 100"')
  })
  it('the pictures are drawn, and read out what they show', () => {
    expect(renderToStaticMarkup(<Wire state="connected" />)).toContain('distill-fly')
    expect(renderToStaticMarkup(<Wire state="connected" />)).toContain('ft-back')
    expect(renderToStaticMarkup(<Wire state="waiting" />)).not.toContain('distill-fly')
    expect(renderToStaticMarkup(<Wire state="waiting" />)).toContain('role="img"')
    expect(renderToStaticMarkup(<Demo />)).toContain('aria-hidden')
  })
})

describe('the list', () => {
  function list(jobs: Job[]) {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    qc.setQueryData(JOBS, jobs)
    qc.setQueryData([...JOBS, 'new'], info)
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <FinetunePage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  it('explains fine-tuning with a small loop and a way to start, when there are no jobs', () => {
    const h = list([])
    expect(has(h, 'finetune-empty')).toBe(true)
    expect(text(h)).toContain('Teach a small model to answer like a strong one')
    expect(text(h)).toContain('nothing goes live until you press Deploy')
    expect(text(h)).toContain('What do these words mean?')
    expect(h).toContain('distill-fly')
    expect(has(h, 'new-finetune')).toBe(true)
  })
  it('shows each job with its status, student, progress, locality and date, and links to it', () => {
    const t = text(list([job(), job({ id: 'j2', name: 'Older', status: 'failed', locality: 'private', step: 0, total_steps: 0 })]))
    for (const w of ['Support, Small 1B', 'Training', '40/100 (40%)', 'Small 1B', 'Public', 'Older', 'Failed', 'Private']) expect(t).toContain(w)
    expect(list([job()])).toContain('href="/admin/finetune/j1"')
  })
})
