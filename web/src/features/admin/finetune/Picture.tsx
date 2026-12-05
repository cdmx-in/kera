// Two small pictures, CSS only (the .distill-* and .ft-* rules of app.css, all off for reduced motion).
//  - Wire: Kera and the trainer. While the trainer is awaited its box breathes; once it is connected, dots run both ways.
//  - Demo: the empty state's loop, answers flowing into a student that comes out tuned.
import { cx } from '@/lib/format'

export type WireState = 'waiting' | 'connected' | 'idle'

const WIRE_LABEL: Record<WireState, string> = {
  waiting: 'Kera is waiting for the trainer on the GPU machine to connect.',
  connected: 'The trainer is connected to Kera: it fetches the examples and sends back its progress.',
  idle: 'Kera and the trainer.',
}

export function Wire({ state }: { state: WireState }) {
  const live = state === 'connected'
  return (
    <svg viewBox="0 0 640 130" role="img" aria-label={WIRE_LABEL[state]} className="mx-auto h-auto w-full max-w-xl" data-testid="wire" data-state={state}>
      <line x1="140" y1="65" x2="470" y2="65" className="stroke-line" strokeWidth="2" strokeDasharray="4 5" />
      <rect x="10" y="25" width="130" height="80" rx="14" className="fill-surface-2 stroke-line" />
      <text x="75" y="70" textAnchor="middle" className="fill-current text-[16px] font-medium">Kera</text>
      {state === 'waiting' && <rect x="470" y="25" width="130" height="80" rx="14" className="distill-ring fill-none stroke-accent" strokeWidth="2" />}
      <rect x="470" y="25" width="130" height="80" rx="14" className={cx('stroke-accent', live ? 'fill-accent-soft' : 'fill-surface-2')} strokeWidth="2" strokeDasharray={state === 'waiting' ? '6 5' : undefined} />
      <text x="535" y="62" textAnchor="middle" className="fill-current text-[16px] font-medium">Trainer</text>
      <text x="535" y="84" textAnchor="middle" className="fill-muted text-[13px]">{live ? 'connected' : 'not yet'}</text>
      {live && (
        <>
          {[0, 1].map((i) => (
            <circle key={`o${i}`} cx="140" cy="55" r="5" className="distill-fly fill-accent" style={{ '--i': i * 2, '--d': '320px' } as React.CSSProperties} />
          ))}
          {[0, 1].map((i) => (
            <circle key={`b${i}`} cx="140" cy="77" r="5" className="distill-fly ft-back fill-ok" style={{ '--i': i * 2 + 1, '--d': '320px' } as React.CSSProperties} />
          ))}
        </>
      )}
    </svg>
  )
}

/** The empty state's loop: kept answers flow into the student, which comes out tuned. Decorative: the text beside it says it. */
export function Demo() {
  return (
    <svg viewBox="0 0 640 150" aria-hidden className="mx-auto h-auto w-full" data-testid="ft-demo">
      <line x1="120" y1="75" x2="250" y2="75" className="stroke-line" strokeWidth="2" strokeDasharray="4 5" />
      <line x1="390" y1="75" x2="520" y2="75" className="stroke-line" strokeWidth="2" strokeDasharray="4 5" />
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x="10" y={34 + i * 20} width="110" height="14" rx="4" className="fill-accent-soft stroke-accent/40" />
      ))}
      <text x="65" y="130" textAnchor="middle" className="fill-current text-[14px] font-medium">Kept answers</text>
      <circle cx="320" cy="75" r="40" className="distill-ring fill-none stroke-accent" strokeWidth="2" />
      <circle cx="320" cy="75" r="40" className="fill-accent-soft stroke-accent" strokeWidth="2" />
      <text x="320" y="80" textAnchor="middle" className="fill-current text-[14px] font-medium">Student</text>
      <rect x="520" y="35" width="110" height="80" rx="14" className="fill-ok-soft stroke-ok" strokeWidth="2" />
      <text x="575" y="80" textAnchor="middle" className="fill-current text-[14px] font-medium">Tuned model</text>
      {[0, 1, 2].map((i) => (
        <circle key={i} cx="120" cy="75" r="5" className="distill-fly fill-accent" style={{ '--i': i, '--d': '130px' } as React.CSSProperties} />
      ))}
      {[0, 1].map((i) => (
        <circle key={i} cx="390" cy="75" r="5" className="distill-fly fill-ok" style={{ '--i': i * 2, '--d': '130px' } as React.CSSProperties} />
      ))}
    </svg>
  )
}
