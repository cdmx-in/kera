// The "Get link" strip of the page panel: makes a link to the page on screen, and once there is one shows its address with
// Copy, Update link and Remove link. Anyone signed in to Kera can open the link; nothing here makes it public.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Link2, RefreshCw, Trash2 } from 'lucide-react'
import { copyText } from '@/lib/format'
import { toast } from '@/stores/toast'
import { Confirm } from '@/features/admin/ui'
import { linksKey, linkUrl, listLinks, publishPage, removePage, updatePage, type LinkSummary } from './links'
import { pageTitle } from './page'

const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-sm hover:bg-surface-2 disabled:opacity-50'

export async function copyLink(id: string) {
  const url = linkUrl(id)
  if (await copyText(url, `Link (copy it by hand): ${url}`)) toast('Link copied')
}

/**
 * `messageId`: the answer the page on screen is in. `lineage`: the answers that hold a version of this page (every
 * html block of the branch). A link belongs to the page, not to one version: the one made for any version is shown
 * on all of them (the answer on screen first, else the most recently changed), and Update link moves it to the version on screen.
 */
export function LinkBar({ chatId, messageId, lineage, code }: { chatId: string; messageId: string; lineage: string[]; code: string }) {
  const qc = useQueryClient()
  const key = linksKey(chatId)
  // always asked again when the panel opens: the link may have been removed from the page it opens (or another tab)
  const links = useQuery({ queryKey: key, queryFn: () => listLinks(chatId), staleTime: 0 })
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const link = links.data?.find((l) => l.message_id === messageId) ?? links.data?.find((l) => lineage.includes(l.message_id)) // newest first
  // the title the page has now; empty makes the server keep (or choose) one
  const title = pageTitle(code)

  const put = (l: LinkSummary) => qc.setQueryData<LinkSummary[]>(key, (old) => [l, ...(old ?? []).filter((x) => x.id !== l.id)])
  const run = async (what: () => Promise<void>) => {
    setBusy(true)
    try {
      await what()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  const get = () => run(async () => void put(await publishPage({ chat_id: chatId, message_id: messageId, title, content: code })))
  const update = () =>
    run(async () => {
      if (!link) return
      void put(await updatePage(link.id, { title, content: code }))
      toast('Link updated')
    })

  if (links.isPending) return null
  return (
    <div data-testid="artifact-link" className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-sm">
      {link ? (
        <>
          <input readOnly aria-label="Link" value={linkUrl(link.id)} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-[1_1_100%] rounded-lg border border-line bg-surface px-2 py-1 text-xs" />
          <button type="button" onClick={() => void copyLink(link.id)} className={btn}>
            <Copy size={14} /> Copy
          </button>
          <button type="button" disabled={busy} onClick={() => void update()} title="Make the link show the version on screen" className={btn}>
            <RefreshCw size={14} /> Update link
          </button>
          <button type="button" disabled={busy} onClick={() => setRemoving(true)} className={btn}>
            <Trash2 size={14} /> Remove link
          </button>
          <Confirm
            open={removing}
            title="Remove link?"
            confirmLabel="Remove link"
            body={<p>Anyone who has the link will see "not available". The page stays in this chat, and you can make a new link.</p>}
            onClose={() => setRemoving(false)}
            onConfirm={async () => {
              await removePage(link.id)
              qc.setQueryData<LinkSummary[]>(key, (old) => (old ?? []).filter((x) => x.id !== link.id))
            }}
          />
        </>
      ) : (
        <>
          <button type="button" disabled={busy} onClick={() => void get()} className={btn}>
            <Link2 size={14} /> Get link
          </button>
          <span className="text-xs text-muted">A link shows this version to anyone signed in to Kera.</span>
        </>
      )}
    </div>
  )
}
