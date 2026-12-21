import { Bell, BookOpen, Brain, Calendar, Code2, FileText, Filter, Folder, Globe, HelpCircle, History, Languages, LayoutGrid, Mail, Pencil, Presentation, Puzzle, Search, Sheet, ShieldCheck, Sparkles, Tag, Terminal, Webhook, Wrench, type LucideIcon } from 'lucide-react'
import type { ToolKind } from './ui-config'

// Icon names usable in toolDisplay / features / integrations config and on hook servers.
const byName: Record<string, LucideIcon> = {
  search: Search,
  globe: Globe,
  web: Globe,
  file: FileText,
  read: BookOpen,
  book: BookOpen,
  code: Code2,
  terminal: Terminal,
  brain: Brain,
  memory: Brain,
  pencil: Pencil,
  write: Pencil,
  help: HelpCircle,
  ask: HelpCircle,
  sheet: Sheet,
  calendar: Calendar,
  mail: Mail,
  presentation: Presentation,
  slides: Presentation,
  folder: Folder,
  drive: Folder,
  history: History,
  sheets: Sheet,
  puzzle: Puzzle,
  sparkles: Sparkles,
  wrench: Wrench,
  webhook: Webhook,
  shield: ShieldCheck,
  'shield-check': ShieldCheck,
  filter: Filter,
  'layout-grid': LayoutGrid,
  cards: LayoutGrid,
  tag: Tag,
  bell: Bell,
  languages: Languages,
}

/** One name per icon (the first, aliases left out), for pickers. */
export const iconNames = Object.keys(byName).filter((k, i, all) => all.findIndex((x) => byName[x] === byName[k]) === i)

/** The icon a name stands for, or undefined for an unknown name. */
export const namedIcon = (name?: string): LucideIcon | undefined => (name && Object.hasOwn(byName, name) ? byName[name] : undefined)

const byKind: Record<ToolKind, LucideIcon> = { search: Search, read: BookOpen, code: Terminal, ask: HelpCircle, write: Pencil, memory: Brain, other: Wrench }

export function iconFor(name?: string, kind?: ToolKind): LucideIcon {
  return namedIcon(name) || byKind[kind ?? 'other'] || Wrench
}
