// The panel beside a chat that shows a page a model wrote (```html, ```svg or an .html file): Preview and Code tabs,
// the earlier versions of the page, and Download. A page runs in a frame that can load nothing and cannot reach Kera
// (page.ts has the policy); an SVG is drawn through <img>, so it runs no script, as Mermaid does.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Code2, Download as DownloadIcon, Eye, X } from 'lucide-react'
import { useMe } from '@/api/queries'
import { useChat } from '@/stores/chat'
import { cx } from '@/lib/format'
import { IconButton } from '@/ui/Dialog'
import { CodeBlock } from '../markdown/CodeBlock'
import { download } from '../export'
import { LinkBar } from './ArtifactLink'
import { canLink } from './links'
import { blockedLabel, blockedNotice, pageDoc, pageFileName, pageTitle, svgFile, versionsOf, type Shown } from './page'

const Show = createContext<((s: Shown) => void) | null>(null)

/** Opens the panel. Null where there is no panel (nothing offers a preview there). */
export const useShowPage = () => useContext(Show)

/**
 * The chat area with the panel on its right (stacked below it on a small screen); closes when the chat changes.
 * `owner` is the chat page of the chat's owner: only there can a page get a link (a shared chat's page cannot).
 */
export function ArtifactHost({ children, owner = false }: { children: ReactNode; owner?: boolean }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const chatId = useChat((s) => s.chatId)
  useEffect(() => setShown(null), [chatId])
  return (
    <Show.Provider value={setShown}>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        {shown && (
          <aside className="flex min-h-0 shrink-0 flex-col border-line max-lg:h-3/5 max-lg:border-t lg:w-[min(52%,50rem)] lg:border-l">
            <ArtifactPanel shown={shown} onShow={setShown} onClose={() => setShown(null)} owner={owner} />
          </aside>
        )}
      </div>
    </Show.Provider>
  )
}

function PageFrame({ code, onBlocked }: { code: string; onBlocked: (label: string) => void }) {
  const ref = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    // only the frame's own window, and only what it reports about the policy; the text is shown as text
    const on = (e: MessageEvent) => {
      const d = e.data as { kera?: unknown; uri?: unknown } | null
      if (e.source === ref.current?.contentWindow && d?.kera === 'blocked' && typeof d.uri === 'string') onBlocked(blockedLabel(d.uri))
    }
    // a page that sends its own frame to an address is stopped by this app's policy (index.html), which reports here
    const nav = (e: SecurityPolicyViolationEvent) => e.effectiveDirective === 'frame-src' && onBlocked(blockedLabel(e.blockedURI))
    window.addEventListener('message', on)
    document.addEventListener('securitypolicyviolation', nav)
    return () => {
      window.removeEventListener('message', on)
      document.removeEventListener('securitypolicyviolation', nav)
    }
  }, [onBlocked])
  // sandbox: scripts and dialogs only. Never allow-same-origin (the page would read Kera's cookies and data), and no
  // popups, forms or navigation of the window around it. No `allow`: no camera, microphone, clipboard or location.
  return <iframe ref={ref} title="Page preview" sandbox="allow-scripts allow-modals" referrerPolicy="no-referrer" srcDoc={pageDoc(code)} className="h-full w-full border-0 bg-white" />
}

function Picture({ code }: { code: string }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([svgFile(code)], { type: 'image/svg+xml' }))
    setUrl(u)
    setFailed(false)
    return () => URL.revokeObjectURL(u)
  }, [code])
  if (failed) return <p className="p-4 text-sm text-muted">This picture could not be drawn. The Code tab has its source.</p>
  return <div className="h-full overflow-auto bg-white p-4">{url && <img src={url} alt="" onError={() => setFailed(true)} className="mx-auto h-auto max-h-full max-w-full" />}</div>
}

/** The page itself, with a note under it when the policy stopped something. Also used by the file dialog. */
export function PageView({ shown }: { shown: Shown }) {
  const [blocked, setBlocked] = useState<string[]>([])
  useEffect(() => setBlocked((b) => (b.length ? [] : b)), [shown.code])
  // ponytail: five hosts at most; a page that tries more is already broken
  const add = useCallback((l: string) => setBlocked((b) => (b.includes(l) || b.length >= 5 ? b : [...b, l])), [])
  return (
    <div className="flex h-full min-h-0 flex-col">
      {blocked.length > 0 && (
        <p role="status" data-testid="page-blocked" className="shrink-0 border-b border-line bg-accent-soft px-3 py-1.5 text-xs [overflow-wrap:anywhere]">
          {blockedNotice(blocked)}
        </p>
      )}
      <div className="min-h-0 flex-1">{shown.kind === 'svg' ? <Picture code={shown.code} /> : <PageFrame code={shown.code} onBlocked={add} />}</div>
    </div>
  )
}

/** "Get link" for the page on screen; nothing where the person may not make one (see canLink). */
function PageLink({ shown, messageId, lineage }: { shown: Shown; messageId: string | undefined; lineage: string[] }) {
  const me = useMe().data
  const chatId = useChat((s) => s.chatId)
  const temporary = useChat((s) => s.temporary)
  if (!chatId || !canLink({ me, chatId, temporary, shown, messageId })) return null
  return <LinkBar chatId={chatId} messageId={messageId!} lineage={lineage} code={shown.code} />
}

export function ArtifactPanel({ shown, onShow, onClose, owner = false }: { shown: Shown; onShow: (s: Shown) => void; onClose: () => void; owner?: boolean }) {
  const [tab, setTab] = useState<'preview' | 'code'>('preview')
  const messages = useChat((s) => s.messages)
  const currentId = useChat((s) => s.currentId)
  const versions = useMemo(() => (shown.name ? [] : versionsOf(messages, currentId, shown.kind)), [messages, currentId, shown.kind, shown.name])
  const at = versions.find((v) => v.code.trim() === shown.code.trim())
  const title = shown.name ?? (pageTitle(shown.code) || (shown.kind === 'svg' ? 'Picture' : 'Page'))
  const tabBtn = (id: typeof tab, label: string, icon: ReactNode) => (
    <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cx('inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm', tab === id ? 'bg-accent-soft font-medium' : 'text-muted hover:bg-surface-2')}>
      {icon}
      {label}
    </button>
  )
  return (
    <section aria-label="Page preview" data-testid="artifact-panel" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
        {at && versions.length > 1 && (
          <select aria-label="Version" value={at.id} onChange={(e) => onShow({ kind: shown.kind, code: versions.find((v) => v.id === e.target.value)?.code ?? shown.code })} className="max-w-48 rounded-lg border border-line bg-surface px-2 py-1 text-sm">
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => download(shown.name ?? pageFileName(title, shown.kind), shown.kind === 'svg' ? svgFile(shown.code) : shown.code, shown.kind === 'svg' ? 'image/svg+xml' : 'text/html')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-sm hover:bg-surface-2"
        >
          <DownloadIcon size={14} /> Download
        </button>
        <IconButton label="Close preview" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      {owner && <PageLink shown={shown} messageId={at?.messageId} lineage={versions.map((v) => v.messageId)} />}
      <div role="tablist" className="flex gap-1 border-b border-line px-3 py-1.5">
        {tabBtn('preview', 'Preview', <Eye size={14} />)}
        {tabBtn('code', 'Code', <Code2 size={14} />)}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'preview' ? (
          <PageView shown={shown} />
        ) : (
          <div className="px-3">
            <CodeBlock code={shown.code} lang={shown.kind} />
          </div>
        )}
      </div>
    </section>
  )
}
