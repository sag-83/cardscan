import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useScopedContacts } from '../../lib/scannerProfiles'
import { ScannedByFilter } from '../ScannedByFilter'
import { geocodeAddressPrecise } from '../../lib/preciseGeocode'
import { isBuiltInHidden } from '../../lib/customStatuses'
import { distinctCities, sameArea, sameCity } from '../../lib/tripText'
import { matchesTripAudience } from '../../lib/tripPlanner'
import {
  ArrowDown,
  ArrowUp,
  CalendarRange,
  Car,
  Check,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Crosshair,
  ExternalLink,
  Flag,
  GripVertical,
  House,
  Info,
  Loader2,
  MapPin,
  Navigation,
  Pencil,
  RefreshCw,
  Route,
  SlidersHorizontal,
  Timer,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useStore } from '../../store/useStore'
import type { Contact } from '../../types/contact'
import type { TripItinerary } from '../../types/trip'
import { buildHistories } from '../../lib/callQueue'
import { normalizeStateValue } from '../../lib/usStates'
import {
  geocodePlace,
  getUserPosition,
  LocationError,
  type GeoPoint,
} from '../../lib/geocode'
import { formatDuration, formatMiles } from '../../lib/geoMath'
import { isLocationAccessEnabled } from '../../lib/locationAccess'
import { saveLastTripScope } from '../../lib/lastTripScope'
import { readTripSession, writeTripSession } from '../../lib/tripSession'
import {
  allLoggedVisitedIds,
  buildTripLog,
  emptyItineraryHint,
  territoryProgress,
} from '../../lib/tripHistory'
import { planItinerary } from '../../lib/itineraryPlanner'
import {
  insertStopIntoItinerary,
  planJourney,
  planJourneyFromPicks,
  removeStopFromItinerary,
  reorderDayStops,
  replaceJourneyStop,
} from '../../lib/journeyPlanner'
import { IS_DEMO_MODE } from '../../lib/demo'
import { saveContactToDB } from '../../lib/supabase'
import { useIsDesktop } from '../../hooks/useIsDesktop'
import { AddressAutocomplete } from '../AddressAutocomplete'
import { ConfirmTripVisitsModal } from '../modals/ConfirmTripVisitsModal'
import {
  TripMapPanel,
  TRIP_DAY_COLORS,
  type TripMapDayRoute,
  type TripMapFilter,
  type TripMapPick,
  type TripMapTapMode,
} from '../TripMapPanel'
import { TripHistoryPanel } from './TripHistoryPanel'
import {
  buildItineraryDayMapsLinks,
  buildMapsLinks,
  buildTripText,
  DEFAULT_TRIP_OPTIONS,
  planTrip,
  stopAddressText,
  TripCancelledError,
  TripPlanError,
  type TripEnd,
  type TripOptions,
  type TripOrigin,
  type TripPlan,
  type TripProgress,
  type TripStop,
} from '../../lib/tripPlanner'
import {
  describeTripScope,
  knownContactPoint,
  resolveCityCenter,
  resolveTripScopeOrigin,
} from '../../lib/tripScope'
import { distanceBetween, inDirectionCone, type DirectionCone } from '../../lib/geoMath'
import {
  isLeadContactId,
  leadAsTripContact,
  leadIdFromContactId,
  loadUnvisitedLeads,
} from '../../lib/storeLeads'
import { getCachedPinPoint, getVirtualPin, registerVirtualPins } from '../../lib/customerMapPins'
import { useLiveLocation } from '../../hooks/useLiveLocation'
import { isUnwantedStore } from '../../lib/chainStores'

/** Which stores a plan may use: your cards, the grey Google stores, or both. */
type StoreSource = 'cards' | 'both' | 'google'
const STORE_SOURCE_KEY = 'cs_trip_store_source_v1'

/** Near me, but only ahead: a compass direction (or the way the phone faces). */
type Heading = 'any' | 'N' | 'E' | 'S' | 'W' | 'live'
const HEADING_DEG: Record<'N' | 'E' | 'S' | 'W', number> = { N: 0, E: 90, S: 180, W: 270 }
const HEADING_NAME: Record<Exclude<Heading, 'any'>, string> = {
  N: 'north', E: 'east', S: 'south', W: 'west', live: 'the way you’re facing',
}
/** ± degrees either side of the heading that still count as "ahead". */
const DIRECTION_HALF_ANGLE = 50

/** City / area filters include the whole territory up to this far from its center. */
const TERRITORY_RADIUS_MILES = 300

const AUDIENCE_LABELS: Record<string, string> = {
  customers: 'Customers only',
  prospects: 'Non-customers only',
  'goods-shown': 'Goods shown',
  convert: 'Goods shown · not customers',
}

const WHO_LABELS: Record<string, string> = {
  customer: 'Customers only',
  call_interested: 'Interested on the phone',
  goods_shown: 'Goods shown',
  goods_shown_prospects: 'Goods shown · not customers',
  not_visited: 'Not visited yet',
}

const SETTINGS_KEY = 'cs_trip_options_v1'

// A day much longer than this stops being realistic once meals and overruns
// are accounted for, so the plan gets flagged rather than silently returned.
const LONG_DAY_MINUTES = 9 * 60

/** Where the route starts. */
type StartMode = 'device' | 'home' | 'place'

/**
 * Where the route finishes. Keeping this as one choice rather than a round-trip
 * switch plus an address box means the four realistic days — loop back to the
 * office, loop back to wherever you set off from, finish at a hotel, or just
 * stop at the last call — are all the same single decision.
 */
type EndMode = 'home' | 'start' | 'custom' | 'none'

/** An address the user saved, with its coordinates once they've been looked up. */
interface SavedPlace {
  label: string
  point?: GeoPoint
  /** census = street-level lookup · manual = dragged on the map · search = rough */
  /** building = OSM rooftop · census = street centre line · manual = dragged by hand */
  source?: 'building' | 'census' | 'manual' | 'search'
}

const DEFAULT_HOME: SavedPlace = { label: '61 Hackensack St, East Rutherford, NJ 07073' }

interface TripSettings {
  options: TripOptions
  startMode: StartMode
  endMode: EndMode
  home: SavedPlace
  customEnd: SavedPlace
  /** The finish was picked on purpose. Until then a day ends at its last shop (no loop home). */
  endChosen?: boolean
}

const DEFAULT_SETTINGS: TripSettings = {
  options: DEFAULT_TRIP_OPTIONS,
  startMode: 'home',
  endMode: 'none',
  home: DEFAULT_HOME,
  customEnd: { label: '' },
}

function loadSettings(): TripSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const parsed = JSON.parse(raw) as Record<string, unknown>

    // The key used to hold a flat TripOptions with a `roundTrip` boolean.
    // Reading that as the new shape would silently reset every slider, so the
    // old fields are mapped across instead.
    if (typeof parsed.radiusMiles === 'number') {
      const legacy = parsed as unknown as TripOptions & { roundTrip?: boolean }
      return {
        ...DEFAULT_SETTINGS,
        options: { ...DEFAULT_TRIP_OPTIONS, ...legacy },
        startMode: 'device',
        endMode: legacy.roundTrip === false ? 'none' : 'start',
      }
    }

    const saved = parsed as unknown as Partial<TripSettings>
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      options: { ...DEFAULT_TRIP_OPTIONS, ...(saved.options ?? {}) },
      home: saved.home?.label ? saved.home : DEFAULT_HOME,
      customEnd: saved.customEnd ?? { label: '' },
      // Old saves defaulted to "Back to home" without anyone choosing it,
      // which turned one-way days into loops. Respect only a real choice.
      endMode: saved.endChosen ? (saved.endMode ?? 'none') : 'none',
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

const END_SUMMARY: Record<EndMode, string> = {
  home: 'ends home',
  start: 'ends at start',
  custom: 'ends elsewhere',
  none: 'one way',
}

/** Trims a long address to something that fits a heading. */
function shortPlace(label: string): string {
  const parts = label.split(',').map((part) => part.trim()).filter(Boolean)
  if (parts.length <= 2) return label
  return parts.slice(0, 2).join(', ')
}

function describeError(err: unknown): string {
  if (err instanceof LocationError) {
    if (err.code === 'https') return 'Location needs HTTPS. Open the live site, not a file preview.'
    if (err.code === 'denied') return 'Settings → Near Me (Location) → Enable → Allow'
    if (err.code === 'timeout') return 'Location timed out. Try again outdoors or with Wi-Fi on.'
    return err.message
  }
  if (err instanceof TripPlanError) return err.message
  return err instanceof Error ? err.message : 'Could not plan this route'
}

type PlanMode = 'day' | 'itinerary' | 'road'

interface JourneyDest {
  label: string
  point?: GeoPoint
  contactId?: string
}

