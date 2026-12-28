/**
 * Every Google Maps call the app makes is counted here, and each kind stops
 * hard before Google's free monthly allowance runs out, so the key never
 * costs money. Counts are per device and summed across devices through
 * app_settings ('places_usage').
 *
 * Google's free calls per month (per SKU, since March 2025):
 *   Enterprise 1,000 · Pro 5,000 · Essentials 10,000.
 * We stop at 95% of each to leave room for counting gaps (e.g. a device that
 * was offline).
 */

import { useEffect, useState } from 'react'
import { fetchAppSetting, saveAppSetting } from './supabase'

export type GoogleCallKind =
  /** Store search with phone / website / rating — Text Search Enterprise. */
  | 'searches'
  /** One store's opening hours — Place Details Enterprise. */
  | 'details'
  /** One store photo — Place Details Photos. */
  | 'photos'
  /** Finding a card's shop by name — Find Place (Pro). */
  | 'findPlace'
  /** Address suggestions while typing, picking one, address → map spot (Essentials). */
  | 'basic'

export const GOOGLE_FREE_PER_MONTH: Record<GoogleCallKind, number> = {
  searches: 1000,
  details: 1000,
  photos: 1000,
  findPlace: 5000,
  basic: 10000,
}
const SAFETY = 0.95
export const hardCap = (kind: GoogleCallKind) => Math.floor(GOOGLE_FREE_PER_MONTH[kind] * SAFETY)

export const KIND_LABEL: Record<GoogleCallKind, string> = {
  searches: 'Store searches',
  details: 'Store hours opened',
  photos: 'Store photos',
  findPlace: 'Cards placed by shop name',
  basic: 'Address lookups & suggestions',
}

type Counts = Record<GoogleCallKind, number>
const ZERO: Counts = { searches: 0, details: 0, photos: 0, findPlace: 0, basic: 0 }

interface UsageRecord {
  month: string
  /** User's own cap on store searches (never above the free hard cap). */
  limit: number
  byDevice: Record<string, Partial<Counts>>
}

const USAGE_KEY = 'cs_places_usage_v2'
const USAGE_SETTING = 'places_usage'
const USAGE_EVENT = 'cs-places-usage'
export const DEFAULT_SEARCH_LIMIT = hardCap('searches')

function monthKey() { return new Date().toISOString().slice(0, 7) }

function deviceId(): string {
  try {
    let id = localStorage.getItem('cs_device_id_v1')
    if (!id) {
      id = Math.random().toString(36).slice(2, 10)
      localStorage.setItem('cs_device_id_v1', id)
    }
    return id
  } catch {
    return 'this-device'
  }
}

function clampLimit(n: number | undefined): number {
  const v = Number(n) || DEFAULT_SEARCH_LIMIT
  return Math.max(1, Math.min(hardCap('searches'), Math.round(v)))
}

function readUsage(): UsageRecord {
  try {
    const u = JSON.parse(localStorage.getItem(USAGE_KEY) || 'null') as UsageRecord | null
    if (!u) {
      // Carry over the first version's count (one number per device).
      const old = JSON.parse(localStorage.getItem('cs_places_search_usage_v1') || 'null') as { month?: string; calls?: number } | null
      if (old?.month === monthKey() && Number(old.calls) > 0) {
        return { month: monthKey(), limit: DEFAULT_SEARCH_LIMIT, byDevice: { [deviceId()]: { searches: Number(old.calls) } } }
      }
    }
    if (u && u.month === monthKey()) return { month: u.month, limit: clampLimit(u.limit), byDevice: u.byDevice ?? {} }
    return { month: monthKey(), limit: clampLimit(u?.limit), byDevice: {} }
  } catch {
    return { month: monthKey(), limit: DEFAULT_SEARCH_LIMIT, byDevice: {} }
  }
}

