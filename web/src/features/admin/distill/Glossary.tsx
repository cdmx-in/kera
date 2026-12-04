// "What do these words mean?": a native disclosure, so it opens with Enter or Space and needs no script.
// The Fine-tuning module passes its own terms in `terms` and keeps the same look.
import { BookOpen } from 'lucide-react'
import { GLOSSARY, type Term } from './help'

export function Glossary({ terms = GLOSSARY }: { terms?: Term[] }) {
  return (
    <details className="group rounded-xl border border-line bg-surface" data-testid="glossary">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <BookOpen size={15} aria-hidden className="text-muted" />
        What do these words mean?
        <span aria-hidden className="ml-auto text-xs text-muted group-open:hidden">Show</span>
        <span aria-hidden className="ml-auto hidden text-xs text-muted group-open:inline">Hide</span>
      </summary>
      <dl className="grid gap-x-6 gap-y-3 border-t border-line p-3.5 text-sm sm:grid-cols-2">
        {terms.map((t) => (
          <div key={t.term}>
            <dt className="font-semibold">{t.term}</dt>
            <dd className="mt-0.5 text-xs leading-relaxed text-muted">{t.meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}
