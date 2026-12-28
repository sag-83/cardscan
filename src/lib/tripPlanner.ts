/**
 * Turns stored contacts into a drivable day plan.
 *
 * The expensive part isn't the routing maths, it's turning scanned addresses
 * into coordinates — every lookup is a rate-limited request to a public
 * geocoder. So the work happens in two stages:
 *
 *   1. Coarse pass. Group contacts by city (or ZIP) and geocode each *group*
 *      once to get a centroid. Hundreds of contacts collapse into a few dozen
 *      lookups, nearly all of them already cached from a previous plan, and
 *      anything outside the radius drops out before costing a second request.
 *   2. Fine pass. Only the surviving shortlist gets a street-level lookup, so
 *      stops inside the same town are ordered by their real position instead of
 *      all sharing one city centre.
 *
 * Stops are then selected and ordered by `routeOptimizer`, and the ordering is
 * redone on real OSRM driving times when that service answers.
 */

import type { Contact } from '../types/contact'
import {
  geocodeCityCoords,
  geocodeContactLocation,
  geocodePostalCode,
  getCachedCityCoords,
  type GeoPoint,
} from './geocode'
import {
  distanceBetween,
  estimateDriveMinutes,
  estimateRoadMiles,
  formatDuration,
  formatMiles,
} from './geoMath'
import { fetchDrivingMatrix } from './osrm'
import { ORIGIN_INDEX, planRoute, type CostMatrix } from './routeOptimizer'
import { isStateOutOfRange } from './stateBounds'
import { getCachedPinPoint } from './customerMapPins'
import { findBusinessPoint } from './storeHours'

/**
 * Who to put on the route.
 * - convert = goods shown but not a customer yet (main conversion audience)
 */
export type TripPriority =
  | 'none'
  | 'customers'
  | 'prospects'
  | 'top-rated'
  | 'goods-shown'
  | 'convert'

/** Hard audience gate used by day plans and A→B journeys. */
export function matchesTripAudience(contact: Contact, priority: TripPriority): boolean {
  if (priority === 'customers') return Boolean(contact.is_customer || contact.is_old_customer)
  if (priority === 'prospects') return !contact.is_customer
  if (priority === 'goods-shown') return Boolean(contact.visited)
  if (priority === 'convert') return Boolean(contact.visited) && !contact.is_customer
  return true
}

export interface TripOptions {
  /** Only consider contacts within this many miles of the start. */
  radiusMiles: number
  maxStops: number
  /** Time spent at each stop, used for the day-length total. */
  minutesPerStop: number
  priority: TripPriority
}

export const DEFAULT_TRIP_OPTIONS: TripOptions = {
  radiusMiles: 50,
  maxStops: 8,
  minutesPerStop: 30,
  priority: 'none',
}

export interface TripOrigin {
  label: string
  point: GeoPoint
}

/**
 * Where the day finishes. `null` ends at the last stop; passing the origin's
 * own coordinates closes the loop; anywhere else is costed as a final leg
 * without being visited as a stop.
 */
export interface TripEnd {
  label: string
  point: GeoPoint
}

export interface TripStop {
  contact: Contact
  point: GeoPoint
  /** True when only the city or ZIP resolved, so this pin isn't the storefront. */
  approximate: boolean
  /** Travel from the previous stop (the start, for the first stop). */
  legMiles: number
  legMinutes: number
  cumulativeMiles: number
  /** Minutes from leaving the start until arriving here, including earlier visits. */
  arriveAfterMinutes: number
}

export interface TripSkipped {
  /** No address, city or ZIP on the card. */
  noAddress: number
  /** Outside the radius. */
  outOfRadius: number
  /** Had an address but the geocoder couldn't place it. */
  unresolved: number
  /** In range, but beyond the max-stops cap. */
  overCap: number
}

export interface TripPlan {
  origin: TripOrigin
  /** Null when the day simply ends at the last stop. */
  end: TripEnd | null
  /** True when the finish is the starting point itself. */
  endsAtStart: boolean
  stops: TripStop[]
  /** Travel on the final leg from the last stop to `end`. */
  returnMiles: number
  returnMinutes: number
  totalMiles: number
  /** Total time driving, including the return leg. */
  driveMinutes: number
  /** Total time spent at stops. */
  visitMinutes: number
  /** 'road' when real driving times were used, 'estimate' when calculated locally. */
  costSource: 'road' | 'estimate'
  /** Contacts in range and located, before the max-stops cap. */
  candidateCount: number
  skipped: TripSkipped
}

