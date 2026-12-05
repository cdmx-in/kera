// The one line an admin pastes on a GPU machine. It carries the job's token, so it is shown once, when it is made;
// afterwards the page can only make a new one (the old stops working). Copy works without a clipboard permission too:
// the line is selected for Ctrl+C.
import { useRef, useState } from 'react'
import { Check, Copy, KeyRound, RefreshCw, Terminal } from 'lucide-react'
import { cx } from '@/lib/format'
import { toast } from '@/stores/toast'
import { Btn, Confirm } from '../ui'
import { makeGuard } from './finetune'

/** Puts text on the clipboard; when that is refused, selects `fallback` so Ctrl+C works. Returns whether it was copied. */
export async function copyText(text: string, fallback?: HTMLElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    if (fallback) {
      const r = document.createRange()
      r.selectNodeContents(fallback)
      const s = getSelection()
      s?.removeAllRanges()
      s?.addRange(r)
    }
    return false
  }
}

export function CommandBox({ command, canRotate, connected, onRotate }: { command?: string; canRotate: boolean; connected: boolean; onRotate: () => Promise<unknown> }) {
  const pre = useRef<HTMLPreElement>(null)
  const once = useRef(makeGuard()).current
  const [copied, setCopied] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const copy = () =>
    once(async () => {
      const ok = await copyText(command ?? '', pre.current)
      if (!ok) toast('Could not copy by itself. The command is selected: press Ctrl+C.', 'error')
      setCopied(ok)
      if (ok) setTimeout(() => setCopied(false), 2500)
    })
  const rotate = () =>
    once(async () => {
      setBusy(true)
      try {
        await onRotate()
      } finally {
        setBusy(false)
      }
    })
  return (
    <section className="space-y-3 rounded-2xl border border-line bg-surface p-4" aria-label="The command for the trainer" data-testid="command-box">
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-ink">
          <Terminal size={18} />
        </span>
        <div className="min-w-0">
          <h4 className="text-sm font-semibold">{command ? 'Paste this on the GPU machine' : 'The command is not shown again'}</h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">
            {command
              ? 'The machine needs Docker and an NVIDIA graphics card. The command starts the trainer, which does the rest by itself and stops when it is done.'
              : 'It carries a secret key, so Kera shows it only once, when it is made. If you lost it, make a new one: the old one stops working.'}
          </p>
        </div>
      </div>
      {command && (
        <>
          <pre ref={pre} tabIndex={0} data-testid="command" className="max-w-full whitespace-pre-wrap break-all rounded-xl bg-surface-2 p-3 font-mono text-xs leading-relaxed outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent">
            {command}
          </pre>
          <p className="flex gap-2 text-xs text-warn-ink" data-testid="command-warning">
            <KeyRound size={14} className="mt-px shrink-0" aria-hidden />
            <span>Treat it like a password: anyone who has it can download this job&apos;s examples until the job ends or a day passes. Do not paste it in a chat or a ticket.</span>
          </p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {command && (
          <Btn variant="primary" onClick={() => void copy()} data-testid="copy-command">
            {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />} {copied ? 'Copied' : 'Copy the command'}
          </Btn>
        )}
        {canRotate && (
          <Btn onClick={() => (connected ? setAsking(true) : void rotate())} disabled={busy} data-testid="new-command">
            <RefreshCw size={15} aria-hidden className={cx(busy && 'motion-safe:animate-spin')} /> Show a new command
          </Btn>
        )}
        <span role="status" aria-live="polite" className="text-xs text-muted">
          {copied ? 'Copied to the clipboard.' : ''}
        </span>
      </div>
      <Confirm
        open={asking}
        title="Make a new command?"
        confirmLabel="Make a new command"
        body="A trainer is connected and is running with the old command. Once the old command stops working, that trainer is cut off. Only do this if you are sure it is not running."
        onClose={() => setAsking(false)}
        onConfirm={() => rotate()}
      />
    </section>
  )
}