function mergeUsage(a: UsageRecord, b: UsageRecord | null): UsageRecord {
  if (!b || b.month !== a.month) return a
  const byDevice: UsageRecord['byDevice'] = { ...a.byDevice }
  for (const [id, v] of Object.entries(b.byDevice ?? {})) {
    const mine = byDevice[id] ?? {}
    const next: Partial<Counts> = {}
    for (const k of Object.keys(ZERO) as GoogleCallKind[]) next[k] = Math.max(mine[k] ?? 0, v?.[k] ?? 0)
    byDevice[id] = next
  }
  return { month: a.month, limit: a.limit, byDevice }
}

let pushTimer: ReturnType<typeof setTimeout> | null = null
function writeUsage(next: UsageRecord, push = true) {
  try { localStorage.setItem(USAGE_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  window.dispatchEvent(new Event(USAGE_EVENT))
  if (!push) return
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    void (async () => {
      const cloud = await fetchAppSetting<UsageRecord>(USAGE_SETTING)
      const merged = mergeUsage(readUsage(), cloud)
      writeUsage(merged, false)
      void saveAppSetting(USAGE_SETTING, merged)
    })()
  }, 3000)
}

export interface GoogleUsage {
  month: string
  used: Counts
  /** Store-search cap in force (the user's, never above the free cap). */
  limit: number
  /** Store searches left this month. */
  left: number
}

export function googleUsage(): GoogleUsage {
  const u = readUsage()
  const used: Counts = { ...ZERO }
  for (const v of Object.values(u.byDevice)) {
    for (const k of Object.keys(ZERO) as GoogleCallKind[]) used[k] += v?.[k] ?? 0
  }
  return { month: u.month, used, limit: u.limit, left: Math.max(0, u.limit - used.searches) }
}

/** How many more calls of this kind are allowed this month. */
export function googleCallsLeft(kind: GoogleCallKind): number {
  const u = googleUsage()
  const cap = kind === 'searches' ? u.limit : hardCap(kind)
  return Math.max(0, cap - u.used[kind])
}

/** True if one more call of this kind stays inside the free allowance. */
export function googleCallAllowed(kind: GoogleCallKind, n = 1): boolean {
  return googleCallsLeft(kind) >= n
}

export function countGoogleCall(kind: GoogleCallKind, n = 1) {
  const u = readUsage()
  const id = deviceId()
  const mine = u.byDevice[id] ?? {}
  writeUsage({ ...u, byDevice: { ...u.byDevice, [id]: { ...mine, [kind]: (mine[kind] ?? 0) + n } } })
}

/** Lower the store-search cap (it can never go above the free amount). */
export function setSearchLimit(limit: number) {
  const u = readUsage()
  writeUsage({ ...u, limit: clampLimit(limit) })
}

export function useGoogleUsage(): GoogleUsage {
  const [u, setU] = useState(googleUsage)
  useEffect(() => {
    const sync = () => setU(googleUsage())
    window.addEventListener(USAGE_EVENT, sync)
    // Month rolls over while the app is open.
    const t = window.setInterval(sync, 60_000)
    return () => {
      window.removeEventListener(USAGE_EVENT, sync)
      window.clearInterval(t)
    }
  }, [])
  return u
}

/** Pick up the other devices' counts (and the shared cap). */
export async function syncGoogleUsage(): Promise<void> {
  const cloud = await fetchAppSetting<UsageRecord>(USAGE_SETTING)
  const local = readUsage()
  if (!cloud || cloud.month !== local.month) {
    // Cloud empty or last month's → this device's count becomes the shared one.
    if (Object.keys(local.byDevice).length) void saveAppSetting(USAGE_SETTING, local)
    return
  }
  const merged = mergeUsage(local, cloud)
  if (cloud.limit) merged.limit = clampLimit(cloud.limit)
  writeUsage(merged, false)
  // This device counted calls the cloud hasn't heard about yet.
  if (JSON.stringify(merged.byDevice) !== JSON.stringify(cloud.byDevice)) void saveAppSetting(USAGE_SETTING, merged)
}