export function TripScreen() {
  const isDesktop = useIsDesktop()
  const contacts = useScopedContacts()
  /** Every card, ignoring "Scanned by" — for start/finish place search. */
  const allContacts = useStore((s) => s.contacts)
  const scannerFilter = useStore((s) => s.scannerFilter)
  const callLogs = useStore((s) => s.callLogs)
  const tripLogs = useStore((s) => s.tripLogs)
  const addTripLog = useStore((s) => s.addTripLog)
  const deleteTripLog = useStore((s) => s.deleteTripLog)
  const clearTripLogs = useStore((s) => s.clearTripLogs)
  const savedItinerary = useStore((s) => s.savedItinerary)
  const setSavedItinerary = useStore((s) => s.setSavedItinerary)
  const updateContact = useStore((s) => s.updateContact)
  const showToast = useStore((s) => s.showToast)
  const setDetailContactId = useStore((s) => s.setDetailContactId)

  const [settings, setSettings] = useState<TripSettings>(loadSettings)
  const { options, startMode, endMode, home, customEnd } = settings
  const patch = (next: Partial<TripSettings>) => setSettings((s) => ({ ...s, ...next }))
  const setOptions = (update: (o: TripOptions) => TripOptions) =>
    setSettings((s) => ({ ...s, options: update(s.options) }))

  const restored = readTripSession()
  const [startPlace, setStartPlace] = useState<SavedPlace>({ label: restored?.startPlaceLabel ?? '' })
  const [editingHome, setEditingHome] = useState(false)

  const [filterState, setFilterState] = useState(restored?.filterState ?? '')
  const [filterCity, setFilterCity] = useState(restored?.filterCity ?? '')
  const [filterArea, setFilterArea] = useState(restored?.filterArea ?? '')
  const [filterType, setFilterType] = useState(restored?.filterType ?? '')
  const [minStars, setMinStars] = useState(restored?.minStars ?? 0)

  const [setupOpen, setSetupOpen] = useState(restored?.setupOpen ?? true)
  const [planMode, setPlanMode] = useState<PlanMode>('day')
  const [screenTab, setScreenTab] = useState<'plan' | 'history'>('plan')
  const [itineraryDays, setItineraryDays] = useState(3)
  /** A → B multi-day journey destination (e.g. Diamond Concepts, VA). */
  const [journeyDest, setJourneyDest] = useState<JourneyDest>({ label: '' })
  const [journeyDays, setJourneyDays] = useState(5)
  /** Auto = app picks corridor shops; manual = only shops tapped on the map. */
  const [journeyPickSource, setJourneyPickSource] = useState<'auto' | 'manual'>('auto')
  const [manualStops, setManualStops] = useState<TripMapPick[]>([])
  /** Shops dismissed from an itinerary this session — never refill with these. */
  const [dismissedIds, setDismissedIds] = useState<string[]>([])
  const [skipLogged, setSkipLogged] = useState(true)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [itineraryDayProgress, setItineraryDayProgress] = useState<{ day: number; total: number } | null>(null)
  const [roadStatus, setRoadStatus] = useState('')
  const [mapExpanded, setMapExpanded] = useState(false)
  const [mapFilter, setMapFilter] = useState<TripMapFilter>('all')

  // ── Which way: everything around you, or only what's ahead ──
  const [heading, setHeading] = useState<Heading>('any')
  const headingLive = useLiveLocation(heading === 'live' && screenTab === 'plan')
  const [mapTapMode, setMapTapMode] = useState<TripMapTapMode>('pick')
  const [startPlaceLocked, setStartPlaceLocked] = useState(false)
  const [mapStartContactId, setMapStartContactId] = useState<string | null>(null)
  const [mapEndContactId, setMapEndContactId] = useState<string | null>(null)

  const [working, setWorking] = useState(false)
  const [progress, setProgress] = useState<TripProgress | null>(null)
  const [plan, setPlan] = useState<TripPlan | null>(restored?.plan ?? null)
  const [error, setError] = useState(restored?.error ?? '')
  const [excluded, setExcluded] = useState<string[]>(restored?.excluded ?? [])
  const [lastRun, setLastRun] = useState<{ origin: TripOrigin; end: TripEnd | null } | null>(restored?.lastRun ?? null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)) } catch {}
  }, [settings])

  // Home was placed by a rougher lookup (search, or the Census street line)
  // — upgrade it to the building's rooftop once. Never overrides a spot the
  // user dragged by hand.
  useEffect(() => {
    const label = home.label.trim()
    if (!label || editingHome || home.source === 'building' || home.source === 'manual') return
    let cancelled = false
    void geocodeAddressPrecise(label).then((hit) => {
      if (cancelled || !hit) return
      const rank = { search: 0, census: 1, building: 2 } as const
      const current = home.source === 'census' ? 1 : 0
      if (rank[hit.source] <= current) return
      setSettings((s) => (
        s.home.label.trim() === label && s.home.source !== 'manual'
          ? { ...s, home: { ...s.home, point: hit.point, source: hit.source } }
          : s
      ))
    })
    return () => { cancelled = true }
  }, [home.label, home.source, editingHome])

  useEffect(() => {
    writeTripSession({
      plan,
      excluded,
      lastRun,
      startPlaceLabel: startPlace.label,
      filterState,
      filterCity,
      filterArea,
      filterType,
      minStars,
      setupOpen,
      error,
    })
  }, [plan, excluded, lastRun, startPlace.label, filterState, filterCity, filterArea, filterType, minStars, setupOpen, error])

  useEffect(() => () => abortRef.current?.abort(), [])

  const states = useMemo(
    () => [...new Set(contacts.map((c) => normalizeStateValue(c.state)).filter(Boolean))].sort(),
    [contacts],
  )
  const cities = useMemo(() => {
    const source = filterState
      ? contacts.filter((c) => normalizeStateValue(c.state) === filterState)
      : contacts
    return distinctCities(source)
  }, [contacts, filterState])

  // Anyone whose most recent call ended in interest. The point of the calling
  // screen is to turn cold names into visits, so those names need to be
  // routable in one step rather than hunted for by hand.
  const interestedIds = useMemo(() => {
    const ids = new Set<string>()
    buildHistories(callLogs).forEach((history, contactId) => {
      if (history.lastOutcome === 'interested') ids.add(contactId)
    })
    return ids
  }, [callLogs])

  // Area options/counts follow other filters (state, city, type, stars) —
  // PA shouldn't list Long Island / Staten Island.
  const areaSource = useMemo(() => contacts.filter((c) => {
    if (filterState && normalizeStateValue(c.state) !== filterState) return false
    if (filterType === 'customer' && !c.is_customer) return false
    if (filterType === 'goods_shown' && !c.visited) return false
    if (filterType === 'goods_shown_prospects' && !(c.visited && !c.is_customer)) return false
    if (filterType === 'not_visited' && c.visited) return false
    if (filterType === 'call_interested' && !interestedIds.has(c.id)) return false
    if (minStars > 0 && c.stars < minStars) return false
    return true
  }), [contacts, filterState, filterCity, filterType, minStars, interestedIds])

  const areas = useMemo(
    () => [...new Set(areaSource.map((c) => c.area).filter(Boolean))].sort() as string[],
    [areaSource],
  )
  const areaCounts = useMemo(() => {
    const counts = new Map<string, number>()
    areaSource.forEach((contact) => {
      if (!contact.area) return
      counts.set(contact.area, (counts.get(contact.area) ?? 0) + 1)
    })
    return counts
  }, [areaSource])

  useEffect(() => {
    if (filterArea && !areas.includes(filterArea)) setFilterArea('')
  }, [areas, cities, filterArea, filterCity])

  /**
   * Picking a city means "center the trip there" — every shop within the
   * radius of Honesdale, in any state — not "only shops whose city field
   * says Honesdale" (often one shop, so the radius did nothing).
   */
  const cityCenterMode = planMode !== 'road' && Boolean(filterCity.trim())
  const [cityCenter, setCityCenter] = useState<{ key: string; point: GeoPoint | null } | null>(null)
  const cityKey = `${filterCity.trim().toLowerCase()}|${filterState}`
  useEffect(() => {
    if (!filterCity.trim()) {
      setCityCenter(null)
      return
    }
    let cancelled = false
    const t = window.setTimeout(() => {
      void resolveCityCenter(filterCity, filterState, contacts).then((point) => {
        if (!cancelled) setCityCenter({ key: cityKey, point })
      })
    }, 350)
    return () => { cancelled = true; window.clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityKey])
  const cityCenterPoint = cityCenter?.key === cityKey ? cityCenter.point : null

  // ── Grey Google stores as trip stops ──
  const [storeSource, setStoreSource] = useState<StoreSource>(() => {
    const v = localStorage.getItem(STORE_SOURCE_KEY)
    return v === 'both' || v === 'google' ? v : 'cards'
  })
  useEffect(() => {
    try { localStorage.setItem(STORE_SOURCE_KEY, storeSource) } catch { /* ignore */ }
  }, [storeSource])
  const [leadContacts, setLeadContacts] = useState<Contact[]>([])
  const [leadsLoading, setLeadsLoading] = useState(false)
  // A saved plan with Google stops needs their spots even when "My cards" is picked now.
  const planHasLeadStops = Boolean(
    plan?.stops.some((st) => isLeadContactId(st.contact.id))
    || savedItinerary?.days.some((d) => d.stops.some((st) => isLeadContactId(st.contactId))),
  )
  const needLeads = storeSource !== 'cards' || planHasLeadStops

  // Trips planned before the chain filter: drop Kay / Jared / Michael Kors… stops.
  useEffect(() => {
    const isChainStop = (id: string, name: string) => isLeadContactId(id) && isUnwantedStore(name)
    if (savedItinerary?.days.some((d) => d.stops.some((st) => isChainStop(st.contactId, st.company || st.name)))) {
      setSavedItinerary({
        ...savedItinerary,
        days: savedItinerary.days.map((d) => ({
          ...d,
          stops: d.stops.filter((st) => !isChainStop(st.contactId, st.company || st.name)),
        })),
      })
    }
    if (plan?.stops.some((st) => isChainStop(st.contact.id, st.contact.company))) {
      setPlan({ ...plan, stops: plan.stops.filter((st) => !isChainStop(st.contact.id, st.contact.company)) })
    }
  }, [savedItinerary, plan, setSavedItinerary])
  useEffect(() => {
    if (!needLeads) return
    let cancelled = false
    setLeadsLoading(true)
    const t = window.setTimeout(() => {
      void (async () => {
        const points = new Map<string, { lat: number; lng: number }>()
        for (const c of allContacts) {
          const p = getCachedPinPoint(c)
          if (p) points.set(c.id, p.point)
        }
        const leads = await loadUnvisitedLeads(allContacts, points)
        if (cancelled) return
        registerVirtualPins(leads.map((l) => [`lead:${l.id}`, { lat: l.lat, lng: l.lng }]))
        setLeadContacts(leads.map(leadAsTripContact))
        setLeadsLoading(false)
      })()
    }, 300)
    return () => { cancelled = true; window.clearTimeout(t) }
  }, [needLeads, allContacts])
  /** Everything a plan can pick from, per "Which stores". */
  const planContacts = useMemo(() => (
    storeSource === 'cards' ? contacts
      : storeSource === 'google' ? leadContacts
        : [...contacts, ...leadContacts]
  ), [storeSource, contacts, leadContacts])

  const scoped = useMemo(() => planContacts.filter((c) => {
    if (cityCenterMode) {
      // Rough cut with positions we already know; the planner does the exact
      // street-level radius check. Unknown positions stay in.
      if (cityCenterPoint) {
        const p = knownContactPoint(c)
        if (p && distanceBetween(cityCenterPoint, p) > options.radiusMiles + 10) return false
      }
    } else {
      if (filterState && normalizeStateValue(c.state) !== filterState) return false
    }
    if (!sameArea(c.area, filterArea)) return false
    if (filterType === 'customer' && !c.is_customer) return false
    if (filterType === 'goods_shown' && !c.visited) return false
    // Main conversion list: shown goods, but not a customer yet.
    if (filterType === 'goods_shown_prospects' && !(c.visited && !c.is_customer)) return false
    if (filterType === 'not_visited' && c.visited) return false
    if (filterType === 'call_interested' && !interestedIds.has(c.id)) return false
    if (minStars > 0 && c.stars < minStars) return false
    return true
  }), [planContacts, filterState, cityCenterMode, cityCenterPoint, options.radiusMiles, filterArea, filterType, minStars, interestedIds])

  const loggedVisited = useMemo(() => allLoggedVisitedIds(tripLogs), [tripLogs])

  const progressStats = useMemo(
    // City is a radius center, not a territory — track progress for the state.
    () => territoryProgress(contacts, tripLogs, {
      state: filterState,
      city: '',
      area: filterArea,
    }),
    [contacts, tripLogs, filterState, filterArea],
  )

  /**
   * Coordinates for a saved address. The lookup result is written back so the
   * same address isn't re-geocoded on every plan, and so a point picked from
   * the suggestions is used as-is.
   */
  const resolveSaved = async (
    place: SavedPlace,
    missingMessage: string,
    cache: (next: SavedPlace) => void,
  ): Promise<GeoPoint> => {
    const label = place.label.trim()
    if (!label) throw new TripPlanError(missingMessage)
    if (place.point) return place.point
    // Street-level Census lookup first, then the general place search.
    const hit = await geocodeAddressPrecise(label)
    if (!hit) {
      throw new TripPlanError(`Could not find "${label}". Try picking it from the suggestions.`)
    }
    cache({ label, point: hit.point, source: hit.source })
    return hit.point
  }

  const cacheHome = (next: SavedPlace) => patch({ home: next })

  const resolveOrigin = async (): Promise<TripOrigin> => {
    if (startMode === 'device') {
      if (!isLocationAccessEnabled()) {
        throw new TripPlanError('Turn on Settings → Near Me (Location) first, or start from Home instead.')
      }
      return { label: 'My location', point: await getUserPosition() }
    }
    if (startMode === 'home') {
      const point = await resolveSaved(home, 'Add your home address first.', cacheHome)
      return { label: home.label.trim(), point }
    }
    const point = await resolveSaved(
      startPlace,
      'Type a city, ZIP or address to start from.',
      setStartPlace,
    )
    return { label: startPlace.label.trim(), point }
  }

  const resolveEnd = async (origin: TripOrigin): Promise<TripEnd | null> => {
    if (endMode === 'none') return null
    if (endMode === 'start') return { label: origin.label, point: origin.point }
    if (endMode === 'home') {
      const point = await resolveSaved(home, 'Add your home address first.', cacheHome)
      return { label: home.label.trim(), point }
    }
    const point = await resolveSaved(
      customEnd,
      'Type where you want to finish, or pick another ending.',
      (next) => patch({ customEnd: next }),
    )
    return { label: customEnd.label.trim(), point }
  }

  const omitIdsForPlan = (extraExcluded: string[]) => {
    const omit = new Set(extraExcluded)
    // When the user is targeting goods-shown / convert lists, do NOT strip
    // visited contacts — that would empty the audience they just selected.
    const targetingGoodsShown = (
      filterType === 'goods_shown'
      || filterType === 'goods_shown_prospects'
      || options.priority === 'goods-shown'
      || options.priority === 'convert'
    )
    if (skipLogged) {
      for (const id of loggedVisited) omit.add(id)
      if (!targetingGoodsShown) {
        // Honour the contact.visited "goods shown" flag so old work
        // before trip logs still stays out of a cold-call funnel.
        for (const c of contacts) {
          if (c.visited) omit.add(c.id)
        }
      }
    }
    return omit
  }

  /**
   * Say exactly which filter emptied the list, instead of a generic
   * "no contacts match" that leaves the user guessing.
   */
  function explainEmptyScope(): string {
    if (scannerFilter && !contacts.length) {
      return `No cards scanned by ${scannerFilter} yet. Set “Scanned by” to Everyone to plan with all cards.`
    }
    if (storeSource === 'google' && !leadContacts.length) {
      return leadsLoading
        ? 'Loading your Google stores…'
        : 'No grey Google stores yet. On the map, open “Stores to visit”, pick a state and search it first.'
    }
    let rows = planContacts
    const steps: Array<[string, (c: Contact) => boolean]> = [
      [`state ${filterState}`, (c) => cityCenterMode || !filterState || normalizeStateValue(c.state) === filterState],
      [`the ${options.radiusMiles}-mile radius around ${filterCity}`, (c) => {
        if (!cityCenterMode || !cityCenterPoint) return true
        const p = knownContactPoint(c)
        return !p || distanceBetween(cityCenterPoint, p) <= options.radiusMiles + 10
      }],
      [`area “${filterArea}”`, (c) => sameArea(c.area, filterArea)],
      ['the “Who” filter', (c) => {
        if (filterType === 'customer') return Boolean(c.is_customer)
        if (filterType === 'goods_shown') return Boolean(c.visited)
        if (filterType === 'goods_shown_prospects') return Boolean(c.visited && !c.is_customer)
        if (filterType === 'not_visited') return !c.visited
        if (filterType === 'call_interested') return interestedIds.has(c.id)
        return true
      }],
      ['the star filter', (c) => !(minStars > 0 && c.stars < minStars)],
    ]
    for (const [name, keep] of steps) {
      const next = rows.filter(keep)
      if (next.length === 0) {
        if (name.startsWith('city')) {
          const cityHere = filterState ? ` in ${filterState}` : ''
          return `No saved contacts have the city “${filterCity}”${cityHere}. Check the spelling, or pick a city from the list.`
        }
        const names = rows.slice(0, 3).map((c) => (c.company || c.name || 'a contact').trim()).join(', ')
        const who = rows.length <= 3
          ? `${rows.length === 1 ? 'The only match' : `The only ${rows.length} matches`} (${names}) ${rows.length === 1 ? 'is' : 'are'}`
          : `All ${rows.length} matches are`
        if (name === 'the “Who” filter') {
          const whoLabel = WHO_LABELS[filterType] ?? filterType
          return `${who} filtered out by Who = “${whoLabel}”. Set Who to “Everyone” to include ${rows.length === 1 ? 'it' : 'them'}.`
        }
        return `${who} filtered out by ${name}. Loosen it to include ${rows.length === 1 ? 'it' : 'them'}.`
      }
      rows = next
    }
    const audience = rows.filter((c) => matchesTripAudience(c, options.priority))
    if (audience.length === 0) {
      const label = AUDIENCE_LABELS[options.priority] ?? options.priority
      return `${rows.length} contact${rows.length === 1 ? '' : 's'} match the filters, but the “Which shops to include” box below is “${label}”, which removes ${rows.length === 1 ? 'it' : 'them all'}. Set it to “All shops”.`
    }
    rows = audience
    const omit = omitIdsForPlan(excluded)
    if (rows.every((c) => omit.has(c.id))) {
      return skipLogged
        ? `All ${rows.length} matching contact${rows.length === 1 ? ' is' : 's are'} already visited or logged. Turn off “Skip logged visits” to include them.`
        : `All ${rows.length} matching contact${rows.length === 1 ? ' was' : 's were'} removed from this plan. Tap “Restore removed” to bring them back.`
    }
    return scannerFilter
      ? `None of ${scannerFilter}'s cards match these filters. Try “Scanned by: Everyone”.`
      : 'No contacts match these filters.'
  }

  const run = async (overrides?: { reuseLast?: boolean; excluded?: string[]; quiet?: boolean }) => {
    const quiet = Boolean(overrides?.quiet || overrides?.reuseLast)
    if (working && !quiet) return
    // Quiet re-plans (e.g. remove a stop) abort the in-flight run instead of ignoring the tap.
    if (working && quiet) abortRef.current?.abort()

    const excludedNow = overrides?.excluded ?? excluded

    setError('')
    if (!quiet) setWorking(true)
    setProgress(null)
    setItineraryDayProgress(null)

    const controller = new AbortController()
    abortRef.current = controller

    try {
      // Re-planning after dropping a stop must not ask for the device's
      // position again, or re-order the day around a slightly different fix.
      const reuse = overrides?.reuseLast ? lastRun : null
      // Always honor Start from (Home / My location / Place) — never replace it
      // with a state centroid. Filters only change where the mile radius is measured.
      const origin = reuse?.origin ?? (await resolveOrigin())

      const omit = omitIdsForPlan(excludedNow)
      // Road trips search the wider library along the highway; area plans use filters.
      const poolBase = planMode === 'road' ? planContacts : scoped
      // Only what's ahead (east, west, …) when a direction is picked.
      let cone: DirectionCone | null = null
      if (planMode !== 'road' && heading !== 'any') {
        const bearing = heading === 'live' ? headingLive.location?.heading ?? null : HEADING_DEG[heading]
        if (bearing === null) {
          throw new TripPlanError('Can’t tell which way you’re facing yet — hold the phone flat for a moment, or pick North / East / South / West.')
        }
        cone = { center: origin.point, bearing, halfAngle: DIRECTION_HALF_ANGLE, radiusMiles: options.radiusMiles }
      }
      const pool = poolBase.filter((c) => {
        if (omit.has(c.id)) return false
        if (!cone) return true
        const p = knownContactPoint(c)
        return Boolean(p && inDirectionCone(p, cone))
      })
      if (pool.length === 0 && planMode !== 'road') {
        if (cone && heading !== 'any') {
          throw new TripPlanError(`No shops ${options.radiusMiles} mi or closer toward ${HEADING_NAME[heading]} of ${origin.label}. Widen the miles or pick another direction.`)
        }
        throw new TripPlanError(explainEmptyScope())
      }

      // Radius center: selected state/city/area when set (so MD + 150 mi works from
      // an NJ home). Route still begins at `origin` (Home when they picked Home).
      let radiusFrom: { lat: number; lng: number } | undefined
      if (cone) {
        // Ahead-of-me: miles are counted from where you are, nothing else.
        radiusFrom = cone.center
      } else if (cityCenterMode) {
        const center = cityCenterPoint ?? await resolveCityCenter(filterCity, filterState, contacts)
        if (!center) {
          throw new TripPlanError(`Couldn't find “${filterCity}” on the map. Check the spelling or add the state.`)
        }
        radiusFrom = center
      } else if (planMode !== 'road' && (filterState || filterArea)) {
        const scopeOrigin = await resolveTripScopeOrigin({
          contacts: pool,
          filterState,
          filterCity,
          filterArea,
        })
        if (scopeOrigin) radiusFrom = scopeOrigin.point
      }

      // A chosen area IS the territory: every shop in it belongs on the plan,
      // even if the mile slider is smaller than the region. A chosen city is a
      // center instead — the slider is the reach around it.
      const scopeIsTerritory = planMode !== 'road' && !cone && !cityCenterMode && Boolean(filterArea.trim())
      const effectiveRadius = scopeIsTerritory
        ? Math.max(options.radiusMiles, TERRITORY_RADIUS_MILES)
        : options.radiusMiles

      // Road trips end at each destination leg — ignore the day-plan "Ends at" box.
      const end = planMode === 'road'
        ? null
        : (reuse ? reuse.end : await resolveEnd(origin))
      setLastRun({ origin, end })

      if (planMode === 'road' && !overrides?.reuseLast) {
        if (!journeyDest.label.trim()) {
          throw new TripPlanError('Pick where the trip ends (tap End on the map, or type a shop / city).')
        }
        const endPoint = journeyDest.point ?? await geocodePlace(journeyDest.label.trim())
        if (!endPoint) {
          throw new TripPlanError(`Could not find "${journeyDest.label}".`)
        }
        setJourneyDest((d) => ({ ...d, point: endPoint }))

        const endSpec = {
          label: journeyDest.label.trim(),
          point: endPoint,
          contactId: journeyDest.contactId,
        }

        const itinerary = journeyPickSource === 'manual'
          ? await planJourneyFromPicks({
              start: origin,
              end: endSpec,
              dayCount: journeyDays,
              stopsPerDay: options.maxStops,
              minutesPerStop: options.minutesPerStop,
              picks: manualStops.map((p) => ({
                contactId: p.contactId,
                label: p.label,
                point: p.point,
                address: p.address,
              })),
              contacts,
              filterState,
              filterCity,
              filterArea,
              onProgress: (label) => setRoadStatus(label),
              signal: controller.signal,
            })
          : await planJourney({
              start: origin,
              end: endSpec,
              dayCount: journeyDays,
              stopsPerDay: options.maxStops,
              // Exactly what the slider says — no hidden minimum.
              maxDetourMiles: options.radiusMiles,
              minutesPerStop: options.minutesPerStop,
              priority: options.priority,
              contacts: pool,
              omitIds: new Set(),
              filterState,
              filterCity,
              filterArea,
              onProgress: (label, p) => {
                setRoadStatus(label)
                if (p) setProgress(p)
              },
              signal: controller.signal,
            })
        setDismissedIds([])
        setSavedItinerary(itinerary)
        setPlan(null)
        setSetupOpen(false)
        saveLastTripScope({
          state: filterState,
          city: filterCity,
          originLabel: origin.label,
        })
        showToast(
          `${itinerary.dayCount}-day trip ready · ${itinerary.days.reduce((n, d) => n + d.stops.length, 0)} stops · tap a day below`,
        )
        return
      }

      if (planMode === 'itinerary' && !overrides?.reuseLast) {
        const itinerary = await planItinerary({
          contacts: pool,
          omitIds: new Set(),
          origin,
          end,
          dayCount: itineraryDays,
          stopsPerDay: options.maxStops,
          options: {
            radiusMiles: effectiveRadius,
            minutesPerStop: options.minutesPerStop,
            priority: options.priority,
          },
          filterState,
          filterCity,
          filterArea,
          radiusFrom,
          onProgress: (day, total, p) => {
            setItineraryDayProgress({ day, total })
            setProgress(p)
          },
          signal: controller.signal,
        })
        setSavedItinerary(itinerary)
        setPlan(null)
        setSetupOpen(false)
        saveLastTripScope({
          state: filterState,
          city: filterCity,
          originLabel: origin.label,
        })
        showToast(`Built ${itinerary.dayCount}-day itinerary · ${itinerary.days.reduce((n, d) => n + d.stops.length, 0)} stops`)
        return
      }

      const result = await planTrip(
        pool,
        origin,
        end,
        { ...options, radiusMiles: effectiveRadius },
        setProgress,
        controller.signal,
        radiusFrom,
      )
      setPlan(result)
      setSetupOpen(false)
      saveLastTripScope({
        state: filterState,
        city: filterCity,
        originLabel: origin.label,
      })
    } catch (err) {
      if (err instanceof TripCancelledError) return
      if (err instanceof DOMException && err.name === 'AbortError') return
      setError(describeError(err))
    } finally {
      setWorking(false)
      setProgress(null)
      setItineraryDayProgress(null)
      setRoadStatus('')
      abortRef.current = null
    }
  }

  const confirmVisits = async (visitedIds: string[]) => {
    if (!plan) return
    const log = buildTripLog({
      plan,
      visitedIds,
      filterState,
      filterCity,
      filterArea,
    })
    addTripLog(log)

    // Mark goods-shown so Contacts filters and future plans stay in sync —
    // unless the user deleted the "Showed Goods" status.
    for (const id of isBuiltInHidden('visited') ? [] : visitedIds) {
      const contact = contacts.find((c) => c.id === id)
      if (!contact || contact.visited) continue
      // Showed Goods removed from this card's status list — leave it alone.
      if ((contact.hidden_statuses ?? []).includes('visited')) continue
      updateContact(id, { visited: true })
      if (!IS_DEMO_MODE) {
        void saveContactToDB({ ...contact, visited: true })
      }
    }

    setConfirmOpen(false)
    showToast(
      visitedIds.length
        ? `Logged ${visitedIds.length} visit${visitedIds.length === 1 ? '' : 's'} — see History for the record`
        : 'Trip logged with no visits',
    )
    setScreenTab('history')
  }

  const removeStop = (id: string) => {
    const next = [...excluded, id]
    setExcluded(next)
    // Optimistic: drop the stop immediately so the trash tap feels instant.
    setPlan((prev) => {
      if (!prev) return prev
      return { ...prev, stops: prev.stops.filter((s) => s.contact.id !== id) }
    })
    void run({ reuseLast: true, excluded: next, quiet: true })
  }

  /** Throw the planned trip away so the map is clean again (logged visits stay in History). */
  const [fitAllToken, setFitAllToken] = useState(0)
  const deleteTrip = () => {
    if (!confirm('Delete this trip from the map? Visits you logged stay in History.')) return
    abortRef.current?.abort()
    setPlan(null)
    setSavedItinerary(null)
    setDismissedIds([])
    setExcluded([])
    setManualStops([])
    setLastRun(null)
    setHeading('any')
    setLeadFocus(null)
    setError('')
    setSetupOpen(true)
    setFitAllToken((n) => n + 1)
    showToast('Trip deleted — map cleared')
  }

  const restoreRemoved = () => {
    setExcluded([])
    void run({ reuseLast: true, excluded: [] })
  }

  const copyPlan = async () => {
    if (!plan) return
    const text = buildTripText(plan)
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        showToast('Route copied — paste it anywhere')
      } else {
        showToast('Copying is not available in this browser')
      }
    } catch {
      showToast('Could not copy the route')
    }
  }

  const remainingInScope = useMemo(() => {
    const omit = omitIdsForPlan(excluded)
    return scoped.filter((c) => !omit.has(c.id) && matchesTripAudience(c, options.priority)).length
    // omitIdsForPlan reads these; listing them keeps the count live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, excluded, skipLogged, loggedVisited, contacts, filterType, options.priority])

  /** Live "how many shops will the planner see" line under the filters. */
  const scopeSummary = useMemo(() => {
    const total = scoped.length
    const open = remainingInScope
    const hidden = total - open
    if (total === 0) {
      return { open: 0, text: explainEmptyScope() }
    }
    const parts = [`${total} contact${total === 1 ? '' : 's'} match`]
    if (hidden > 0) {
      parts.push(skipLogged
        ? `${hidden} skipped (already visited, or outside “Which shops to include”) → ${open} to plan`
        : `${hidden} left out by “Which shops to include” or removed stops → ${open} to plan`)
    }
    if (open === 0) return { open, text: explainEmptyScope() }
    return { open, text: parts.join(' · ') }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, remainingInScope, skipLogged, options.priority])

  const highlightIds = useMemo(() => {
    const ids = new Set<string>()
    plan?.stops.forEach((s) => ids.add(s.contact.id))
    savedItinerary?.days.forEach((d) => d.stops.forEach((s) => ids.add(s.contactId)))
    return ids
  }, [plan, savedItinerary])

  /** Google stops aren't map pins of your cards — hand the map their exact spots. */
  const leadStopSpots = (stops: Array<{ id: string; label: string }>) => {
    const out: Record<string, { lat: number; lng: number; label: string }> = {}
    for (const st of stops) {
      if (!isLeadContactId(st.id)) continue
      const p = getVirtualPin(st.id)
      if (p) out[st.id] = { ...p, label: st.label }
    }
    return out
  }

  const dayRoutes: TripMapDayRoute[] = useMemo(() => {
    const startPoint = savedItinerary?.originPoint
      ?? lastRun?.origin.point
      ?? home.point
      ?? plan?.origin.point
    if (savedItinerary?.days.length) {
      return savedItinerary.days.map((d) => ({
        dayIndex: d.dayIndex,
        label: d.title || `Day ${d.dayIndex}`,
        contactIds: d.stops.map((s) => s.contactId),
        extraStops: leadStopSpots(d.stops.map((s) => ({ id: s.contactId, label: s.company || s.name }))),
        // Only Day 1 draws the leg out of Home / Start.
        fromPoint: d.dayIndex === 1 ? startPoint : undefined,
      }))
    }
    if (plan?.stops.length) {
      return [{
        dayIndex: 1,
        label: 'Today',
        contactIds: plan.stops.map((s) => s.contact.id),
        extraStops: leadStopSpots(plan.stops.map((s) => ({ id: s.contact.id, label: s.contact.company || s.contact.name }))),
        fromPoint: startPoint,
      }]
    }
    return []
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedItinerary, plan, lastRun, home.point, leadContacts])

  /** Tap a stop: your card opens its details; a Google store opens its store card on the map. */
  const [leadFocus, setLeadFocus] = useState<{ id: string; state: string; n: number } | null>(null)
  const openStop = (id: string) => {
    if (!isLeadContactId(id)) {
      setDetailContactId(id)
      return
    }
    const c = leadContacts.find((x) => x.id === id)
    setLeadFocus({ id: leadIdFromContactId(id), state: c?.state ?? '', n: Date.now() })
  }

  const placeLabel = (pick: TripMapPick) => (
    pick.address ? `${pick.label} · ${pick.address}` : pick.label
  )

  const pickEnd = (pick: TripMapPick) => {
    setPlanMode('road')
    setSetupOpen(true)
    setJourneyDest({
      label: placeLabel(pick),
      point: pick.point,
      contactId: pick.contactId,
    })
    setMapEndContactId(pick.contactId)
    showToast('End set — choose how many days, then Build trip')
  }

  /**
   * Add stop: if a trip is already built, insert into the closest day and
   * reroute that day's trail live. Otherwise toggle into the pre-plan basket.
   */
  const pickVia = (pick: TripMapPick) => {
    const liveItinerary = useStore.getState().savedItinerary
    if (liveItinerary) {
      const onTrip = liveItinerary.days.some((d) => (
        d.stops.some((s) => s.contactId === pick.contactId)
      ))
      if (onTrip) {
        setSavedItinerary(removeStopFromItinerary(liveItinerary, pick.contactId))
        showToast(`Removed ${pick.label} from the trip`)
        return
      }
      const contact = contacts.find((c) => c.id === pick.contactId)
      if (!contact) {
        showToast('Could not find that shop')
        return
      }
      void (async () => {
        try {
          const latest = useStore.getState().savedItinerary ?? liveItinerary
          const result = await insertStopIntoItinerary({
            itinerary: latest,
            contact,
            point: pick.point,
            contacts,
          })
          setSavedItinerary(result.itinerary)
          showToast(`Added ${result.shopName} → Day ${result.dayIndex}`)
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Could not add that stop')
        }
      })()
      return
    }

    setPlanMode('road')
    setJourneyPickSource('manual')
    setSetupOpen(true)
    setManualStops((prev) => {
      if (prev.some((p) => p.contactId === pick.contactId)) {
        showToast(`Removed ${pick.label}`)
        return prev.filter((p) => p.contactId !== pick.contactId)
      }
      showToast(`Added ${pick.label} · ${prev.length + 1} picked`)
      return [...prev, pick]
    })
  }

  const pickStart = (pick: TripMapPick) => {
    patch({ startMode: 'place' })
    setStartPlace({ label: placeLabel(pick), point: pick.point })
    setStartPlaceLocked(true)
    setMapStartContactId(pick.contactId)
    setSetupOpen(true)
    showToast('Start set from map')
  }

  const selectedStopIds = useMemo(
    () => new Set(manualStops.map((p) => p.contactId)),
    [manualStops],
  )

  const planChrome = screenTab === 'plan'

  return (
    <div style={{
      flex: 1,
      minHeight: 0,
      display: 'flex',
      flexDirection: isDesktop ? 'row' : 'column',
      overflow: 'hidden',
      height: '100%',
    }}>
      {/* Map stays fixed — ~half the phone; only the plan column scrolls. */}
      <div style={
        !planChrome
          ? { display: 'none' }
          : isDesktop
            ? { flex: 1, minWidth: 0, minHeight: 0, touchAction: 'none' }
            : { flexShrink: 0, height: '64%', minHeight: 320, touchAction: 'none', position: 'relative', zIndex: 2 }
      }>
        <TripMapPanel
          contacts={contacts}
          expanded={mapExpanded}
          onToggleExpand={() => setMapExpanded((v) => !v)}
          onOpenContact={setDetailContactId}
          onPickStart={pickStart}
          onPickEnd={pickEnd}
          onPickVia={pickVia}
          highlightIds={highlightIds}
          selectedStopIds={selectedStopIds}
          routeMarks={{
            startId: mapStartContactId,
            endId: mapEndContactId,
            viaIds: manualStops.map((p) => p.contactId),
          }}
          tapMode={mapTapMode}
          onTapModeChange={setMapTapMode}
          filter={mapFilter}
          onFilterChange={setMapFilter}
          fill
          active={planChrome}
          compact={!isDesktop}
          dayRoutes={dayRoutes}
          direction={planMode !== 'road' && heading !== 'any'
            ? {
                bearing: heading === 'live' ? null : HEADING_DEG[heading],
                halfAngle: DIRECTION_HALF_ANGLE,
                radiusMiles: options.radiusMiles,
              }
            : null}
          focusLeadRequest={leadFocus}
          fitAllToken={fitAllToken}
          routeFitToken={savedItinerary?.id ?? (plan ? `day:${plan.stops.map((s) => s.contact.id).join(',')}` : '')}
          boundaryFilter={{ state: filterState, city: filterCity, area: filterArea }}
          homePlace={home}
          onHomeResolved={(point, source) => {
            if (home.point?.lat === point.lat && home.point?.lng === point.lng) return
            // A spot dragged by hand always wins; a fresh lookup never overrides it.
            if (home.source === 'manual' && source !== 'manual') return
            patch({ home: { ...home, point, source: source ?? 'search' } })
            if (source === 'manual') showToast('Home pin moved — trips now start from this exact spot')
          }}
          onEditHome={() => {
            setSetupOpen(true)
            setEditingHome(true)
            if (startMode !== 'home' && endMode !== 'home') patch({ startMode: 'home' })
            if (mapExpanded) setMapExpanded(false)
          }}
        />
      </div>

      {/* Clear map ↔ plan seam so scrolling feels intentional. */}
      {planChrome && !isDesktop && (
        <div
          aria-hidden
          style={{
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 4,
            padding: '6px 0 4px',
            background: 'var(--bg)',
            borderTop: '1px solid var(--border)',
            boxShadow: '0 -6px 16px rgba(0,0,0,0.12)',
          }}
        >
          <div style={{
            width: 36, height: 4, borderRadius: 99, background: 'var(--border)',
          }} />
          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text3)', letterSpacing: 0.4 }}>
            TRIP SETUP · SCROLL
          </div>
        </div>
      )}

      <div style={{
        flex: planChrome && isDesktop ? undefined : 1,
        width: planChrome && isDesktop ? 400 : undefined,
        maxWidth: planChrome && isDesktop ? 420 : undefined,
        flexShrink: 0,
        minWidth: planChrome && isDesktop ? 340 : 0,
        minHeight: 0,
        overflowY: 'auto',
        WebkitOverflowScrolling: 'touch',
        borderLeft: planChrome && isDesktop ? '1px solid var(--border2)' : undefined,
        background: 'var(--bg)',
        paddingBottom: 24,
      }}>
      <div style={{
        display: 'flex', gap: 6, padding: '12px 16px 0',
      }}>
        <SegButton
          active={screenTab === 'plan'}
          onClick={() => setScreenTab('plan')}
          icon={<Route className="size-3.5 shrink-0" aria-hidden />}
          label="Plan"
        />
        <SegButton
          active={screenTab === 'history'}
          onClick={() => setScreenTab('history')}
          icon={<ClipboardCheck className="size-3.5 shrink-0" aria-hidden />}
          label={tripLogs.length ? `History (${tripLogs.length})` : 'History'}
        />
      </div>

      {screenTab === 'history' ? (
        <TripHistoryPanel
          tripLogs={tripLogs}
          contacts={contacts}
          onOpenContact={openStop}
          onDeleteLog={(id) => {
            deleteTripLog(id)
            showToast('Trip log deleted')
          }}
          onClearAll={() => {
            if (!tripLogs.length) return
            if (!confirm('Clear all logged trip visits? Future plans will suggest those stops again.')) return
            clearTripLogs()
            showToast('Trip history cleared')
          }}
        />
      ) : (
      <>
      {isDesktop && (
        <div style={{
          margin: '10px 16px 0', padding: '10px 12px', borderRadius: 12,
          background: 'var(--bg3)', border: '1px solid var(--border2)',
          fontSize: 12, color: 'var(--text3)', lineHeight: 1.45,
        }}>
          Tap a pin → <span style={{ fontWeight: 750, color: 'var(--text2)' }}>Set destination</span> /
          {' '}<span style={{ fontWeight: 750, color: 'var(--text2)' }}>Start here</span>.
          Chain any cities as legs; return home with stopovers when you want.
        </div>
      )}

      {progressStats && (
        <TerritoryBanner
          progress={progressStats}
          remainingInFilter={remainingInScope}
          tripLogCount={tripLogs.length}
          onViewHistory={() => setScreenTab('history')}
          onClearHistory={() => {
            if (!tripLogs.length) return
            if (!confirm('Clear all logged trip visits? Future plans will suggest those stops again.')) return
            clearTripLogs()
            showToast('Trip history cleared')
          }}
        />
      )}

      <div style={{ background: 'var(--bg2)', borderBottom: '1px solid var(--border2)', marginTop: progressStats ? 12 : 12 }}>
        <button
          type="button"
          onClick={() => setSetupOpen((v) => !v)}
          aria-expanded={setupOpen}
          style={{
            width: '100%', display: 'flex', alignItems: 'center', gap: 10,
            padding: '12px 16px', border: 'none', background: 'none',
            cursor: 'pointer', textAlign: 'left', WebkitTapHighlightColor: 'transparent',
          }}
        >
          <SlidersHorizontal className="size-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)' }}>Trip setup</div>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 1 }}>
              {remainingInScope} left in scope
              {skipLogged && loggedVisited.size > 0 ? ` · ${loggedVisited.size} logged` : ''}
              {' · '}up to {options.maxStops}/day · {options.radiusMiles} mi · {END_SUMMARY[endMode]}
            </div>
          </div>
          <ChevronDown
            className="size-5 shrink-0"
            style={{
              color: 'var(--text3)',
              transform: setupOpen ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: 'transform 0.2s ease',
            }}
            aria-hidden
          />
        </button>

        {setupOpen && (
          <div style={{ padding: '0 16px 14px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Group label="Start from">
              <div style={{ display: 'flex', gap: 6 }}>
                <SegButton
                  active={startMode === 'home'}
                  onClick={() => patch({ startMode: 'home' })}
                  icon={<House className="size-3.5 shrink-0" aria-hidden />}
                  label="Home"
                />
                <SegButton
                  active={startMode === 'device'}
                  onClick={() => patch({ startMode: 'device' })}
                  icon={<Crosshair className="size-3.5 shrink-0" aria-hidden />}
                  label="Where I am"
                />
                <SegButton
                  active={startMode === 'place'}
                  onClick={() => patch({ startMode: 'place' })}
                  icon={<MapPin className="size-3.5 shrink-0" aria-hidden />}
                  label="A place"
                />
              </div>
              {startMode === 'home' && (
                <HomeRow
                  home={home}
                  editing={editingHome}
                  onEdit={() => setEditingHome(true)}
                  onDone={() => setEditingHome(false)}
                  onChange={(next) => patch({ home: next })}
                  contacts={contacts}
                />
              )}
              {startMode === 'place' && (
                <AddressAutocomplete
                  value={startPlace.label}
                  locked={startPlaceLocked && Boolean(startPlace.point)}
                  onChange={(label) => {
                    setStartPlaceLocked(false)
                    setMapStartContactId(null)
                    setStartPlace({ label })
                  }}
                  onResolve={(hit) => {
                    if (hit) {
                      setStartPlaceLocked(true)
                      setStartPlace({ label: hit.label, point: hit.point })
                    } else {
                      setStartPlace((p) => ({ label: p.label }))
                      setStartPlaceLocked(false)
                    }
                  }}
                  onSubmit={() => void run()}
                  contacts={allContacts}
                  placeholder="Address, city, ZIP, or customer name"
                  ariaLabel="Starting place"
                />
              )}
            </Group>

            {planMode !== 'road' && (
              <Group label="Ends at">
                <select
                  value={endMode}
                  onChange={(e) => patch({ endMode: e.target.value as EndMode, endChosen: true })}
                  style={{ ...dropdownStyle(endMode !== 'none'), width: '100%' }}
                  aria-label="Where the trip ends"
                >
                  <option value="home">Back to home</option>
                  <option value="start">Back to where I started</option>
                  <option value="custom">A different place</option>
                  <option value="none">Nowhere — stop at the last shop (one way)</option>
                </select>
                {endMode === 'home' && startMode !== 'home' && (
                  <HomeRow
                    home={home}
                    editing={editingHome}
                    onEdit={() => setEditingHome(true)}
                    onDone={() => setEditingHome(false)}
                    onChange={(next) => patch({ home: next })}
                    contacts={contacts}
                  />
                )}
                {endMode === 'custom' && (
                  <AddressAutocomplete
                    value={customEnd.label}
                    onChange={(label) => setSettings((s) => ({ ...s, customEnd: { ...s.customEnd, label } }))}
                    onResolve={(hit) => setSettings((s) => ({
                      ...s,
                      customEnd: hit ? { label: hit.label, point: hit.point } : { label: s.customEnd.label },
                    }))}
                    onSubmit={() => void run()}
                    contacts={allContacts}
                    placeholder="Address, city, ZIP, or customer name"
                    ariaLabel="Finishing place"
                  />
                )}
              </Group>
            )}

            {planMode !== 'road' && (
              <Group label="Which way · near me">
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {([
                    ['any', 'All around'],
                    ['N', '↑ North'],
                    ['E', '→ East'],
                    ['S', '↓ South'],
                    ['W', '← West'],
                    ['live', 'Way I’m facing'],
                  ] as Array<[Heading, string]>).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        setHeading(value)
                        if (value === 'live') void headingLive.start()
                        if (value !== 'any' && (startMode !== 'device' || endMode !== 'none')) {
                          patch({ startMode: 'device', endMode: 'none' })
                          showToast('Start set to where you are · one way ahead')
                        }
                      }}
                      style={{
                        padding: '7px 10px', borderRadius: 999, cursor: 'pointer',
                        fontSize: 12, fontWeight: 750,
                        border: `1.5px solid ${heading === value ? 'var(--accent)' : 'var(--border2)'}`,
                        background: heading === value ? 'var(--accent)' : 'var(--bg3)',
                        color: heading === value ? '#fff' : 'var(--text2)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 6, lineHeight: 1.45 }}>
                  {heading === 'any'
                    ? 'Shops in every direction within the miles below.'
                    : `Only shops ahead of you toward ${HEADING_NAME[heading]} (a ${DIRECTION_HALF_ANGLE * 2}° wedge), within ${options.radiusMiles} mi of where you are — the map shows the same wedge.`}
                  {heading === 'live' && headingLive.location?.heading == null && ' Waiting for the compass…'}
                </div>
              </Group>
            )}

            <Group label="Which stores">
              <div style={{ display: 'flex', gap: 6 }}>
                <SegButton
                  active={storeSource === 'cards'}
                  onClick={() => setStoreSource('cards')}
                  icon={<ClipboardCheck className="size-3.5 shrink-0" aria-hidden />}
                  label="My cards"
                />
                <SegButton
                  active={storeSource === 'both'}
                  onClick={() => setStoreSource('both')}
                  icon={<Route className="size-3.5 shrink-0" aria-hidden />}
                  label="Cards + new"
                />
                <SegButton
                  active={storeSource === 'google'}
                  onClick={() => setStoreSource('google')}
                  icon={<MapPin className="size-3.5 shrink-0" aria-hidden />}
                  label="Never visited"
                />
              </div>
              {storeSource !== 'cards' && (
                <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 6, lineHeight: 1.45 }}>
                  {leadsLoading
                    ? 'Loading your grey Google stores…'
                    : leadContacts.length
                      ? `${leadContacts.length} grey Google store${leadContacts.length === 1 ? '' : 's'} you’ve never visited${storeSource === 'google' ? ' — only these are planned' : ' are added to your cards'}.`
                      : 'No grey Google stores yet — search a state under “Stores to visit” on the map first.'}
                </div>
              )}
            </Group>

            <Group label="Which contacts">
              <div style={{ marginBottom: 6 }}><ScannedByFilter compact /></div>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  value={filterState}
                  onChange={(e) => {
                    const next = e.target.value
                    setFilterState(next)
                    setFilterCity('')
                    if (filterArea) {
                      const ok = contacts.some(
                        (c) => c.area === filterArea
                          && (!next || normalizeStateValue(c.state) === next),
                      )
                      if (!ok) setFilterArea('')
                    }
                  }}
                  style={{ ...dropdownStyle(!!filterState), flex: 0.7 }}
                >
                  <option value="">All states</option>
                  {states.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                {/* Type a city or pick one — matching ignores case/spacing. */}
                <input
                  value={filterCity}
                  onChange={(e) => setFilterCity(e.target.value)}
                  list="trip-city-options"
                  placeholder="Center on a city (optional)"
                  aria-label="City"
                  autoComplete="off"
                  style={{ ...dropdownStyle(!!filterCity), flex: 1.3, minWidth: 0, appearance: 'none' }}
                />
                <datalist id="trip-city-options">
                  {cities.map((c) => <option key={c} value={c} />)}
                </datalist>
                {filterCity && (
                  <button
                    type="button"
                    onClick={() => setFilterCity('')}
                    aria-label="Clear city"
                    style={{
                      border: '1px solid var(--border2)', background: 'var(--bg3)', color: 'var(--text2)',
                      borderRadius: 10, padding: '0 10px', cursor: 'pointer', fontWeight: 700,
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <select
                  value={filterArea}
                  onChange={(e) => setFilterArea(e.target.value)}
                  style={{ ...dropdownStyle(!!filterArea), flex: 1, minWidth: 0 }}
                >
                  <option value="">All areas</option>
                  {areas.map((a) => (
                    <option key={a} value={a}>{a} ({areaCounts.get(a) ?? 0})</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <select
                  value={storeSource === 'google' ? 'google_new' : filterType}
                  onChange={(e) => {
                    const v = e.target.value
                    if (v === 'google_new') {
                      // Never visited = only the grey Google stores, nothing else.
                      setStoreSource('google')
                      setFilterType('')
                      return
                    }
                    if (storeSource === 'google') setStoreSource('cards')
                    setFilterType(v)
                  }}
                  style={{ ...dropdownStyle(!!filterType || storeSource === 'google'), flex: 1.4, minWidth: 0 }}
                >
                  <option value="">Everyone</option>
                  <option value="google_new">Never visited · grey Google stores only</option>
                  <option value="customer">Customers only</option>
                  <option value="call_interested">Interested on the phone</option>
                  <option value="goods_shown">Goods shown</option>
                  <option value="goods_shown_prospects">Goods shown · not customers</option>
                  <option value="not_visited">My cards · goods not shown yet</option>
                </select>
                <select
                  value={minStars}
                  onChange={(e) => setMinStars(Number(e.target.value))}
                  style={{ ...dropdownStyle(minStars > 0), flex: 0.9 }}
                >
                  <option value={0}>Any stars</option>
                  <option value={2}>2★ and up</option>
                  <option value={3}>3★ and up</option>
                  <option value={4}>4★ only</option>
                </select>
              </div>
              <div style={{ fontSize: 11.5, color: scopeSummary.open === 0 ? 'var(--danger, #ff453a)' : 'var(--text3)', marginTop: 6, lineHeight: 1.45, fontWeight: 600 }}>
                {scopeSummary.text}
              </div>
            </Group>

            <Group label="How to plan">
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <SegButton
                  active={planMode === 'day'}
                  onClick={() => setPlanMode('day')}
                  icon={<Route className="size-3.5 shrink-0" aria-hidden />}
                  label="One day"
                />
                <SegButton
                  active={planMode === 'itinerary'}
                  onClick={() => setPlanMode('itinerary')}
                  icon={<CalendarRange className="size-3.5 shrink-0" aria-hidden />}
                  label="Same area"
                />
                <SegButton
                  active={planMode === 'road'}
                  onClick={() => setPlanMode('road')}
                  icon={<Navigation className="size-3.5 shrink-0" aria-hidden />}
                  label="A → B trip"
                />
              </div>
              <div style={{ fontSize: 12, color: 'var(--text3)', lineHeight: 1.45, marginTop: 6 }}>
                {planMode === 'day' && <>One day around where you start.</>}
                {planMode === 'itinerary' && <>Several days in one region (not driving to a far end).</>}
                {planMode === 'road' && (
                  <>
                    Multi-day drive from your start to one end (e.g. Waleska → Diamond Concepts).
                    Day 1 covers the first stretch, day 2 the next… last day arrives at the end.
                  </>
                )}
              </div>
              {planMode === 'itinerary' && (
                <>
                  <SliderRow
                    label="How many days"
                    value={itineraryDays}
                    min={2}
                    max={14}
                    step={1}
                    format={(v) => `${v} day${v === 1 ? '' : 's'}`}
                    onChange={setItineraryDays}
                  />
                  <div style={{ fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.45, marginTop: 2 }}>
                    {emptyItineraryHint(
                      progressStats ? remainingInScope : null,
                      options.maxStops,
                      itineraryDays,
                      skipLogged,
                    )
                      || 'Each day works a new cluster so you don’t repeat shops.'}
                  </div>
                </>
              )}
              {planMode === 'road' && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 750, color: 'var(--text2)', marginBottom: 4 }}>
                      Who picks the shops
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <SegButton
                        active={journeyPickSource === 'auto'}
                        onClick={() => setJourneyPickSource('auto')}
                        icon={<Route className="size-3.5 shrink-0" aria-hidden />}
                        label="App picks"
                      />
                      <SegButton
                        active={journeyPickSource === 'manual'}
                        onClick={() => {
                          setJourneyPickSource('manual')
                          setMapTapMode('via')
                        }}
                        icon={<MapPin className="size-3.5 shrink-0" aria-hidden />}
                        label={manualStops.length ? `My picks (${manualStops.length})` : 'I pick on map'}
                      />
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.4, marginTop: 6 }}>
                      {journeyPickSource === 'auto'
                        ? 'App fills each day along the corridor. Or switch to “I pick” and tap shops on the map.'
                        : 'Tap Add stop on the map for every shop you want. Then set days + shops/day and Build — we order the efficient route.'}
                    </div>
                    {journeyPickSource === 'manual' && manualStops.length > 0 && (
                      <div style={{
                        marginTop: 8, padding: '8px 10px', borderRadius: 10,
                        background: 'var(--bg3)', border: '1px solid var(--border2)',
                        display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center',
                      }}>
                        <span style={{ fontSize: 11.5, fontWeight: 750, color: 'var(--text2)' }}>
                          {manualStops.length} selected
                        </span>
                        <button
                          type="button"
                          onClick={() => setManualStops([])}
                          style={{
                            marginLeft: 'auto', border: 'none', background: 'transparent',
                            color: 'var(--danger, #ff453a)', fontSize: 11.5, fontWeight: 750,
                            cursor: 'pointer', padding: '4px 6px',
                          }}
                        >
                          Clear picks
                        </button>
                      </div>
                    )}
                  </div>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 750, color: 'var(--text2)', marginBottom: 4 }}>
                      Where the trip ends
                    </div>
                    <AddressAutocomplete
                      value={journeyDest.label}
                      locked={Boolean(journeyDest.point)}
                      onChange={(label) => {
                        setJourneyDest({ label })
                        setMapEndContactId(null)
                      }}
                      onResolve={(hit) => {
                        if (hit) {
                          setJourneyDest({
                            label: hit.label,
                            point: hit.point,
                            contactId: hit.contactId,
                          })
                          if (hit.contactId) setMapEndContactId(hit.contactId)
                        } else {
                          setJourneyDest((d) => ({ label: d.label }))
                        }
                      }}
                      contacts={contacts}
                      placeholder="Diamond Concepts · city · or tap End on map"
                      ariaLabel="Trip end destination"
                    />
                  </div>
                  <SliderRow
                    label="Trip length"
                    value={journeyDays}
                    min={1}
                    max={14}
                    step={1}
                    format={(v) => `${v} day${v === 1 ? '' : 's'}`}
                    onChange={setJourneyDays}
                  />
                  <div style={{ fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.4 }}>
                    Example: 5 days · 7 shops/day — set Start + End on the map, then Build.
                  </div>
                </div>
              )}
              <label style={{
                display: 'flex', alignItems: 'flex-start', gap: 10, marginTop: 8,
                padding: '10px 12px', borderRadius: 10, background: 'var(--bg3)',
                border: '1px solid var(--border2)', cursor: 'pointer',
              }}>
                <input
                  type="checkbox"
                  checked={skipLogged}
                  onChange={(e) => setSkipLogged(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>
                  <span style={{ display: 'block', fontSize: 13, fontWeight: 750, color: 'var(--text)' }}>
                    Skip logged visits
                  </span>
                  <span style={{ display: 'block', fontSize: 11.5, color: 'var(--text3)', marginTop: 2, lineHeight: 1.4 }}>
                    {(filterType === 'goods_shown' || filterType === 'goods_shown_prospects'
                      || options.priority === 'goods-shown' || options.priority === 'convert')
                      ? 'Omits shops already logged on a trip — keeps goods-shown contacts since that’s your audience.'
                      : 'Omit stops you’ve already confirmed on a trip (and anyone marked goods shown).'}
                  </span>
                </span>
              </label>
            </Group>

            <Group label={planMode === 'road' ? 'Each day' : 'Trip shape'}>
              {planMode !== 'road' && (
                <>
                  <SliderRow
                    label={
                      describeTripScope(filterState, filterCity, filterArea)
                        ? `Search radius from ${describeTripScope(filterState, filterCity, filterArea)}`
                        : startMode === 'home'
                          ? 'Search radius from home'
                          : startMode === 'device'
                            ? 'Search radius from my location'
                            : 'Search radius from start'
                    }
                    value={options.radiusMiles}
                    min={5}
                    max={250}
                    step={5}
                    format={(v) => `${v} mi`}
                    onChange={(radiusMiles) => setOptions((o) => ({ ...o, radiusMiles }))}
                  />
                  {describeTripScope(filterState, filterCity, filterArea) && (
                    <div style={{ fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.45, marginTop: -4 }}>
                      {cityCenterMode
                        ? `Every shop within ${options.radiusMiles} mi of ${describeTripScope(filterState, filterCity, '')} is included (any state)`
                        : filterArea.trim()
                          ? `Every shop in ${describeTripScope(filterState, filterCity, filterArea)} is included`
                          : 'Radius is measured from the selected state'}
                      . The route starts from {startMode === 'home' ? 'Home' : startMode === 'device' ? 'your location' : (startPlace.label || 'your start place')}.
                      {cityCenterMode && !(startMode === 'place' && sameCity(startPlace.label.split(',')[0], filterCity)) && (
                        <button
                          type="button"
                          disabled={!cityCenterPoint}
                          onClick={() => {
                            if (!cityCenterPoint) return
                            const label = [filterCity.trim(), filterState].filter(Boolean).join(', ')
                            patch({ startMode: 'place' })
                            setStartPlace({ label, point: cityCenterPoint })
                            setStartPlaceLocked(true)
                            setMapStartContactId(null)
                          }}
                          style={{
                            display: 'block', marginTop: 6, padding: '7px 10px', borderRadius: 9,
                            border: '1px solid var(--accent)', background: 'transparent',
                            color: 'var(--accent)', fontSize: 12, fontWeight: 750,
                            cursor: cityCenterPoint ? 'pointer' : 'default', opacity: cityCenterPoint ? 1 : 0.5,
                          }}
                        >
                          Start the route in {filterCity.trim()} instead
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
              {planMode === 'road' && (
                <SliderRow
                  label="How far off the highway"
                  value={options.radiusMiles}
                  min={15}
                  max={80}
                  step={5}
                  format={(v) => `${v} mi`}
                  onChange={(radiusMiles) => setOptions((o) => ({ ...o, radiusMiles }))}
                />
              )}
              <SliderRow
                label="Shops per day"
                value={options.maxStops}
                min={2}
                max={30}
                step={1}
                format={(v) => `${v}`}
                onChange={(maxStops) => setOptions((o) => ({ ...o, maxStops }))}
              />
              <SliderRow
                label="Minutes at each shop"
                value={options.minutesPerStop}
                min={0}
                max={120}
                step={5}
                format={(v) => (v === 0 ? 'skip' : `${v} min`)}
                onChange={(minutesPerStop) => setOptions((o) => ({ ...o, minutesPerStop }))}
              />
              <select
                value={options.priority}
                onChange={(e) => setOptions((o) => ({ ...o, priority: e.target.value as TripOptions['priority'] }))}
                style={{ ...dropdownStyle(options.priority !== 'none'), width: '100%', marginTop: 4 }}
                aria-label="Which shops to include"
              >
                <option value="none">All shops</option>
                <option value="customers">Customers only</option>
                <option value="prospects">Non-customers only</option>
                <option value="goods-shown">Goods shown</option>
                <option value="convert">Goods shown · not customers</option>
                <option value="top-rated">Higher-rated first</option>
              </select>
            </Group>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => void run()}
                disabled={working}
                style={{
                  flex: 1, padding: '13px 16px', borderRadius: 12, border: 'none',
                  background: working ? 'var(--bg4)' : 'var(--accent)',
                  color: working ? 'var(--text3)' : '#fff',
                  fontSize: 15, fontWeight: 800,
                  cursor: working ? 'default' : 'pointer',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                }}
              >
                {working
                  ? <><Loader2 className="size-4 animate-spin" aria-hidden />Planning…</>
                  : planMode === 'itinerary'
                    ? <><CalendarRange className="size-4 shrink-0" aria-hidden />Build area days</>
                    : planMode === 'road'
                      ? (
                          <><Navigation className="size-4 shrink-0" aria-hidden />
                          {journeyPickSource === 'manual'
                            ? `Build from ${manualStops.length || 'my'} picks`
                            : `Build ${journeyDays}-day trip`}
                          </>
                        )
                      : <><Route className="size-4 shrink-0" aria-hidden />Plan my route</>}
              </button>
              {working && (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  style={{
                    padding: '13px 16px', borderRadius: 12, cursor: 'pointer',
                    border: '1.5px solid var(--danger)', background: 'transparent',
                    color: 'var(--danger)', fontSize: 14, fontWeight: 800,
                  }}
                >
                  Stop
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {working && (
        <ProgressBanner
          progress={progress}
          itineraryDay={itineraryDayProgress}
          statusLabel={roadStatus}
        />
      )}

      {error && (
        <div style={{
          margin: '12px 16px', padding: '12px 14px', borderRadius: 12,
          background: 'var(--chip-danger-bg)', color: 'var(--chip-danger-fg)',
          fontSize: 13, fontWeight: 600, display: 'flex', gap: 9, alignItems: 'flex-start',
        }}>
          <TriangleAlert className="size-4 shrink-0" style={{ marginTop: 1 }} aria-hidden />
          <span>{error}</span>
        </div>
      )}

      {!plan && !savedItinerary && !working && !error && (
        <EmptyState hasContacts={contacts.length > 0} />
      )}

      {savedItinerary && !working && (
        <ItineraryView
          itinerary={savedItinerary}
          onDismiss={deleteTrip}
          onOpenContact={openStop}
          onReorderStop={(dayIndex, fromIndex, toIndex) => {
            setSavedItinerary(reorderDayStops(savedItinerary, dayIndex, fromIndex, toIndex))
          }}
          onRemoveStop={async (dayIndex, contactId) => {
            try {
              const banned = new Set(dismissedIds)
              banned.add(contactId)
              const result = await replaceJourneyStop({
                itinerary: savedItinerary,
                dayIndex,
                removeContactId: contactId,
                contacts: planContacts,
                targetStopsPerDay: savedItinerary.stopsPerDay || options.maxStops,
                maxNearbyMiles: Math.max(40, options.radiusMiles),
                priority: options.priority,
                bannedIds: banned,
              })
              setDismissedIds((prev) => (
                prev.includes(contactId) ? prev : [...prev, contactId]
              ))
              setSavedItinerary(result.itinerary)
              if (result.addedNames.length) {
                showToast(
                  `Removed ${result.removedName} · added ${result.addedNames.slice(0, 2).join(', ')}${result.addedNames.length > 2 ? '…' : ''}`,
                )
              } else {
                showToast(`Removed ${result.removedName} · no nearby shops left to fill the quota`)
              }
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Could not update that day')
            }
          }}
        />
      )}

      {plan && (
        <PlanView
          plan={plan}
          excludedCount={excluded.length}
          busy={working}
          onOpenContact={openStop}
          onRemoveStop={removeStop}
          onRestoreRemoved={restoreRemoved}
          onReplan={() => {
            setPlanMode('day')
            void run({ reuseLast: true })
          }}
          onCopy={() => void copyPlan()}
          onDelete={deleteTrip}
          onLogVisits={() => setConfirmOpen(true)}
        />
      )}

      {confirmOpen && plan && (
        <ConfirmTripVisitsModal
          plan={plan}
          onClose={() => setConfirmOpen(false)}
          onConfirm={(ids) => void confirmVisits(ids)}
        />
      )}
      </>
      )}
      </div>
    </div>
  )
}

function TerritoryBanner({
  progress, remainingInFilter, tripLogCount, onViewHistory, onClearHistory,
}: {
  progress: NonNullable<ReturnType<typeof territoryProgress>>
  remainingInFilter: number
  tripLogCount: number
  onViewHistory: () => void
  onClearHistory: () => void
}) {
  const label = [progress.city, progress.state].filter(Boolean).join(', ') || progress.state || 'This area'
  const pct = progress.inScope > 0
    ? Math.round((progress.loggedVisited / progress.inScope) * 100)
    : 0

  return (
    <div style={{
      margin: '12px 16px 0', padding: '12px 14px', borderRadius: 14,
      background: 'var(--bg2)', border: '1px solid var(--border2)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <ClipboardCheck className="size-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
        <div style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 800, color: 'var(--text)' }}>
          {label} progress
        </div>
        {tripLogCount > 0 && (
          <button
            type="button"
            onClick={onViewHistory}
            style={{
              border: 'none', background: 'none', padding: 0, cursor: 'pointer',
              fontSize: 11, fontWeight: 700, color: 'var(--accent)',
            }}
          >
            View all
          </button>
        )}
      </div>
      <div style={{ height: 6, borderRadius: 99, background: 'var(--bg4)', overflow: 'hidden', marginBottom: 8 }}>
        <div style={{
          width: `${pct}%`, height: '100%', borderRadius: 99, background: 'var(--accent)',
          transition: 'width 0.25s ease',
        }} />
      </div>
      <div style={{ fontSize: 12, color: 'var(--text3)', lineHeight: 1.45, fontWeight: 600 }}>
        {progress.loggedVisited} visited · {progress.remaining} left in area
        {remainingInFilter !== progress.remaining
          ? ` · ${remainingInFilter} match your filters`
          : ''}
        {progress.tripDays > 0 ? ` · ${progress.tripDays} trip day${progress.tripDays === 1 ? '' : 's'} logged` : ''}
      </div>
      {tripLogCount > 0 && (
        <button
          type="button"
          onClick={onClearHistory}
          style={{
            marginTop: 8, border: 'none', background: 'none', padding: 0, cursor: 'pointer',
            fontSize: 11, fontWeight: 700, color: 'var(--text3)',
          }}
        >
          Clear history
        </button>
      )}
    </div>
  )
}

function ProgressBanner({
  progress, itineraryDay, statusLabel,
}: {
  progress: TripProgress | null
  itineraryDay?: { day: number; total: number } | null
  statusLabel?: string
}) {
  const phaseLabel = statusLabel
    || (progress?.phase === 'scanning'
      ? 'Checking which areas are in range'
      : progress?.phase === 'locating'
        ? 'Pinning addresses on the map'
        : 'Working out the best order')

  const pct = progress && progress.total > 0
    ? Math.round((progress.done / progress.total) * 100)
    : null

  return (
    <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderBottom: '1px solid var(--border2)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <Loader2 className="size-4 animate-spin shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>
          {itineraryDay ? `Day ${itineraryDay.day} of ${itineraryDay.total} · ${phaseLabel}` : phaseLabel}
        </div>
        {pct !== null && (
          <div style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: 'var(--text3)' }}>
            {progress!.done}/{progress!.total}
          </div>
        )}
      </div>
      <div style={{ height: 6, borderRadius: 99, background: 'var(--bg4)', overflow: 'hidden' }}>
        <div style={{
          width: `${pct ?? 15}%`, height: '100%', borderRadius: 99,
          background: 'var(--accent)', transition: 'width 0.25s ease',
        }} />
      </div>
      {progress?.label && (
        <div style={{
          fontSize: 11, color: 'var(--text3)', marginTop: 7,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {progress.label}
        </div>
      )}
      <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
        Addresses are looked up one at a time to stay within the map service limits. Results are
        saved, so planning the same area again is fast.
      </div>
    </div>
  )
}

function EmptyState({ hasContacts }: { hasContacts: boolean }) {
  return (
    <div style={{ textAlign: 'center', padding: '56px 28px', color: 'var(--text3)' }}>
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 14, color: 'var(--text3)' }}>
        <Route size={44} strokeWidth={1.25} aria-hidden />
      </div>
      <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--text2)', marginBottom: 8 }}>
        {hasContacts ? 'Plan a day — or a whole territory' : 'No contacts yet'}
      </div>
      <div style={{ fontSize: 13, lineHeight: 1.55, maxWidth: 340, margin: '0 auto' }}>
        {hasContacts
          ? 'One-day routes work like before. For a month in one state, switch to Itinerary, then log visits at the end of each day so tomorrow only shows what’s left.'
          : 'Scan some cards first — the planner routes between the addresses you have saved.'}
      </div>
    </div>
  )
}

function ItineraryView({
  itinerary, onDismiss, onOpenContact, onRemoveStop, onReorderStop,
}: {
  itinerary: TripItinerary
  onDismiss: () => void
  onOpenContact: (id: string) => void
  onRemoveStop: (dayIndex: number, contactId: string) => Promise<void>
  onReorderStop: (dayIndex: number, fromIndex: number, toIndex: number) => void
}) {
  const [openDay, setOpenDay] = useState<number | null>(itinerary.days[0]?.dayIndex ?? null)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [dragFrom, setDragFrom] = useState<{ dayIndex: number; index: number } | null>(null)
  const totalStops = itinerary.days.reduce((n, d) => n + d.stops.length, 0)

  const handleRemove = async (dayIndex: number, contactId: string) => {
    if (removingId) return
    setRemovingId(contactId)
    try {
      await onRemoveStop(dayIndex, contactId)
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <div style={{ padding: '14px 16px 8px' }}>
      <div style={{
        background: 'var(--bg2)', borderRadius: 16, padding: 16,
        border: '1px solid var(--border2)', marginBottom: 12,
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <CalendarRange className="size-5 shrink-0" style={{ color: 'var(--accent)', marginTop: 1 }} aria-hidden />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)' }}>{itinerary.label}</div>
            <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 4, lineHeight: 1.45 }}>
              {itinerary.dayCount} days · {totalStops} shops · reorder live · Add stop on map joins the closest day · trash swaps nearby
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onDismiss() }}
            aria-label="Delete trip"
            style={{
              border: '1px solid var(--chip-danger-fg)', background: 'transparent', borderRadius: 99,
              height: 36, padding: '0 12px', cursor: 'pointer', color: 'var(--chip-danger-fg)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
              flexShrink: 0, touchAction: 'manipulation', fontSize: 12, fontWeight: 750,
            }}
          >
            <Trash2 className="size-3.5" aria-hidden />
            Delete trip
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {itinerary.days.map((day) => {
          const color = TRIP_DAY_COLORS[(day.dayIndex - 1) % TRIP_DAY_COLORS.length]
          const expanded = openDay === day.dayIndex
          const dayLinks = buildItineraryDayMapsLinks(day)
          return (
            <div
              key={day.dayIndex}
              style={{
                borderRadius: 14,
                border: `1.5px solid ${expanded ? color : 'var(--border)'}`,
                background: 'var(--bg2)',
                overflow: 'hidden',
              }}
            >
              <button
                type="button"
                onClick={() => setOpenDay(expanded ? null : day.dayIndex)}
                style={{
                  width: '100%', textAlign: 'left', padding: '14px', border: 'none',
                  background: 'transparent', cursor: 'pointer', touchAction: 'manipulation',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{
                    width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                    background: color, color: '#fff',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 13, fontWeight: 850,
                  }}>
                    D{day.dayIndex}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)' }}>
                      Day {day.dayIndex}
                      {day.title ? ` · ${day.title.replace(/^Day \d+ · /, '')}` : ''}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>
                      {day.stops.length} shop{day.stops.length === 1 ? '' : 's'}
                      {' · '}{formatMiles(day.totalMiles)}
                      {day.endLabel ? ` · ends near ${shortPlace(day.endLabel)}` : ''}
                    </div>
                  </div>
                  <ChevronDown
                    className="size-4 shrink-0"
                    style={{
                      color: 'var(--text3)',
                      transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)',
                      transition: 'transform 0.15s',
                    }}
                    aria-hidden
                  />
                </div>
              </button>

              {expanded && (
                <div style={{ padding: '0 14px 14px', borderTop: '1px solid var(--border2)' }}>
                  <div style={{ fontSize: 11.5, color: 'var(--text3)', margin: '10px 0 8px', lineHeight: 1.4 }}>
                    Start: {shortPlace(day.originLabel) || '—'}
                    {day.endLabel ? ` → End: ${shortPlace(day.endLabel)}` : ''}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {day.stops.map((stop, idx) => {
                      const name = stop.company || stop.name || `Stop ${idx + 1}`
                      const where = [stop.address, stop.city, stop.state].filter(Boolean).join(', ')
                      const busy = removingId === stop.contactId
                      const dragging = dragFrom?.dayIndex === day.dayIndex && dragFrom.index === idx
                      return (
                        <div
                          key={`${stop.contactId}-${idx}`}
                          draggable={!removingId}
                          onDragStart={(e) => {
                            setDragFrom({ dayIndex: day.dayIndex, index: idx })
                            e.dataTransfer.effectAllowed = 'move'
                            e.dataTransfer.setData('text/plain', String(idx))
                          }}
                          onDragOver={(e) => {
                            e.preventDefault()
                            e.dataTransfer.dropEffect = 'move'
                          }}
                          onDrop={(e) => {
                            e.preventDefault()
                            if (dragFrom && dragFrom.dayIndex === day.dayIndex) {
                              onReorderStop(day.dayIndex, dragFrom.index, idx)
                            }
                            setDragFrom(null)
                          }}
                          onDragEnd={() => setDragFrom(null)}
                          style={{
                            display: 'flex', alignItems: 'flex-start', gap: 6,
                            padding: '8px 8px', borderRadius: 10,
                            background: dragging ? 'var(--chip-accent-bg)' : 'var(--bg3)',
                            border: `1px solid ${dragging ? color : 'var(--border2)'}`,
                            opacity: dragging ? 0.85 : 1,
                            cursor: 'grab',
                          }}
                        >
                          <div
                            style={{
                              color: 'var(--text3)', display: 'flex', alignItems: 'center',
                              paddingTop: 8, flexShrink: 0,
                            }}
                            aria-hidden
                          >
                            <GripVertical className="size-3.5" />
                          </div>
                          <div style={{
                            width: 22, height: 22, borderRadius: 7, flexShrink: 0, marginTop: 1,
                            background: color, color: '#fff', fontSize: 11, fontWeight: 850,
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                          }}>
                            {idx + 1}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <button
                              type="button"
                              onClick={() => onOpenContact(stop.contactId)}
                              style={{
                                border: 'none', background: 'none', padding: 0, cursor: 'pointer',
                                textAlign: 'left', color: 'var(--accent)', fontWeight: 750, fontSize: 13,
                              }}
                            >
                              {name}
                            </button>
                            {where && (
                              <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 2 }}>{where}</div>
                            )}
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0 }}>
                            <button
                              type="button"
                              disabled={idx === 0 || Boolean(removingId)}
                              onClick={(e) => {
                                e.stopPropagation()
                                onReorderStop(day.dayIndex, idx, idx - 1)
                              }}
                              aria-label={`Move ${name} up`}
                              style={reorderBtnStyle(idx === 0 || Boolean(removingId))}
                            >
                              <ArrowUp className="size-3" aria-hidden />
                            </button>
                            <button
                              type="button"
                              disabled={idx === day.stops.length - 1 || Boolean(removingId)}
                              onClick={(e) => {
                                e.stopPropagation()
                                onReorderStop(day.dayIndex, idx, idx + 1)
                              }}
                              aria-label={`Move ${name} down`}
                              style={reorderBtnStyle(idx === day.stops.length - 1 || Boolean(removingId))}
                            >
                              <ArrowDown className="size-3" aria-hidden />
                            </button>
                          </div>
                          <button
                            type="button"
                            disabled={Boolean(removingId)}
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleRemove(day.dayIndex, stop.contactId)
                            }}
                            aria-label={`Remove ${name} and add a nearby shop`}
                            title="Remove — a different nearby shop fills this slot"
                            style={{
                              width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                              border: 'none', background: 'var(--bg2)',
                              color: 'var(--danger, #ff453a)',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              cursor: removingId ? 'default' : 'pointer',
                              opacity: busy ? 0.5 : 1,
                              touchAction: 'manipulation',
                            }}
                          >
                            {busy
                              ? <Loader2 className="size-3.5 animate-spin" aria-hidden />
                              : <Trash2 className="size-3.5" aria-hidden />}
                          </button>
                        </div>
                      )
                    })}
                  </div>
                  {dayLinks.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                      {dayLinks.map((link, index) => (
                        <a
                          key={`${day.dayIndex}-m-${index}`}
                          href={link.url}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            padding: '9px 12px', borderRadius: 10, textDecoration: 'none',
                            border: 'none', background: 'var(--accent)',
                            color: '#fff', fontSize: 12.5, fontWeight: 750,
                            display: 'inline-flex', alignItems: 'center', gap: 5,
                          }}
                        >
                          <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                          {dayLinks.length > 1 ? `Maps part ${index + 1}` : 'Open Day in Maps'}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function PlanView({
  plan, excludedCount, busy, onOpenContact, onRemoveStop, onRestoreRemoved, onReplan, onCopy, onLogVisits, onDelete,
}: {
  plan: TripPlan
  excludedCount: number
  busy: boolean
  onOpenContact: (id: string) => void
  onRemoveStop: (id: string) => void
  onRestoreRemoved: () => void
  onReplan: () => void
  onCopy: () => void
  onLogVisits: () => void
  onDelete: () => void
}) {
  const mapsLinks = useMemo(() => buildMapsLinks(plan), [plan])
  const dayMinutes = plan.driveMinutes + plan.visitMinutes
  const approximateCount = plan.stops.filter((s) => s.approximate).length

  return (
    <div>
      <div style={{ padding: '14px 16px 10px', background: 'var(--bg)' }}>
        <div style={{
          background: 'var(--bg2)', borderRadius: 16, padding: 16,
          border: '1px solid var(--border2)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
            <Navigation className="size-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
            <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)', flex: 1, minWidth: 0 }}>
              {plan.stops.length} stop{plan.stops.length === 1 ? '' : 's'} from {shortPlace(plan.origin.label)}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10 }}>
            <Stat icon={<Car className="size-3.5" aria-hidden />} value={formatMiles(plan.totalMiles)} label="driving" />
            <Stat icon={<Timer className="size-3.5" aria-hidden />} value={formatDuration(plan.driveMinutes)} label="on the road" />
            <Stat icon={<Flag className="size-3.5" aria-hidden />} value={formatDuration(dayMinutes)} label="whole day" />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 14 }}>
            <Chip
              tone={plan.costSource === 'road' ? 'success' : 'warning'}
              icon={plan.costSource === 'road'
                ? <Check className="size-3 shrink-0" aria-hidden />
                : <Info className="size-3 shrink-0" aria-hidden />}
              text={plan.costSource === 'road' ? 'Real driving times' : 'Estimated times'}
            />
            {plan.end && (
              <Chip
                tone="info"
                icon={plan.endsAtStart
                  ? <RefreshCw className="size-3 shrink-0" aria-hidden />
                  : <House className="size-3 shrink-0" aria-hidden />}
                text={plan.endsAtStart ? 'Returns to start' : `Ends at ${shortPlace(plan.end.label)}`}
              />
            )}
            {approximateCount > 0 && (
              <Chip
                tone="warning"
                icon={<MapPin className="size-3 shrink-0" aria-hidden />}
                text={`${approximateCount} approximate pin${approximateCount === 1 ? '' : 's'}`}
              />
            )}
            {dayMinutes > LONG_DAY_MINUTES && (
              <Chip tone="danger" icon={<TriangleAlert className="size-3 shrink-0" aria-hidden />} text="Long day" />
            )}
          </div>

          {plan.skipped.overCap > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 12, lineHeight: 1.5 }}>
              {plan.skipped.overCap} more contact{plan.skipped.overCap === 1 ? '' : 's'} in range didn't fit
              the {plan.stops.length}-stop limit. Raise "Stops to visit" to include more.
            </div>
          )}
        </div>
      </div>

      <div style={{ padding: '0 16px 12px', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={onLogVisits}
          disabled={busy}
          style={{
            ...secondaryButtonStyle(busy),
            background: 'var(--chip-success-bg)',
            borderColor: 'var(--chip-success-fg)',
            color: 'var(--chip-success-fg)',
          }}
        >
          <ClipboardCheck className="size-3.5 shrink-0" aria-hidden />
          Log today's visits
        </button>
        <button type="button" onClick={onCopy} style={secondaryButtonStyle()}>
          <Copy className="size-3.5 shrink-0" aria-hidden />
          Copy list
        </button>
        <button type="button" onClick={onReplan} disabled={busy} style={secondaryButtonStyle(busy)}>
          <RefreshCw className="size-3.5 shrink-0" aria-hidden />
          Re-plan
        </button>
        {excludedCount > 0 && (
          <button type="button" onClick={onRestoreRemoved} disabled={busy} style={secondaryButtonStyle(busy)}>
            <X className="size-3.5 shrink-0" aria-hidden />
            Restore {excludedCount} removed
          </button>
        )}
        <button
          type="button"
          onClick={onDelete}
          style={{ ...secondaryButtonStyle(), color: 'var(--chip-danger-fg)', borderColor: 'var(--chip-danger-fg)' }}
        >
          <Trash2 className="size-3.5 shrink-0" aria-hidden />
          Delete trip
        </button>
      </div>

      <SectionLabel>The route</SectionLabel>

      <OriginRow label={shortPlace(plan.origin.label)} />

      {plan.stops.map((stop, index) => (
        <StopRow
          key={stop.contact.id}
          stop={stop}
          index={index}
          busy={busy}
          onOpen={() => onOpenContact(stop.contact.id)}
          onRemove={() => onRemoveStop(stop.contact.id)}
        />
      ))}

      {plan.end && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px',
          background: 'var(--bg2)', borderBottom: '1px solid var(--border2)',
        }}>
          <div style={{
            width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
            background: 'var(--action-neutral-bg)', color: 'var(--action-neutral-fg)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            {plan.endsAtStart
              ? <Flag className="size-3.5" aria-hidden />
              : <House className="size-3.5" aria-hidden />}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text2)' }}>
              {plan.endsAtStart ? 'Back to' : 'Finish at'} {plan.end.label}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 1 }}>
              {formatMiles(plan.returnMiles)} · {formatDuration(plan.returnMinutes)}
            </div>
          </div>
        </div>
      )}

      {mapsLinks.length > 0 && (
        <>
          <SectionLabel>Open in Google Maps</SectionLabel>
          <div style={{ padding: '0 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {mapsLinks.map((link, index) => (
              <a
                key={link.url}
                href={link.url}
                target="_blank"
                rel="noreferrer"
                style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  padding: '12px 14px', borderRadius: 12,
                  background: 'var(--chip-accent-bg)', color: 'var(--accent)',
                  border: '1.5px solid var(--accent)',
                  fontSize: 13, fontWeight: 800, textDecoration: 'none',
                }}
              >
                <ExternalLink className="size-4 shrink-0" aria-hidden />
                <span style={{ flex: 1, minWidth: 0 }}>
                  {mapsLinks.length > 1 ? `Leg ${index + 1}: ` : ''}{link.label}
                </span>
              </a>
            ))}
            <div style={{ fontSize: 11, color: 'var(--text3)', lineHeight: 1.5, padding: '2px 2px 0' }}>
              {mapsLinks.length > 1
                ? 'Google Maps caps the stops per link, so the day is split into legs that pick up where the last one ended.'
                : 'Opens the full route with every stop as a waypoint.'}
            </div>
          </div>
        </>
      )}

      <SkippedNote plan={plan} />
    </div>
  )
}

