// The "Get link" strip of the page panel: makes a link to the page on screen, and once there is one shows its address with
// Copy, Update link and Remove link. Anyone signed in to Kera can open the link. While an admin allows public links
// (the setting artifacts.public) the owner can also open it to anyone who has the address, after a warning.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Link2, RefreshCw, Trash2 } from 'lucide-react'
import { copyText } from '@/lib/format'
import { toast } from '@/stores/toast'
import { Switch } from '@/ui/misc'
import { Confirm } from '@/features/admin/ui'
import { linksKey, linkUrl, listLinks, publicLinksOn, publishPage, removePage, setVisibility, updatePage, type LinkSummary, type Visibility } from './links'
import { pageTitle } from './page'

const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-sm hover:bg-surface-2 disabled:opacity-50'

export async function copyLink(id: string) {
  const url = linkUrl(id)
  if (await copyText(url, `Link (copy it by hand): ${url}`)) toast('Link copied')
}

/** What the owner is told before a page is opened to people who are not signed in. */
export function PublicWarning() {
  return (
    <div className="space-y-2">
      <p>
        <strong>Anyone who has the link can open this page without signing in</strong>, including people outside your company, and the link can be passed on. Do not put anything private on it.
      </p>
      <p>The page shows a note that it was made with AI and cannot load anything from the internet, but a page can still look like a sign-in form. Never ask anyone for a password on it.</p>
      <p>You can switch it off at any time, and an administrator can take any link down.</p>
    </div>
  )
}

/**
 * Who can open the link. The switch is there only while an admin allows public links; a link that is already public when
 * they are off says so instead (it needs sign-in until they are on again) and can still be closed.
 */
export function Reach({ visibility, allowed, busy, onChange }: { visibility: Visibility; allowed: boolean; busy: boolean; onChange: (v: Visibility) => Promise<void> }) {
  const [asking, setAsking] = useState(false)
  const open = visibility === 'public'
  if (!allowed && !open) return null
  return (
    <div data-testid="artifact-reach" className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      {allowed ? (
        <>
          <Switch checked={open} disabled={busy} label="Anyone with the link" testId="artifact-public" onChange={(on) => (on ? setAsking(true) : void onChange('signed_in'))} />
          <span className="font-medium">Anyone with the link</span>
          <span className="text-muted">{open ? 'Opens without signing in.' : 'Off: only people signed in to Kera can open it.'}</span>
        </>
      ) : (
        <>
          <span role="note" className="text-muted">
            This link is public, but public links are switched off by an administrator, so it opens for people signed in to Kera only.
          </span>
          <button type="button" disabled={busy} onClick={() => void onChange('signed_in')} className="text-link underline">
            Make it signed-in only
          </button>
        </>
      )}
      <Confirm open={asking} title="Open this page to everyone with the link?" confirmLabel="Make public" body={<PublicWarning />} onClose={() => setAsking(false)} onConfirm={() => onChange('public')} />
    </div>
  )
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
  const reach = (v: Visibility) =>
    run(async () => {
      if (!link) return
      void put(await setVisibility(link.id, v))
      toast(v === 'public' ? 'Anyone with the link can open this page' : 'Only people signed in can open this page')
    })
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
          <Reach visibility={link.visibility} allowed={publicLinksOn()} busy={busy} onChange={reach} />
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
