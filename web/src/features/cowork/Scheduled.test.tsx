// Render checks for the Scheduled tab's share controls (static markup), and the share action the task page uses.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Me, Model } from '@/api/types'
import Scheduled, { schedulesKey } from './Scheduled'
import type { Schedule } from './lib'

const api = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ share_id: 'abc' }))
vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: (...a: unknown[]) => api(...a) }))

const job = (over: Partial<Schedule> = {}): Schedule => ({
  id: 'j1', title: 'Nightly', model_id: 'm1', tool_ids: [], features: null, frequency: 'daily', at_minute: 120, weekday: 1, window_start: 0, window_end: 0, timezone: 'Asia/Kolkata', enabled: true,
  next_run_at: 2e9, last_run_at: 1e9, last_chat_id: 'c1', last_status: 'done', last_error: '', share_runs: false, last_share_id: null, ...over,
})
const render = (jobs: Schedule[]) => {
  const qc = new QueryClient()
  qc.setQueryData(['me'], { id: 'u1', role: 'user' } as Me)
  qc.setQueryData(['models'], [{ id: 'm1', name: 'Local' }] as Model[])
  qc.setQueryData(schedulesKey(false), jobs)
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <Scheduled />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Scheduled share controls', () => {
  it('shows Copy share link only for a task that shares its runs and has a snapshot', () => {
    expect(render([job()])).not.toContain('copy-share-link')
    expect(render([job({ share_runs: true, last_share_id: 's1' })])).toContain('data-testid="copy-share-link"')
  })
  it('says the link comes after the next run when sharing is on but nothing is shared yet', () => {
    const h = render([job({ share_runs: true })])
    expect(h).toContain('data-testid="share-pending"')
    expect(h).not.toContain('copy-share-link')
    expect(render([job()])).not.toContain('share-pending')
  })
})

describe('Scheduled hours', () => {
  it('shows the hours of an hourly task that has them, and only then', () => {
    expect(render([job({ frequency: 'hourly', at_minute: 5 })])).not.toContain('schedule-window')
    expect(render([job({ frequency: 'hourly', at_minute: 5, window_start: 1320, window_end: 360 })])).toMatch(/data-testid="schedule-window"[^>]*>Only 22:00 to 06:00</)
  })
})

describe('shareChat (the task page Share button)', () => {
  it('posts to the chat share route', async () => {
    const { shareChat } = await import('@/features/chat/actions')
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
    vi.stubGlobal('location', { origin: 'https://k.test' })
    await shareChat('chat1')
    expect(api).toHaveBeenCalledWith('/api/v1/chats/chat1/share', { method: 'POST' })
  })
})
