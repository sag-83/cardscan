/**
 * Real deletes. Removing a card used to drop only the local copy, so the next
 * cloud pull (every 30s) put it straight back — and a duplicate Supabase row
 * of the same shop could bring it back even after the row itself was gone.
 *
 * Now a delete:
 *  1. removes the card here and its Supabase row,
 *  2. leaves a tombstone (id + duplicate fingerprint) so no pull, realtime
 *     event or leftover duplicate row can resurrect it,
 *  3. shares the tombstones through app_settings so other devices — even one
 *     that was offline and still holds the card — drop it too.
 * A brand-new scan of the same shop (created after the delete) is kept.
 */

import type { Contact } from '../types/contact'
import { useStore } from '../store/useStore'
import { contactDedupKey } from './utils'
import { deleteContactFromDB, fetchAppSetting, saveAppSetting } from './supabase'
import { deleteImages } from './imageStore'
import { IS_DEMO_MODE } from './demo'

type Tombstone = { id: string; key?: string; at: number }

const LOCAL_KEY = 'cs_deleted_contacts_v1'
const SETTINGS_KEY = 'deleted_contacts'
const KEEP_MS = 365 * 24 * 60 * 60 * 1000
const MAX_TOMBSTONES = 5000

function load(): Tombstone[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]')
    return Array.isArray(raw) ? raw.filter((t) => t && typeof t.id === 'string') : []
  } catch {
    return []
  }
}

function prune(list: Tombstone[]): Tombstone[] {
  const cutoff = Date.now() - KEEP_MS
  const byId = new Map<string, Tombstone>()
  for (const t of list) {
    if (!t.id || !(t.at > cutoff)) continue
    const prev = byId.get(t.id)
    if (!prev || t.at > prev.at) byId.set(t.id, t)
  }
  return [...byId.values()].sort((a, b) => b.at - a.at).slice(0, MAX_TOMBSTONES)
}

function save(list: Tombstone[]) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(list))
  } catch {
    /* storage full — the cloud copy still protects the delete */
  }
}

/** Fingerprint used for duplicates; skipped when it's only the card id. */
function fingerprint(c: Contact): string | undefined {
  const key = contactDedupKey(c)
  return key.startsWith('id:') ? undefined : key
}

function createdMs(c: Contact): number {
  const t = new Date(c.created_at || c.scanned_at || '').getTime()
  return Number.isFinite(t) ? t : 0
}

/** Test: was this card (or a duplicate of it, made before the delete) deleted? */
export function deletedContactTest(list: Tombstone[] = load()): (c: Contact) => boolean {
  if (!list.length) return () => false
  const ids = new Set(list.map((t) => t.id))
  const keys = new Map<string, number>()
  for (const t of list) if (t.key) keys.set(t.key, Math.max(keys.get(t.key) ?? 0, t.at))
  return (c) => {
    if (ids.has(c.id)) return true
    const key = fingerprint(c)
    if (!key) return false
    const at = keys.get(key)
    return at !== undefined && createdMs(c) <= at
  }
}

/** Pull the shared tombstone list, merge it with this device's, push back. */
export async function syncDeletedContacts(): Promise<Tombstone[]> {
  const local = load()
  if (IS_DEMO_MODE) return local
  const cloud = await fetchAppSetting<Tombstone[]>(SETTINGS_KEY).catch(() => null)
  const merged = prune([...local, ...(Array.isArray(cloud) ? cloud : [])])
  save(merged)
  if (!Array.isArray(cloud) || cloud.length !== merged.length) void saveAppSetting(SETTINGS_KEY, merged)
  return merged
}

/**
 * Delete cards everywhere. Local removal is instant; the Supabase delete and
 * the shared tombstone run after. Returns whether every cloud delete worked.
 */
export async function deleteContactsEverywhere(contacts: Contact[]): Promise<{ cloudOk: boolean }> {
  if (!contacts.length) return { cloudOk: true }
  const store = useStore.getState()
  const now = Date.now()
  const list = prune([...contacts.map((c) => ({ id: c.id, key: fingerprint(c), at: now })), ...load()])
  save(list)

  for (const c of contacts) store.deleteContact(c.id)
  void deleteImages(contacts.flatMap((c) => [`${c.id}_front`, `${c.id}_back`]))

  if (IS_DEMO_MODE) return { cloudOk: true }
  void saveAppSetting(SETTINGS_KEY, list)
  const results = await Promise.all(contacts.map((c) => deleteContactFromDB(c.id).catch(() => false)))
  return { cloudOk: results.every(Boolean) }
}
