import { useId, useState } from 'react'
import { Popover } from 'radix-ui'
import { Plus } from 'lucide-react'
import type { AdminUser } from './api'
import { useDebounced, UserAvatar, useUserSearch } from './Users'
import { inputCls } from './ui'

/** Highlighted row after a key press in the search box (wraps around); null = the key is not ours. */
export function stepActive(key: string, active: number, count: number): number | null {
  if (!count) return null
  if (key === 'ArrowDown') return (active + 1) % count
  if (key === 'ArrowUp') return (active - 1 + count) % count
  return null
}

/** Search box that lists matching users; picking one calls onPick. A combobox: arrows move, Enter picks, Esc closes the list. */
export function UserPicker({ onPick, exclude = [], placeholder = 'Add a user by name or email' }: { onPick: (u: AdminUser) => void; exclude?: string[]; placeholder?: string }) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState(false)
  const query = useDebounced(q.trim())
  const res = useUserSearch(query)
  const hits = query ? (res.data?.users ?? []).filter((u) => !exclude.includes(u.id)).slice(0, 8) : []
  const open = hits.length > 0 && !closed
  const cur = Math.min(active, hits.length - 1)
  const listId = useId()
  // Like ui/Select: inside a modal <dialog> the list portals into it (the top layer hides <body>), so the dialog's scrolling body no longer clips it.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const container = anchor?.closest('dialog') ?? undefined
  const pick = (u: AdminUser) => (onPick(u), setQ(''), setActive(0))
  return (
    <Popover.Root open={open} onOpenChange={(o) => !o && setClosed(true)}>
      <Popover.Anchor ref={setAnchor}>
        <input
          type="search"
          value={q}
          onChange={(e) => (setQ(e.target.value), setActive(0), setClosed(false))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && open) return e.preventDefault(), pick(hits[cur])
            const next = stepActive(e.key, cur, hits.length)
            if (next === null) return
            e.preventDefault()
            setActive(open ? next : 0)
            setClosed(false)
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open ? `${listId}-${cur}` : undefined}
          className={inputCls}
          data-testid="user-picker"
        />
      </Popover.Anchor>
      <Popover.Portal container={container}>
        <Popover.Content
          id={listId}
          role="listbox"
          aria-label="Matching users"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          // focus stays in the search box; clicking it is not "outside"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => anchor?.contains(e.target as Node) && e.preventDefault()}
          className="z-50 max-h-[min(20rem,var(--radix-popover-content-available-height))] min-w-[var(--radix-popover-trigger-width)] max-w-[min(28rem,calc(100vw-1rem))] overflow-y-auto rounded-lg border border-line bg-surface p-1 text-fg shadow-pop"
          data-testid="user-picker-list"
        >
          {hits.map((u, i) => (
            <div
              key={u.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === cur}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => i !== cur && setActive(i)}
              onClick={() => pick(u)}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-surface-2"
            >
              <UserAvatar id={u.id} size={22} />
              <span className="min-w-0 flex-1 truncate">
                {u.name} <span className="text-muted">{u.email}</span>
              </span>
              <Plus size={14} className="text-muted" />
            </div>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