export type TripPhase = 'scanning' | 'locating' | 'routing'

export interface TripProgress {
  phase: TripPhase
  done: number
  total: number
  label: string
}

export class TripCancelledError extends Error {
  constructor() {
    super('Trip planning cancelled')
    this.name = 'TripCancelledError'
  }
}

export class TripPlanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TripPlanError'
  }
}

// Street-level lookups are the slow part, so the shortlist is capped. A few
// times the stop limit is plenty of slack for the optimiser to choose a tight
// cluster from, without making the user wait on lookups that can't be used.
const SHORTLIST_MULTIPLIER = 3
const MIN_SHORTLIST = 24
// Origin + shortlist + optional finish still has to fit OSRM's 60-point table.
const MAX_SHORTLIST = 54

// Slack on the coarse city-centroid filter. A town can be wide enough that its
// centre falls outside the radius while its near edge doesn't.
const COARSE_RADIUS_BUFFER_MILES = 15

function throwIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new TripCancelledError()
}

function hasAnyLocation(contact: Contact): boolean {
  return Boolean(
    (contact.address ?? '').trim() ||
    (contact.city ?? '').trim() ||
    (contact.zip ?? '').trim(),
  )
}

/**
 * Street position for a stop. The map has usually already pinned this shop
 * (Google geocoder when a key is set — far more accurate than a fresh
 * Nominatim lookup), so reuse that pin before hitting the network.
 */
async function locateForTrip(contact: Contact): Promise<{ point: GeoPoint; approximate: boolean } | null> {
  const pin = getCachedPinPoint(contact)
  if (pin?.exact) return { point: pin.point, approximate: false }
  const resolved = await geocodeContactLocation(contact)
  if (resolved) return resolved
  if (pin) return { point: pin.point, approximate: true }
  // Street-only card ("901 MAIN STREET") — find the shop by name instead.
  const biz = await findBusinessPoint(contact)
  if (biz) return { point: { lat: biz.lat, lng: biz.lng }, approximate: false }
  return null
}

/**
 * Ranks a contact for breaking ties between stops that cost the same to visit.
 * A whole building of tenants shares one coordinate, so without this the cap
 * would just take whoever sorted first alphabetically. Known customers come
 * first, then star rating, then anyone already shown goods.
 */
function tieBreakRank(contact: Contact): number {
  let rank = 0
  if (contact.is_customer) rank += 100
  else if (contact.is_old_customer) rank += 50
  rank += Math.max(0, Math.min(4, contact.stars)) * 5
  if (contact.visited) rank += 1
  return rank
}

function priorityWeight(contact: Contact, priority: TripPriority): number {
  if (priority === 'customers') {
    if (contact.is_customer) return 0.65
    if (contact.is_old_customer) return 0.8
    return 1.5
  }
  if (priority === 'prospects') {
    if (!contact.is_customer) return 0.65
    return 1.5
  }
  if (priority === 'goods-shown') {
    return contact.visited ? 0.65 : 1.5
  }
  if (priority === 'convert') {
    // Already hard-filtered; prefer higher stars among conversion targets.
    if (contact.stars >= 4) return 0.6
    if (contact.stars >= 3) return 0.75
    return 0.85
  }
  if (priority === 'top-rated') {
    if (contact.stars >= 4) return 0.65
    if (contact.stars === 3) return 0.8
    return 1
  }
  return 1
}

interface CoarseGroup {
  kind: 'city' | 'zip'
  city: string
  state: string
  zip: string
  contacts: Contact[]
}

function groupByCoarseLocation(contacts: Contact[]): Map<string, CoarseGroup> {
  const groups = new Map<string, CoarseGroup>()

  for (const contact of contacts) {
    const city = (contact.city ?? '').trim()
    const state = (contact.state ?? '').trim()
    const zip = (contact.zip ?? '').trim()

    const kind: 'city' | 'zip' = city ? 'city' : 'zip'

    // Street-only cards (no city / ZIP) used to vanish here. They share a
    // group with no coarse point, so each one gets an individual lookup
    // (saved map pin or Google business search) and the radius check.
    const key = kind === 'city'
      ? `city:${city.toUpperCase()}|${state.toUpperCase()}`
      : zip ? `zip:${zip.toUpperCase()}` : 'street-only'


    const existing = groups.get(key)
    if (existing) existing.contacts.push(contact)
    else groups.set(key, { kind, city, state, zip, contacts: [contact] })
  }

  return groups
}

