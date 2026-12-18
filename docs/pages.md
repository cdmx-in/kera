# Pages and pictures from a model

Ask an assistant for a web page, a small tool or a picture, and Kera can show it beside the chat. The preview is what is in the answer and nothing more; to hand a page to a colleague you can make a [link](#links-to-a-page), which keeps a copy of one version.

## What a person sees

- A **finished** `html` or `svg` block in an answer has a **Preview** button. Nothing opens by itself, and a block that is still streaming has no button.
- The panel on the right has **Preview** and **Code** tabs, **Download**, and, when the chat holds more than one page, a list of **versions** (newest first). Asking the model to change the page makes a new block, so that is a new version; the list reads the answers already on screen.
- On a small screen the panel sits below the chat. It closes when you open another chat.
- A shared chat (`/s/...`) has the same buttons, but no **Get link**: only the chat's owner can make a link.
- An `.html` file the code interpreter or a Cowork task made opens as a page too: in the panel when you are in a chat, in the file window when you are on a task's page.
- A `markdown` block has a **Download .md** button. Markdown already shows as text in the chat.

## Links to a page

A link lets other people of your Kera open one page you made, without sharing the whole chat.

- **Who can make one:** the owner of a saved chat who may share chats (the permission `chat.share`, the same one as sharing a chat). There is no **Get link** in a temporary chat, in a shared chat (`/s/...`), for a picture (`svg`) or for an `.html` file chip.
- **Make it:** open the page's Preview and press **Get link**. The panel then shows the address (`/a/<id>`) with **Copy**, **Update link** and **Remove link**. The link belongs to the page, not to one version: the panel shows it on every version of that page in the chat (the versions list), and after you reload the chat it is still there.
- **What it keeps:** a copy of the version on screen, up to 1 MiB. It does not follow the chat by itself: ask for changes, pick the new version in the panel and press **Update link**; the address stays the same and now shows that version. (Kera cannot tell a changed page from a different one: every `html` block of the chat is a version, so a chat has one link at a time (per branch, if you edited an earlier question). To link a different page, remove the link first or ask for it in a new chat.) Deleting the chat deletes its links.
- **Who can open it:** anyone signed in to your Kera. Someone who is not signed in is asked to sign in and comes back to the page. If your Kera lets anyone create an account, that means anyone who does.
- **Remove it:** **Remove link** in the panel, or on the page itself when you open your own link. From then on the address says "This page is not available" to everyone, including you, and the page stays in the chat. An admin can also remove a link, through the API. Making a link again gives a new address.
- **What people see:** a thin Kera header over the page, with its title, "Made with AI by {owner}" and "Do not enter passwords here". The page runs in the same frame as the preview (below): it has no network and cannot reach Kera. The address is only the app shell; the page's text comes as JSON and is handed to the frame as `srcdoc`. **No Kera address ever returns the page as a document**, so a link cannot become a script running on your Kera's own address.
- **What the log records:** `artifact.publish`, `artifact.update` and `artifact.unpublish` (the link and the chat, never the page). See [audit.md](audit.md).
- **The routes** (all need a signed-in user): `POST /api/v1/artifacts` (`chat_id`, `message_id`, `title`, `content`), `POST /api/v1/artifacts/{id}` (the owner replaces `title` and `content`), `DELETE /api/v1/artifacts/{id}` (the owner or an admin), `GET /api/v1/artifacts/{id}` (the page, for any signed-in user), `GET /api/v1/artifacts?chat_id=<id>` (the chat owner's links of that chat: `id`, `title`, `message_id`, `updated_at`). Making and updating need `chat.share`; reading and removing do not.

What links do not do yet:

- **There are no public links.** The link column allows a `public` value for a later stage, and nothing sets it. A page cannot be opened without signing in.
- **No list for admins.** An admin who knows an address can remove it, but there is no page that lists every link.
- **No "Report" link on the page.** It has nowhere to go until there is an admin list to receive it.
- A page is one file, with no network and no `localStorage` (the table above). Allowing those safely needs a separate web address that serves only pages; that is not built.
- A link to a picture (`svg`) and to a file is not offered.
- The page on the link is what the owner chose, not a screen check: the header warning and the frame's limits are what protect people. A page can still show a believable sign-in form. Do not type a password into a page, on a link or not.

## Ask for a page the way that works

The model writes the page as text, so any model can do it. Pages run **without network access** (below), so ask for one self-contained file. An admin can add this to an assistant's instructions (Workspace > Models):

> For a page or small app, reply with one complete HTML file in a single html block. Inline all CSS and JS. Load nothing from the network. Keep state in memory (no localStorage).

To change a page, ask for the change; the model should write the whole file again.

## What works and what does not

A page runs with scripts, but it cannot load anything from anywhere.

| Works | Shows nothing, or breaks |
|---|---|
| Plain HTML, CSS and JavaScript in the file | Tailwind, Chart.js, React or any other library from a CDN |
| Inline SVG charts, canvas, games, calculators, timers | Google Fonts and other web fonts (a `data:` font works) |
| Pictures and fonts written into the file as `data:` addresses | `fetch`, forms that submit, WebSockets, pictures from a web address |
| Keeping state in memory while the page is open | `localStorage` and cookies (they throw: the page has no origin of its own) |
| `alert`, `confirm`, `prompt` | `eval` and `new Function` |
| | Links in the page, `<meta refresh>` and `location = ...`: the frame may not go to another address, so it shows as blocked and the panel names the address |
| | Links that open a new window (`window.open`, `target="_blank"`) |

When the page tries to load something, a line under the tabs says so: "This page tried to load cdn.example; pages cannot use the network." That line is the first thing to look at when a page comes out blank. A page that needs React with JSX is not supported; ask for plain JavaScript.

An `svg` block is drawn as a picture, so it runs no script at all.

## What keeps a page contained

A model can quote a knowledge file, a web page or a ticket in what it writes, and a page written to send that text out must have no way to. So:

- The page runs in an `iframe` with `sandbox="allow-scripts allow-modals"`. It does not get the page's origin, so it cannot read Kera's screen, cookies or data, and there is no popup, form post or navigation of the window around it.
- The page's document starts with a Content-Security-Policy that allows no network: `default-src 'none'`, `connect-src 'none'`, images, media and fonts only from `data:` and `blob:`, no forms, no `<base>`. A script in the page cannot remove it, and if the page sets a policy of its own, both apply.
- A page's policy cannot stop the page sending its own frame to an address (`location = "https://elsewhere/?d=..."`, a link, `<meta refresh>`), and that would carry text out in the address. The app's own policy does: `web/index.html` has `frame-src 'self'`, so a frame in Kera may only load Kera's own addresses (the diagram frame, a PDF). A page frame is handed its text and has no address, so it is not affected. If you serve the web app yourself, keep that line.
- The page is never a Kera address: it is handed to the frame as text (`srcdoc`), so nothing for a reverse proxy to serve and nothing a browser can open as a document. A link (`/a/<id>`) is the app's own page, which fetches the text as JSON and hands it to the same kind of frame.

What this does not cover, so you can decide:

- **A page can still send out what it holds through WebRTC and through DNS lookups of names it writes**, which browsers' content policies do not cover. The page holds only what the model wrote into it, a person has to press Preview, and the amount that gets through is small, but it is not zero. Do not preview a page from an answer you would not trust with the text it quotes.
- A page can show a believable sign-in form. Whatever is typed into it could leave only by the narrow ways above, but do not type a password into a page.
- **A downloaded page is an ordinary file.** Opened from your computer it has no policy and no sandbox and can load whatever its code names. The same holds for the file a code interpreter run saved, when you download it.
- A page that loops forever can freeze the whole browser tab, Kera included, because the page and Kera share it. Reload the tab.

## Troubleshooting

| What you see | Why, and what to do |
|---|---|
| No Preview button | The block is not marked `html` or `svg`, or the answer is still streaming. Ask the model to put the page in a single html block. |
| Blank page, a line about a host | The page loads a library or font from that host. Ask for a version with everything inline. |
| The page loads but does nothing | Open the Code tab and look for `localStorage`, `fetch` or `eval`; the page throws on them. Ask for in-memory state. |
| Button text or layout looks unstyled | The styles came from a CDN (Tailwind is the usual one). Ask for plain CSS in a `<style>` block. |
| An `svg` does not draw | It is not valid SVG (the Code tab shows what the model wrote). Ask for it again. |
