// Lazy chunk: the page behind a link (/a/:id). The page is data in a JSON answer and runs in the same sandboxed frame as
// the chat's panel (PageView); no route ever serves it as a document of its own. A fixed header says whose it is.
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { Copy, Trash2 } from 'lucide-react'
import { uiConfig } from '@/lib/ui-config'
import { toast } from '@/stores/toast'
import { Spinner, Toaster, isMissing } from '@/ui/misc'
import { Confirm } from '@/features/admin/ui'
import { PageView } from './ArtifactPanel'
import { copyLink } from './ArtifactLink'
import { getLinked, removePage, reportLink, type LinkedPage } from './links'

/** What the page shows: waiting, the page, "not there for you", "sign in first", or a failure worth a retry. */
export type View = { is: 'loading' } | { is: 'ready'; page: LinkedPage } | { is: 'missing' } | { is: 'signin' } | { is: 'failed' }

const btn = 'inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-sm hover:bg-surface-2'
const note = 'grid flex-1 place-items-center px-4 text-center text-muted'

/** The screen for one state; `onRemove` is the owner's Remove link (it takes the link down, then the state becomes "missing"). */
export function ArtifactScreen({ id, view, onRemove }: { id: string; view: View; onRemove?: () => Promise<void> }) {
  const [removing, setRemoving] = useState(false)
  const page = view.is === 'ready' ? view.page : undefined
  const report = reportLink()
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2">
        <Link to="/" className="font-semibold">
          {uiConfig().brand.name}
        </Link>
        {page && (
          <>
            <h1 className="min-w-0 max-w-full truncate text-sm font-medium">{page.title}</h1>
            <span className="text-xs text-muted">Made with AI by {page.owner}</span>
            <span role="note" className="rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium">
              Do not enter passwords here
            </span>
            <span className="flex-1" />
            {report && (
              <a href={report.href} {...(report.newTab ? { target: '_blank' } : {})} rel="noopener noreferrer" className="text-xs text-link underline">
                Report
              </a>
            )}
            {page.mine && onRemove && (
              <>
                <button type="button" onClick={() => void copyLink(id)} className={btn}>
                  <Copy size={14} /> Copy link
                </button>
                <button type="button" onClick={() => setRemoving(true)} className={btn}>
                  <Trash2 size={14} /> Remove link
                </button>
                <Confirm
                  open={removing}
                  title="Remove link?"
                  confirmLabel="Remove link"
                  body={<p>Anyone who has the link will see "not available". The page stays in your chat, and you can make a new link.</p>}
                  onClose={() => setRemoving(false)}
                  onConfirm={onRemove}
                />
              </>
            )}
          </>
        )}
      </header>
      {view.is === 'loading' ? (
        <div className={note}>
          <Spinner size={20} />
        </div>
      ) : view.is === 'ready' ? (
        // the same frame as the chat's panel: scripts and dialogs only, no network, never the origin of Kera
        <div className="min-h-0 flex-1">
          <PageView shown={{ kind: 'html', code: view.page.content }} />
        </div>
      ) : view.is === 'signin' ? (
        <p className={note}>
          <span>
            Sign in to open this page.{' '}
            <a href={`/auth?redirect=${encodeURIComponent(`/a/${id}`)}`} className="text-link underline">
              Sign in
            </a>
          </span>
        </p>
      ) : view.is === 'failed' ? (
        <div role="alert" className={note}>
          <p>
            Could not load this page. Check your connection and try again.{' '}
            <button type="button" className="text-link underline" onClick={() => location.reload()}>
              Reload
            </button>
          </p>
        </div>
      ) : (
        <p className={note}>This page is not available. The link may have been removed.</p>
      )}
      <Toaster />
    </div>
  )
}

export default function ArtifactPage() {
  const { id = '' } = useParams()
  const [view, setView] = useState<View>({ is: 'loading' })
  useEffect(() => {
    let live = true
    setView({ is: 'loading' })
    getLinked(id)
      .then((page) => live && setView({ is: 'ready', page }))
      .catch((e: { status?: number }) => live && setView({ is: e.status === 401 ? 'signin' : isMissing(e) ? 'missing' : 'failed' }))
    return () => {
      live = false
    }
  }, [id])
  return (
    <ArtifactScreen
      id={id}
      view={view}
      onRemove={async () => {
        await removePage(id)
        toast('Link removed')
        setView({ is: 'missing' })
      }}
    />
  )
}
