/**
 * Stores to visit: every jewelry shop in a state (Google Places + free
 * OpenStreetMap), minus the ones already in the user's cards.
 *
 * - Shops are loaded one state at a time and kept on this device (IndexedDB).
 *   Google's terms allow keeping its place data ~30 days, so Google results
 *   expire after that and are fetched again; OpenStreetMap data can stay.
 * - Google returns at most 20 shops per search, so the state is split into
 *   map tiles and any tile that comes back full is split again (a quadtree)
 *   until each piece holds fewer than 20.
 * - "Not a fit" (dismissed) and "this shop is that card" (links) are synced
 *   through app_settings so both phones agree.
 */

import { useEffect, useState } from 'react'
import type { Contact } from '../types/contact'
import { blankContact } from './utils'
import { haversineDistance } from './geoMath'
import { normalizeStateValue } from './usStates'
import { getStateBounds } from './stateBounds'
import { findStateFeature, loadUsStatesGeoJson } from './mapBoundaries'
import { loadGooglePlacesLibrary, mapsKeyAvailable } from './storeHours'
import { fetchAppSetting, saveAppSetting } from './supabase'
import { isUnwantedStore } from './chainStores'
import { countGoogleCall, googleCallAllowed, googleCallsLeft } from './googleUsage'

export type LeadSource = 'google' | 'osm'

export interface StoreLead {
  /** 'g:<place id>' or 'o:<node|way|relation>/<id>' */
  id: string
  source: LeadSource
  name: string
  /** Street line ("123 Main St"). May be empty for OpenStreetMap shops. */
  address: string
  city: string
  state: string
  zip: string
  /** Full one-line address as the source gave it. */
  fullAddress: string
  lat: number
  lng: number
  phone?: string
  website?: string
  rating?: number
  reviews?: number
  /** Google says permanently / temporarily closed. */
  closed?: 'permanent' | 'temporary'
  mapsUrl?: string
}

interface StateLeadCache {
  state: string
  google?: {
    fetchedAt: number
    complete: boolean
    calls: number
    leads: StoreLead[]
    /** Map tiles not searched yet — the next run carries on from here. */
    pending?: SearchJob[]
    /** Why the last run stopped early, if it wasn't the user. */
    lastError?: string
  }
  osm?: { fetchedAt: number; leads: StoreLead[] }
}

interface SearchJob { box: Box; depth: number }

/** Google place data may be kept for up to 30 days. */
const GOOGLE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const MAX_PER_SEARCH = 20

// ─── IndexedDB (a few MB of shops would crowd localStorage) ───────────────

