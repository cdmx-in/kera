# Pages and pictures from a model

Ask an assistant for a web page, a small tool or a picture, and Kera can show it beside the chat. Nothing is stored and there is no link: it is a preview of what is in the answer.

## What a person sees

- A **finished** `html` or `svg` block in an answer has a **Preview** button. Nothing opens by itself, and a block that is still streaming has no button.
- The panel on the right has **Preview** and **Code** tabs, **Download**, and, when the chat holds more than one page, a list of **versions** (newest first). Asking the model to change the page makes a new block, so that is a new version; the list reads the answers already on screen.
- On a small screen the panel sits below the chat. It closes when you open another chat.
- A shared chat (`/s/...`) has the same buttons.
- An `.html` file the code interpreter or a Cowork task made opens as a page too: in the panel when you are in a chat, in the file window when you are on a task's page.
- A `markdown` block has a **Download .md** button. Markdown already shows as text in the chat.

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
- The page is never a Kera address: it is handed to the frame as text (`srcdoc`), so there is no URL to share and nothing for a reverse proxy to serve.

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
