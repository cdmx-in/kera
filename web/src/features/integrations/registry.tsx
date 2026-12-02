// Integration kinds -> the slots they fill. New kinds need a core change, by design.
import type { ComponentType } from 'react'
import { useTools } from '@/api/queries'
import type { Integration } from '@/lib/ui-config'
import { uiConfig } from '@/lib/ui-config'
import { OAuthPlusItem, OAuthSettingsRow } from './oauth'
import { ExtensionHeaderButton } from './extension'

type Slot = ComponentType<{ integration: never }>

const kinds: Record<Integration['kind'], { PlusMenuItem?: Slot; HeaderButton?: Slot; SettingsRow?: Slot }> = {
  oauthToolServer: { PlusMenuItem: OAuthPlusItem as Slot, SettingsRow: OAuthSettingsRow as Slot },
  extensionInstall: { HeaderButton: ExtensionHeaderButton as Slot },
}

type SlotName = 'PlusMenuItem' | 'HeaderButton' | 'SettingsRow'

/** The integrations that fill a slot. An app's entry is only for people whose tool list has its server: a server granted to a group is not offered to others. */
function useSlot(slot: SlotName, filter?: (i: Integration) => boolean): Integration[] {
  const { data } = useTools()
  return uiConfig().integrations.filter(
    (i) => kinds[i.kind]?.[slot] && (!filter || filter(i)) && (i.kind !== 'oauthToolServer' || !data || data.some((s) => s.id === i.toolServerId)),
  )
}

export function IntegrationSlots({ slot, filter }: { slot: SlotName; filter?: (i: Integration) => boolean }) {
  return (
    <>
      {useSlot(slot, filter).map((i) => {
        const C = kinds[i.kind][slot] as ComponentType<{ integration: Integration }>
        return <C key={i.id} integration={i} />
      })}
    </>
  )
}

export const useHasSlot = (slot: SlotName, filter?: (i: Integration) => boolean) => useSlot(slot, filter).length > 0
