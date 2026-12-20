/**
 * User-defined statuses on every card ("VIP", "Sent catalog", …).
 *
 * The list lives in the store (this device) and in Supabase `app_settings`
 * (every device). Each card keeps the ids switched on in `custom_statuses`.
 * Deleting a status strips it from every card and records a tombstone so an
 * older copy on another device can't resurrect it.
 */

import type { Contact } from '../types/contact'
import type { CustomStatus, CustomStatusList } from '../types/status'
import { useStore } from '../store/useStore'
import {
  fetchCustomStatusListFromDB,
  saveContactsToDB,
  saveCustomStatusListToDB,
} from './supabase'
import { IS_DEMO_MODE } from './demo'

export const STATUS_COLORS = ['#5e5ce6', '#ff375f', '#30b0c7', '#ff9f0a', '#bf5af2', '#32d74b', '#64d2ff', '#ac8e68']

function uid(): string {
  return `st_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

/** Union two lists; anything deleted on either side stays deleted. */
export function mergeStatusLists(a: CustomStatusList, b: CustomStatusList): CustomStatusList {
  const deleted = new Set([...a.deleted, ...b.deleted])
  const byId = new Map<string, CustomStatus>()
  for (const s of [...a.statuses, ...b.statuses]) {
    if (!deleted.has(s.id) && !byId.has(s.id)) byId.set(s.id, s)
  }
  const statuses = [...byId.values()].sort((x, y) => x.created_at.localeCompare(y.created_at))
  return {
    statuses,
    deleted: [...deleted],
    updated_at: [a.updated_at, b.updated_at].sort().pop() ?? '',
  }
}

/** Live statuses for display. */
export function useCustomStatuses(): CustomStatus[] {
  return useStore((s) => s.customStatusList.statuses)
}

async function pushList(list: CustomStatusList): Promise<boolean> {
  if (IS_DEMO_MODE) return true
  return saveCustomStatusListToDB(list)
}

/** Add a status. Returns the new status, or null if the label is blank / taken. */
export async function addCustomStatus(rawLabel: string): Promise<{ status: CustomStatus | null; synced: boolean; error?: string }> {
  const label = rawLabel.trim().replace(/\s+/g, ' ')
  if (!label) return { status: null, synced: false, error: 'Type a name for the status.' }
  const { customStatusList, setCustomStatusList } = useStore.getState()
  const taken = customStatusList.statuses.some((s) => s.label.toLowerCase() === label.toLowerCase())
  const builtIn = ['showed goods', 'goods shown', 'current customer', 'customer', 'old customer']
  if (taken || builtIn.includes(label.toLowerCase())) {
    return { status: null, synced: false, error: `“${label}” already exists.` }
  }
  const status: CustomStatus = {
    id: uid(),
    label,
    color: STATUS_COLORS[customStatusList.statuses.length % STATUS_COLORS.length],
    created_at: new Date().toISOString(),
  }
  const next: CustomStatusList = {
    ...customStatusList,
    statuses: [...customStatusList.statuses, status],
    updated_at: status.created_at,
  }
  setCustomStatusList(next)
  return { status, synced: await pushList(next) }
}

/** Contacts that currently have this status switched on. */
export function contactsWithStatus(contacts: Contact[], statusId: string): Contact[] {
  return contacts.filter((c) => (c.custom_statuses ?? []).includes(statusId))
}

/**
 * Delete a status everywhere: from the list, and from every card that had it
 * (saved to the cloud so other devices drop it too).
 */
export async function deleteCustomStatus(statusId: string): Promise<{ cardsUpdated: number; synced: boolean }> {
  const state = useStore.getState()
  const list = state.customStatusList
  const next: CustomStatusList = {
    statuses: list.statuses.filter((s) => s.id !== statusId),
    deleted: [...new Set([...list.deleted, statusId])],
    updated_at: new Date().toISOString(),
  }
  state.setCustomStatusList(next)

  const affected = contactsWithStatus(state.contacts, statusId)
  for (const c of affected) {
    state.updateContact(c.id, {
      custom_statuses: (c.custom_statuses ?? []).filter((id) => id !== statusId),
    })
  }

  let synced = await pushList(next)
  if (!IS_DEMO_MODE && affected.length) {
    const ids = new Set(affected.map((c) => c.id))
    const updated = useStore.getState().contacts.filter((c) => ids.has(c.id))
    const res = await saveContactsToDB(updated, { skipDedupe: true })
    if (res.failed) synced = false
  }
  return { cardsUpdated: affected.length, synced }
}

/** Flip one status on a card. */
export function toggleContactStatus(contact: Contact, statusId: string): Contact {
  const current = contact.custom_statuses ?? []
  const nextIds = current.includes(statusId)
    ? current.filter((id) => id !== statusId)
    : [...current, statusId]
  useStore.getState().updateContact(contact.id, { custom_statuses: nextIds })
  return { ...contact, custom_statuses: nextIds }
}

/**
 * Cloud pull: merge the shared list, then strip any deleted ids still sitting
 * on local cards (e.g. deleted on another device while this one was offline).
 */
export async function syncCustomStatusesFromCloud(): Promise<void> {
  if (IS_DEMO_MODE) return
  const cloud = await fetchCustomStatusListFromDB()
  const state = useStore.getState()
  const local = state.customStatusList
  const merged = cloud ? mergeStatusLists(local, cloud) : local
  if (JSON.stringify(merged) !== JSON.stringify(local)) state.setCustomStatusList(merged)
  // Local had statuses the cloud lacked (offline adds, or table just created).
  if (!cloud || JSON.stringify(merged) !== JSON.stringify(cloud)) {
    if (merged.statuses.length || merged.deleted.length) void saveCustomStatusListToDB(merged)
  }

  if (!merged.deleted.length) return
  const dead = new Set(merged.deleted)
  const stale = state.contacts.filter((c) => (c.custom_statuses ?? []).some((id) => dead.has(id)))
  if (!stale.length) return
  for (const c of stale) {
    state.updateContact(c.id, { custom_statuses: (c.custom_statuses ?? []).filter((id) => !dead.has(id)) })
  }
  const ids = new Set(stale.map((c) => c.id))
  void saveContactsToDB(useStore.getState().contacts.filter((c) => ids.has(c.id)), { skipDedupe: true })
}
