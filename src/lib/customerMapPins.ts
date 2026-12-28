/**
 * Resolve contact pins for the in-app customer map.
 *
 * Strategy:
 *  1. Paint city/ZIP pins immediately (shared cache with Trips / Near Me)
 *  2. Refine every contact that has a street address to street-level coords
 *     — Google Geocoder when a Maps key is configured, else Nominatim
 *  3. Persist refined coords so the next open is fast and accurate
 */

import type { Contact } from '../types/contact'
import {
  buildingLookupKnownMiss,
  geocodeBuilding,
  geocodeCityCoords,
  geocodeContactLocation,
  geocodePostalCode,
  getCachedCityCoords,
  streetWithoutUnit,
  type GeoPoint,
} from './geocode'
import { findBusinessPoint, loadGooglePlacesLibrary, mapsKeyAvailable } from './storeHours'
import { fetchAppSetting, saveAppSetting } from './supabase'
import { countGoogleCall, googleCallAllowed } from './googleUsage'

export type MapPinKind = 'customer' | 'prospect'

export interface CustomerMapPin {
  id: string
  contactId: string
  label: string
  kind: MapPinKind
  point: GeoPoint
  approximate: boolean
  address: string
  city: string
  state: string
}

const PIN_CACHE_KEY = 'cs_map_pin_coords_v2'

/** Where a pin came from. Entries without one predate the Census pass (OSM). */
type PinSource = 'building' | 'census' | 'google' | 'biz' | 'osm'
type PinCacheEntry = GeoPoint & { exact: boolean; savedAt: number; source?: PinSource }

/** Pins we trust as final — legacy OSM "exact" pins get re-placed by the Census. */
function isAuthoritative(entry: PinCacheEntry | undefined): boolean {
  return Boolean(entry?.exact && entry.source && entry.source !== 'osm')
}

function loadPinCache(): Map<string, PinCacheEntry> {
  try {
    const raw = localStorage.getItem(PIN_CACHE_KEY)
    if (!raw) return new Map()
    return new Map(JSON.parse(raw) as [string, PinCacheEntry][])
  } catch {
    return new Map()
  }
}

function savePinCache(cache: Map<string, PinCacheEntry>) {
  try {
    // Cap growth — keep the newest ~2k entries.
    const entries = [...cache.entries()]
    if (entries.length > 2200) {
      entries.sort((a, b) => (b[1].savedAt ?? 0) - (a[1].savedAt ?? 0))
      cache = new Map(entries.slice(0, 2000))
    }
    localStorage.setItem(PIN_CACHE_KEY, JSON.stringify([...cache.entries()]))
  } catch { /* private mode */ }
  schedulePinCachePush()
}

// ─── Shared with every device (app_settings) ──────────────────────────────
// Placing ~800 cards takes a new device a long while (free geocoders allow
// about one lookup a second), so the finished spots are kept in the cloud and
// a new laptop / phone shows every pin straight away.

const PIN_CACHE_SETTING = 'map_pin_cache'
export const PIN_CACHE_EVENT = 'cs-pin-cache-updated'

/** Higher = more trustworthy spot for the same address. */
function pinRank(e: PinCacheEntry | undefined): number {
  if (!e) return -1
  const src = e.source === 'building' ? 4 : e.source === 'google' || e.source === 'biz' ? 3 : e.source === 'census' ? 2 : 1
  return (e.exact ? 10 : 0) + src
}

/** Fold `incoming` into `into`; true if anything in `into` improved. */
function mergePinEntries(into: Map<string, PinCacheEntry>, incoming: [string, PinCacheEntry][]): boolean {
  let changed = false
  for (const [key, e] of incoming) {
    if (!e || typeof e.lat !== 'number' || typeof e.lng !== 'number') continue
    const mine = into.get(key)
    const better = pinRank(e) > pinRank(mine)
      || (pinRank(e) === pinRank(mine) && (e.savedAt ?? 0) > (mine?.savedAt ?? 0) && (mine?.lat !== e.lat || mine?.lng !== e.lng))
    if (better) {
      into.set(key, e)
      changed = true
    }
  }
  return changed
}

let pinPushTimer: ReturnType<typeof setTimeout> | null = null
function schedulePinCachePush() {
  if (typeof window === 'undefined') return
  if (pinPushTimer) clearTimeout(pinPushTimer)
  pinPushTimer = setTimeout(() => { void pushPinCache() }, 8000)
}