const DB_NAME = 'cs_store_leads'
const DB_STORE = 'states'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE, { keyPath: 'state' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function readCache(state: string): Promise<StateLeadCache | null> {
  try {
    const db = await openDb()
    return await new Promise((resolve) => {
      const req = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(state)
      req.onsuccess = () => resolve((req.result as StateLeadCache) ?? null)
      req.onerror = () => resolve(null)
    })
  } catch {
    return null
  }
}

async function writeCache(entry: StateLeadCache): Promise<void> {
  try {
    const db = await openDb()
    await new Promise<void>((resolve) => {
      const tx = db.transaction(DB_STORE, 'readwrite')
      tx.objectStore(DB_STORE).put(entry)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  } catch { /* ignore */ }
}

export interface LoadedStateLeads {
  state: string
  leads: StoreLead[]
  /** Left out: chains / brands / department stores, and non-shops (casting, suppliers, gold buyers…). */
  chains: number
  google?: { fetchedAt: number; complete: boolean; calls: number; count: number; pending: number; lastError?: string }
  osm?: { fetchedAt: number; count: number }
}

function combine(entry: StateLeadCache): LoadedStateLeads {
  const google = entry.google?.leads ?? []
  const osm = (entry.osm?.leads ?? []).filter((o) => !google.some((g) => sameShop(g, o)))
  // Filtered here — every list (map, search, trips, Excel) and already-saved
  // searches get it without searching again. The saved data itself is kept.
  const all = [...google, ...osm]
  const leads = all.filter((l) => !isUnwantedStore(l.name))
  return {
    state: entry.state,
    leads,
    chains: all.length - leads.length,
    google: entry.google && {
      fetchedAt: entry.google.fetchedAt, complete: entry.google.complete,
      calls: entry.google.calls, count: entry.google.leads.length,
      pending: entry.google.pending?.length ?? 0, lastError: entry.google.lastError,
    },
    osm: entry.osm && { fetchedAt: entry.osm.fetchedAt, count: entry.osm.leads.length },
  }
}

/** Saved shops for a state (Google ones older than 30 days are dropped). */
export async function loadStateLeads(stateRaw: string): Promise<LoadedStateLeads | null> {
  const state = normalizeStateValue(stateRaw)
  const entry = await readCache(state)
  if (!entry) return null
  if (entry.google && Date.now() - entry.google.fetchedAt > GOOGLE_MAX_AGE_MS) {
    delete entry.google
    await writeCache(entry)
  }
  if (!entry.google && !entry.osm) return null
  return combine(entry)
}

// Each state's results are also kept in the cloud (app_settings), so the
// phone sees what the laptop found without searching again.
const stateSettingKey = (state: string) => `store_leads_${state}`

// Which states have been searched, on any device — so every device can list them.
const STATES_INDEX_SETTING = 'store_leads_states'

async function addToStatesIndex(states: string[]): Promise<void> {
  const cloud = (await fetchAppSetting<string[]>(STATES_INDEX_SETTING)) ?? []
  const next = [...new Set([...cloud, ...states])].sort()
  if (next.length !== cloud.length) await saveAppSetting(STATES_INDEX_SETTING, next)
}

async function pushStateLeads(entry: StateLeadCache): Promise<boolean> {
  const ok = await saveAppSetting(stateSettingKey(entry.state), entry)
  if (ok) void addToStatesIndex([entry.state]).catch(() => undefined)
  return ok
}

/**
 * Every state searched on this device or any other, oldest first. States only
 * the cloud has are downloaded here so they work offline next time.
 */
export async function listSearchedStates(): Promise<string[]> {
  const local = await listLoadedStates()
  const cloud = (await fetchAppSetting<string[]>(STATES_INDEX_SETTING).catch(() => null)) ?? []
  const missing = cloud.filter((st) => !local.includes(st))
  for (const st of missing) await syncStateLeadsFromCloud(st).catch(() => null)
  if (local.some((st) => !cloud.includes(st))) void addToStatesIndex(local).catch(() => undefined)
  return (await listLoadedStates())
}

function progressOf(e: StateLeadCache | null | undefined): number {
  if (!e?.google) return -1
  // Newer search wins; within one search, the one with more done.
  return e.google.fetchedAt + e.google.calls
}

/**
 * Bring this device up to date with the cloud copy of a state's stores.
 * Returns the newer data, or null when this device already had the latest.
 */
export async function syncStateLeadsFromCloud(stateRaw: string): Promise<LoadedStateLeads | null> {
  const state = normalizeStateValue(stateRaw)
  const cloud = await fetchAppSetting<StateLeadCache>(stateSettingKey(state))
  const local = await readCache(state)
  if (!cloud || cloud.state !== state) {
    // Nothing in the cloud yet — share what this device has.
    if (local) void pushStateLeads(local)
    return null
  }
  const merged: StateLeadCache = { state }
  const gNewer = progressOf(cloud) > progressOf(local)
  merged.google = gNewer ? cloud.google : local?.google
  const oCloud = cloud.osm?.fetchedAt ?? -1
  const oLocal = local?.osm?.fetchedAt ?? -1
  merged.osm = oCloud > oLocal ? cloud.osm : local?.osm
  const changed = gNewer || oCloud > oLocal
  if (!changed) {
    if (progressOf(local) > progressOf(cloud) || oLocal > oCloud) void pushStateLeads(local!)
    return null
  }
  if (merged.google && Date.now() - merged.google.fetchedAt > GOOGLE_MAX_AGE_MS) delete merged.google
  await writeCache(merged)
  return merged.google || merged.osm ? combine(merged) : null
}

/** Upload every state this device has searched that the cloud is behind on. */
export async function shareLocalStateLeads(): Promise<void> {
  for (const state of await listLoadedStates()) {
    await syncStateLeadsFromCloud(state).catch(() => null)
  }
}

/** States with shops saved on this device. */
export async function listLoadedStates(): Promise<string[]> {
  try {
    const db = await openDb()
    return await new Promise((resolve) => {
      const req = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAllKeys()
      req.onsuccess = () => resolve((req.result as string[]).sort())
      req.onerror = () => resolve([])
    })
  } catch {
    return []
  }
}

// ─── Geometry ──────────────────────────────────────────────────────────────

interface Box { south: number; west: number; north: number; east: number }
type Ring = [number, number][] // [lng, lat]

function stateRings(feature: GeoJSON.Feature | null): Ring[] {
  const g = feature?.geometry
  if (!g) return []
  if (g.type === 'Polygon') return [g.coordinates[0] as Ring]
  if (g.type === 'MultiPolygon') return g.coordinates.map((p) => p[0] as Ring)
  return []
}

function inRing(lng: number, lat: number, ring: Ring): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function inRings(lng: number, lat: number, rings: Ring[]): boolean {
  return rings.some((r) => inRing(lng, lat, r))
}

/** Does this tile touch the state at all? (Sampled — the outline is coarse anyway.) */
function boxTouchesState(box: Box, rings: Ring[]): boolean {
  if (!rings.length) return true
  for (const ring of rings) {
    for (const [lng, lat] of ring) {
      if (lat >= box.south && lat <= box.north && lng >= box.west && lng <= box.east) return true
    }
  }
  const N = 4
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const lat = box.south + ((box.north - box.south) * i) / N
      const lng = box.west + ((box.east - box.west) * j) / N
      if (inRings(lng, lat, rings)) return true
    }
  }
  return false
}

function splitBox(b: Box): Box[] {
  const midLat = (b.south + b.north) / 2
  const midLng = (b.west + b.east) / 2
  return [
    { south: b.south, west: b.west, north: midLat, east: midLng },
    { south: b.south, west: midLng, north: midLat, east: b.east },
    { south: midLat, west: b.west, north: b.north, east: midLng },
    { south: midLat, west: midLng, north: b.north, east: b.east },
  ]
}

async function stateArea(state: string): Promise<{ box: Box; rings: Ring[] } | null> {
  const b = getStateBounds(state)
  if (!b) return null
  const states = await loadUsStatesGeoJson()
  const rings = states ? stateRings(findStateFeature(states, state)) : []
  return { box: { south: b.minLat, west: b.minLng, north: b.maxLat, east: b.maxLng }, rings }
}

// ─── Google Places (New) text search ──────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
type GPlace = any

const PLACE_FIELDS = [
  'id', 'displayName', 'formattedAddress', 'location', 'addressComponents',
  'businessStatus', 'googleMapsURI', 'nationalPhoneNumber', 'websiteURI', 'rating', 'userRatingCount',
]

async function placeClass(): Promise<any> {
  const ok = await loadGooglePlacesLibrary()
  const g = (window as unknown as { google?: any }).google
  if (!ok || !g?.maps) throw new Error('Google Maps did not load — check the key in Settings.')
  if (typeof g.maps.importLibrary === 'function') {
    const lib = await g.maps.importLibrary('places')
    if (lib?.Place) return lib.Place
  }
  if (g.maps.places?.Place) return g.maps.places.Place
  throw new Error('This Google key can\'t use Places — enable "Places API (New)" for it.')
}

function component(p: GPlace, type: string, short = false): string {
  const c = (p.addressComponents ?? []).find((x: any) => (x.types ?? []).includes(type))
  return (short ? c?.shortText : c?.longText) ?? ''
}

function fromGoogle(p: GPlace): StoreLead | null {
  const lat = p.location?.lat?.()
  const lng = p.location?.lng?.()
  if (typeof lat !== 'number' || typeof lng !== 'number' || !p.id) return null
  const street = [component(p, 'street_number'), component(p, 'route')].filter(Boolean).join(' ')
  const sub = component(p, 'subpremise')
  const status = String(p.businessStatus ?? '')
  return {
    id: `g:${p.id}`,
    source: 'google',
    name: String(p.displayName ?? '').trim() || 'Jewelry store',
    address: sub && street ? `${street} #${sub}` : street,
    city: component(p, 'locality') || component(p, 'sublocality') || component(p, 'postal_town')
      || component(p, 'administrative_area_level_3'),
    state: component(p, 'administrative_area_level_1', true),
    zip: component(p, 'postal_code'),
    fullAddress: String(p.formattedAddress ?? '').replace(/, USA$/, ''),
    lat, lng,
    phone: p.nationalPhoneNumber || undefined,
    website: p.websiteURI || undefined,
    rating: typeof p.rating === 'number' ? p.rating : undefined,
    reviews: typeof p.userRatingCount === 'number' ? p.userRatingCount : undefined,
    closed: status === 'CLOSED_PERMANENTLY' ? 'permanent' : status === 'CLOSED_TEMPORARILY' ? 'temporary' : undefined,
    mapsUrl: p.googleMapsURI || undefined,
  }
}

async function googleSearchBox(Place: any, box: Box): Promise<StoreLead[]> {
  // Counted before the call: a search Google answers is billed even if we
  // fail to read the reply.
  countGoogleCall('searches')
  const res = await Place.searchByText({
    textQuery: 'jewelry store',
    fields: PLACE_FIELDS,
    includedType: 'jewelry_store',
    useStrictTypeFiltering: true,
    locationRestriction: box,
    maxResultCount: MAX_PER_SEARCH,
    region: 'us',
    language: 'en-US',
  })
  return ((res?.places ?? []) as GPlace[]).map(fromGoogle).filter((x): x is StoreLead => Boolean(x))
}

// Usage counting and the free-allowance caps live in googleUsage.ts.
export { syncGoogleUsage as syncPlacesUsage } from './googleUsage'

export interface FetchProgress {
  calls: number
  found: number
  pending: number
  label: string
}

export interface FetchOptions {
  signal?: AbortSignal
  onProgress?: (p: FetchProgress) => void
  /** Hard stop on Google searches for one run. */
  maxCalls?: number
}

function leadInState(lead: StoreLead, state: string, rings: Ring[]): boolean {
  if (lead.state) return normalizeStateValue(lead.state) === state
  return rings.length ? inRings(lead.lng, lead.lat, rings) : true
}

/**
 * Every jewelry store Google lists in the state. Tiles that come back full
 * (20) are split in four and searched again, down to ~400 m squares. A full
 * tile with nothing in this state (Manhattan next to NJ) isn't split.
 *
 * Progress is saved as it goes: a run that stops (Stop, the 600-search cap,
 * an error, closing the app) keeps every store found and the tiles still to
 * do, and the next run continues from there. `fresh` starts over.
 */
export async function fetchGoogleLeads(
  stateRaw: string,
  opts: FetchOptions & { fresh?: boolean } = {},
): Promise<LoadedStateLeads> {
  const state = normalizeStateValue(stateRaw)
  if (!mapsKeyAvailable()) throw new Error('Add your Google Maps key in Settings first.')
  const area = await stateArea(state)
  if (!area) throw new Error(`Unknown state “${stateRaw}”.`)
  if (!googleCallAllowed('searches')) {
    throw new Error('This month\'s free Google search allowance is used up. Searching resumes on the 1st — nothing is charged.')
  }
  const Place = await placeClass()
  const maxCalls = opts.maxCalls ?? 600

  const entry: StateLeadCache = (await readCache(state)) ?? { state }
  const prior = entry.google
  const resuming = !opts.fresh && prior && !prior.complete && (prior.pending?.length ?? 0) > 0
    && Date.now() - prior.fetchedAt < GOOGLE_MAX_AGE_MS

  const queue: SearchJob[] = []
  const found = new Map<string, StoreLead>()
  let totalCalls = 0
  // A run saved before progress was kept (no `pending`): rebuild the to-do
  // list offline instead of paying for the same searches again.
  const legacy = !opts.fresh && prior && !prior.complete && prior.pending === undefined
    && Date.now() - prior.fetchedAt < GOOGLE_MAX_AGE_MS
  if (legacy) {
    queue.push(...replayPending(startTiles(area), prior!.leads, prior!.calls, area.rings))
    for (const l of prior!.leads) found.set(l.id, l)
    totalCalls = prior!.calls
  } else if (resuming) {
    queue.push(...prior!.pending!)
    for (const l of prior!.leads) found.set(l.id, l)
    totalCalls = prior!.calls
  } else {
    queue.push(...startTiles(area))
  }

  const inFlight = new Set<SearchJob>()
  let runCalls = 0
  let halted = false
  let limitHit = false
  let firstError: Error | null = null
  const fetchedAt = resuming || legacy ? prior!.fetchedAt : Date.now()
  const report = () => opts.onProgress?.({
    calls: totalCalls, found: found.size, pending: queue.length + inFlight.size, label: 'Searching Google…',
  })
  const snapshot = (): StateLeadCache['google'] => {
    const pending = [...inFlight, ...queue]
    return {
      fetchedAt, calls: totalCalls, leads: [...found.values()],
      complete: pending.length === 0, pending,
      lastError: firstError
        ? humanGoogleError(firstError).message
        : limitHit ? 'Reached this month\'s free search limit — the rest continues next month, still free.' : undefined,
    }
  }
  const persist = async (cloud = false) => {
    entry.google = snapshot()
    await writeCache(entry)
    if (cloud) void pushStateLeads(entry)
  }

  const worker = async () => {
    while (queue.length && !halted) {
      if (opts.signal?.aborted || runCalls >= maxCalls) return
      // Hard stop at the free monthly allowance (all devices together).
      if (!googleCallAllowed('searches')) { limitHit = true; return }
      const job = queue.shift()!
      inFlight.add(job)
      runCalls++
      totalCalls++
      let hits: StoreLead[]
      try {
        hits = await googleSearchBox(Place, job.box)
      } catch (err) {
        // Key / quota problems fail every call — stop, keep this tile for next time.
        firstError ??= err instanceof Error ? err : new Error(String(err))
        console.warn('Google store search failed', err)
        // Google doesn't bill a refused request — give it back.
        countGoogleCall('searches', -1)
        halted = true
        totalCalls--
        inFlight.delete(job)
        queue.unshift(job)
        return
      }
      inFlight.delete(job)
      let inState = 0
      for (const h of hits) {
        if (!leadInState(h, state, area.rings)) continue
        inState++
        found.set(h.id, h)
      }
      if (hits.length >= MAX_PER_SEARCH && inState > 0 && job.depth < 8) {
        for (const child of splitBox(job.box)) {
          if (boxTouchesState(child, area.rings)) queue.push({ box: child, depth: job.depth + 1 })
        }
      }
      report()
      if (runCalls % 25 === 0) void persist(runCalls % 100 === 0)
    }
  }
  report()
  await Promise.all([worker(), worker(), worker()])
  await persist(true)
  if (firstError && !found.size) throw humanGoogleError(firstError)
  return combine(entry)
}

/** ~0.5° tiles covering the state's box that touch the state. */
function startTiles(area: { box: Box; rings: Ring[] }): SearchJob[] {
  const rows = Math.max(1, Math.ceil((area.box.north - area.box.south) / 0.5))
  const cols = Math.max(1, Math.ceil((area.box.east - area.box.west) / 0.5))
  const out: SearchJob[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const box: Box = {
        south: area.box.south + ((area.box.north - area.box.south) * r) / rows,
        north: area.box.south + ((area.box.north - area.box.south) * (r + 1)) / rows,
        west: area.box.west + ((area.box.east - area.box.west) * c) / cols,
        east: area.box.west + ((area.box.east - area.box.west) * (c + 1)) / cols,
      }
      if (boxTouchesState(box, area.rings)) out.push({ box, depth: 0 })
    }
  }
  return out
}

