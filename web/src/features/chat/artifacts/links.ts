// A link to a page a model wrote (stage 2): the calls to /api/v1/artifacts and the rule for when a chat may offer one.
// The server keeps a snapshot of the page behind /a/<id>; the page is never served as a document (the viewer, ArtifactPage.tsx,
// puts it in the same sandboxed frame as the panel).
import { api } from '@/api/client'
import { can } from '@/api/queries'
import type { Me } from '@/api/types'
import { uiConfig } from '@/lib/ui-config'
import type { Shown } from './page'

/** Who can open a link: anyone signed in to Kera, or (when an admin allows it) anyone who has the address. */
export type Visibility = 'signed_in' | 'public'

/** What the list route and publish/update answer with (publish and update also send chat_id and created_at). */
export interface LinkSummary {
  id: string
  title: string
  message_id: string
  visibility: Visibility
  updated_at: string
}

/** The page behind a link, as GET /api/v1/artifacts/{id} sends it. */
export interface LinkedPage {
  id: string
  title: string
  content: string
  /** the owner's name (or the part of the address before the @) */
  owner: string
  /** true when the caller made the link: the viewer offers Copy link and Remove link. Absent for someone who is not signed in. */
  mine?: boolean
  /** absent for someone who is not signed in: the owner's controls are not theirs */
  visibility?: Visibility
  updated_at: string
}

export const linksKey = (chatId: string) => ['artifacts', chatId] as const
export const linkPath = (id: string) => `/a/${encodeURIComponent(id)}`
export const linkUrl = (id: string) => `${location.origin}${linkPath(id)}`

const one = (id: string) => `/api/v1/artifacts/${encodeURIComponent(id)}`

export const listLinks = (chatId: string) => api<LinkSummary[]>(`/api/v1/artifacts?chat_id=${encodeURIComponent(chatId)}`)
export const getLinked = (id: string) => api<LinkedPage>(one(id))

/** Makes a link to the page of one message. The title may be empty (the server names it). */
export const publishPage = (p: { chat_id: string; message_id: string; title: string; content: string }) => api<LinkSummary>('/api/v1/artifacts', { method: 'POST', json: p })

/** Replaces what the link shows with `content` (the version now on screen); the same address keeps working. */
export const updatePage = (id: string, p: { title: string; content: string }) => api<LinkSummary>(one(id), { method: 'POST', json: p })

/** Chooses who can open the link. Public needs the admin setting and answers 403 without it; going back to signed_in always works. */
export const setVisibility = (id: string, visibility: Visibility) => api<LinkSummary>(one(id), { method: 'POST', json: { visibility } })

/** Whether the admin setting artifacts.public is on, as the page was served (the server checks it again). */
export const publicLinksOn = () => uiConfig().features.publicLinks === true

/**
 * The "Report" link of the viewer: the setting artifacts.report_url as the page was served. The server accepts only
 * mailto: and https: (and sends nothing else); the browser checks again, so no other kind of address is ever a link.
 */
export function reportLink(): { href: string; newTab: boolean } | null {
  const href = (uiConfig().features.reportUrl ?? '').trim()
  return /^(mailto:|https:\/\/)/i.test(href) ? { href, newTab: !/^mailto:/i.test(href) } : null
}

/** Takes the link down: its address answers "not available" from now on. */
export const removePage = (id: string) => api<boolean>(one(id), { method: 'DELETE' })

/**
 * Whether the panel of the chat page (its owner's; a shared chat's page never asks) offers "Get link": the chat is saved
 * (not temporary), the person holds chat.share, and the page is an html block of a message (not a file, not a picture).
 * The server checks all of it again.
 */
export function canLink(a: { me: Me | undefined; chatId: string | null; temporary: boolean; shown: Shown; messageId: string | undefined }): boolean {
  const { me, chatId, temporary, shown, messageId } = a
  return can(me, 'chat', 'share') && !!chatId && !chatId.startsWith('temp:') && !temporary && shown.kind === 'html' && !shown.name && !!messageId
}