async function pushPinCache(): Promise<void> {
  const cloud = await fetchAppSetting<[string, PinCacheEntry][]>(PIN_CACHE_SETTING)
  const merged = new Map(Array.isArray(cloud) ? cloud : [])
  const cloudBefore = merged.size
  const improved = mergePinEntries(merged, [...pinCache.entries()])
  if (improved || merged.size !== cloudBefore) await saveAppSetting(PIN_CACHE_SETTING, [...merged.entries()])
}

/**
 * Take the cloud's pin spots (better / newer ones win). Fires PIN_CACHE_EVENT
 * when this device learned something, so open maps redraw with them.
 */
export async function syncPinCacheFromCloud(): Promise<void> {
  const cloud = await fetchAppSetting<[string, PinCacheEntry][]>(PIN_CACHE_SETTING)
  if (Array.isArray(cloud) && mergePinEntries(pinCache, cloud)) {
    try { localStorage.setItem(PIN_CACHE_KEY, JSON.stringify([...pinCache.entries()])) } catch { /* quota */ }
    window.dispatchEvent(new Event(PIN_CACHE_EVENT))
  }
  // This device may know spots the cloud doesn't yet.
  schedulePinCachePush()
}

const pinCache = loadPinCache()

function pinLabel(c: Contact): string {
  return (c.company || c.name || 'Contact').trim()
}

function addressLine(c: Contact): string {
  return [c.address, c.city, c.state, c.zip].filter(Boolean).join(', ')
}

/**
 * Line pins up with the cards as they are right now: deleted cards drop off,
 * name / customer changes recolor instantly, and a pin whose address was
 * edited disappears until the new address is placed (never a stale spot).
 */
export function reconcilePins(pins: CustomerMapPin[], contacts: Contact[]): CustomerMapPin[] {
  const byId = new Map(contacts.map((c) => [c.id, c]))
  const out: CustomerMapPin[] = []
  for (const p of pins) {
    const c = byId.get(p.contactId)
    if (!c || addressLine(c) !== p.address) continue
    const label = pinLabel(c)
    const kind: MapPinKind = c.is_customer ? 'customer' : 'prospect'
    out.push(label === p.label && kind === p.kind ? p : { ...p, label, kind, city: c.city || '', state: c.state || '' })
  }
  return out
}

function cacheKey(c: Contact): string {
  // Street-only cards used to be geocoded blind (random "Main Street"); a
  // separate key makes those stale pins drop out and resolve by business name.
  const prefix = hasTownInfo(c) ? '' : `biz:${(c.company || c.name || '').trim().toUpperCase()}|`
  return prefix + [c.address, c.city, c.state, c.zip]
    .map((p) => (p ?? '').trim().toUpperCase().replace(/\s+/g, ' '))
    .join('|')
}

/** City, state or ZIP — enough to pin a street line to one town. */
export function hasTownInfo(c: Contact): boolean {
  return Boolean((c.city || c.zip || '').trim())
}

function hasMappableLocation(c: Contact): boolean {
  return Boolean((c.address || c.city || c.zip || '').trim())
}

/** Tiny jitter only for approximate city pins so they don't stack. */
function cityJitter(point: GeoPoint, seed: string): GeoPoint {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  const latNudge = ((h % 1000) / 1000 - 0.5) * 0.012
  const lngNudge = (((h / 1000) % 1000) / 1000 - 0.5) * 0.012
  return { lat: point.lat + latNudge, lng: point.lng + lngNudge }
}

function toPin(
  c: Contact,
  point: GeoPoint,
  approximate: boolean,
): CustomerMapPin {
  return {
    id: c.id,
    contactId: c.id,
    label: pinLabel(c),
    kind: c.is_customer ? 'customer' : 'prospect',
    point: approximate ? cityJitter(point, c.id) : point,
    approximate,
    address: addressLine(c),
    city: c.city || '',
    state: c.state || '',
  }
}

async function googleGeocode(query: string, signal?: AbortSignal): Promise<{ point: GeoPoint; exact: boolean } | null> {
  if (!mapsKeyAvailable()) return null
  const ready = await loadGooglePlacesLibrary()
  if (!ready || signal?.aborted || !window.google?.maps?.Geocoder) return null

  const geocoder = new window.google.maps.Geocoder()
  if (!googleCallAllowed('basic')) return null
  countGoogleCall('basic')
  return new Promise((resolve) => {
    geocoder.geocode(
      { address: query, componentRestrictions: { country: 'US' } },
      (results, status) => {
        if (signal?.aborted || status !== 'OK' || !results?.[0]?.geometry?.location) {
          resolve(null)
          return
        }
        const loc = results[0].geometry.location
        const types = results[0].types || []
        const exact = types.some((t) => (
          t === 'street_address' || t === 'premise' || t === 'subpremise' || t === 'route'
        ))
        resolve({ point: { lat: loc.lat(), lng: loc.lng() }, exact })
      },
    )
  })
}

