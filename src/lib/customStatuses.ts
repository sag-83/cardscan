/**
 * User-defined statuses on every card ("VIP", "Sent catalog", …).
 *
 * The list lives in the store (this device) and in Supabase `app_settings`
 * (every device). Each card keeps the ids switched on in `custom_statuses`.
 * Deleting a status strips it from every card and records a tombstone so an
 * older copy on another device can't resurrect it.
 */

import type { Contact } from '../types/contact'
import {
  BUILT_IN_STATUS_LABELS,
  type BuiltInStatusKey,
  type BuiltInStatusState,
  type CustomStatus,
  type CustomStatusList,
} from '../types/status'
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
  const builtIns: Partial<Record<BuiltInStatusKey, BuiltInStatusState>> = {}
  for (const key of Object.keys(BUILT_IN_STATUS_LABELS) as BuiltInStatusKey[]) {
    const x = a.builtIns?.[key]
    const y = b.builtIns?.[key]
    const newest = !x ? y : !y ? x : (x.at >= y.at ? x : y)
    if (newest) builtIns[key] = newest
  }
  return {
    statuses,
    deleted: [...deleted],
    updated_at: [a.updated_at, b.updated_at].sort().pop() ?? '',
    builtIns,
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
    ...list,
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

// ─── Built-in statuses (Showed Goods / Current Customer / Old Customer) ─────

/** Built-in statuses that haven't been deleted, in their usual order. */
export function useVisibleBuiltIns(): Record<BuiltInStatusKey, boolean> {
  const builtIns = useStore((s) => s.customStatusList.builtIns)
  return {
    visited: !builtIns?.visited?.hidden,
    is_customer: !builtIns?.is_customer?.hidden,
    is_old_customer: !builtIns?.is_old_customer?.hidden,
  }
}

export function isBuiltInHidden(key: BuiltInStatusKey): boolean {
  return Boolean(useStore.getState().customStatusList.builtIns?.[key]?.hidden)
}

async function saveChangedCards(ids: Set<string>): Promise<boolean> {
  if (IS_DEMO_MODE || !ids.size) return true
  const updated = useStore.getState().contacts.filter((c) => ids.has(c.id))
  const res = await saveContactsToDB(updated, { skipDedupe: true })
  return res.failed === 0
}

/**
 * Delete a built-in status: hide it everywhere and switch it off on every
 * card. Which cards had it on is kept so Restore can put it back.
 */
export async function deleteBuiltInStatus(key: BuiltInStatusKey): Promise<{ cardsUpdated: number; synced: boolean }> {
  const state = useStore.getState()
  const affected = state.contacts.filter((c) => Boolean(c[key]))
  const list = state.customStatusList
  const next: CustomStatusList = {
    ...list,
    builtIns: {
      ...list.builtIns,
      [key]: { hidden: true, ids: affected.map((c) => c.id), at: new Date().toISOString() },
    },
    updated_at: new Date().toISOString(),
  }
  state.setCustomStatusList(next)
  for (const c of affected) state.updateContact(c.id, { [key]: false } as Partial<Contact>)
  const listSynced = await pushList(next)
  const cardsSynced = await saveChangedCards(new Set(affected.map((c) => c.id)))
  return { cardsUpdated: affected.length, synced: listSynced && cardsSynced }
}

/** Bring a deleted built-in status back, switched on again for the cards that had it. */
export async function restoreBuiltInStatus(key: BuiltInStatusKey): Promise<{ cardsUpdated: number; synced: boolean }> {
  const state = useStore.getState()
  const list = state.customStatusList
  const saved = list.builtIns?.[key]
  const ids = new Set(saved?.ids ?? [])
  const next: CustomStatusList = {
    ...list,
    builtIns: { ...list.builtIns, [key]: { hidden: false, ids: [], at: new Date().toISOString() } },
    updated_at: new Date().toISOString(),
  }
  state.setCustomStatusList(next)
  const restored = state.contacts.filter((c) => ids.has(c.id))
  for (const c of restored) state.updateContact(c.id, { [key]: true } as Partial<Contact>)
  const listSynced = await pushList(next)
  const cardsSynced = await saveChangedCards(new Set(restored.map((c) => c.id)))
  return { cardsUpdated: restored.length, synced: listSynced && cardsSynced }
}

// ─── Per-card remove / re-add (the default since Dec 2026) ──────────────────

const BUILT_IN_ALIASES: Record<string, BuiltInStatusKey> = {
  'showed goods': 'visited',
  'goods shown': 'visited',
  'shown goods': 'visited',
  'current customer': 'is_customer',
  customer: 'is_customer',
  'old customer': 'is_old_customer',
  'former customer': 'is_old_customer',
}

function labelKey(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Remove a status from ONE card's list (and switch it off there). Other cards keep it. */
export function removeStatusFromCard(contact: Contact, statusId: string): Contact {
  const hidden = [...new Set([...(contact.hidden_statuses ?? []), statusId])]
  const patch: Partial<Contact> = { hidden_statuses: hidden }
  if (statusId in BUILT_IN_STATUS_LABELS) {
    (patch as Record<string, unknown>)[statusId] = false
  } else {
    patch.custom_statuses = (contact.custom_statuses ?? []).filter((id) => id !== statusId)
  }
  useStore.getState().updateContact(contact.id, patch)
  return { ...contact, ...patch }
}

/**
 * "+ Add status" on a card. A name that matches an existing status (built-in
 * or custom, ignoring case/spacing) re-joins that status on this card instead
 * of creating a duplicate. A new name creates a status every card can use.
 * Either way it's switched on for this card.
 */
export async function addStatusToCard(contact: Contact, rawLabel: string): Promise<{
  contact: Contact | null
  label: string
  reused: boolean
  error?: string
  /** False when a brand-new status couldn't be saved to Supabase (kept on this device, retried at next sync). */
  synced?: boolean
}> {
  const label = rawLabel.trim().replace(/\s+/g, ' ')
  if (!label) return { contact: null, label, reused: false, error: 'Type a name for the status.' }
  const key = labelKey(label)
  const state = useStore.getState()
  const hidden = contact.hidden_statuses ?? []

  const builtIn = BUILT_IN_ALIASES[key]
    ?? (Object.keys(BUILT_IN_STATUS_LABELS) as BuiltInStatusKey[]).find((k) => labelKey(BUILT_IN_STATUS_LABELS[k]) === key)
  if (builtIn) {
    const patch = { hidden_statuses: hidden.filter((id) => id !== builtIn), [builtIn]: true } as Partial<Contact>
    state.updateContact(contact.id, patch)
    return { contact: { ...contact, ...patch }, label: BUILT_IN_STATUS_LABELS[builtIn], reused: true }
  }

  const existing = state.customStatusList.statuses.find((s) => labelKey(s.label) === key)
  let statusId = existing?.id
  let finalLabel = existing?.label ?? label
  let synced = true
  if (!statusId) {
    const created = await addCustomStatus(label)
    if (!created.status) return { contact: null, label, reused: false, error: created.error }
    statusId = created.status.id
    finalLabel = created.status.label
    synced = created.synced
  }
  const patch: Partial<Contact> = {
    hidden_statuses: hidden.filter((id) => id !== statusId),
    custom_statuses: [...new Set([...(contact.custom_statuses ?? []), statusId])],
  }
  state.updateContact(contact.id, patch)
  return { contact: { ...contact, ...patch }, label: finalLabel, reused: Boolean(existing), synced }
}