/**
 * Shops with an exact pin (your placed cards, Google stores) are checked
 * against the radius right away — no city lookup needed for them.
 */
function splitExactPinned(
  contacts: Contact[],
  radiusCenter: GeoPoint,
  radiusMiles: number,
  skipped: TripSkipped,
): { exact: Array<{ contact: Contact; point: GeoPoint }>; rest: Contact[] } {
  const exact: Array<{ contact: Contact; point: GeoPoint }> = []
  const rest: Contact[] = []
  for (const contact of contacts) {
    const pin = getCachedPinPoint(contact)
    if (!pin?.exact) { rest.push(contact); continue }
    if (distanceBetween(radiusCenter, pin.point) > radiusMiles) { skipped.outOfRadius++; continue }
    exact.push({ contact, point: pin.point })
  }
  return { exact, rest }
}

function resolveCoarseGroup(group: CoarseGroup): Promise<GeoPoint | null> {
  if (group.kind === 'city') return geocodeCityCoords(group.city, group.state)
  if (!group.zip) return Promise.resolve(null)
  return geocodePostalCode(group.zip)
}

export interface LocatedContact {
  contact: Contact
  point: GeoPoint
  approximate: boolean
}

function buildEstimateMatrices(points: GeoPoint[]): { minutes: CostMatrix; miles: CostMatrix } {
  const minutes: CostMatrix = []
  const miles: CostMatrix = []

  for (let i = 0; i < points.length; i++) {
    minutes.push([])
    miles.push([])
    for (let j = 0; j < points.length; j++) {
      if (i === j) {
        minutes[i].push(0)
        miles[i].push(0)
        continue
      }
      const straight = distanceBetween(points[i], points[j])
      minutes[i].push(estimateDriveMinutes(straight))
      miles[i].push(estimateRoadMiles(straight))
    }
  }

  return { minutes, miles }
}