function OriginRow({ label }: { label: string }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px',
      background: 'var(--bg2)', borderBottom: '1px solid var(--border2)',
    }}>
      <div style={{
        width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
        background: 'var(--chip-success-bg)', color: 'var(--chip-success-fg)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <Crosshair className="size-3.5" aria-hidden />
      </div>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text2)' }}>
        Start · {label}
      </div>
    </div>
  )
}

function StopRow({ stop, index, busy, onOpen, onRemove }: {
  stop: TripStop
  index: number
  busy: boolean
  onOpen: () => void
  onRemove: () => void
}) {
  const { contact } = stop
  const name = contact.company || contact.name || 'Unknown'
  const address = stopAddressText(stop)
  const phone = contact.phone_mobile || contact.phone_work

  return (
    <div style={{
      display: 'flex', gap: 12, padding: '12px 16px',
      background: 'var(--bg2)', borderBottom: '1px solid var(--border2)',
    }}>
      <div style={{
        width: 28, height: 28, borderRadius: '50%', flexShrink: 0,
        background: 'var(--accent)', color: '#fff',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontSize: 13, fontWeight: 800,
      }}>
        {index + 1}
      </div>

      <div style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={onOpen}>
        <div style={{
          fontSize: 15, fontWeight: 700, color: 'var(--text)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {name}
        </div>
        {contact.name && contact.company && (
          <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 1 }}>{contact.name}</div>
        )}
        {address && (
          <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 3, lineHeight: 1.4 }}>
            {address}
          </div>
        )}
        {phone && (
          <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>{phone}</div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 7 }}>
          <Chip
            tone="info"
            icon={<Car className="size-3 shrink-0" aria-hidden />}
            text={`${formatMiles(stop.legMiles)} · ${formatDuration(stop.legMinutes)}`}
          />
          <Chip
            tone="neutral"
            icon={<Timer className="size-3 shrink-0" aria-hidden />}
            text={`arrive ~${formatDuration(stop.arriveAfterMinutes)} in`}
          />
          {stop.approximate && (
            <Chip tone="warning" icon={<MapPin className="size-3 shrink-0" aria-hidden />} text="approx" />
          )}
          {isLeadContactId(stop.contact.id) && (
            <Chip tone="info" icon={<MapPin className="size-3 shrink-0" aria-hidden />} text="Google · never visited" />
          )}
        </div>
      </div>

      <button
        type="button"
        onPointerUp={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!busy) onRemove()
        }}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!busy) onRemove()
        }}
        disabled={busy}
        title="Remove this stop and re-plan"
        aria-label={`Remove ${name} from the route`}
        style={{
          width: 40, height: 40, borderRadius: 10, flexShrink: 0, alignSelf: 'flex-start',
          border: 'none', background: 'var(--bg3)', color: 'var(--danger, var(--text3))',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.5 : 1,
          touchAction: 'manipulation',
        }}
      >
        <Trash2 className="size-4" aria-hidden />
      </button>
    </div>
  )
}

