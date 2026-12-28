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
  google?: { fetchedAt: number; complete: boolean; calls: number; leads: StoreLead[] }
  osm?: { fetchedAt: number; leads: StoreLead[] }
}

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
  google?: { fetchedAt: number; complete: boolean; calls: number; count: number }
  osm?: { fetchedAt: number; count: number }
}

function combine(entry: StateLeadCache): LoadedStateLeads {
  const google = entry.google?.leads ?? []
  const osm = (entry.osm?.leads ?? []).filter((o) => !google.some((g) => sameShop(g, o)))
  return {
    state: entry.state,
    leads: [...google, ...osm],
    google: entry.google && {
      fetchedAt: entry.google.fetchedAt, complete: entry.google.complete,
      calls: entry.google.calls, count: entry.google.leads.length,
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
  bumpPlacesUsage(1)
  return ((res?.places ?? []) as GPlace[]).map(fromGoogle).filter((x): x is StoreLead => Boolean(x))
}

// Running count of searches this month, so the user can see Google usage.
const USAGE_KEY = 'cs_places_search_usage_v1'
function monthKey() { return new Date().toISOString().slice(0, 7) }
export function placesUsageThisMonth(): number {
  try {
    const u = JSON.parse(localStorage.getItem(USAGE_KEY) || '{}')
    return u.month === monthKey() ? Number(u.calls) || 0 : 0
  } catch { return 0 }
}
function bumpPlacesUsage(n: number) {
  try { localStorage.setItem(USAGE_KEY, JSON.stringify({ month: monthKey(), calls: placesUsageThisMonth() + n })) } catch { /* ignore */ }
}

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
 */
export async function fetchGoogleLeads(stateRaw: string, opts: FetchOptions = {}): Promise<LoadedStateLeads> {
  const state = normalizeStateValue(stateRaw)
  if (!mapsKeyAvailable()) throw new Error('Add your Google Maps key in Settings first.')
  const area = await stateArea(state)
  if (!area) throw new Error(`Unknown state “${stateRaw}”.`)
  const Place = await placeClass()
  const maxCalls = opts.maxCalls ?? 600

  // Start from ~0.5° tiles that touch the state.
  const startRows = Math.max(1, Math.ceil((area.box.north - area.box.south) / 0.5))
  const startCols = Math.max(1, Math.ceil((area.box.east - area.box.west) / 0.5))
  const queue: Array<{ box: Box; depth: number }> = []
  for (let r = 0; r < startRows; r++) {
    for (let c = 0; c < startCols; c++) {
      const box: Box = {
        south: area.box.south + ((area.box.north - area.box.south) * r) / startRows,
        north: area.box.south + ((area.box.north - area.box.south) * (r + 1)) / startRows,
        west: area.box.west + ((area.box.east - area.box.west) * c) / startCols,
        east: area.box.west + ((area.box.east - area.box.west) * (c + 1)) / startCols,
      }
      if (boxTouchesState(box, area.rings)) queue.push({ box, depth: 0 })
    }
  }

  const found = new Map<string, StoreLead>()
  let calls = 0
  let complete = true
  let firstError: Error | null = null
  const report = (label: string) => opts.onProgress?.({ calls, found: found.size, pending: queue.length, label })

  const worker = async () => {
    while (queue.length) {
      if (opts.signal?.aborted) { complete = false; return }
      if (calls >= maxCalls) { complete = false; return }
      const job = queue.shift()!
      calls++
      let hits: StoreLead[]
      try {
        hits = await googleSearchBox(Place, job.box)
      } catch (err) {
        // Key / API problems fail every call — stop at once and say why.
        firstError = err instanceof Error ? err : new Error(String(err))
        complete = false
        queue.length = 0
        return
      }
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
      report('Searching Google…')
    }
  }
  report('Searching Google…')
  await Promise.all([worker(), worker(), worker()])
  if (firstError && !found.size) throw humanGoogleError(firstError)

  const entry = (await readCache(state)) ?? { state }
  entry.google = { fetchedAt: Date.now(), complete: complete && !firstError, calls, leads: [...found.values()] }
  await writeCache(entry)
  return combine(entry)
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
}

const USER_KEY = 'cs_store_leads_user_v1'
const USER_SETTING = 'store_leads_user'
const USER_EVENT = 'cs-store-leads-user'

function readUser(): LeadUserState {
  try {
    const raw = JSON.parse(localStorage.getItem(USER_KEY) || '{}')
    return { dismissed: raw.dismissed ?? {}, links: raw.links ?? {} }
  } catch {
    return { dismissed: {}, links: {} }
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
  if (!cloud) return
  const local = readUser()
  const merged: LeadUserState = {
    dismissed: { ...(cloud.dismissed ?? {}), ...local.dismissed },
    links: { ...(cloud.links ?? {}), ...local.links },
  }
  const changed = JSON.stringify(merged) !== JSON.stringify(local)
  const cloudBehind = JSON.stringify(merged) !== JSON.stringify({ dismissed: cloud.dismissed ?? {}, links: cloud.links ?? {} })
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
  if (useStore.getState().mapsApiKey.trim()) return
  const cloud = await fetchAppSetting<string>(MAPS_KEY_SETTING)
  if (typeof cloud === 'string' && cloud.trim()) useStore.getState().setMapsApiKey(cloud.trim())
}

export function saveMapsKeyToCloud(key: string): Promise<boolean> {
  return saveAppSetting(MAPS_KEY_SETTING, key.trim())
}