export async function planTrip(
  contacts: Contact[],
  origin: TripOrigin,
  end: TripEnd | null,
  options: TripOptions,
  onProgress?: (progress: TripProgress) => void,
  signal?: AbortSignal,
  /** Where the mile radius is measured from (defaults to start). Route still leaves from `origin`. */
  radiusFrom?: GeoPoint,
): Promise<TripPlan> {
  const skipped: TripSkipped = { noAddress: 0, outOfRadius: 0, unresolved: 0, overCap: 0 }
  const radiusCenter = radiusFrom ?? origin.point

  const audience = contacts.filter((contact) => matchesTripAudience(contact, options.priority))
  if (audience.length === 0) {
    throw new TripPlanError(
      options.priority === 'convert'
        ? 'No shops match “goods shown · not customers yet”. Mark visits as goods shown first.'
        : options.priority === 'goods-shown'
          ? 'No shops marked goods shown in this set.'
          : 'No shops match that audience filter.',
    )
  }

  const addressable = audience.filter((contact) => {
    if (hasAnyLocation(contact)) return true
    skipped.noAddress++
    return false
  })

  if (addressable.length === 0) {
    throw new TripPlanError('None of these contacts have an address saved.')
  }

  // ─── Free pass: drop states that can't reach the radius, before any lookup ─
  // Without this, a library spread over thirty states would geocode every one
  // of its cities just to learn that most are a thousand miles away.
  const nearby = addressable.filter((contact) => {
    if (!isStateOutOfRange(contact.state ?? '', radiusCenter, options.radiusMiles)) return true
    skipped.outOfRadius++
    return false
  })

  if (nearby.length === 0) {
    throw new TripPlanError(
      `No contacts within ${Math.round(options.radiusMiles)} miles of ${origin.label}. Try a wider radius.`,
    )
  }

  const split = splitExactPinned(nearby, radiusCenter, options.radiusMiles, skipped)

  // ─── Coarse pass: one lookup per city, then drop anything out of range ────
  const groups = groupByCoarseLocation(split.rest)
  const pending = [...groups.values()].filter(
    (group) => !(group.kind === 'city' && getCachedCityCoords(group.city, group.state)),
  )

  const coarsePoints = new Map<CoarseGroup, GeoPoint>()
  for (const group of groups.values()) {
    const cached = group.kind === 'city' ? getCachedCityCoords(group.city, group.state) : null
    if (cached) coarsePoints.set(group, cached)
  }

  let scanned = 0
  for (const group of pending) {
    throwIfCancelled(signal)
    onProgress?.({
      phase: 'scanning',
      done: scanned,
      total: pending.length,
      label: group.kind === 'city' ? [group.city, group.state].filter(Boolean).join(', ') : group.zip,
    })
    const point = await resolveCoarseGroup(group)
    if (point) coarsePoints.set(group, point)
    scanned++
  }

  const inRange: { contact: Contact; radiusMiles: number; fromStartMiles: number }[] = split.exact.map(({ contact, point }) => ({
    contact,
    radiusMiles: distanceBetween(radiusCenter, point),
    fromStartMiles: distanceBetween(origin.point, point),
  }))
  for (const group of groups.values()) {
    const point = coarsePoints.get(group)
    if (!point) {
      // The city/ZIP lookup failed (typo, tiny town, OCR noise). Don't drop
      // the shop — its street address or saved map pin may still place it.
      // The exact radius check below decides.
      group.contacts.forEach((contact) => inRange.push({
        contact,
        radiusMiles: options.radiusMiles,
        fromStartMiles: Number.POSITIVE_INFINITY,
      }))
      continue
    }
    const fromRadius = distanceBetween(radiusCenter, point)
    // A city centroid can sit outside the radius while a shop on the near edge
    // of town sits inside it, so this cut is deliberately loose. The real check
    // happens below, once street coordinates are known.
    if (fromRadius > options.radiusMiles + COARSE_RADIUS_BUFFER_MILES) {
      skipped.outOfRadius += group.contacts.length
      continue
    }
    const fromStart = distanceBetween(origin.point, point)
    group.contacts.forEach((contact) => inRange.push({
      contact,
      radiusMiles: fromRadius,
      fromStartMiles: fromStart,
    }))
  }

  if (inRange.length === 0) {
    throw new TripPlanError(
      `No contacts within ${Math.round(options.radiusMiles)} miles. Try a wider radius.`,
    )
  }

  // ─── Fine pass: street-level coordinates for the shortlist only ───────────
  const shortlistSize = Math.min(
    MAX_SHORTLIST,
    Math.max(MIN_SHORTLIST, options.maxStops * SHORTLIST_MULTIPLIER),
  )
  // Prefer shops closest to the user's Start (home), not the radius center.
  const shortlist = [...inRange]
    .sort((a, b) => a.fromStartMiles - b.fromStartMiles)
    .slice(0, shortlistSize)

  const located: LocatedContact[] = []
  let locatedCount = 0
  let droppedFromShortlist = 0
  for (const { contact } of shortlist) {
    throwIfCancelled(signal)
    onProgress?.({
      phase: 'locating',
      done: locatedCount,
      total: shortlist.length,
      label: contact.company || contact.name || 'Contact',
    })
    locatedCount++

    const resolved = await locateForTrip(contact)
    if (!resolved) {
      skipped.unresolved++
      droppedFromShortlist++
      continue
    }

    // Now that the real position is known, enforce the radius the user asked
    // for. The coarse pass intentionally let near-misses through.
    if (distanceBetween(radiusCenter, resolved.point) > options.radiusMiles) {
      skipped.outOfRadius++
      droppedFromShortlist++
      continue
    }

    located.push({ contact, point: resolved.point, approximate: resolved.approximate })
  }

  if (located.length === 0) {
    throw new TripPlanError('Could not pin any of these addresses on the map.')
  }

  skipped.overCap = Math.max(0, inRange.length - located.length - droppedFromShortlist)

  throwIfCancelled(signal)
  onProgress?.({ phase: 'routing', done: 0, total: 1, label: 'Working out the order' })

  return buildPlanFromLocated(located, origin, end, options, {
    candidateCount: inRange.length,
    skipped,
    signal,
  })
}

/**
 * Order (and optionally cap) already-located stops with Dijkstra/A* seeding
 * on road times (OSRM matrix) + 2-opt polish — same engine as a single day plan.
 */