// ─── U.S. Census batch geocoder (via /api/geocode-batch) ────────────────────
// Free, no key, street-level for US addresses, and up to 1000 per request —
// so the whole library places in seconds instead of one-per-second lookups.

const CENSUS_MISS_KEY = 'cs_census_miss_v1'
/** Don't re-ask the Census about an address it couldn't match for this long. */
const MISS_RETRY_MS = 14 * 24 * 60 * 60 * 1000
/** An approximate pin from the slow fallback is reused this long before retrying. */
const APPROX_RETRY_MS = 14 * 24 * 60 * 60 * 1000
const CENSUS_CHUNK = 400

function loadMissMap(): Map<string, number> {
  try {
    const raw = localStorage.getItem(CENSUS_MISS_KEY)
    return raw ? new Map(JSON.parse(raw) as [string, number][]) : new Map()
  } catch {
    return new Map()
  }
}
const censusMisses = loadMissMap()
function saveMissMap() {
  try { localStorage.setItem(CENSUS_MISS_KEY, JSON.stringify([...censusMisses.entries()])) } catch { /* quota */ }
}

let censusUnavailable = false

async function censusBatch(
  contacts: Contact[],
  signal?: AbortSignal,
): Promise<Map<string, GeoPoint>> {
  const hits = new Map<string, GeoPoint>()
  if (censusUnavailable || !contacts.length) return hits
  for (let i = 0; i < contacts.length; i += CENSUS_CHUNK) {
    if (signal?.aborted) break
    const chunk = contacts.slice(i, i + CENSUS_CHUNK)
    try {
      const res = await fetch('/api/geocode-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          rows: chunk.map((c) => ({
            id: c.id,
            street: streetWithoutUnit(c.address ?? '') || (c.address ?? ''),
            city: c.city ?? '',
            state: c.state ?? '',
            zip: c.zip ?? '',
          })),
        }),
      })
      // Local dev (no /api) or the function isn't deployed — use fallbacks.
      if (res.status === 404 || res.status === 405) { censusUnavailable = true; break }
      if (!res.ok) continue
      const data = await res.json() as { results?: Record<string, { lat: number; lng: number }> }
      const results = data.results ?? {}
      for (const c of chunk) {
        const r = results[c.id]
        if (r && Number.isFinite(r.lat) && Number.isFinite(r.lng)) hits.set(c.id, { lat: r.lat, lng: r.lng })
        else censusMisses.set(cacheKey(c), Date.now())
      }
    } catch {
      if (signal?.aborted) break
    }
  }
  saveMissMap()
  return hits
}

async function refineStreetPin(
  c: Contact,
  signal?: AbortSignal,
): Promise<{ point: GeoPoint; exact: boolean } | null> {
  const street = (c.address ?? '').trim()
  if (!street) return null

  const key = cacheKey(c)
  const cached = pinCache.get(key)
  if (cached?.exact) return { point: cached, exact: true }
  // Already tried recently and only got an approximate spot — don't hammer the
  // slow geocoder again on every map open (that was the endless "refining").
  if (cached && Date.now() - (cached.savedAt ?? 0) < APPROX_RETRY_MS) {
    return { point: { lat: cached.lat, lng: cached.lng }, exact: false }
  }

  const query = addressLine(c)
  if (!query) return null

  // Street only ("901 MAIN STREET") — every town has one, so a plain geocode
  // would drop the pin on a random Main Street. Look the shop up by name.
  if (!hasTownInfo(c)) {
    const biz = await findBusinessPoint(c)
    if (!biz) return null
    const point = { lat: biz.lat, lng: biz.lng }
    pinCache.set(key, { ...point, exact: true, savedAt: Date.now(), source: 'biz' })
    return { point, exact: true }
  }

  // The building itself (OSM rooftop with the same house number) beats any
  // street-line estimate.
  const building = await geocodeBuilding(query, { zip: c.zip, signal }).catch(() => null)
  if (building) {
    pinCache.set(key, { ...building, exact: true, savedAt: Date.now(), source: 'building' })
    return { point: building, exact: true }
  }
  if (signal?.aborted) return null

  // Prefer Google when available — much more accurate for US street addresses.
  const googleHit = await googleGeocode(query, signal)
  if (googleHit) {
    pinCache.set(key, { ...googleHit.point, exact: googleHit.exact, savedAt: Date.now(), source: 'google' })
    return googleHit
  }

  if (signal?.aborted) return null
  const hit = await geocodeContactLocation(c)
  if (!hit) return null
  pinCache.set(key, {
    ...hit.point,
    exact: !hit.approximate,
    savedAt: Date.now(),
    source: 'osm',
  })
  return { point: hit.point, exact: !hit.approximate }
}