/**
 * Re-walk the search order for the first `calls` tiles, using the stores
 * already found to tell which tiles came back full (20+ inside → it was
 * split). Whatever is left in the queue is what the old run never reached.
 */
function replayPending(start: SearchJob[], leads: StoreLead[], calls: number, rings: Ring[]): SearchJob[] {
  const queue = [...start]
  const inside = (b: Box) => {
    let n = 0
    for (const l of leads) if (l.lat >= b.south && l.lat <= b.north && l.lng >= b.west && l.lng <= b.east) n++
    return n
  }
  for (let done = 0; done < calls && queue.length; done++) {
    const job = queue.shift()!
    if (inside(job.box) >= MAX_PER_SEARCH && job.depth < 8) {
      for (const child of splitBox(job.box)) {
        if (boxTouchesState(child, rings)) queue.push({ box: child, depth: job.depth + 1 })
      }
    }
  }
  return queue
}

function humanGoogleError(err: Error): Error {
  const m = err.message || ''
  if (/not enabled|has not been used|PERMISSION_DENIED|ApiNotActivated/i.test(m)) {
    return new Error('Google says Places API (New) isn\'t enabled for this key. Turn it on in Google Cloud → APIs & Services → Library.')
  }
  if (/referer|referrer|RefererNotAllowed/i.test(m)) {
    return new Error('Google blocked this site for your key. Add this app\'s web address under the key\'s Website restrictions.')
  }
  if (/billing/i.test(m)) return new Error('Google needs billing turned on for this project (the free monthly credit still applies).')
  if (/quota|OVER_QUERY_LIMIT|RESOURCE_EXHAUSTED/i.test(m)) return new Error('Google\'s daily limit for this key was reached. Try again tomorrow.')
  return new Error(`Google search failed: ${m}`)
}