export async function buildPlanFromLocated(
  located: LocatedContact[],
  origin: TripOrigin,
  end: TripEnd | null,
  options: TripOptions,
  extras?: {
    candidateCount?: number
    skipped?: TripSkipped
    signal?: AbortSignal
    /** Visit every located stop (no maxStops trim). */
    visitAll?: boolean
  },
): Promise<TripPlan> {
  const signal = extras?.signal
  const skipped = extras?.skipped ?? { noAddress: 0, outOfRadius: 0, unresolved: 0, overCap: 0 }
  if (located.length === 0) {
    throw new TripPlanError('No located stops to route.')
  }

  const endsAtStart = end !== null
    && end.point.lat === origin.point.lat
    && end.point.lng === origin.point.lng

  const points = [origin.point, ...located.map((entry) => entry.point)]
  if (end && !endsAtStart) points.push(end.point)
  const endIndex = end === null ? null : endsAtStart ? ORIGIN_INDEX : points.length - 1

  const road = await fetchDrivingMatrix(points, signal)
  throwIfCancelled(signal)

  const fallback = buildEstimateMatrices(points)
  const minutesMatrix = road
    ? road.durations.map((row) => row.map((seconds) => seconds / 60))
    : fallback.minutes
  const milesMatrix = road ? road.miles : fallback.miles

  const weights = new Map<number, number>()
  const tieBreak = new Map<number, number>()
  located.forEach((entry, index) => {
    const weight = priorityWeight(entry.contact, options.priority)
    if (weight !== 1) weights.set(index + 1, weight)
    tieBreak.set(index + 1, tieBreakRank(entry.contact))
  })

  const route = planRoute(minutesMatrix, {
    candidates: located.map((_, index) => index + 1),
    limit: extras?.visitAll ? located.length : options.maxStops,
    endIndex,
    weights,
    tieBreak,
  })

  const stops: TripStop[] = []
  let cumulativeMiles = 0
  let driveMinutes = 0

  for (let step = 1; step < route.order.length; step++) {
    const from = route.order[step - 1]
    const to = route.order[step]
    const legMinutes = minutesMatrix[from][to]
    const legMiles = milesMatrix[from][to]

    driveMinutes += legMinutes
    cumulativeMiles += legMiles

    const entry = located[to - 1]
    stops.push({
      contact: entry.contact,
      point: entry.point,
      approximate: entry.approximate,
      legMiles,
      legMinutes,
      cumulativeMiles,
      arriveAfterMinutes: driveMinutes + options.minutesPerStop * (step - 1),
    })
  }

  let returnMiles = 0
  let returnMinutes = 0
  if (endIndex !== null && stops.length > 0) {
    const last = route.order[route.order.length - 1]
    returnMinutes = minutesMatrix[last][endIndex]
    returnMiles = milesMatrix[last][endIndex]
    driveMinutes += returnMinutes
  }

  return {
    origin,
    end,
    endsAtStart,
    stops,
    returnMiles,
    returnMinutes,
    totalMiles: cumulativeMiles + returnMiles,
    driveMinutes,
    visitMinutes: stops.length * options.minutesPerStop,
    costSource: road ? 'road' : 'estimate',
    candidateCount: extras?.candidateCount ?? located.length,
    skipped,
  }
}

