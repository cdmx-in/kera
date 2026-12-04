// For render tests: static markup cannot open the real listbox, so this stands in for ui/Select and lists its options.
// Use: vi.mock('@/ui/Select', () => import('@/ui/selectMock'))
import type { SelectOption } from './Select'

export function Select({ value, options, placeholder, ...data }: { value: string; options: SelectOption[]; placeholder?: string; onChange?: unknown; [data: `data-${string}`]: string | undefined }) {
  return (
    <select value={value} onChange={() => {}} data-testid={data['data-testid']}>
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}