export interface ResolvePinsHandlers {
  onProgress?: (done: number, total: number, label: string) => void
  /** Called after the fast city pass, then again as street pins refine. */
  onUpdate?: (pins: CustomerMapPin[]) => void
}

/**
 * Resolves pins progressively. Callers should show the first onUpdate
 * immediately, then accept refinements as street geocoding finishes.
 */
export async function resolveCustomerMapPins(
  contacts: Contact[],
  signal?: AbortSignal,
  handlers: ResolvePinsHandlers = {},
): Promise<CustomerMapPin[]> {
  const { onProgress, onUpdate } = handlers
  const pool = contacts.filter(hasMappableLocation)
  const byId = new Map<string, CustomerMapPin>()

  const publish = () => onUpdate?.([...byId.values()])

  // ── Phase 0: restore exact pins from local cache instantly ──────────────
  for (const c of pool) {
    const cached = pinCache.get(cacheKey(c))
    if (cached?.exact) {
      byId.set(c.id, toPin(c, cached, false))
    }
  }
  if (byId.size) publish()

  // ── Phase 1: city / ZIP centroids for everyone else ─────────────────────
  const groups = new Map<string, Contact[]>()
  for (const c of pool) {
    if (byId.has(c.id) && !byId.get(c.id)!.approximate) continue
    const city = (c.city ?? '').trim()
    const state = (c.state ?? '').trim()
    const zip = (c.zip ?? '').trim()
    const key = city
      ? `city:${city.toUpperCase()}|${state.toUpperCase()}`
      : `zip:${zip.toUpperCase()}`
    const list = groups.get(key)
    if (list) list.push(c)
    else groups.set(key, [c])
  }

  let done = 0
  const total = pool.length
  let groupIdx = 0
  const groupCount = groups.size
  for (const [key, list] of groups) {
    if (signal?.aborted) break
    groupIdx++

    let point: GeoPoint | null = null
    if (key.startsWith('city:')) {
      const [, rest = ''] = key.split('city:')
      const [city = '', state = ''] = rest.split('|')
      point = getCachedCityCoords(city, state) ?? await geocodeCityCoords(city, state)
    } else {
      const zip = key.slice(4)
      point = zip ? await geocodePostalCode(zip) : null
    }

    for (const c of list) {
      done++
      onProgress?.(done, total, pinLabel(c))
      let contactPoint = point
      // City lookup failed (misspelt / tiny town) — try the ZIP so the shop
      // still lands on the map instead of silently vanishing.
      if (!contactPoint && key.startsWith('city:') && (c.zip ?? '').trim()) {
        contactPoint = await geocodePostalCode((c.zip ?? '').trim())
      }
      if (!contactPoint) continue
      // Don't overwrite an exact pin with a city centroid.
      const existing = byId.get(c.id)
      if (existing && !existing.approximate) continue
      byId.set(c.id, toPin(c, contactPoint, true))
    }

    // Paint early — otherwise 700+ contacts look "stuck" until every city resolves.
    if (groupIdx === 1 || groupIdx % 4 === 0 || groupIdx === groupCount) publish()
  }
  publish()

  // ── Phase 1.5: Census batch for every street address not yet exact ──────
  const forCensus = pool.filter((c) => {
    if (!(c.address ?? '').trim() || !hasTownInfo(c)) return false
    if (isAuthoritative(pinCache.get(cacheKey(c)))) return false
    const missedAt = censusMisses.get(cacheKey(c))
    return !(missedAt && Date.now() - missedAt < MISS_RETRY_MS)
  })
  if (forCensus.length && !signal?.aborted) {
    onProgress?.(0, forCensus.length, 'Placing street addresses…')
    const hits = await censusBatch(forCensus, signal)
    for (const c of forCensus) {
      const point = hits.get(c.id)
      if (!point) continue
      pinCache.set(cacheKey(c), { ...point, exact: true, savedAt: Date.now(), source: 'census' })
      byId.set(c.id, toPin(c, point, false))
    }
    if (hits.size) {
      savePinCache(pinCache)
      publish()
    }
  }

  // ── Phase 2: street-level for every contact with a street line ──────────
  // Customers first (the pins the rep cares about most), then the rest.
  const toRefine = [...pool]
    .filter((c) => (c.address ?? '').trim())
    .sort((a, b) => Number(b.is_customer) - Number(a.is_customer))

  let refined = 0
  for (const c of toRefine) {
    if (signal?.aborted) break
    const existing = byId.get(c.id)
    if (existing && !existing.approximate) {
      refined++
      onProgress?.(refined, toRefine.length, pinLabel(c))
      continue
    }

    const hit = await refineStreetPin(c, signal)
    refined++
    onProgress?.(refined, toRefine.length, pinLabel(c))
    if (!hit) continue
    byId.set(c.id, toPin(c, hit.point, !hit.exact))

    // Publish every few refinements so the map moves pins live.
    if (refined % 5 === 0 || refined === toRefine.length) publish()
  }

  // ── Phase 3: move street-line (Census) pins onto the building ──────────
  // The Census only interpolates along the street, a block or more off in
  // cities. Upgrade those pins to the OSM rooftop, gently (the shared queue
  // keeps OSM at one request a second) and saved, so each address is only
  // ever looked up once. Customers first.
  const toUpgrade = pool
    .filter((c) => {
      const entry = pinCache.get(cacheKey(c))
      return entry?.source === 'census' && !buildingLookupKnownMiss(addressLine(c))
    })
    .sort((a, b) => Number(b.is_customer) - Number(a.is_customer))
    .slice(0, BUILDING_UPGRADES_PER_RUN)
  let upgraded = 0
  for (let i = 0; i < toUpgrade.length; i++) {
    if (signal?.aborted) break
    const c = toUpgrade[i]
    onProgress?.(i + 1, toUpgrade.length, `Exact building · ${pinLabel(c)}`)
    const point = await geocodeBuilding(addressLine(c), { zip: c.zip, signal }).catch(() => null)
    if (!point || signal?.aborted) continue
    pinCache.set(cacheKey(c), { ...point, exact: true, savedAt: Date.now(), source: 'building' })
    byId.set(c.id, toPin(c, point, false))
    upgraded++
    if (upgraded % 5 === 0) {
      savePinCache(pinCache)
      publish()
    }
  }

  savePinCache(pinCache)
  publish()
  return [...byId.values()]
}

