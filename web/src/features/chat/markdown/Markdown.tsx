import { createContext, isValidElement, lazy, memo, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Source } from '@/api/types'
import { prettyFileName } from '@/lib/format'
import { citeCount, citeSource } from '../citations'
import { Favicon, SourceLink } from '../messages/Sources'
import { CodeBlock } from './CodeBlock'
import { useShowPage } from '../artifacts/ArtifactPanel'
import { exportName } from '../export'
import { Mermaid } from './Mermaid'
import { mathPlugin, texDelimiters } from './math'

const MathView = lazy(() => import('./MathView'))

// remark-math hands formulas over as code with class language-math (a block one inside a <pre>)
const Formula = ({ tex, display }: { tex: string; display: boolean }) => (
  <Suspense fallback={<code>{tex}</code>}>
    <MathView tex={tex} display={display} />
  </Suspense>
)

// "[3]" citation markers (outside code) become links to "#cite-3" so the
// anchor renderer can turn them into superscript chips.
export function linkCitations(text: string, count: number): string {
  if (!count) return text
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((seg, i) =>
      i % 2
        ? seg
        : seg.replace(/(?<![\]\\])\[(\d{1,3})\](?![([])/g, (m, n: string, at: number, all: string) => {
            // "[1]: url" at the start of a line is a link reference definition
            const lineStart = all.lastIndexOf('\n', at - 1) + 1
            if (all[at + m.length] === ':' && all.slice(lineStart, at).trim() === '') return m
            return Number(n) >= 1 && Number(n) <= count ? `[${n}](#cite-${n})` : m
          }),
    )
    .join('')
}

// Messages imported from other chat apps (and some model output) carry a few
// inline HTML tags. Raw HTML is never rendered, so an allow-list is mapped to
// Markdown and tags without an equivalent (<u>, <span>) are dropped, outside code.
const inlineTags: [RegExp, string][] = [
  [/<br\s*\/?>/gi, '  \n'],
  [/<\/?(?:b|strong)>/gi, '**'],
  [/<\/?(?:i|em)>/gi, '*'],
  [/<\/?(?:s|del|strike)>/gi, '~~'],
  [/<\/?code>/gi, '`'],
  [/<\/?(?:u|ins|span|mark|small|font)(?:\s[^>]*)?>/gi, ''],
]

export function inlineHtmlToMarkdown(text: string): string {
  if (!text.includes('<')) return text
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((seg, i) => (i % 2 ? seg : inlineTags.reduce((t, [re, md]) => t.replace(re, md), seg)))
    .join('')
}

// Typed messages keep their single line breaks (Markdown would join them).
export function keepLineBreaks(text: string): string {
  return text
    .split(/(```[\s\S]*?(?:```|$))/)
    .map((seg, i) => (i % 2 ? seg : seg.replace(/([^\n])\n(?!\n)/g, '$1  \n')))
    .join('')
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

// Showing text must not make the browser fetch anything the text chooses: model answers can quote knowledge files,
// web pages and tickets, and ![](https://elsewhere/?d=secret) would send data out. Only bytes already in the page
// and Kera's own stored files may be an <img>. Returns the src to use, resolved as the browser resolves it (so what
// was checked is what loads), or nothing. Not all of this origin: /api/v1/favicon fetches a domain the text names.
export function ownImage(src: string, page: string): string | undefined {
  let u: URL
  try {
    u = new URL(src, page)
  } catch {
    return
  }
  if (u.protocol === 'blob:' || (u.protocol === 'data:' && /^image\//i.test(u.pathname))) return u.href
  // an encoded dot or slash could be decoded into another path by a proxy on the way
  if (u.origin === new URL(page).origin && /^\/api\/v1\/files\/[\w-]+\/content(\/[^/]*)?$/.test(u.pathname) && !/%(2e|2f|5c|25)/i.test(u.pathname)) return u.pathname
}

// react-markdown drops data: and blob: URLs; an image may have them (they load nothing).
const urlTransform: UrlTransform = (url, key, node) => (key === 'src' && node.tagName === 'img' && /^(data:image\/|blob:)/i.test(url) ? url : defaultUrlTransform(url))

const InLink = createContext(false)

// An outside image is a link naming its host, followed only by a click.
function Image({ src, alt, title }: { src?: unknown; alt?: string; title?: string }) {
  const inLink = useContext(InLink)
  const page = typeof location === 'undefined' ? 'http://localhost/' : location.href
  const raw = typeof src === 'string' ? src : ''
  const own = raw ? ownImage(raw, page) : undefined
  if (own) return <img src={own} alt={alt ?? ''} title={title} />
  // defaultUrlTransform left only http(s), mailto and the like, or relative; "http://[" does not parse at all
  const u = raw && URL.canParse(raw, page) ? new URL(raw, page) : undefined
  const label = `[image${u?.host ? ` from ${u.host}` : ''}${alt ? `: ${alt}` : ''}]`
  if (inLink || !u || !/^https?:$/.test(u.protocol)) return <span>{label}</span>
  return (
    <a href={u.href} title={u.href} target="_blank" rel="noreferrer">
      {label}
    </a>
  )
}

function components(sources: Source[], live: boolean, show: ReturnType<typeof useShowPage>): Components {
  return {
    img: ({ src, alt, title }) => <Image src={src} alt={alt} title={title} />,
    pre({ children }) {
      const child = Array.isArray(children) ? children[0] : children
      if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
        const lang = /language-([\w+-]+)/.exec(child.props.className ?? '')?.[1] ?? ''
        const code = textOf(child.props.children).replace(/\n$/, '')
        // While streaming a diagram stays code, so a half-written one never flickers.
        if (lang.toLowerCase() === 'mermaid' && !live) return <Mermaid code={code} />
        if (lang === 'math') return <Formula tex={code} display />
        const l = lang.toLowerCase()
        // Only a finished block: half-streamed HTML never runs. Without a panel around (show is null) there is no button.
        const preview = show && !live && (l === 'html' || l === 'svg') ? () => show({ kind: l, code }) : undefined
        const save = !live && (l === 'markdown' || l === 'md') ? { name: exportName(/^#\s+(.+)$/m.exec(code)?.[1] ?? 'document'), type: 'text/markdown' } : undefined
        return <CodeBlock code={code} lang={l} onPreview={preview} save={save} />
      }
      return <pre>{children}</pre>
    },
    // Inline code naming a cited file ("Sources: `x.md`") becomes a source chip.
    code({ className, children }) {
      if (className?.includes('language-math')) return <Formula tex={textOf(children)} display={false} />
      const name = textOf(children)
      const s = !className && sources.find((x) => x.name === name)
      if (!s) return <code className={className}>{children}</code>
      return (
        <SourceLink source={s} className="inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 align-middle text-xs font-medium no-underline hover:bg-surface-2">
          <Favicon url={s.url} size={14} />
          <span className="truncate">{s.title ?? prettyFileName(name)}</span>
        </SourceLink>
      )
    },
    a({ href, children }) {
      const cite = href?.match(/^#cite-(\d+)$/)
      if (cite) {
        const s = citeSource(sources, Number(cite[1]))
        if (!s) return <span>[{cite[1]}]</span> // a number the list has no entry for
        return (
          <sup>
            <SourceLink source={s} className="ml-0.5 rounded bg-accent-soft px-1 text-[10px] font-semibold no-underline">
              {cite[1]}
            </SourceLink>
          </sup>
        )
      }
      return (
        <a href={href} target="_blank" rel="noreferrer">
          <InLink.Provider value>{children}</InLink.Provider>
        </a>
      )
    },
  }
}

// Streamed deltas arrive in bursts; reveal them a few characters per frame so
// the text flows instead of jumping. Snaps to the full text once not live.
function useDrip(text: string, live: boolean): string {
  const [n, setN] = useState(0)
  const len = useRef(0)
  len.current = text.length
  useEffect(() => {
    if (!live || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let raf = 0
    const tick = () => {
      setN((c) => c + Math.min(Math.max(len.current - c, 0), Math.max(2, Math.ceil((len.current - c) / 8))))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [live])
  return live && n < text.length && !matchMedia('(prefers-reduced-motion: reduce)').matches ? text.slice(0, n) : text
}

export const Markdown = memo(function Markdown({ text: full, sources = [], breaks = false, className = 'md', live = false }: { text: string; sources?: Source[]; breaks?: boolean; className?: string; live?: boolean }) {
  const text = useDrip(full, live)
  const show = useShowPage()
  const md = inlineHtmlToMarkdown(breaks ? keepLineBreaks(text) : text)
  return (
    <div className={live ? `${className} md-live` : className}>
      <ReactMarkdown remarkPlugins={[remarkGfm, mathPlugin]} components={components(sources, live, show)} urlTransform={urlTransform}>
        {linkCitations(texDelimiters(md), citeCount(sources))}
      </ReactMarkdown>
    </div>
  )
})