// ─── OpenStreetMap (free) ─────────────────────────────────────────────────

const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]

/** Jewelry shops mapped on OpenStreetMap in the state — free, but misses many small shops. */
export async function fetchOsmLeads(stateRaw: string, signal?: AbortSignal): Promise<LoadedStateLeads> {
  const state = normalizeStateValue(stateRaw)
  const q = `[out:json][timeout:90];area["ISO3166-2"="US-${state}"][admin_level=4]->.a;nwr["shop"="jewelry"](area.a);out center tags;`
  let data: { elements?: any[] } | null = null
  let lastErr = ''
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal })
      if (!res.ok) { lastErr = `HTTP ${res.status}`; continue }
      data = await res.json()
      break
    } catch (err) {
      if (signal?.aborted) throw err
      lastErr = err instanceof Error ? err.message : String(err)
    }
  }
  if (!data) throw new Error(`OpenStreetMap didn't answer (${lastErr}). Try again in a minute.`)

  const leads: StoreLead[] = []
  for (const el of data.elements ?? []) {
    const t = el.tags ?? {}
    const lat = el.lat ?? el.center?.lat
    const lng = el.lon ?? el.center?.lon
    const name = String(t.name || t.brand || '').trim()
    if (typeof lat !== 'number' || typeof lng !== 'number' || !name) continue
    const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ')
    const address = t['addr:unit'] && street ? `${street} #${t['addr:unit']}` : street
    const city = t['addr:city'] || ''
    const zip = t['addr:postcode'] || ''
    leads.push({
      id: `o:${el.type}/${el.id}`,
      source: 'osm',
      name,
      address,
      city,
      state,
      zip,
      fullAddress: [address, city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      lat, lng,
      phone: t.phone || t['contact:phone'] || undefined,
      website: t.website || t['contact:website'] || undefined,
      mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name} ${lat},${lng}`)}`,
    })
  }
  const entry = (await readCache(state)) ?? { state }
  entry.osm = { fetchedAt: Date.now(), leads }
  await writeCache(entry)
  void pushStateLeads(entry)
  return combine(entry)
}