function SkippedNote({ plan }: { plan: TripPlan }) {
  const parts: string[] = []
  if (plan.skipped.outOfRadius > 0) parts.push(`${plan.skipped.outOfRadius} outside the radius`)
  if (plan.skipped.noAddress > 0) parts.push(`${plan.skipped.noAddress} with no address saved`)
  if (plan.skipped.unresolved > 0) parts.push(`${plan.skipped.unresolved} whose address couldn't be found on the map`)
  if (parts.length === 0) return null

  return (
    <div style={{
      margin: '18px 16px 0', padding: '12px 14px', borderRadius: 12,
      background: 'var(--bg2)', border: '1px solid var(--border2)',
      fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.55,
      display: 'flex', gap: 9, alignItems: 'flex-start',
    }}>
      <Info className="size-3.5 shrink-0" style={{ marginTop: 1 }} aria-hidden />
      <span>Left out: {parts.join(', ')}.</span>
    </div>
  )
}

// ─── Small building blocks ──────────────────────────────────────────────────

/** Shows the saved home base, and swaps to an address box when editing. */
function HomeRow({ home, editing, onEdit, onDone, onChange, contacts = [] }: {
  home: SavedPlace
  editing: boolean
  onEdit: () => void
  onDone: () => void
  onChange: (next: SavedPlace) => void
  contacts?: Contact[]
}) {
  if (editing) {
    return (
      <div>
        <AddressAutocomplete
          value={home.label}
          onChange={(label) => onChange({ label })}
          onResolve={(hit) => { if (hit) onChange({ label: hit.label, point: hit.point, source: 'search' }) }}
          onSubmit={onDone}
          contacts={contacts}
          placeholder="Your office or home address"
          ariaLabel="Home address"
        />
        <button
          type="button"
          onClick={onDone}
          style={{
            marginTop: 8, padding: '8px 14px', borderRadius: 999, cursor: 'pointer',
            border: '1.5px solid var(--accent)', background: 'var(--chip-accent-bg)',
            color: 'var(--accent)', fontSize: 12.5, fontWeight: 800,
            display: 'inline-flex', alignItems: 'center', gap: 6,
          }}
        >
          <Check className="size-3.5 shrink-0" aria-hidden />
          Save home
        </button>
      </div>
    )
  }

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 9, marginTop: 8,
      padding: '9px 11px', borderRadius: 10,
      background: 'var(--bg3)', border: '1px solid var(--border2)',
    }}>
      <House className="size-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
      <div style={{
        flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, color: 'var(--text2)',
        lineHeight: 1.4,
      }}>
        {home.label || 'No home address saved yet'}
      </div>
      <button
        type="button"
        onClick={onEdit}
        aria-label="Change home address"
        style={{
          flexShrink: 0, padding: '5px 10px', borderRadius: 999, cursor: 'pointer',
          border: '1px solid var(--border)', background: 'var(--bg2)',
          color: 'var(--text3)', fontSize: 11.5, fontWeight: 800,
          display: 'inline-flex', alignItems: 'center', gap: 5,
        }}
      >
        <Pencil className="size-3 shrink-0" aria-hidden />
        Change
      </button>
    </div>
  )
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div style={{
        fontSize: 11, fontWeight: 700, color: 'var(--text3)',
        textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: 7,
      }}>
        {label}
      </div>
      {children}
    </div>
  )
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div style={{
      fontSize: 12, fontWeight: 600, color: 'var(--text3)',
      padding: '16px 16px 6px', textTransform: 'uppercase',
      letterSpacing: '0.6px', background: 'var(--bg)',
    }}>
      {children}
    </div>
  )
}

