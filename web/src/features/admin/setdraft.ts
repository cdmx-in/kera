// The question editor's pure side: required facts as lines of plain words, and eval cases to drafts and back without
// losing what the editor does not show.
import type { EvalCase } from './evals'

// what Go's regexp treats as special (regexp.QuoteMeta)
const META = /[\\.+*?()|[\]{}^$]/g
export const escapeFact = (words: string) => words.replace(META, '\\$&')
const unescapeFact = (pattern: string) => pattern.replace(/\\([\\.+*?()|[\]{}^$])/g, '$1')

/** One line of the editor is one fact: `|` between alternatives, /…/ is a regular expression, the rest is matched as written. */
export function parseFactLine(line: string): string[] {
  const out: string[] = []
  let rest = line.trim()
  while (rest) {
    const re = /^\/(.*?)\/\s*(?:\||$)/.exec(rest)
    if (re) {
      if (re[1]) out.push(re[1])
      rest = rest.slice(re[0].length).trim()
      continue
    }
    const at = rest.indexOf('|')
    const word = (at < 0 ? rest : rest.slice(0, at)).trim()
    if (word) out.push(escapeFact(word))
    rest = at < 0 ? '' : rest.slice(at + 1).trim()
  }
  return out
}

/** A stored pattern as the editor shows it: plain words when typing them gives the same pattern back, else /pattern/. */
function shown(pattern: string): string {
  const words = unescapeFact(pattern)
  const back = parseFactLine(words)
  return back.length === 1 && back[0] === pattern && !words.includes('\n') ? words : `/${pattern.replace(/\n/g, '\\n')}/`
}
export const factLine = (alternatives: string[]) => alternatives.map(shown).join(' | ')

/** The editor's text as facts. A line that was not touched keeps its stored patterns exactly. */
export function parseFacts(text: string, stored: string[][] = []): string[][] {
  const keep = new Map(stored.map((f) => [factLine(f), f]))
  return text
    .split('\n')
    .map((l) => keep.get(l.trim()) ?? parseFactLine(l))
    .filter((f) => f.length)
}

export type Split = '' | 'dev' | 'test'
export interface Draft {
  key: string
  /** the stored question: every field the editor does not show goes back from here */
  orig?: EvalCase
  q: string
  ref: string
  facts: string
  split: Split
}

const factsText = (c?: EvalCase) => (c?.facts ?? []).map(factLine).join('\n')

export const toDraft = (c: EvalCase | undefined, key: string): Draft => ({ key, orig: c, q: c?.q ?? '', ref: c?.ref ?? '', facts: factsText(c), split: (c?.split ?? '') as Split })

const draftFacts = (d: Draft) => (d.orig && d.facts === factsText(d.orig) ? (d.orig.facts ?? []) : parseFacts(d.facts, d.orig?.facts ?? []))

/** The questions to save, and which draft each id came from (the server names a question by id). Blank new ones are left out. */
export function toCases(drafts: Draft[]): { cases: Partial<EvalCase>[]; keyOf: Record<string, string> } {
  const used = new Set(drafts.map((d) => d.orig?.id))
  const keyOf: Record<string, string> = {}
  let n = 0
  const cases = drafts
    .filter((d) => d.orig || d.q.trim() || d.ref.trim() || d.facts.trim())
    .map((d) => {
      let id = d.orig?.id
      if (!id) {
        do id = `q${String(++n).padStart(2, '0')}`
        while (used.has(id))
      }
      keyOf[id] = d.key
      const c: Partial<EvalCase> = { ...d.orig, id, q: d.q, ref: d.ref, facts: draftFacts(d), split: d.split || undefined }
      return c
    })
  return { cases, keyOf }
}

export interface SetCounts {
  questions: number
  dev: number
  test: number
  with_facts: number
  split_without_facts: number
}

export function countDrafts(drafts: Draft[]): SetCounts {
  const { cases } = toCases(drafts)
  return {
    questions: cases.length,
    dev: cases.filter((c) => c.split === 'dev').length,
    test: cases.filter((c) => c.split === 'test').length,
    with_facts: cases.filter((c) => c.facts?.length).length,
    split_without_facts: cases.filter((c) => c.split && !c.facts?.length).length,
  }
}

/** Why a round cannot measure on a set, in plain words; empty = it can. The rule is the server's (improver.unusable). */
export function setReasons(c: SetCounts): string[] {
  const out: string[] = []
  if (!c.dev && !c.test) out.push('No question is marked dev or held-out.')
  else if (!c.dev) out.push('No question is marked dev.')
  else if (!c.test) out.push('No question is held-out.')
  const n = c.split_without_facts
  if (n) out.push(`${n} ${n === 1 ? 'question marked dev or held-out has' : 'questions marked dev or held-out have'} no required facts.`)
  else if (out.length && c.questions && !c.with_facts) out.push('No question has required facts.')
  return out
}
