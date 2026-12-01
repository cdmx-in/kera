// What's new, release by release (WhatsNew.tsx), newest first. Hand-written.
//
// EVERY RELEASE NEEDS AN ENTRY, dated on the day it is tagged: lib.test.ts fails for a release tag
// (KERA_RELEASE, or a HEAD that carries the tag) without one, and release.yml publishes nothing then.
// The newest entry may be undated while it is put together; nobody sees it until the server runs that
// version (the version comes from the git tag, see CONTRIBUTING.md "Releases").
//
// The readers are the people who use Kera, not developers: short plain words, no code, branch or
// setting names outside admin notes, nothing the release does not really do, and no detail of a
// security weakness. Plain text only. `for` shows a note only to people who can use it, and a link is
// offered only to someone who may open that page (canOpen in lib.ts). Nothing specific to one
// deployment: no company, host or app names that only one install has.
import type { LucideIcon } from 'lucide-react'
import { Activity, CalendarClock, Gauge, HelpCircle, ListChecks, RotateCcw, ScrollText, Search, Workflow } from 'lucide-react'

/** Who a note is for: admins, people with Cowork, people who may schedule. Everyone when absent. */
export type Audience = 'admin' | 'cowork' | 'schedule'

export interface Note {
  icon: LucideIcon
  title: string
  text: string
  for?: Audience
  /** a page of this app */
  link?: { to: string; label: string }
  /** a goal or two to start from */
  examples?: string[]
  /** what it does not do, said plainly */
  limits?: string[]
}

export interface Release {
  /** semver, without the v of the tag */
  version: string
  /** the day it was tagged, YYYY-MM-DD; absent only while it is put together */
  date?: string
  items: Note[]
}

export const RELEASES: Release[] = [
  {
    version: '1.3.0',
    date: '2026-12-01',
    items: [
      {
        icon: CalendarClock,
        title: 'Scheduled tasks: work that runs by itself',
        for: 'schedule',
        text: 'On the Cowork page, set up a task once and an assistant runs it by itself every hour, every day, on weekdays or every week, in your time zone. Each run leaves notes for the next, so a daily task picks up where the last one stopped. The page shows the next three runs, and you can run a read-only test before you save.',
        examples: ['Weekdays at 09:00: summarise the new support tickets and flag anything urgent', 'Fridays at 16:00: draft this week’s status report from my recent notes'],
        limits: [
          'Results appear only in Cowork: each run is a task on the Tasks tab, and the Scheduled tab shows how the last run went. You are not notified.',
          'Nobody watches a scheduled run, so it cannot ask you anything: a step that needs your confirmation is skipped and reported.',
          'If an app it needs is not connected, your connection has lapsed, or the app is for local assistants only and the assistant is hosted, the run fails and says why. Fix it, then use Run now on the Scheduled tab.',
          'You can keep up to 5 scheduled tasks and a run may take up to 2 hours, unless your admin changed these. When many runs are due at once, some start a little later.',
        ],
        link: { to: '/cowork/new?when=weekdays', label: 'Schedule a task' },
      },
      {
        icon: ListChecks,
        title: 'Cowork: hand an assistant a whole task',
        for: 'cowork',
        text: 'On the Cowork page, describe a goal and the assistant works through it with the apps, files and knowledge you choose, asks you when it is stuck, and leaves a report and any files it made. You can leave the page while it works, and it carries on if the server restarts. New in this version: a step-by-step New task page that checks your app connections and can run a read-only test before you start.',
        examples: ['Summarise the new support tickets and flag anything urgent', 'Research three competitors and write a one-page comparison'],
        limits: [
          'An app you switch on but have not connected is left out of the task, and the page says so.',
          'An app marked “Local assistants only” works only with an assistant marked “On server”.',
          'A question it asks you waits up to 12 hours; after that the assistant is told you did not answer.',
        ],
        link: { to: '/cowork/new', label: 'Start a task' },
      },
      {
        icon: RotateCcw,
        title: 'Replies carry on after a restart',
        text: 'If the server restarts while an assistant is answering in a saved chat, the reply carries on from where it was, and a question it asked you stays open for 30 minutes. Temporary chats still stop.',
      },
      {
        icon: Search,
        title: 'Knowledge search finds more',
        text: 'Searching your knowledge now also matches file names and section headings, brings back the passage around each match instead of a lone fragment, and ranks several searches together. The citation numbers in an answer match its list of sources.',
      },
      {
        icon: Gauge,
        title: 'Long chats and tasks keep going',
        text: 'When a long chat or task outgrows what the assistant can read at once, it now shortens and summarises what it has already read, step by step, instead of failing.',
      },
      {
        icon: ScrollText,
        title: 'An audit log',
        for: 'admin',
        text: 'Admin > Audit records who did what and when, one plain sentence per event: sign-ins, changes in the admin console, stored secrets, pipelines and sharing.',
        link: { to: '/admin/audit', label: 'Open Audit' },
      },
      {
        icon: Activity,
        title: 'A trace of every run',
        for: 'admin',
        text: 'Admin > Traces shows recent runs as a waterfall of model rounds, tool calls and knowledge searches, with tokens and timings. It keeps sizes, counts and timings only, never prompts or answers.',
        link: { to: '/admin/traces', label: 'Open Traces' },
      },
      {
        icon: HelpCircle,
        title: 'How Kera answers, explained',
        for: 'admin',
        text: 'Admin > Help shows, with diagrams, how a question becomes an answer, and what to tune and measure when answers fall short.',
        link: { to: '/admin/help', label: 'Open Help' },
      },
      {
        icon: Workflow,
        title: 'Pipelines Kera runs itself',
        for: 'admin',
        text: 'A pipeline can now keep its script, environment and timetable in Kera, and a runner executes it. Try a script cell by cell in the notebook, keep secret variables write-only, and send an alert to Alertmanager when a pipeline fails or is late.',
        link: { to: '/admin/pipelines', label: 'Open Pipelines' },
      },
    ],
  },
]
