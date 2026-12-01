// A small note from the server about this reply, e.g. what the guardrails redacted.
import { ShieldCheck, TriangleAlert } from 'lucide-react'
import type { Block } from '@/api/types'

export default function Notice({ block }: { block: Block }) {
  const text = typeof block.text === 'string' ? block.text : ''
  if (!text) return null
  // lines under the note, e.g. the statements a source check could not confirm
  const items = Array.isArray(block.items) ? block.items.filter((i): i is string => typeof i === 'string') : []
  const kind = typeof block.kind === 'string' ? block.kind : undefined
  // a source check ("grounding") is a warning: a shield with a check mark would read as "verified"
  const warning = kind === 'grounding'
  const Icon = warning ? TriangleAlert : ShieldCheck
  const look = warning ? 'rounded-lg bg-warn-soft py-1 text-warn-ink' : 'rounded-full bg-surface-2 py-0.5 text-muted'
  const head = (
    <>
      <Icon size={13} className={warning ? 'shrink-0' : 'shrink-0 text-accent'} />
      {text}
    </>
  )
  if (!items.length)
    return (
      <p className={`my-2 inline-flex items-center gap-1.5 px-2.5 text-xs ${look}`} data-testid="notice" data-kind={kind}>
        {head}
      </p>
    )
  return (
    <div className={`my-2 px-2.5 text-xs ${look}`} data-testid="notice" data-kind={kind}>
      <p className="flex items-center gap-1.5">{head}</p>
      <ul className="mt-1 list-disc space-y-0.5 pb-0.5 pl-9 break-words">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  )
}
