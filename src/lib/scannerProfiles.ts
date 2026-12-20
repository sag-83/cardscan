/**
 * "Scanned by" — which team member scanned each card (AG, SG, …).
 * Every card from before this existed counts as AG. The profile list syncs
 * across devices through app_settings.
 */

import { useMemo } from 'react'
import type { Contact } from '../types/contact'
import { useStore } from '../store/useStore'
import { fetchAppSetting, saveAppSetting } from './supabase'
import { IS_DEMO_MODE } from './demo'

export const DEFAULT_SCANNER = 'AG'
const SETTINGS_KEY = 'scanner_profiles'

/** Normalised initials: trimmed, upper-case, max 6 characters. */
export function normalizeProfile(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 6)
}

/** Who scanned this card ("AG" when it predates the feature). */
export function scannedBy(c: Pick<Contact, 'scanned_by'>): string {
  return normalizeProfile(c.scanned_by || '') || DEFAULT_SCANNER
}

export function useScannerProfiles(): string[] {
  return useStore((s) => s.scannerProfiles)
}

/** Profiles plus any that appear on cards (so a filter never hides a card). */
export function profilesInUse(contacts: Contact[], profiles: string[]): string[] {
  const all = new Set(profiles.map(normalizeProfile).filter(Boolean))
  for (const c of contacts) all.add(scannedBy(c))
  return [...all]
}

export async function addScannerProfile(raw: string): Promise<{ ok: boolean; error?: string }> {
  const name = normalizeProfile(raw)
  if (!name) return { ok: false, error: 'Type initials, e.g. SG.' }
  const { scannerProfiles, setScannerProfiles } = useStore.getState()
  if (scannerProfiles.includes(name)) return { ok: false, error: `${name} already exists.` }
  const next = [...scannerProfiles, name]
  setScannerProfiles(next)
  if (!IS_DEMO_MODE) void saveAppSetting(SETTINGS_KEY, next)
  return { ok: true }
}

/** Remove a profile from the picker. Cards it scanned keep their label. */
export async function removeScannerProfile(name: string): Promise<void> {
  const { scannerProfiles, setScannerProfiles, lastScanner, setLastScanner } = useStore.getState()
  const next = scannerProfiles.filter((p) => p !== name)
  if (!next.length) return
  setScannerProfiles(next)
  if (lastScanner === name) setLastScanner(next[0])
  if (!IS_DEMO_MODE) void saveAppSetting(SETTINGS_KEY, next)
}

/** Cloud pull: adopt the shared list (cloud wins), seeding it if missing. */
export async function syncScannerProfilesFromCloud(): Promise<void> {
  if (IS_DEMO_MODE) return
  const cloud = await fetchAppSetting<string[]>(SETTINGS_KEY)
  const state = useStore.getState()
  if (Array.isArray(cloud) && cloud.length) {
    const clean = cloud.map((p) => normalizeProfile(String(p))).filter(Boolean)
    if (JSON.stringify(clean) !== JSON.stringify(state.scannerProfiles)) state.setScannerProfiles(clean)
  } else {
    void saveAppSetting(SETTINGS_KEY, state.scannerProfiles)
  }
}

/** Contacts after the app-wide "Scanned by" filter — every screen reads this. */
export function useScopedContacts(): Contact[] {
  const contacts = useStore((s) => s.contacts)
  const filter = useStore((s) => s.scannerFilter)
  return useMemo(
    () => (filter ? contacts.filter((c) => scannedBy(c) === filter) : contacts),
    [contacts, filter],
  )
}

export type ScannerOutreach = {
  profile: string
  total: number
  customers: number
  goodsShown: number
  newThisMonth: number
  conversion: number
}

/** Per-person outreach (cards scanned, customers won) across all contacts. */
export function outreachByScanner(contacts: Contact[], profiles: string[], now = new Date()): ScannerOutreach[] {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const rows = new Map<string, ScannerOutreach>()
  for (const p of profilesInUse(contacts, profiles)) {
    rows.set(p, { profile: p, total: 0, customers: 0, goodsShown: 0, newThisMonth: 0, conversion: 0 })
  }
  for (const c of contacts) {
    const row = rows.get(scannedBy(c))!
    row.total += 1
    if (c.is_customer) row.customers += 1
    if (c.visited) row.goodsShown += 1
    const dt = new Date(c.created_at || c.scanned_at || '')
    if (Number.isFinite(dt.getTime()) && dt >= monthStart) row.newThisMonth += 1
  }
  for (const row of rows.values()) row.conversion = row.total ? (row.customers / row.total) * 100 : 0
  return [...rows.values()]
}
