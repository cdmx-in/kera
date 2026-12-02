// user_key tool servers: the person pastes a key of their own once. The dialog is
// mounted by the shell, so the menu or card that opens it may close and unmount.
import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { api } from '@/api/client'
import type { ToolServer } from '@/api/types'
import { Btn, inputCls } from '@/features/admin/ui'
import { seg } from '@/features/tools/ids'
import { uiConfig, type OAuthToolServerIntegration } from '@/lib/ui-config'
import { useComposer } from '@/stores/composer'
import { toast } from '@/stores/toast'
import { Dialog, DialogHeader } from '@/ui/Dialog'
import { LField, PasswordInput, noteId } from '@/ui/PasswordInput'

const useKeyDialog = create<{ server: ToolServer | null }>(() => ({ server: null }))

export const askForKey = (server: ToolServer) => useKeyDialog.setState({ server })

const integrationFor = (serverId: string): OAuthToolServerIntegration | undefined =>
  uiConfig().integrations.flatMap((i) => (i.kind === 'oauthToolServer' && i.toolServerId === serverId ? [i] : []))[0]

/** Stores the key. The app is switched on for the chat only if it is set to switch on by itself (auto_enable); else it stays off until the person ticks it. */
export async function saveKey(server: ToolServer, key: string): Promise<void> {
  await api(`/api/v1/tools/${seg(server.id)}/key`, { method: 'PUT', json: { key: key.trim() } })
  if (server.auto_enable || integrationFor(server.id)?.autoEnable) useComposer.getState().toggleTool(server.id, true)
}

function KeyForm({ server, onClose }: { server: ToolServer; onClose: () => void }) {
  const qc = useQueryClient()
  const [key, setKey] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const integration = integrationFor(server.id)
  const label = integration?.label ?? server.name
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await saveKey(server, key)
      await qc.invalidateQueries({ queryKey: ['tools'] })
      toast(`${label} connected`)
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)}>
      <DialogHeader title={`Connect ${label}`} onClose={onClose} />
      <div className="space-y-3 px-4 py-4">
        <LField id="tool-key" label={`Your ${label} key`} hint="Stored encrypted and used only for your own requests. Disconnect removes it." error={error}>
          <PasswordInput id="tool-key" value={key} onChange={setKey} autoComplete="new-password" invalid={!!error} describedBy={noteId('tool-key')} className={inputCls} testId="tool-key" />
        </LField>
        <div className="flex items-center gap-2">
          {integration?.keyUrl && (
            <a href={integration.keyUrl} target="_blank" rel="noreferrer" className="text-sm text-link underline" data-testid="key-url">
              Get a key
            </a>
          )}
          <span className="flex-1" />
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn type="submit" variant="primary" disabled={busy || !key.trim()} data-testid="tool-key-save">
            {busy ? 'Checking…' : 'Connect'}
          </Btn>
        </div>
      </div>
    </form>
  )
}

export function KeyDialog() {
  const server = useKeyDialog((s) => s.server)
  const close = () => useKeyDialog.setState({ server: null })
  return (
    <Dialog open={!!server} onClose={close} label="Connect with your key" testId="key-dialog" className="w-[min(28rem,calc(100vw-2rem))]">
      {server && <KeyForm key={server.id} server={server} onClose={close} />}
    </Dialog>
  )
}