function SegButton({ active, onClick, icon, label }: {
  active: boolean
  onClick: () => void
  icon: ReactNode
  label: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        flex: 1, padding: '9px 12px', borderRadius: 10, cursor: 'pointer',
        fontSize: 12.5, fontWeight: 800, whiteSpace: 'nowrap',
        border: `1.5px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
        background: active ? 'var(--chip-accent-bg)' : 'var(--bg3)',
        color: active ? 'var(--accent)' : 'var(--text2)',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
      }}
    >
      {icon}
      {label}
    </button>
  )
}

function SliderRow({ label, value, min, max, step, format, onChange }: {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (value: number) => void
}) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 2 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text2)' }}>{label}</span>
        <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--accent)' }}>{format(value)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label}
        style={{ width: '100%', accentColor: 'var(--accent)', cursor: 'pointer' }}
      />
    </div>
  )
}

function Stat({ icon, value, label }: { icon: ReactNode; value: string; label: string }) {
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 4,
        color: 'var(--text3)', fontSize: 11, fontWeight: 600, marginBottom: 3,
      }}>
        {icon}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      </div>
      <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--text)' }}>{value}</div>
    </div>
  )
}

type ChipTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

function Chip({ tone, icon, text }: { tone: ChipTone; icon: ReactNode; text: string }) {
  const palette: Record<ChipTone, { bg: string; fg: string }> = {
    success: { bg: 'var(--chip-success-bg)', fg: 'var(--chip-success-fg)' },
    warning: { bg: 'var(--chip-warning-bg)', fg: 'var(--chip-warning-fg)' },
    danger: { bg: 'var(--chip-danger-bg)', fg: 'var(--chip-danger-fg)' },
    info: { bg: 'var(--chip-info-bg)', fg: 'var(--chip-info-fg)' },
    neutral: { bg: 'var(--action-neutral-bg)', fg: 'var(--action-neutral-fg)' },
  }
  const { bg, fg } = palette[tone]

  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4,
      padding: '3px 8px', borderRadius: 999,
      background: bg, color: fg, fontSize: 11, fontWeight: 800,
    }}>
      {icon}
      {text}
    </span>
  )
}

function secondaryButtonStyle(disabled = false): CSSProperties {
  return {
    padding: '9px 14px', borderRadius: 999,
    border: '1.5px solid var(--border)', background: 'var(--bg2)',
    color: 'var(--text2)', fontSize: 12.5, fontWeight: 800,
    cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
    display: 'inline-flex', alignItems: 'center', gap: 6,
  }
}

function dropdownStyle(active: boolean): CSSProperties {
  return {
    flex: 1, padding: '9px 8px', borderRadius: 10, fontSize: 12.5, fontWeight: 600,
    border: `1.5px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
    background: active ? 'var(--chip-accent-bg)' : 'var(--bg3)',
    color: active ? 'var(--accent)' : 'var(--text2)',
    cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none',
    backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%238e8e93' stroke-width='1.5' fill='none' stroke-linecap='round'/%3E%3C/svg%3E")`,
    backgroundRepeat: 'no-repeat', backgroundPosition: 'right 8px center',
    paddingRight: 22,
  }
}

function reorderBtnStyle(disabled: boolean): CSSProperties {
  return {
    width: 28, height: 18, borderRadius: 6, border: '1px solid var(--border2)',
    background: 'var(--bg2)', color: 'var(--text2)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.35 : 1,
    padding: 0, touchAction: 'manipulation',
  }
}