/** Locate every in-radius contact (street pins) for multi-day progressive planning. */
export async function locateTripCandidates(
  contacts: Contact[],
  origin: TripOrigin,
  options: TripOptions,
  onProgress?: (progress: TripProgress) => void,
  signal?: AbortSignal,
  /** Mile-radius center; defaults to start. Sorting still prefers shops near `origin`. */
  radiusFrom?: GeoPoint,
): Promise<{ located: LocatedContact[]; skipped: TripSkipped }> {
  const skipped: TripSkipped = { noAddress: 0, outOfRadius: 0, unresolved: 0, overCap: 0 }
  const radiusCenter = radiusFrom ?? origin.point

  const audience = contacts.filter((contact) => matchesTripAudience(contact, options.priority))
  const addressable = audience.filter((contact) => {
    if (hasAnyLocation(contact)) return true
    skipped.noAddress++
    return false
  })

  const nearby = addressable.filter((contact) => {
    if (!isStateOutOfRange(contact.state ?? '', radiusCenter, options.radiusMiles)) return true
    skipped.outOfRadius++
    return false
  })

  const split = splitExactPinned(nearby, radiusCenter, options.radiusMiles, skipped)
  const groups = groupByCoarseLocation(split.rest)
  const pending = [...groups.values()].filter(
    (group) => !(group.kind === 'city' && getCachedCityCoords(group.city, group.state)),
  )

  const coarsePoints = new Map<CoarseGroup, GeoPoint>()
  for (const group of groups.values()) {
    const cached = group.kind === 'city' ? getCachedCityCoords(group.city, group.state) : null
    if (cached) coarsePoints.set(group, cached)
  }

  let scanned = 0
  for (const group of pending) {
    throwIfCancelled(signal)
    onProgress?.({
      phase: 'scanning',
      done: scanned,
      total: pending.length,
      label: group.kind === 'city' ? [group.city, group.state].filter(Boolean).join(', ') : group.zip,
    })
    const point = await resolveCoarseGroup(group)
    if (point) coarsePoints.set(group, point)
    scanned++
  }

  const inRange: Contact[] = split.exact.map((e) => e.contact)
  for (const group of groups.values()) {
    const point = coarsePoints.get(group)
    if (!point) {
      // Coarse lookup failed — keep the shops; the street pass decides.
      inRange.push(...group.contacts)
      continue
    }
    const coarseMiles = distanceBetween(radiusCenter, point)
    if (coarseMiles > options.radiusMiles + COARSE_RADIUS_BUFFER_MILES) {
      skipped.outOfRadius += group.contacts.length
      continue
    }
    inRange.push(...group.contacts)
  }

  // Cap street lookups: enough for all days with slack for the optimiser.
  const cap = Math.min(
    MAX_SHORTLIST * 2,
    Math.max(MIN_SHORTLIST, options.maxStops * SHORTLIST_MULTIPLIER * 2),
  )
  // Prefer contacts closer to the user's Start so day 1 begins near home.
  const contactCoarse = new Map<string, GeoPoint>(split.exact.map((e) => [e.contact.id, e.point]))
  for (const group of groups.values()) {
    const point = coarsePoints.get(group)
    if (!point) continue
    for (const c of group.contacts) contactCoarse.set(c.id, point)
  }
  const withDist = inRange.map((contact) => {
    const coarse = contactCoarse.get(contact.id)
    const miles = coarse ? distanceBetween(origin.point, coarse) : options.radiusMiles
    return { contact, miles }
  }).sort((a, b) => a.miles - b.miles)

  const shortlist = withDist.slice(0, cap).map((row) => row.contact)
  skipped.overCap = Math.max(0, inRange.length - shortlist.length)

  const located: LocatedContact[] = []
  let locatedCount = 0
  for (const contact of shortlist) {
    throwIfCancelled(signal)
    onProgress?.({
      phase: 'locating',
      done: locatedCount,
      total: shortlist.length,
      label: contact.company || contact.name || 'Contact',
    })
    locatedCount++
    const resolved = await locateForTrip(contact)
    if (!resolved) {
      skipped.unresolved++
      continue
    }
    if (distanceBetween(radiusCenter, resolved.point) > options.radiusMiles) {
      skipped.outOfRadius++
      continue
    }
    located.push({ contact, point: resolved.point, approximate: resolved.approximate })
  }

  return { located, skipped }
}

// ─── Handing the route off to Google Maps ───────────────────────────────────

// Google's directions URL takes an origin, a destination and up to 9 stops in
// between, so a long day has to be split across several links.
const MAX_WAYPOINTS_PER_LINK = 8

export function stopAddressText(stop: TripStop): string {
  const { contact } = stop
  return [contact.address, contact.city, contact.state, contact.zip].filter(Boolean).join(', ')
}

/**
 * What to hand Google for a stop. An exactly-geocoded address is used verbatim
 * because we know it resolves; an approximate one falls back to the business
 * name and town, since its coordinates are only a city centre and would send
 * him to the wrong place.
 */
/** Prefer "Shop Name, address" so Google Maps shows names, not bare coords. */
function mapsQuery(stop: TripStop): string {
  const name = (stop.contact.company || stop.contact.name || '').trim()
  const address = stopAddressText(stop)
  const place = [stop.contact.city, stop.contact.state].filter(Boolean).join(', ')

  if (name && address) return `${name}, ${address}`
  if (name && place) return `${name}, ${place}`
  if (address) return address
  if (name) return name
  if (!stop.approximate) return `${stop.point.lat},${stop.point.lng}`
  return place || `${stop.point.lat},${stop.point.lng}`
}

export interface MapsLink {
  label: string
  url: string
}

