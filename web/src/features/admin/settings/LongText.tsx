// A text area for long settings (prompts, templates, lists): tall, monospace,
// opens at the top, counts lines and characters, and expands into a large
// dialog whose edits apply on Done and are dropped on Cancel or Escape.
import { useEffect, useId, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { cx } from '@/lib/format'
import { Dialog, DialogHeader } from '@/ui/Dialog'
import { Btn, inputCls } from '../ui'

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

/** "3 lines · 120 characters"; an empty text has 0 lines. */
export function textCount(s: string): string {
  return `${plural(s === '' ? 0 : s.split('\n').length, 'line')} · ${plural(s.length, 'character')}`
}

/** Rows that fit the text (about 100 characters a line), from 4 to 12. */
export const fitRows = (s: string) => Math.min(12, Math.max(4, s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 100)), 0) + 1))

export function LongText({ value, onChange, label, rows, placeholder, hint }: { value: string; onChange: (v: string) => void; label: string; rows?: number; placeholder?: string; hint?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [open, setOpen] = useState(false)
  const countId = useId()
  // ponytail: browsers may restore a scrolled text area; a long prompt must open at its first line
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
  }, [])
  return (
    <div className="space-y-1.5">
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows ?? fitRows(value)}
        spellCheck={false}
        placeholder={placeholder}
        aria-label={label}
        aria-describedby={countId}
        className={cx(inputCls, 'resize-y font-mono text-xs leading-relaxed')}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span id={countId} className="tabular-nums">
          {textCount(value)}
        </span>
        {hint && <span className="min-w-0 flex-1">{hint}</span>}
        <Btn variant="ghost" className="ml-auto px-2! py-1! text-xs" onClick={() => setOpen(true)} aria-label={`Expand ${label}`} data-testid="longtext-expand">
          <Maximize2 size={13} aria-hidden /> Expand
        </Btn>
      </div>
      {open && <ExpandDialog value={value} label={label} placeholder={placeholder} onClose={() => setOpen(false)} onDone={onChange} />}
    </div>
  )
}

function ExpandDialog({ value, label, placeholder, onClose, onDone }: { value: string; label: string; placeholder?: string; onClose: () => void; onDone: (v: string) => void }) {
  const [draft, setDraft] = useState(value)
  const ref = useRef<HTMLTextAreaElement>(null)
  // open on the editor at its first line: showModal (the Dialog's effect, which runs after this one) would focus Close
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(0, 0)
      if (ref.current) ref.current.scrollTop = 0
    })
    return () => cancelAnimationFrame(id)
  }, [])
  return (
    <Dialog open onClose={onClose} label={label} testId="longtext-dialog" className="h-[calc(100dvh-5rem)] w-[min(72rem,calc(100vw-2rem))]">
      <DialogHeader title={label} onClose={onClose} />
      <div className="flex p-4">
        <textarea
          ref={ref}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          placeholder={placeholder}
          aria-label={label}
          className={cx(inputCls, 'flex-1 resize-none font-mono text-[13px] leading-relaxed')}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        <span className="flex-1 text-xs tabular-nums text-muted">{textCount(draft)}</span>
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn
          variant="primary"
          data-testid="longtext-done"
          onClick={() => {
            if (draft !== value) onDone(draft)
            onClose()
          }}
        >
          Done
        </Btn>
      </div>
    </Dialog>
  )
}
