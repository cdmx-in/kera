# Source check

Optional and off by default.

A citation shows where a model says a statement comes from, not that the source says it. The source check compares a finished reply with **the passages it cites** and lists under it the statements to verify. It never blocks or rewrites a reply, and no note does not mean a reply was verified.

| | Built into Kera | [Grounding sidecar](../sidecars/grounding/README.md) |
|---|---|---|
| **Checks** | numbers, and codes such as `RATE_LIMITED` or `INV-204`, in statements that cite `[n]` should be in the cited passage (or in the conversation, the instructions or a tool result) | the same idea for codes and long numbers in every statement, and, with a model, whether the cited passage **supports** the statement |
| **Needs** | nothing to install, no model: switch it on for an assistant | a container and a hook server in Kera; the model is optional, and needed only for the support check |
| **Cost per reply** | plain code in the server: usually milliseconds; a reply waits at most half a second for it (what has not finished by then is dropped, and a caller that does not stream waits with it) | one short model request per cited statement |
| **Sends data to** | nothing: it runs in Kera | the sidecar and its model, with the text before guardrail redaction ([privacy](../sidecars/grounding/README.md#privacy)) |

**Switch it on.** Workspace > Models > your assistant > Capabilities > Source check, for assistants that answer from knowledge. With a config file: `features: {source_check: true}` on the model, for `kera apply`. Settings > Chat > Source check (`chat.source_check`) forbids it for every assistant, whatever their editor says.

**Why it is off by default.** Because of what we measured, on made-up documents and replies written by a 27B local model, with the rules fixed before the second test set was looked at:

| On replies the check had never seen | Result |
|---|---|
| Correct replies that got a note | 5 of 117 (4%; 95% interval 2 to 10%) |
| Mistakes the model **made by itself** that it found | **0 of 18**, in 12 replies; 11 of the 18 carry no citation, so there is nothing to compare; most are wrong reasoning, or something added that the source does not say |
| Numbers changed on purpose that it found | 14 of 17 |
| A right value attached to the wrong thing | 0 of 21 |
| A statement turned around, or a detail added | 4 of 38 |

So a note is a useful hint to look at a number, and the missing note means nothing. Most notes on correct replies were about values the model had worked out, such as a total or a time. Three independent reviews changed the check after this run (fewer ordinary wordings are flagged): the same set, no longer unseen, now gives 3 of 117 notes, finds the same 14 of the 17 changed numbers and still none of the 18 mistakes. The numbers in the table are from before, when the set was new. Your documents and models will differ, and the same author wrote the documents and the check.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/source-check-dark.svg">
    <img src="images/source-check-light.svg" alt="Animation of the sidecar with a model in four steps. A reply with four statements citing one source streams in. Kera sends the reply and the passages to a sidecar, which checks each statement: the ones about 14 days and 1,500 EUR pass, and the ones about a 250 EUR fee and a status code that is not in the source fail. A note under the reply then quotes those two statements and says why; the reply text is not changed" width="880">
  </picture>
</p>

The animation above and the picture below show the **sidecar with a model**. The built-in note looks the same, and gives the value that is not in the passage as its reason.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/source-check-ui-dark.png">
    <img src="images/source-check-ui-light.png" alt="A Kera chat: a reply with four cited statements about refunds, and under it an amber note: Source check, 2 statements to verify. It quotes the statement about a 250 EUR fee and the one about the status REFUND_BLOCKED, each with the value that is not in the sources and the words the cited source may not support it" width="880">
  </picture>
</p>

**Good to know**

- It reads only statements that cite `[n]`, and compares numbers and codes with the passage. An assistant that answers without citations gets no notes. Numbers and codes written in another way (`1.5 million`, `03/05/2027`, section `4.2` for `4.2.1`, number words in other languages than English, or a value worked out by the model) may be flagged. A dotted date counts as its three numbers, so a swapped day and month passes, and shown arithmetic is left out.
- Not compared: link targets, code blocks and headings, statements after the first 60, and anything the model read that Kera does not collect: images and a model provider's own web search.
- Not checked at all: runs with more than 512 KB of text to compare with (a very long conversation or document), replies with guardrails that redact personal data (`pii: redact`) when the sources, the instructions or the conversation hold some, and replies that take more than half a second to check.
- **Already using the sidecar?** It keeps working. Rebuilding it from this release changes its default threshold to `0.05`; set `GROUNDING_THRESHOLD=0.5` to keep the old one. For the assistants its hook applies to, the built-in check stays out of the way, also while the sidecar is down, so there is one note at most.
- **The sidecar** finds far more planted errors, but almost as few of the model's own mistakes. With its new default threshold of `0.05` (it was `0.5`), its model check found 48 of 57 errors added on purpose (52 at `0.5`), but **1 of 21 mistakes the model made by itself**. Its exact-values check is the noisy part: on the 117 correct replies of the second test set it put a note on **21 (18%)**. The model check alone put one on none of the 51 that were tried, and on 1 of 27 in the first set. See [its README](../sidecars/grounding/README.md#how-it-measured).
- It can be **wrong both ways**: [what gets the sidecar wrong](../sidecars/grounding/README.md#what-gets-it-wrong).