/** Per map open — at one lookup a second the rest continue next time. */
const BUILDING_UPGRADES_PER_RUN = 400

/**
 * Place one contact right now (map search tapped a shop that isn't pinned
 * yet). Street first, then ZIP / city.
 */
export async function resolveSinglePin(
  c: Contact,
  signal?: AbortSignal,
): Promise<CustomerMapPin | null> {
  if (!hasMappableLocation(c)) return null
  const cached = pinCache.get(cacheKey(c))
  if (cached?.exact) return toPin(c, cached, false)
  const street = await refineStreetPin(c, signal)
  if (street) {
    savePinCache(pinCache)
    return toPin(c, street.point, !street.exact)
  }
  if (signal?.aborted) return null
  const loose = await geocodeContactLocation(c)
  if (!loose) return null
  return toPin(c, loose.point, loose.approximate)
}

/** Street-level (or last refined) coords from the map pin cache — preferred for routing. */
/**
 * Exact positions for stand-in cards that aren't saved contacts (Google
 * "not visited yet" stores planned into a trip). Every planner reads
 * positions through getCachedPinPoint, so they need no geocoding.
 */
const virtualPins = new Map<string, GeoPoint>()
export function registerVirtualPins(entries: Array<[string, GeoPoint]>) {
  for (const [id, point] of entries) virtualPins.set(id, point)
}
export function getVirtualPin(id: string): GeoPoint | null {
  return virtualPins.get(id) ?? null
}

export function getCachedPinPoint(contact: Contact): { point: GeoPoint; exact: boolean } | null {
  const virtual = virtualPins.get(contact.id)
  if (virtual) return { point: virtual, exact: true }
  const cached = pinCache.get(cacheKey(contact))
  if (!cached) return null
  return { point: { lat: cached.lat, lng: cached.lng }, exact: Boolean(cached.exact) }
}

/**
 * Open Google Maps turn-by-turn to this pin’s exact coordinates.
 * Prefer lat/lng over address text — mall/complex names often resolve to the
 * wrong entrance and force another tap to get directions.
 */
export function googleMapsSearchUrl(pin: CustomerMapPin): string {
  const { lat, lng } = pin.point
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`
  }
  const q = pin.address || pin.label
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}&travelmode=driving`
}
