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
import { Activity, Braces, Cpu, CalendarClock, ClipboardCheck, Eye, Gauge, Globe, GraduationCap, HelpCircle, ImageOff, KeyRound, Link2, ListChecks, Lock, Repeat, ShieldAlert, RotateCcw, ScrollText, Search, SearchCheck, Server, Share2, Terminal, Workflow } from 'lucide-react'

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
    version: '1.14.0',
    date: '2026-12-18',
    items: [
      {
        icon: Eye,
        title: 'See a page the assistant wrote',
        text: 'When an answer holds a web page or a picture (an html or svg block), a Preview button opens it beside the chat. You can look at its code, pick an earlier version after you asked for changes, and download it. An html file the assistant made opens the same way, and a Markdown document in an answer has a Download button.',
        examples: ['Write a pomodoro timer as one html page', 'Make the buttons bigger and the background dark'],
        limits: [
          'A page cannot load anything from the internet, so outside libraries, fonts and pictures do not appear (the panel says what it blocked), and it cannot keep anything between visits.',
          'A page cannot see anything else in Kera, and nothing opens by itself: you press Preview, and only on a finished answer.',
          'A downloaded page is an ordinary file; opened from your computer it is no longer limited.',
        ],
      },
      {
        icon: Link2,
        title: 'Give a colleague a link to a page',
        text: 'In a saved chat, the preview of a page has a Get link button. The link opens that page for anyone signed in to Kera, under a note that it was made with AI and a reminder not to type a password into it. After you ask for changes, press Update link to show the new version at the same address, or Remove link to take it down for everyone.',
        limits: [
          'Only people who may share chats see the button, and not in a temporary chat.',
          'By default only people signed in to Kera can open a link.',
          'A link keeps the version you chose; it does not follow the chat until you press Update link.',
          'A page cannot do more on a link than in the preview: it cannot load anything from the internet.',
        ],
      },
      {
        icon: Globe,
        title: 'Public links to a page',
        text: 'If an administrator allows it (Settings > Chat > Links to pages), the owner of a link can switch on Anyone with the link, and the page then opens for anyone who has the address, without signing in. Switching it on shows a warning first. Turning the setting off makes every public link ask for sign-in again at once, and nothing is deleted. The same place has a Report link setting: when an administrator fills in a mail or web address, the header of every page opened from a link shows a Report link to it.',
        limits: [
          'Treat a public page as published: people outside your company can open it, and the link can be passed on. Do not put anything private on it.',
          'A page can still look like a sign-in form. Never type a password into a page, and do not ask anyone to.',
          'Search engines are asked not to index it, but the address is the only protection, so share it with care.',
        ],
      },
      {
        icon: ShieldAlert,
        title: 'See and revoke every link',
        text: 'Admin > Page links lists every link to a page with its owner and whether it is public, opens it in a new tab, and has a Revoke button that takes it down for everyone. The audit log records who made a link public and who revoked one.',
        limits: ['Public links need the setting Allow public links in Settings > Chat; it is off by default.', 'The list shows no page text.'],
        for: 'admin',
        link: { to: '/admin/pages', label: 'Open Page links' },
      },
    ],
  },
  {
    version: '1.13.0',
    date: '2026-12-16',
    items: [
      {
        icon: Terminal,
        title: 'Let Claude Code build and tune your scheduled tasks',
        text: 'Settings, Account now has a Claude Code skill that you install with one command. With your own API key it can draft a scheduled task from a goal, test it, read how your last runs went and suggest a cheaper or steadier instruction. It only sees and changes your own tasks, and it asks you before it saves, runs, pauses or deletes anything. Runs of an on-server assistant are shown to it as counts and tool names only, never their text.',
        for: 'schedule',
        examples: ['Build a task that runs every weekday at 9:00 and ...', 'Look at the last 5 runs of my scheduled task and make it cheaper'],
        limits: ['Needs Claude Code and an API key from your account settings.', 'A test run only reads your apps, so a task that writes to them cannot be fully proven by a test.'],
      },
      {
        icon: Cpu,
        title: 'Fine-tuning: the trainer can reach Kera through Cloudflare',
        text: 'A trainer on a rented or remote machine could not fetch its job when Kera sits behind Cloudflare, which turned it away. The trainer now introduces itself, so the job starts. If you use the Cloudflare-protected address, pull the new trainer image: the command on the job page already names it.',
        for: 'admin',
      },
      {
        icon: Share2,
        title: 'Scheduled tasks: share each run',
        text: 'A scheduled task can now share every finished run as a read-only copy, so others can read the result without opening your chats. Turn it on in the task, under When. Copy the link from the Scheduled tab. It is off by default.',
        for: 'schedule',
        limits: ['Needs the permission to share chats.', 'A run you stop sharing by hand is not shared again.', 'Adds a small database migration that Kera applies when it starts.'],
      },
      {
        icon: Lock,
        title: 'Scheduled tasks: what an on-server run wrote stays on the server',
        text: 'A task keeps notes and the last report for its next run. When a run on your own server wrote them, a run on a hosted assistant is no longer given them, because they may repeat private mail or documents. The hosted run is told that notes were held back.',
        for: 'schedule',
        limits: ['Existing notes count as written on the server, so a task on a hosted assistant starts its next run without them and writes new ones.', 'Adds a small database migration that Kera applies when it starts.'],
      },
      {
        icon: Server,
        title: 'Use a vLLM or llama.cpp server for models',
        text: 'In Admin, Connections, "Start from" now lists vLLM and llama.cpp next to Ollama. Kera reads the context window from the server and sends the settings these servers understand. A server you host yourself can be marked as on-server, like Ollama. Optional Compose profiles start either server next to Kera.',
        for: 'admin',
        limits: ['Tested against stand-ins built from the vendors\' documentation, not yet against a real vLLM or llama.cpp server.', 'A fine-tuned model is still registered in Ollama only.'],
      },
      {
        icon: Cpu,
        title: 'Fine-tuning: an optional Unsloth trainer you build yourself',
        text: 'The trainer that Kera publishes is unchanged. If you want Unsloth, there is now a variant to build yourself and select with one setting. Kera does not publish an image of it, because parts of Unsloth carry a licence you should read first; the variant\'s README lists them.',
        for: 'admin',
        limits: ['Not yet run on a GPU.'],
      },
      {
        icon: ListChecks,
        title: 'Improvement: the proposer sees how answers were reached',
        text: 'When it suggests a change, the proposer now sees how many tokens each dev answer used, which tools were called with what arguments and how large each result was (never the result text), and which lines earlier proposals added and removed. It is also told to make room when it adds a rule, so an instruction does not only grow.',
        for: 'admin',
      },
    ],
  },
  {
    version: '1.12.1',
    date: '2026-12-05',
    items: [
      {
        icon: Cpu,
        title: 'Fine-tuning: a refused upload now says why',
        text: 'When the result a trainer uploads is refused (not a model file, an archive that cannot be read or tries to leave its folder, or files that are missing), the trainer and the job page now say what was wrong, every time they ask, instead of "not needed any more".',
        for: 'admin',
        limits: ['Adds a small database migration (one column) that Kera applies when it starts.'],
      },
    ],
  },
  {
    version: '1.12.0',
    date: '2026-12-05',
    items: [
      {
        icon: Cpu,
        title: 'Train a small model on the answers you kept',
        text: 'Fine-tuning takes a finished distillation job and teaches a small model to answer in the same style. You pick the examples, the model and an assistant to test it in, then paste one command on a GPU machine you rent or own. The page shows the training live, Kera tests the new model on held-out questions next to the assistant as it is, and nothing goes live until you press Deploy.',
        for: 'admin',
        // ponytail: no link yet: lib.test.ts finds admin sections with a label regex that has no hyphen, so 'Fine-tuning' is not seen; add `link: { to: '/admin/finetune', label: 'Open Fine-tuning' }` once that regex allows a hyphen
        limits: ['New in this release: the whole path is tested with a stand-in trainer, but real training on a GPU has not been run yet. Start with a small job and tell us what breaks.', 'Training runs on a machine you provide: the examples are sent to it, and private data needs a typed confirmation.', 'Only one fine-tune can be open at a time.', 'A small test often cannot tell better from worse, and Kera says so instead of guessing.'],
      },
      {
        icon: ListChecks,
        title: 'A page for a question set and a page for a new run',
        text: 'A question set now has its own page that shows what it holds, with search and filters (dev, held-out, kind, not in the knowledge base) and each question\'s reference answer and required facts. Starting a run is a page too: pick a set, one or several assistants or models (one run each), the passes and the judge, and see the cost first.',
        for: 'admin',
        link: { to: '/admin/evals', label: 'Open Evals' },
      },
      {
        icon: SearchCheck,
        title: 'Check a question file before you store it',
        text: 'Over the API, a dry run now checks a question set the way creating it would, without storing it, and warns about facts that always match, a thin held-out split, duplicate questions and a name that is taken. It can also score sample answers against the facts. The runs list can be filtered by set, model, status and source.',
        for: 'admin',
        limits: ['It is an API route, not a page: see docs/api-evals.md.'],
      },
      {
        icon: Braces,
        title: 'Run Evals, Improvement and Distillation from Claude Code',
        text: 'A Claude Code skill in the repository (skills/kera-evals) wraps the admin API: write and check question sets, start runs and rounds, check the judge and run Distillation without the admin pages. It sends your admin key only to your own Kera address and asks you before anything that spends tokens or changes state.',
        for: 'admin',
        limits: ['It needs an admin API key and Claude Code, and it comes from the repository: Kera does not install it.', 'It does not manage Fine-tuning yet.'],
      },
    ],
  },
  {
    version: '1.11.1',
    date: '2026-12-05',
    items: [
      {
        icon: ScrollText,
        title: 'The published document reader works again',
        text: 'The document reader image published with 1.11.0 failed on every request because of a newer release of a library it uses. This release pins that library, so the image works again. If you pulled the reader (kera-extract) at 1.11.0 or as latest, pull it again.',
        for: 'admin',
        limits: ['Kera itself is unchanged. If you build the rerank or desktop helper images yourself, rebuild them too.'],
      },
    ],
  },
  {
    version: '1.11.0',
    date: '2026-12-05',
    items: [
      {
        icon: GraduationCap,
        title: 'Collect a strong model\'s answers as a dataset',
        text: 'Distillation walks you through choosing questions and a teacher model, shows the answers arriving live, lets you keep, drop or fix each one, and exports the kept ones as a file a smaller model can later learn from. Questions that match a test question are removed, and a job marked private only uses local models as teacher and judge.',
        for: 'admin',
        link: { to: '/admin/distillation', label: 'Open Distillation' },
        limits: ['It makes the dataset only: training a smaller model is a separate step.', 'One job can be open at a time.', 'An assistant chosen as teacher may still use its own tools, such as search, on a private question, so pick a plain local model for private data.'],
      },
      {
        icon: Gauge,
        title: 'Know what an improvement round needs before you start it',
        text: 'A target now warns when its spending limit is likely too low to finish a round, and model choices that could never run are refused while you make them. Its page is split into Runs, Versions and Settings.',
        for: 'admin',
        link: { to: '/admin/improvement', label: 'Open Improvement' },
        limits: ['The estimate needs one finished run of the questions, and is only a guide.'],
      },
      {
        icon: ListChecks,
        title: 'Watch a round, stage by stage',
        text: 'Each round now shows its stages with live progress and a pass, partly or fail square for every question as it is graded. Versions are cards that say plainly why one was kept or rolled back.',
        for: 'admin',
        link: { to: '/admin/improvement', label: 'Open Improvement' },
      },
      {
        icon: ShieldAlert,
        title: 'Keep a rolled-back proposal anyway',
        text: 'When the rule rolls a proposal back but you would accept the trade (for example more tokens for better answers), keep it yourself without another round. The page and the audit log say it went against the rule.',
        for: 'admin',
        link: { to: '/admin/improvement', label: 'Open Improvement' },
        limits: ['Only a proposal that was measured, for the version that is current now, while no round is open.'],
      },
    ],
  },
  {
    version: '1.10.0',
    date: '2026-12-04',
    items: [
      {
        icon: ImageOff,
        title: 'Pictures from other sites wait for your click',
        text: 'A picture from another website in a chat now shows as a link with the site’s name, and is fetched only if you click it. Pictures stored in Kera show as before.',
        limits: ['A diagram that needs an outside picture shows its text instead.', 'Item cards from a connected tool still show their pictures.'],
      },
      {
        icon: ClipboardCheck,
        title: 'Check the judge',
        text: 'Grade about 40 answers yourself, without seeing the judge’s grades, and see how far you and the judge model agree, with the answers where you differ.',
        for: 'admin',
        link: { to: '/admin/evals', label: 'Open Evals' },
        limits: [
          'It informs you only: the rule that keeps or rolls back a version does not use it.',
          'Your grades and notes are never sent to a model.',
          'It cannot hide grades you already read on a run’s page.',
        ],
      },
      {
        icon: Repeat,
        title: 'Adding an improvement target, step by step',
        text: 'Add target is now a page in five steps that explains each setting: what to improve, the questions, when a change is kept, the models and the spending limit. Adding a target starts nothing and spends nothing.',
        for: 'admin',
        link: { to: '/admin/improvement/new', label: 'Add a target' },
        limits: ['Check how far you agree with the judge before relying on small gains (see Check the judge).'],
      },
      {
        icon: ListChecks,
        title: 'Write questions in Kera',
        text: 'Write or fix an eval set in a form: question, reference answer, the facts a right answer must contain, in plain words, and whether it is a development or a held-out question. Importing a question file works as before.',
        for: 'admin',
        link: { to: '/admin/evals', label: 'Open Evals' },
      },
      {
        icon: ClipboardCheck,
        title: 'Easier to read eval results',
        text: 'A run now has a Summary tab and an Answers tab. An opened question shows the reference answer and each answer formatted, with one scroll for the page.',
        for: 'admin',
        link: { to: '/admin/evals', label: 'Open Evals' },
        limits: ['Pictures an answer points to elsewhere are shown as links, not loaded.'],
      },
      {
        icon: ScrollText,
        title: 'Menus that match the theme',
        text: 'Drop-down lists now follow light and dark mode instead of being drawn by your computer.',
      },
    ],
  },
  {
    version: '1.9.0',
    date: '2026-12-04',
    items: [
      {
        icon: Repeat,
        title: 'Improvement',
        text: 'Measure an assistant, or the instructions every Cowork task gets, on your own questions, let a model propose better instructions, and keep a change only if it is better by a fixed rule on questions kept aside for that. You approve each proposal before it is measured.',
        for: 'admin',
        link: { to: '/admin/improvement', label: 'Open Improvement' },
        limits: [
          'An assistant with tools that may change things cannot be measured.',
          'A small set of questions only shows large differences.',
          'What a config file manages is not changed: the page shows what to copy into the file.',
          'Scheduled tasks and pipelines cannot be improved here.',
          'Questions are asked as your account. What the answers quote from your connected apps or earlier chats goes to the judge and improver models.',
        ],
      },
    ],
  },
  {
    version: '1.8.0',
    date: '2026-12-04',
    items: [
      {
        icon: ClipboardCheck,
        title: 'Evals',
        text: 'Ask a model or assistant your own set of questions and see how many it gets right, with the uncertainty of that number. Compare two runs before you change a prompt, a model or a knowledge base.',
        for: 'admin',
        link: { to: '/admin/evals', label: 'Open Evals' },
        limits: ['A run only offers tools that cannot change anything.', 'A small set of questions gives a rough number: repeating the same run can differ by several points.'],
      },
    ],
  },
  {
    version: '1.7.0',
    date: '2026-12-03',
    items: [
      {
        icon: KeyRound,
        title: 'Connect an app with your own key',
        text: 'Some apps can now be connected with a personal key: choose Connect, paste the key once, and the assistant works in that app as you. The app stays off until you switch it on for a chat. Disconnect removes the key.',
      },
      {
        icon: KeyRound,
        title: 'Less setup for some sign-ins',
        text: 'A tool server whose service lets apps register themselves needs no registered app and no secret: the setup guide shows what to enter.',
        for: 'admin',
      },
      {
        icon: ListChecks,
        title: 'Tools for tasks only',
        text: 'A tool server can be set to work in Cowork tasks only: every task of the people it is shared with has it, and chats never do.',
        for: 'admin',
      },
    ],
  },
  {
    version: '1.6.0',
    date: '2026-12-02',
    items: [
      {
        icon: Workflow,
        title: 'See the way a pipeline run went',
        for: 'admin',
        text: 'A script can now say which step may follow which. The run page then draws the steps as a graph, shows the way the run went, and how often a step ran. A step that runs again in a loop gets its own line, with its own log.',
        link: { to: '/admin/pipelines', label: 'Open Pipelines' },
        limits: [
          'The script still decides what runs next. Kera only records and draws it.',
          'The graph appears only when the script says which step may follow which. Other runs look as before.',
          'A script that starts a finished step again now records another run of that step. Before, this was ignored.',
          'If you use the script runner, update it together with Kera.',
        ],
      },
    ],
  },
  {
    version: '1.5.0',
    date: '2026-12-01',
    items: [
      {
        icon: SearchCheck,
        title: 'Source check, built in',
        for: 'admin',
        text: 'An assistant that answers from knowledge can now list, under its replies, the statements whose numbers or codes are not in the passage they cite. There is nothing to install: switch it on in the assistant editor, under Capabilities. It is off until you do.',
        link: { to: '/admin/help', label: 'How it works' },
        limits: [
          'It looks only at statements with a citation number. On test replies it caught most numbers that were changed on purpose, but none of the mistakes the model made by itself.',
          'A note is a hint to check a number. A reply without a note is not verified.',
          'About 1 in 25 correct replies got a note in the test, mostly for a value the assistant had worked out itself.',
          'If you run the source check service from 1.4.0, it keeps working and its assistants are left to it. Rebuilding it changes its default threshold.',
        ],
      },
    ],
  },
  {
    version: '1.4.1',
    date: '2026-12-01',
    items: [
      {
        icon: Activity,
        title: 'A stability fix',
        for: 'admin',
        text: 'This release includes a stability fix. Upgrading is recommended.',
      },
      {
        icon: Braces,
        title: 'Configuration files apply again',
        for: 'admin',
        text: 'Applying a configuration file could fail after an assistant had been saved in the web editor. It works again.',
      },
    ],
  },
  {
    version: '1.4.0',
    date: '2026-12-01',
    items: [
      {
        icon: Repeat,
        title: 'A reply that gets stuck now answers',
        text: 'When an assistant keeps repeating the same step, Kera now stops the repeats and asks it to answer with what it already has.',
        limits: ['That answer may be incomplete. If the assistant still gives none, the reply ends with a line that says why.'],
      },
      {
        icon: SearchCheck,
        title: 'Source check for replies',
        for: 'admin',
        text: 'You can now run an optional service that compares a reply with what the assistant read, and can list under the reply the statements to check against the sources. It is off until you set it up.',
        limits: [
          'Without a model of your own it only looks for codes, and numbers of three or more digits, that are in neither the sources nor the question. It cannot catch a real value attached to the wrong thing.',
          'With a model, it can also check whether a cited source supports a statement. That works only for statements that carry a citation number.',
          'It flags statements; it does not block or correct a reply.',
          'It can be wrong, and a reply without a note is not verified.',
        ],
      },
      {
        icon: ScrollText,
        title: 'A clearer audit log',
        for: 'admin',
        text: 'Admin > Audit now shows times on a 12-hour clock, with the picture of who acted and of a person it affected. Click an event to open its details beside the list, with before and after where the event recorded them.',
        link: { to: '/admin/audit', label: 'Open Audit' },
        limits: ['Secret values and message content are never recorded, and an older event may show an id where the name was not recorded.'],
      },
      {
        icon: Braces,
        title: 'More control for programs that call the API',
        for: 'admin',
        text: 'A request can now set response_format to get a JSON answer, and tool_choice to say how tools are used. With tool_choice "none" and no tools of its own, the model gets no tools at all. A request without a chat id now stops when its caller disconnects, unless it uses the events stream format.',
        limits: ['With an Ollama model, a request for a JSON answer is offered no tools, and is refused when its answer would depend on them. A tool call cannot be forced there.'],
      },
    ],
  },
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
