/**
 * Trip map status layers: Customers / Non-customers / Goods shown, plus any
 * user-added status the user pins to the map bar. Each added status gets its
 * own color, never one already used by the built-in layers or another chip.
 */

import { useEffect, useState } from 'react'
import type { Contact } from '../types/contact'

// Deep, saturated shades — the light iOS greens/oranges washed out on the
// beige street map.
export const CUSTOMER_COLOR = '#12a150'
export const PROSPECT_COLOR = '#f06a00'
export const GOODS_COLOR = '#0091c2'

/** Colors for added status chips — none clash with green / orange / teal above. */
const LAYER_PALETTE = [
  '#5e5ce6', '#ff2d55', '#bf5af2', '#a2845e', '#0040dd', '#d10069',
  '#7d4cdb', '#8e8e93', '#c9a227', '#2f8f83', '#e05d2b', '#4a6cf7',
]

export type MapStatusChip = { id: string; color: string }

const STORAGE_KEY = 'cs_trip_map_status_chips_v1'
const EVENT = 'cs-trip-map-status-chips'

function load(): MapStatusChip[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    return Array.isArray(raw) ? raw.filter((c) => c && typeof c.id === 'string' && typeof c.color === 'string') : []
  } catch {
    return []
  }
}

function save(list: MapStatusChip[]) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)) } catch { /* ignore */ }
  window.dispatchEvent(new Event(EVENT))
}

/** Status chips the user added to the map bar (kept on this device). */
export function useMapStatusChips(): {
  chips: MapStatusChip[]
  add: (statusId: string) => void
  remove: (statusId: string) => void
} {
  const [chips, setChips] = useState<MapStatusChip[]>(load)
  useEffect(() => {
    const sync = () => setChips(load())
    window.addEventListener(EVENT, sync)
    return () => window.removeEventListener(EVENT, sync)
  }, [])
  return {
    chips,
    add: (statusId) => {
      const current = load()
      if (current.some((c) => c.id === statusId)) return
      const used = new Set(current.map((c) => c.color))
      const color = LAYER_PALETTE.find((c) => !used.has(c))
        ?? LAYER_PALETTE[current.length % LAYER_PALETTE.length]
      save([...current, { id: statusId, color }])
    },
    remove: (statusId) => save(load().filter((c) => c.id !== statusId)),
  }
}

/**
 * 'all' | 'customer' | 'goods' | 'prospect' | `status:<id>`
 * customer / goods / prospect never overlap, so they add up to All:
 *   customer = Current Customer on
 *   goods    = Showed Goods on, not a customer yet
 *   prospect = neither (not shown goods yet)
 * Added statuses are tags and can overlap anything.
 */
export type TripMapFilter = string

export function statusFilter(id: string): TripMapFilter {
  return `status:${id}`
}

export function contactMatchesMapFilter(c: Contact, filter: TripMapFilter): boolean {
  if (filter === 'all') return true
  // "Stores to visit" only: the grey Google stores, none of your cards.
  if (filter === 'leads') return false
  if (filter === 'customer') return Boolean(c.is_customer)
  if (filter === 'prospect') return !c.is_customer && !c.visited
  if (filter === 'goods') return !c.is_customer && Boolean(c.visited)
  if (filter.startsWith('status:')) return (c.custom_statuses ?? []).includes(filter.slice(7))
  return true
}

/**
 * Pin color. With a layer selected every visible pin wears that layer's color.
 * On "All": an added status wins (first chip first), then Customer, then
 * Goods shown, then Non-customer.
 */
export function mapPinColor(c: Contact | undefined, filter: TripMapFilter, chips: MapStatusChip[]): string {
  if (filter === 'goods') return GOODS_COLOR
  if (filter.startsWith('status:')) {
    return chips.find((ch) => ch.id === filter.slice(7))?.color ?? GOODS_COLOR
  }
  if (!c) return PROSPECT_COLOR
  if (filter === 'all') {
    const own = new Set(c.custom_statuses ?? [])
    const chip = chips.find((ch) => own.has(ch.id))
    if (chip) return chip.color
  }
  if (c.is_customer) return CUSTOMER_COLOR
  if (c.visited) return GOODS_COLOR
  return PROSPECT_COLOR
}
