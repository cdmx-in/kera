// oauthToolServer: a tool server the user connects themselves. With their own
// OAuth grant (e.g. a spreadsheet tool) Connect goes through the server's
// authorize route and comes back to /?tools=<toolServerId>; with a personal
// key (user_key) it opens the key dialog.
import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/api/client'
import { useModels, useTools } from '@/api/queries'
import type { ToolServer } from '@/api/types'
import { seg } from '@/features/tools/ids'
import type { OAuthToolServerIntegration } from '@/lib/ui-config'
import { iconFor } from '@/lib/icons'
import { useComposer } from '@/stores/composer'
import { toast } from '@/stores/toast'
import { MenuCheckItem, MenuItem } from '@/ui/Menu'
import { askForKey } from './key'

// The OAuth routes take the server's provider id (GET /api/v1/tools/), which
// usually equals the tool server id.
export const connectHref = (provider: string, next: string): string => `/oauth/clients/${seg(provider)}/authorize?next=${encodeURIComponent(next)}`

export function authorizeUrl(i: OAuthToolServerIntegration, provider = i.toolServerId): string {
  return connectHref(provider, `/?tools=${i.toolServerId}`)
}

/** The Connect (or Reconnect) control of an app: the provider's sign-in for OAuth, the key dialog for a personal key. */
export function ConnectApp({ server, next, className, testId, children }: { server: ToolServer; next: string; className: string; testId?: string; children: ReactNode }) {
  if (server.auth_type === 'user_key')
    return (
      <button type="button" onClick={() => askForKey(server)} className={className} data-testid={testId}>
        {children}
      </button>
    )
  return (
    <a href={connectHref(server.provider || server.id, next)} className={className} data-testid={testId}>
      {children}
    </a>
  )
}

export function useConnected(i: OAuthToolServerIntegration) {
  const tools = useTools()
  const server = tools.data?.find((t) => t.id === i.toolServerId)
  return { connected: !!server?.authenticated, server, provider: server?.provider || i.toolServerId, loading: tools.isPending }
}

export function OAuthPlusItem({ integration: i }: { integration: OAuthToolServerIntegration }) {
  const { connected, provider, server } = useConnected(i)
  const selected = useComposer((s) => s.toolIds.includes(i.toolServerId))
  const toggle = useComposer((s) => s.toggleTool)
  const { data: models } = useModels()
  const model = useComposer((s) => s.model)
  // the server skips local-only tools on hosted models; say so instead of failing silently
  const hostedOnly = !!server?.local_only && !models?.find((m) => m.id === model)?.local
  const Icon = iconFor(i.icon)
  if (connected)
    return (
      <MenuCheckItem checked={selected} onChange={(v) => toggle(i.toolServerId, v)} testId={`integration-${i.id}`}>
        <Icon size={15} /> {i.label} <span className="ml-auto pl-3 text-xs text-muted">{hostedOnly ? 'Local models only' : 'Connected'}</span>
      </MenuCheckItem>
    )
  return (
    <MenuItem onSelect={() => (server?.auth_type === 'user_key' ? askForKey(server) : location.assign(authorizeUrl(i, provider)))} testId={`integration-${i.id}`}>
      <Icon size={15} /> {i.label} <span className="ml-auto pl-3 text-xs text-accent">{server?.rejected ? 'Key rejected' : 'Connect'}</span>
    </MenuItem>
  )
}

export function OAuthSettingsRow({ integration: i }: { integration: OAuthToolServerIntegration }) {
  const { connected, server, provider, loading } = useConnected(i)
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const Icon = iconFor(i.icon)
  const disconnect = async () => {
    setBusy(true)
    try {
      await api(`/api/v1/oauth/clients/${seg(provider)}/session`, { method: 'DELETE' })
      useComposer.getState().toggleTool(i.toolServerId, false)
      await qc.invalidateQueries({ queryKey: ['tools'] })
      toast(`${i.label} disconnected`)
    } catch (e) {
      toast(`Could not disconnect: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="flex items-center gap-3 py-3">
      <Icon size={18} className="text-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{i.label}</p>
        <p className="text-xs text-muted">
          {loading ? 'Checking…' : connected ? (server?.connected_at ? `Connected since ${new Date(server.connected_at * 1000).toLocaleDateString()}` : 'Connected') : server?.rejected ? 'Your key was rejected (rotated, revoked or expired). Connect again with the new key.' : 'Not connected'}
          {connected && server?.error && '. Not answering right now.'}
        </p>
      </div>
      {connected ? (
        <button type="button" disabled={busy} onClick={disconnect} className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-surface-2 disabled:opacity-50">
          Disconnect
        </button>
      ) : (
        <ConnectApp server={server ?? { id: i.toolServerId, name: i.label }} next={`/?tools=${i.toolServerId}`} className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white">
          Connect
        </ConnectApp>
      )}
    </li>
  )
}
