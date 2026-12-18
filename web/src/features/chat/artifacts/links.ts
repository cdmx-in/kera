// A link to a page a model wrote (stage 2): the calls to /api/v1/artifacts and the rule for when a chat may offer one.
// The server keeps a snapshot of the page behind /a/<id>; the page is never served as a document (the viewer, ArtifactPage.tsx,
// puts it in the same sandboxed frame as the panel).
import { api } from '@/api/client'
import { can } from '@/api/queries'
import type { Me } from '@/api/types'
import type { Shown } from './page'

/** What the list route and publish/update answer with (publish and update also send chat_id, visibility and created_at). */
export interface LinkSummary {
  id: string
  title: string
  message_id: string
  updated_at: string
}

/** The page behind a link, as GET /api/v1/artifacts/{id} sends it. */
export interface LinkedPage {
  id: string
  title: string
  content: string
  /** the owner's name (or the part of the address before the @) */
  owner: string
  /** true when the caller made the link: the viewer offers Copy link and Remove link */
  mine: boolean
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
