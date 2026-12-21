// The user search box: a combobox whose list floats outside the dialog body (checked in a real browser);
// here the static markup and the arrow-key stepping.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { stepActive, UserPicker } from './UserPicker'

describe('UserPicker', () => {
  it('is a collapsed combobox that owns its list until a search matches', () => {
    const h = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <UserPicker onPick={() => {}} placeholder="Add a user…" />
      </QueryClientProvider>,
    )
    expect(h).toMatch(/<input type="search"[^>]*role="combobox"[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"[^>]*aria-autocomplete="list"/)
    expect(h).toContain('aria-label="Add a user…"')
    expect(h).not.toContain('aria-activedescendant')
    expect(h).not.toContain('role="listbox"')
  })
  it('steps the highlighted row with the arrows, wrapping at both ends', () => {
    expect(stepActive('ArrowDown', 0, 3)).toBe(1)
    expect(stepActive('ArrowDown', 2, 3)).toBe(0)
    expect(stepActive('ArrowUp', 0, 3)).toBe(2)
    expect(stepActive('ArrowUp', 2, 3)).toBe(1)
  })
  it('leaves other keys and an empty list alone', () => {
    expect(stepActive('a', 0, 3)).toBeNull()
    expect(stepActive('ArrowDown', 0, 0)).toBeNull()
  })
})