/** Chunks origin → stops → end into Google Maps dir links (≤8 waypoints each). */
export function buildMapsLinksFromPlaces(
  places: Array<{ label: string; query: string }>,
): MapsLink[] {
  if (places.length < 2) return []

  const links: MapsLink[] = []
  const chunkSize = MAX_WAYPOINTS_PER_LINK + 2

  // Chunks overlap by one place so each link picks up where the last ended.
  for (let start = 0; start < places.length - 1; start += chunkSize - 1) {
    const chunk = places.slice(start, start + chunkSize)
    if (chunk.length < 2) break

    const params = new URLSearchParams({
      api: '1',
      origin: chunk[0].query,
      destination: chunk[chunk.length - 1].query,
      travelmode: 'driving',
    })
    const waypoints = chunk.slice(1, -1).map((place) => place.query)
    if (waypoints.length > 0) params.set('waypoints', waypoints.join('|'))

    links.push({
      label: `${chunk[0].label} → ${chunk[chunk.length - 1].label}`,
      url: `https://www.google.com/maps/dir/?${params}`,
    })
  }

  return links
}

export function buildMapsLinks(plan: TripPlan): MapsLink[] {
  if (plan.stops.length === 0) return []

  const places = [
    { label: plan.origin.label, query: plan.origin.label || `${plan.origin.point.lat},${plan.origin.point.lng}` },
    ...plan.stops.map((stop, index) => ({
      label: `${index + 1}. ${stop.contact.company || stop.contact.name || 'Stop'}`,
      query: mapsQuery(stop),
    })),
  ]
  if (plan.end) {
    places.push({
      label: plan.endsAtStart ? `Back to ${plan.end.label}` : plan.end.label,
      query: plan.end.label || `${plan.end.point.lat},${plan.end.point.lng}`,
    })
  }

  return buildMapsLinksFromPlaces(places)
}

/** Maps links for a saved itinerary day (travel or explore) using stop addresses. */
export function buildItineraryDayMapsLinks(day: {
  originLabel: string
  endLabel: string
  stops: Array<{ name: string; company: string; city: string; state: string; address: string }>
}): MapsLink[] {
  if (!day.stops.length) return []

  const stopPlace = (s: (typeof day.stops)[number], index: number) => {
    const name = (s.company || s.name || `Stop ${index + 1}`).trim()
    const address = [s.address, s.city, s.state].filter(Boolean).join(', ')
    const place = [s.city, s.state].filter(Boolean).join(', ')
    // Always lead with the shop name so Maps labels the stop clearly.
    const query = name && address
      ? `${name}, ${address}`
      : name && place
        ? `${name}, ${place}`
        : address || name
    return {
      label: `${index + 1}. ${name}`,
      query,
    }
  }

  const places = [
    { label: day.originLabel || 'Start', query: day.originLabel || 'Start' },
    ...day.stops.map(stopPlace),
  ]
  if (day.endLabel && day.endLabel !== day.originLabel) {
    places.push({ label: day.endLabel, query: day.endLabel })
  }

  return buildMapsLinksFromPlaces(places)
}

export function buildTripText(plan: TripPlan): string {
  const lines: string[] = []

  lines.push(`Route from ${plan.origin.label}`)
  lines.push(
    `${plan.stops.length} stops · ${formatMiles(plan.totalMiles)} · ${formatDuration(plan.driveMinutes)} driving`,
  )
  lines.push('')

  plan.stops.forEach((stop, index) => {
    const name = stop.contact.company || stop.contact.name || 'Stop'
    const address = stopAddressText(stop)
    lines.push(`${index + 1}. ${name}`)
    if (address) lines.push(`   ${address}`)
    const phone = stop.contact.phone_mobile || stop.contact.phone_work
    if (phone) lines.push(`   ${phone}`)
    lines.push(`   ${formatMiles(stop.legMiles)} · ${formatDuration(stop.legMinutes)} from previous`)
    if (stop.approximate) lines.push('   (address approximate — verify in Maps)')
    lines.push('')
  })

  if (plan.end) {
    const prefix = plan.endsAtStart ? 'Back to' : 'Finish at'
    lines.push(
      `${prefix} ${plan.end.label}: ${formatMiles(plan.returnMiles)} · ${formatDuration(plan.returnMinutes)}`,
    )
    lines.push('')
  }

  lines.push(
    `Driving ${formatDuration(plan.driveMinutes)} + ${formatDuration(plan.visitMinutes)} at stops = ${formatDuration(plan.driveMinutes + plan.visitMinutes)} total`,
  )
  if (plan.costSource === 'estimate') {
    lines.push('Times are estimated from straight-line distance.')
  }

  return lines.join('\n')
}