// ─── Matching shops to cards ──────────────────────────────────────────────

const STOP = new Set([
  'jewelry', 'jewellery', 'jewelers', 'jeweler', 'jewellers', 'jeweller', 'jewels', 'jewel', 'jewelery',
  'inc', 'llc', 'co', 'corp', 'company', 'the', 'and', 'of', 'fine', 'store', 'shop', 'ltd', 'n',
  'diamond', 'diamonds', 'gold', 'gems', 'gem', 'designs', 'design', 'boutique', 'gallery',
])

function words(s: string): string[] {
  return (s || '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
}

function nameTokens(s: string): Set<string> {
  const all = words(s)
  const strong = all.filter((w) => !STOP.has(w))
  return new Set(strong.length ? strong : all)
}

function compact(s: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** 0–1: how alike two shop names are. */
export function nameSimilarity(a: string, b: string): number {
  const ca = compact(a)
  const cb = compact(b)
  if (!ca || !cb) return 0
  if (ca === cb) return 1
  if (Math.min(ca.length, cb.length) >= 5 && (ca.includes(cb) || cb.includes(ca))) return 0.85
  const ta = nameTokens(a)
  const tb = nameTokens(b)
  let shared = 0
  for (const t of ta) if (tb.has(t) && t.length >= 2) shared++
  if (!shared) return 0
  return shared / Math.min(ta.size, tb.size)
}

function phoneDigits(s: string | undefined): string {
  const d = (s || '').replace(/\D/g, '')
  return d.length >= 10 ? d.slice(-10) : ''
}

/** "123 main" — house number + first street word, for "same storefront" checks. */
function streetKey(address: string, zip: string): string {
  const w = words(address)
  const num = w[0] && /^\d+[a-z]?$/.test(w[0]) ? w[0] : ''
  const street = w.slice(1).find((x) => !['n', 's', 'e', 'w', 'north', 'south', 'east', 'west'].includes(x)) ?? ''
  if (!num || !street) return ''
  return `${num} ${street} ${(zip || '').slice(0, 5)}`
}

function sameShop(a: StoreLead, b: StoreLead): boolean {
  const miles = haversineDistance(a.lat, a.lng, b.lat, b.lng)
  if (miles > 0.15) return false
  return miles < 0.02 || nameSimilarity(a.name, b.name) >= 0.34
}

export interface CoverIndex {
  match: (lead: StoreLead) => string | null
}

/**
 * Index of the user's cards for "is this shop already one of mine?".
 * Matches on: a saved link, phone number, or a similar name at the same
 * storefront / close by / in the same town.
 */
export function buildCoverIndex(
  contacts: Contact[],
  points: Map<string, { lat: number; lng: number }>,
  links: Record<string, string>,
): CoverIndex {
  const ids = new Set(contacts.map((c) => c.id))
  const byPhone = new Map<string, string>()
  const byZip = new Map<string, Contact[]>()
  const byCity = new Map<string, Contact[]>()
  const byCell = new Map<string, Contact[]>()
  const byStreet = new Map<string, Contact[]>()
  const cell = (lat: number, lng: number) => `${Math.floor(lat * 20)}:${Math.floor(lng * 20)}`
  const push = (m: Map<string, Contact[]>, k: string, c: Contact) => {
    if (!k) return
    const list = m.get(k)
    if (list) list.push(c)
    else m.set(k, [c])
  }
  for (const c of contacts) {
    for (const p of [c.phone_work, c.phone_mobile, ...(c.extra_phones ?? [])]) {
      const d = phoneDigits(p)
      if (d && !byPhone.has(d)) byPhone.set(d, c.id)
    }
    push(byZip, (c.zip || '').slice(0, 5), c)
    push(byCity, `${compact(c.city)}|${normalizeStateValue(c.state)}`, c)
    push(byStreet, streetKey(c.address, c.zip), c)
    const pt = points.get(c.id)
    if (pt) push(byCell, cell(pt.lat, pt.lng), c)
  }

  const match = (lead: StoreLead): string | null => {
    const linked = links[lead.id]
    if (linked && ids.has(linked)) return linked
    const ph = phoneDigits(lead.phone)
    if (ph && byPhone.has(ph)) return byPhone.get(ph)!

    const candidates = new Set<Contact>()
    for (const c of byZip.get((lead.zip || '').slice(0, 5)) ?? []) candidates.add(c)
    for (const c of byCity.get(`${compact(lead.city)}|${normalizeStateValue(lead.state)}`) ?? []) candidates.add(c)
    const sameStreet = new Set(byStreet.get(streetKey(lead.address, lead.zip)) ?? [])
    for (const c of sameStreet) candidates.add(c)
    const la = Math.floor(lead.lat * 20)
    const lo = Math.floor(lead.lng * 20)
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const c of byCell.get(`${la + i}:${lo + j}`) ?? []) candidates.add(c)
    }

    let best: { id: string; score: number } | null = null
    for (const c of candidates) {
      const sim = Math.max(nameSimilarity(lead.name, c.company), nameSimilarity(lead.name, c.name))
      if (sim <= 0) continue
      const pt = points.get(c.id)
      const miles = pt ? haversineDistance(lead.lat, lead.lng, pt.lat, pt.lng) : Infinity
      const near = miles < 0.1 || sameStreet.has(c)
      const sameTown = (lead.zip && c.zip && lead.zip.slice(0, 5) === c.zip.slice(0, 5))
        || (lead.city && compact(lead.city) === compact(c.city))
        || miles < 3
      const ok = (near && sim >= 0.34) || (sameTown && sim >= 0.75)
      if (ok && (!best || sim > best.score)) best = { id: c.id, score: sim }
    }
    return best?.id ?? null
  }
  return { match }
}

