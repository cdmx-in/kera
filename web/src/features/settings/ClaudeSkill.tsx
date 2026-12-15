import { useState } from 'react'
import { Check, Copy, Terminal } from 'lucide-react'
import { copyText, cx } from '@/lib/format'

export type Shell = 'unix' | 'windows'

/** The install, connect and update lines for one Kera address. Nothing here holds a key: the person types it into `setup`. */
export function skillCommands(origin: string, shell: Shell) {
  const zip = `${origin}/downloads/kera-cowork-skill.zip`
  if (shell === 'windows') {
    const script = '$HOME\\.claude\\skills\\kera-cowork\\scripts\\kera_cowork.py'
    return {
      install: `iwr ${zip} -OutFile $env:TEMP\\kera-cowork-skill.zip; Expand-Archive -Force $env:TEMP\\kera-cowork-skill.zip $HOME\\.claude\\skills`,
      connect: `py -3 ${script} setup --url ${origin}`,
      update: `py -3 ${script} update`,
    }
  }
  const script = '~/.claude/skills/kera-cowork/scripts/kera_cowork.py'
  return {
    install: `curl -fsSL ${zip} -o /tmp/kera-cowork-skill.zip && unzip -qo /tmp/kera-cowork-skill.zip -d ~/.claude/skills/`,
    connect: `python3 ${script} setup --url ${origin}`,
    update: `python3 ${script} update`,
  }
}

const EXAMPLES = ['Build a task that runs every weekday at 9:00 and …', 'Look at the last 5 runs of my scheduled task and make it cheaper']

function Line({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    const ok = await copyText(text, 'Could not copy: select the command and copy it by hand')
    setCopied(ok)
    if (ok) setTimeout(() => setCopied(false), 2000)
  }
  return (
    <div className="flex items-start gap-2 rounded-xl border border-line bg-surface-2 p-2">
      <pre tabIndex={0} aria-label={label} className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs leading-relaxed outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent">
        {text}
      </pre>
      <button type="button" aria-label={`Copy: ${label}`} onClick={() => void copy()} className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-surface text-muted hover:text-fg">
        {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
      </button>
    </div>
  )
}

/** Settings > Account: how to give Claude Code the skill that builds and tunes your scheduled Cowork tasks. */
export function ClaudeSkill({ origin, version, initialShell }: { origin: string; version?: string; initialShell?: Shell }) {
  const [shell, setShell] = useState<Shell>(initialShell ?? 'unix')
  const c = skillCommands(origin, shell)
  const tab = (s: Shell, label: string) => (
    <button type="button" role="tab" aria-selected={shell === s} onClick={() => setShell(s)} className={cx('rounded-md px-2 py-1 text-xs', shell === s ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:text-fg')}>
      {label}
    </button>
  )
  return (
    <section data-testid="claude-skill" aria-label="Claude Code skill" className="space-y-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Terminal size={15} aria-hidden /> Claude Code skill
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Lets Claude Code build, test and tune your scheduled Cowork tasks, using your own API key. It only sees and changes your own tasks, and asks you before it changes or starts anything.
          {version ? ` This server hands out version ${version}.` : ''}
        </p>
      </div>
      <div role="tablist" aria-label="Your computer" className="flex gap-1">
        {tab('unix', 'macOS / Linux')}
        {tab('windows', 'Windows (PowerShell)')}
      </div>
      <ol className="space-y-3 text-sm">
        <li className="space-y-1.5">
          <p>
            <span className="font-medium">1. Create an API key</span> above, and keep it for step 3.
          </p>
        </li>
        <li className="space-y-1.5">
          <p>
            <span className="font-medium">2. Install</span> the skill. Run it again to update.
          </p>
          <Line text={c.install} label="install command" />
        </li>
        <li className="space-y-1.5">
          <p>
            <span className="font-medium">3. Connect.</span> It asks for your key, typed hidden, and saves it on your computer only.
          </p>
          <Line text={c.connect} label="connect command" />
        </li>
        <li className="space-y-1.5">
          <p>
            <span className="font-medium">4. Ask Claude Code</span>, in any folder, for example:
          </p>
          <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
            {EXAMPLES.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </li>
      </ol>
      <p className="text-xs leading-relaxed text-muted">
        Later, to update from inside the skill (it also removes files that were dropped):
      </p>
      <Line text={c.update} label="update command" />
    </section>
  )
}
