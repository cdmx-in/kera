// Admin > Page links: every link to a page a model wrote, with who made it and who can open it, and a Revoke button.
// The list has no page text (the server sends none); opening a link shows the page as anyone would see it.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Link2Off, RefreshCw, Trash2 } from 'lucide-react'
import { api } from '@/api/client'
import { toast } from '@/stores/toast'
import { Empty } from '@/features/workspace/ui'
import { linkPath } from '@/features/chat/artifacts/links'
import { Badge, Btn, Card, Confirm, Loading, Page, tdCls, thCls } from './ui'
import { relative, when } from './settings/Integrations'

export interface PageLink {
  id: string
  title: string
  /** the owner's name, or their address when they have no name */
  owner: string
  visibility: 'signed_in' | 'public'
  created_at: string
  updated_at: string
}

export interface PageLinks {
  /** the setting artifacts.public right now */
  public_enabled: boolean
  /** there are more links than the list holds (the newest are shown) */
  truncated: boolean
  items: PageLink[]
}

const key = ['admin', 'page-links'] as const

/** Who can open the link right now: a public link needs sign-in while public links are off. */
export function Reach({ link, publicEnabled }: { link: PageLink; publicEnabled: boolean }) {
  if (link.visibility !== 'public') return <Badge>Signed in</Badge>
  return publicEnabled ? (
    <Badge tone="amber" title="Anyone with the address can open it, without signing in">
      Public
    </Badge>
  ) : (
    <Badge tone="grey" title="Marked public, but public links are switched off, so it needs sign-in">
      Public (off)
    </Badge>
  )
}

export function LinkRow({ link, publicEnabled, onRevoke }: { link: PageLink; publicEnabled: boolean; onRevoke: () => void }) {
  return (
    <tr data-testid={`page-link-${link.id}`}>
      <td className={tdCls + ' max-w-[18rem]'}>
        <a href={linkPath(link.id)} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 text-link underline" title="Open the page in a new tab">
          <span className="truncate">{link.title || 'Untitled page'}</span>
          <ExternalLink size={12} aria-hidden className="shrink-0" />
        </a>
      </td>
      <td className={tdCls + ' break-all'}>{link.owner}</td>
      <td className={tdCls}>
        <Reach link={link} publicEnabled={publicEnabled} />
      </td>
      <td className={tdCls + ' hidden whitespace-nowrap text-xs text-muted sm:table-cell'} title={when(link.updated_at)}>
        {relative(link.updated_at)}
      </td>
      <td className={tdCls + ' whitespace-nowrap text-right'}>
        <Btn variant="ghost" className="px-2 py-1 text-red-600 dark:text-red-400" aria-label={`Revoke ${link.title || 'untitled page'}`} onClick={onRevoke}>
          <Trash2 size={14} aria-hidden />
          <span className="text-xs">Revoke</span>
        </Btn>
      </td>
    </tr>
  )
}

export function LinksTable({ data, onRevoke }: { data: PageLinks; onRevoke: (l: PageLink) => void }) {
  if (data.items.length === 0)
    return (
      <Empty icon={Link2Off} title="No page links">
        When someone makes a link to a page in a chat, it is listed here.
      </Empty>
    )
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="page-links-table">
          <thead>
            <tr>
              <th className={thCls}>Page</th>
              <th className={thCls}>Owner</th>
              <th className={thCls}>Who can open it</th>
              <th className={thCls + ' hidden sm:table-cell'}>Updated</th>
              <th className={thCls + ' w-px'}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.items.map((l) => (
              <LinkRow key={l.id} link={l} publicEnabled={data.public_enabled} onRevoke={() => onRevoke(l)} />
            ))}
          </tbody>
        </table>
      </div>
      {data.truncated && <p className="border-t border-line px-4 py-2 text-xs text-muted">Only the {data.items.length} most recently changed links are listed.</p>}
    </>
  )
}

/** The note above the list: whether public links are on, and where to change it. */
export function PublicNote({ enabled }: { enabled: boolean }) {
  return (
    <p role="note" className="max-w-3xl text-[13px] text-muted">
      {enabled
        ? 'Public links are on: a link its owner made public opens for anyone who has the address, without signing in. Switch them off in Settings > Chat and every public link needs sign-in again at once; nothing is deleted.'
        : 'Public links are off: every link needs sign-in. A link its owner already made public stays marked so and opens for anyone again if you switch public links back on (Settings > Chat).'}
    </p>
  )
}

/** /admin/pages */
export function PageLinksPage() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: key, queryFn: () => api<PageLinks>('/api/v1/admin/artifacts'), staleTime: 0 })
  const [revoking, setRevoking] = useState<PageLink | null>(null)
  return (
    <Page>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-lg font-semibold">Page links</h2>
        <Btn variant="ghost" onClick={() => void q.refetch()} aria-label="Refresh">
          <RefreshCw size={14} />
        </Btn>
      </div>
      {q.data && <PublicNote enabled={q.data.public_enabled} />}
      <Card title="Links to pages">{q.data ? <LinksTable data={q.data} onRevoke={setRevoking} /> : <Loading q={q} />}</Card>
      <Confirm
        open={revoking !== null}
        title={`Revoke ${revoking?.title || 'this link'}?`}
        confirmLabel="Revoke"
        body={<p>Anyone who has the address will see &quot;not available&quot; from now on, including {revoking?.owner}. The page stays in their chat, and they can make a new link. The log records that you did this.</p>}
        onClose={() => setRevoking(null)}
        onConfirm={async () => {
          if (!revoking) return
          await api<boolean>(`/api/v1/artifacts/${encodeURIComponent(revoking.id)}`, { method: 'DELETE' })
          toast('Link revoked')
          await qc.invalidateQueries({ queryKey: key })
        }}
      />
    </Page>
  )
}