// ─── What the user decided about shops (synced) ───────────────────────────

export interface LeadUserState {
  /** Shops marked "not a fit" → hidden. id → when. */
  dismissed: Record<string, number>
  /** Shop → the card made for it (scan / add). */
  links: Record<string, string>
  /**
   * "Not for me" — stays on the map crossed out, never planned. Newest change
   * wins across devices, so un-marking sticks too.
   */
  skipped: Record<string, { on: boolean; at: number }>
}

/** True when the store is marked "Not for me". */
export function isLeadSkipped(user: LeadUserState, id: string): boolean {
  return Boolean(user.skipped[id]?.on)
}

export function setLeadSkipped(id: string, on: boolean) {
  const s = readUser()
  writeUser({ ...s, skipped: { ...s.skipped, [id]: { on, at: Date.now() } } })
}

function mergeSkipped(
  a: LeadUserState['skipped'] = {},
  b: LeadUserState['skipped'] = {},
): LeadUserState['skipped'] {
  const out = { ...a }
  for (const [id, v] of Object.entries(b)) {
    if (!out[id] || v.at > out[id].at) out[id] = v
  }
  return out
}

const USER_KEY = 'cs_store_leads_user_v1'
const USER_SETTING = 'store_leads_user'
const USER_EVENT = 'cs-store-leads-user'

function readUser(): LeadUserState {
  try {
    const raw = JSON.parse(localStorage.getItem(USER_KEY) || '{}')
    return { dismissed: raw.dismissed ?? {}, links: raw.links ?? {}, skipped: raw.skipped ?? {} }
  } catch {
    return { dismissed: {}, links: {}, skipped: {} }
  }
}

function writeUser(next: LeadUserState, push = true) {
  try { localStorage.setItem(USER_KEY, JSON.stringify(next)) } catch { /* ignore */ }
  window.dispatchEvent(new Event(USER_EVENT))
  if (push) void saveAppSetting(USER_SETTING, next)
}

export function useLeadUserState(): LeadUserState {
  const [s, setS] = useState(readUser)
  useEffect(() => {
    const sync = () => setS(readUser())
    window.addEventListener(USER_EVENT, sync)
    return () => window.removeEventListener(USER_EVENT, sync)
  }, [])
  return s
}

export function dismissLead(id: string) {
  const s = readUser()
  writeUser({ ...s, dismissed: { ...s.dismissed, [id]: Date.now() } })
}

export function undismissLead(id: string) {
  const s = readUser()
  const dismissed = { ...s.dismissed }
  delete dismissed[id]
  writeUser({ ...s, dismissed })
}

export function linkLeadToContact(leadId: string, contactId: string) {
  const s = readUser()
  writeUser({ ...s, links: { ...s.links, [leadId]: contactId } })
}

/** Pull the other device's choices and merge them in (union). */
export async function syncLeadUserState(): Promise<void> {
  const cloud = await fetchAppSetting<LeadUserState>(USER_SETTING)
  const local = readUser()
  if (!cloud) {
    // Cloud has nothing yet (e.g. the table was just created) — share ours.
    if (Object.keys(local.dismissed).length || Object.keys(local.links).length || Object.keys(local.skipped).length) {
      void saveAppSetting(USER_SETTING, local)
    }
    return
  }
  const merged: LeadUserState = {
    dismissed: { ...(cloud.dismissed ?? {}), ...local.dismissed },
    links: { ...(cloud.links ?? {}), ...local.links },
    skipped: mergeSkipped(cloud.skipped, local.skipped),
  }
  const changed = JSON.stringify(merged) !== JSON.stringify(local)
  const cloudBehind = JSON.stringify(merged) !== JSON.stringify({
    dismissed: cloud.dismissed ?? {}, links: cloud.links ?? {}, skipped: cloud.skipped ?? {},
  })
  if (changed) writeUser(merged, false)
  if (cloudBehind) void saveAppSetting(USER_SETTING, merged)
}

