// A page a model wrote (a ```html or ```svg block, or an .html file), shown beside the chat in a sandboxed frame
// (ArtifactPanel.tsx). The helpers here are plain functions so the rules can be tested without a browser.
import type { Message } from '@/api/types'
import { branchIds } from '@/stores/chat'
import { messageText } from '../reduce'
import { exportName } from '../export'

export type Kind = 'html' | 'svg'

/** What the panel shows: a block of the chat, or a file's text (named). */
export interface Shown {
  kind: Kind
  code: string
  name?: string
}

/**
 * The policy a page runs under. Nothing loads from anywhere: a page can quote a knowledge file or a ticket, and a
 * page written to send that text out must have no way to. Do not loosen it (no CDN, no connect-src).
 */
export const PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'"

// Tells the panel what the policy blocked. It runs before the page's own scripts.
const REPORT = "document.addEventListener('securitypolicyviolation',function(e){parent.postMessage({kera:'blocked',uri:String(e.blockedURI)},'*')})"

/**
 * The document the frame gets: our own doctype (standards mode, whatever the page starts with), then the policy,
 * then the page. The policy comes before everything the page has, even a script written ahead of its <head>; a
 * doctype, <html> or <head> in the page after it is ignored or merged by the parser.
 */
export function pageDoc(code: string): string {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}"><script>${REPORT}</script>${code}`
}

const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }

/** The page's <title>, if it has a text one. */
export function pageTitle(code: string): string {
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(code)?.[1] ?? ''
  return t.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => entities[e]).replace(/\s+/g, ' ').trim()
}

/** An <img> of an SVG without xmlns draws nothing; models often leave it out. */
export function svgFile(code: string): string {
  return code.replace(/<svg(?![^>]*\sxmlns\s*=)/i, '<svg xmlns="http://www.w3.org/2000/svg"')
}

/** A file name from the page's title (letters, digits and dashes, as chat exports are named), else "page" or "picture". */
export function pageFileName(title: string, kind: Kind): string {
  return `${title ? exportName(title).slice(0, -3) : kind === 'svg' ? 'picture' : 'page'}.${kind}`
}

// The first thing a person is told when the policy stopped something: which host, in plain words.
export function blockedLabel(uri: string): string {
  try {
    const u = new URL(uri)
    if (u.host) return u.host
  } catch {
    // not an address: "inline", "eval", "data"
  }
  return uri.slice(0, 40)
}

export function blockedNotice(labels: string[]): string {
  const eval_ = labels.includes('eval')
  const loads = labels.filter((l) => l !== 'eval')
  return [loads.length && `This page tried to load ${loads.join(', ')}; pages cannot use the network.`, eval_ && 'This page tried to run code with eval, which is not allowed.'].filter(Boolean).join(' ')
}

/** A fenced block of a message's text, as Markdown reads it (``` or ~~~, closed by a fence as long; one left open runs on). */
export interface Fence {
  lang: string
  code: string
}

export function fences(text: string): Fence[] {
  const out: Fence[] = []
  let cur: { mark: string; lang: string; lines: string[] } | undefined
  for (const line of text.split(/\r?\n/)) {
    if (cur) {
      const end = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (end && end[1][0] === cur.mark[0] && end[1].length >= cur.mark.length) {
        out.push({ lang: cur.lang, code: cur.lines.join('\n') })
        cur = undefined
      } else cur.lines.push(line)
      continue
    }
    const open = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w+-]*)(.*)$/.exec(line)
    // an info string after ``` may not hold a backtick, or it is inline code
    if (open && !(open[1][0] === '`' && open[3].includes('`'))) cur = { mark: open[1], lang: open[2].toLowerCase(), lines: [] }
  }
  if (cur) out.push({ lang: cur.lang, code: cur.lines.join('\n') })
  return out
}

export interface Version {
  /** message id and place in it */
  id: string
  /** the message the block is in (what a link is attached to) */
  messageId: string
  /** "v3 · Title" (oldest is v1) */
  label: string
  code: string
}

// One scan per message object: the store replaces a message when it changes, so a streamed token rescans one message.
const cache = new WeakMap<Message, Fence[]>()
const fencesOf = (m: Message) => {
  let f = cache.get(m)
  if (!f) cache.set(m, (f = fences(messageText(m))))
  return f
}

/**
 * The blocks of one kind on the chat's current branch, newest first: every "update the page" is a version.
 * A message still streaming is skipped (its last block may be half written).
 */
export function versionsOf(messages: Record<string, Message>, currentId: string | null, kind: Kind): Version[] {
  const out: Version[] = []
  for (const id of branchIds(messages, currentId)) {
    const m = messages[id]
    if (m.status === 'streaming') continue
    fencesOf(m).forEach((f, i) => {
      if (f.lang !== kind) return
      out.push({ id: `${id}:${i}`, messageId: id, label: `v${out.length + 1} · ${pageTitle(f.code) || (kind === 'svg' ? 'Picture' : 'Page')}`, code: f.code })
    })
  }
  return out.reverse()
}