// ─── Turning a shop into a card / a spreadsheet ───────────────────────────

/** A new card pre-filled from the shop (used by "Add without card" and after a scan). */
export function leadToContact(lead: StoreLead, scannedBy: string): Contact {
  return {
    ...blankContact(),
    company: lead.name,
    address: lead.address,
    city: lead.city,
    state: lead.state,
    zip: lead.zip,
    country: 'USA',
    phone_work: lead.phone ?? '',
    website: lead.website ?? '',
    scanned_by: scannedBy,
  }
}

/** Fill only the blanks of a freshly scanned card from the shop it was scanned at. */
export function fillCardFromLead(card: Contact, lead: StoreLead): Contact {
  const hasAddress = Boolean(card.address || card.city || card.zip)
  return {
    ...card,
    company: card.company || lead.name,
    phone_work: card.phone_work || (phoneDigits(lead.phone) && phoneDigits(lead.phone) !== phoneDigits(card.phone_mobile) ? lead.phone ?? '' : ''),
    website: card.website || lead.website || '',
    ...(hasAddress ? {} : {
      address: lead.address, city: lead.city, state: lead.state, zip: lead.zip, country: card.country || 'USA',
    }),
  }
}

function csvCell(v: string | number | undefined): string {
  const s = (v ?? '').toString().replace(/\r?\n/g, ' ')
  // Stop spreadsheets reading "+1 …" / "=…" as a formula.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
  return `"${safe.replace(/"/g, '""')}"`
}

/** Download the shops left to visit as a spreadsheet (opens in Excel / Google Sheets). */
export function downloadLeadsCsv(leads: StoreLead[], state: string) {
  const header = ['Store', 'Address', 'City', 'State', 'ZIP', 'Phone', 'Website', 'Google rating', 'Reviews', 'Open?', 'Source', 'Google Maps link']
  const sorted = [...leads].sort((a, b) => (b.reviews ?? -1) - (a.reviews ?? -1) || a.city.localeCompare(b.city) || a.name.localeCompare(b.name))
  const rows = sorted.map((l) => [
    l.name, l.address, l.city, l.state, l.zip, l.phone, l.website,
    l.rating, l.reviews,
    l.closed === 'permanent' ? 'Permanently closed' : l.closed === 'temporary' ? 'Temporarily closed' : 'Open',
    l.source === 'google' ? 'Google' : 'OpenStreetMap',
    l.mapsUrl,
  ].map(csvCell).join(','))
  const csv = '\ufeff' + [header.map(csvCell).join(','), ...rows].join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `stores-to-visit-${state}-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

// ─── Google Maps key shared between devices ──────────────────────────────

const MAPS_KEY_SETTING = 'maps_api_key'

/** A device with no key of its own picks up the one saved on another device. */
export async function syncMapsKeyFromCloud(): Promise<void> {
  const { useStore } = await import('../store/useStore')
  const mine = useStore.getState().mapsApiKey.trim()
  const cloud = await fetchAppSetting<string>(MAPS_KEY_SETTING)
  if (mine) {
    // Saved before the cloud table existed → upload it now for the other devices.
    if (!cloud) void saveAppSetting(MAPS_KEY_SETTING, mine)
    return
  }
  if (typeof cloud === 'string' && cloud.trim()) useStore.getState().setMapsApiKey(cloud.trim())
}

export function saveMapsKeyToCloud(key: string): Promise<boolean> {
  return saveAppSetting(MAPS_KEY_SETTING, key.trim())
}

// ─── One store's Google details (only when tapped) ───────────────────────

export interface LeadPhoto { url: string; by?: string; byUrl?: string }
export interface LeadDetails {
  photos: LeadPhoto[]
  /** "Monday: 10:00 AM – 7:00 PM", … */
  hours: string[]
  openNow?: boolean
  summary?: string
  /** Google's category, e.g. "Jewelry store". */
  category?: string
  /** "Open · Closes 7 PM" / "Closed · Opens 10:30 AM Tue" — like Google Maps. */
  statusLine?: string
  /** Plus code, e.g. "GJRQ+MF Metuchen, New Jersey". */
  plusCode?: string
  /** Newest-first Google reviews (up to 5). */
  reviews: LeadReview[]
  /** Free allowance for store details used up this month. */
  limited?: boolean
}

export interface LeadReview {
  author: string
  authorUrl?: string
  rating?: number
  when?: string
  text: string
}

const detailsCache = new Map<string, Promise<LeadDetails | null>>()

/** Photos + opening hours for a Google store. Kept in memory only. */
export function fetchLeadDetails(lead: StoreLead): Promise<LeadDetails | null> {
  if (lead.source !== 'google') return Promise.resolve(null)
  const hit = detailsCache.get(lead.id)
  if (hit) return hit
  if (!googleCallAllowed('details')) {
    return Promise.resolve({ photos: [], hours: [], reviews: [], limited: true })
  }
  const job = (async () => {
    try {
      const Place = await placeClass()
      const place = new Place({ id: lead.id.slice(2) })
      countGoogleCall('details')
      // Same billed call as hours; reviews + category come along with it.
      await place.fetchFields({ fields: ['photos', 'regularOpeningHours', 'editorialSummary', 'reviews', 'primaryTypeDisplayName', 'plusCode'] })
      // Each photo shown is its own billed call — at most 2, inside the free amount.
      const photoCount = Math.min(2, googleCallsLeft('photos'))
      if (photoCount > 0) countGoogleCall('photos', Math.min(photoCount, (place.photos ?? []).length))
      const photos: LeadPhoto[] = ((place.photos ?? []) as any[]).slice(0, photoCount).map((ph) => ({
        url: ph.getURI({ maxHeight: 320 }),
        by: ph.authorAttributions?.[0]?.displayName,
        byUrl: ph.authorAttributions?.[0]?.uri,
      }))
      let openNow: boolean | undefined
      try { openNow = typeof place.isOpen === 'function' ? await place.isOpen() : undefined } catch { /* no hours */ }
      return {
        photos,
        hours: (place.regularOpeningHours?.weekdayDescriptions ?? []) as string[],
        openNow: typeof openNow === 'boolean' ? openNow : undefined,
        summary: place.editorialSummary || undefined,
        category: place.primaryTypeDisplayName || undefined,
        statusLine: openingStatusLine(place.regularOpeningHours?.periods, openNow),
        plusCode: place.plusCode?.compoundCode || place.plusCode?.globalCode || undefined,
        reviews: ((place.reviews ?? []) as any[]).slice(0, 5).map((r) => ({
          author: r.authorAttribution?.displayName || 'Google user',
          authorUrl: r.authorAttribution?.uri || undefined,
          rating: typeof r.rating === 'number' ? r.rating : undefined,
          when: r.relativePublishTimeDescription || undefined,
          text: String(r.text ?? '').trim(),
        })).filter((r: LeadReview) => r.text),
      }
    } catch {
      detailsCache.delete(lead.id)
      return null
    }
  })()
  detailsCache.set(lead.id, job)
  return job
}

// ─── "Open · Closes 7 PM" / "Closed · Opens 10:30 AM Tue" ─────────────────

interface HoursPoint { day: number; hour: number; minute: number }
interface HoursPeriod { open?: HoursPoint | null; close?: HoursPoint | null }

function clock(h: number, m: number): string {
  const ampm = h >= 12 ? 'PM' : 'AM'
  const hh = h % 12 || 12
  return m ? `${hh}:${String(m).padStart(2, '0')} ${ampm}` : `${hh} ${ampm}`
}
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/**
 * Google Maps' status line from the store's weekly periods (day 0 = Sunday).
 * Uses this device's clock — fine for stores in your own time zone.
 */
export function openingStatusLine(periods: HoursPeriod[] | undefined, openNow?: boolean, now = new Date()): string | undefined {
  if (!periods?.length) return undefined
  // Open 24 hours: one period, opens Sunday 00:00, no close.
  if (periods.length === 1 && periods[0].open && !periods[0].close) return 'Open 24 hours'
  const week = 7 * 24 * 60
  const nowMin = now.getDay() * 1440 + now.getHours() * 60 + now.getMinutes()
  const toMin = (p: HoursPoint) => p.day * 1440 + p.hour * 60 + p.minute
  let isOpen = false
  let closesAt: HoursPoint | null = null
  let nextOpen: { p: HoursPoint; wait: number } | null = null
  for (const per of periods) {
    if (!per.open) continue
    const o = toMin(per.open)
    let c = per.close ? toMin(per.close) : o + week
    if (c <= o) c += week
    for (const shift of [-week, 0]) {
      if (nowMin >= o + shift && nowMin < c + shift) { isOpen = true; closesAt = per.close ?? null }
    }
    const wait = (o - nowMin + week) % week
    if (!nextOpen || wait < nextOpen.wait) nextOpen = { p: per.open, wait }
  }
  const open = typeof openNow === 'boolean' ? openNow : isOpen
  if (open) return closesAt ? `Open · Closes ${clock(closesAt.hour, closesAt.minute)}` : 'Open'
  if (!nextOpen) return 'Closed'
  const sameDay = nextOpen.p.day === now.getDay() && nextOpen.wait < 1440
  return `Closed · Opens ${clock(nextOpen.p.hour, nextOpen.p.minute)}${sameDay ? '' : ` ${DAY[nextOpen.p.day]}`}`
}

// ── Google stores inside trip plans ─────────────────────────────────────────

const LEAD_CONTACT_PREFIX = 'lead:'

export function isLeadContactId(id: string): boolean {
  return id.startsWith(LEAD_CONTACT_PREFIX)
}
export function leadIdFromContactId(id: string): string {
  return id.slice(LEAD_CONTACT_PREFIX.length)
}

/** A not-visited Google store dressed as a card so the trip planners can route it. */
export function leadAsTripContact(lead: StoreLead): Contact {
  return {
    ...leadToContact(lead, ''),
    id: `${LEAD_CONTACT_PREFIX}${lead.id}`,
    notes: 'Google store · not visited yet',
  }
}

/**
 * Every store from every searched state that you haven't covered yet (no card
 * for it, not hidden, not permanently closed), with its exact Google spot.
 */
export async function loadUnvisitedLeads(
  contacts: Contact[],
  points: Map<string, { lat: number; lng: number }>,
): Promise<StoreLead[]> {
  const states = await listSearchedStates()
  const user = readUser()
  const cover = buildCoverIndex(contacts, points, user.links)
  const out: StoreLead[] = []
  const seen = new Set<string>()
  for (const st of states) {
    const data = await loadStateLeads(st)
    for (const l of data?.leads ?? []) {
      if (seen.has(l.id)) continue
      seen.add(l.id)
      if (l.closed === 'permanent' || user.dismissed[l.id] || isLeadSkipped(user, l.id) || cover.match(l)) continue
      out.push(l)
    }
  }
  return out
}
