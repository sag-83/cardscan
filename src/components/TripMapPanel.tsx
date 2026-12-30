import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useMediaQuery } from 'usehooks-ts'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  ExternalLink,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  Moon,
  Navigation,
  Flag,
  Plus,
  Search,
  Eye,
  EyeOff,
  LocateFixed,
  Sun,
  X,
} from 'lucide-react'
import type { Contact } from '../types/contact'
import { useStore } from '../store/useStore'
import { useTheme } from '../hooks/useTheme'
import { geocodePlace } from '../lib/geocode'
import {
  googleMapsSearchUrl,
  resolveCustomerMapPins,
  resolveSinglePin,
  type CustomerMapPin,
  reconcilePins,
  PIN_CACHE_EVENT,
} from '../lib/customerMapPins'
import { contactSearchScore } from '../lib/tripText'
import { fuzzyScore } from '../lib/fuzzySearch'
import { inDirectionCone, type DirectionCone } from '../lib/geoMath'
import { useCustomStatuses } from '../lib/customStatuses'
import {
  CUSTOMER_COLOR,
  GOODS_COLOR,
  PROSPECT_COLOR,
  contactMatchesMapFilter,
  filterParts,
  hasFilter,
  mapPinColor,
  statusFilter,
  toggleFilter,
  withFilter,
  withoutFilter,
  useMapStatusChips,
  type TripMapFilter,
} from '../lib/mapStatusLayers'
import { geocodeAddressPrecise } from '../lib/preciseGeocode'
import { useLiveLocation } from '../hooks/useLiveLocation'
import { createBaseLayers, loadBaseMapKind, saveBaseMapKind, setBaseMap, type BaseMapKind } from '../lib/mapTiles'
import {
  buildBoundaryLayers,
  type BoundaryFilter,
} from '../lib/mapBoundaries'
import { normalizeStateValue } from '../lib/usStates'
import {
  buildCoverIndex,
  dismissLead,
  downloadLeadsCsv,
  fetchGoogleLeads,
  fetchOsmLeads,
  leadToContact,
  linkLeadToContact,
  isLeadSkipped,
  listSearchedStates,
  setLeadSkipped,
  loadStateLeads,
  undismissLead,
  useLeadUserState,
  syncStateLeadsFromCloud,
  type FetchProgress,
  type LeadSource,
  type LoadedStateLeads,
  type StoreLead,
} from '../lib/storeLeads'
import { mapsKeyAvailable } from '../lib/storeHours'
import { googleCallsLeft, useGoogleUsage } from '../lib/googleUsage'
import { GoogleLeadBadge, LEAD_COLOR, LeadSheet, LeadsStrip, Stars, StoreLeadsPanel, type LeadRunNote, type LeadStats } from './StoreLeadsPanel'
import { CODE_TO_NAME } from '../lib/mapBoundaries'

export type { TripMapFilter }
/** Tap a pin to apply this role without opening the sheet first. */
export type TripMapTapMode = 'pick' | 'start' | 'end' | 'via'

const HIGHLIGHT_COLOR = '#007aff'
/** Phone / tablet finger input (vs. a mouse). */
const COARSE_POINTER = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
/** Laptop / desktop: a mouse and a wide window (the business card opens beside the map). */
const DESKTOP_POINTER = !COARSE_POINTER && typeof window !== 'undefined' && window.matchMedia?.('(min-width: 900px)').matches
const START_COLOR = '#30d158'
const END_COLOR = '#ff453a'
const VIA_COLOR = '#bf5af2'

/** Distinct colors per itinerary day drawn on the map. */
export const TRIP_DAY_COLORS = [
  '#007aff', '#ff9500', '#34c759', '#af52de', '#ff2d55', '#5ac8fa', '#ffcc00', '#ff3b30',
]

export interface TripMapDayRoute {
  dayIndex: number
  label: string
  contactIds: string[]
  /** Where this day physically leaves from (Home on Day 1). Drawn before stop 1. */
  fromPoint?: { lat: number; lng: number }
  /** Stops that aren't your cards (grey Google stores): their exact spot + name. */
  extraStops?: Record<string, { lat: number; lng: number; label: string }>
}

/** "Only what's ahead of me": bearing null = the way the phone faces. */
export interface TripMapDirection {
  bearing: number | null
  halfAngle: number
  radiusMiles: number
}

export interface TripMapPick {
  label: string
  point: { lat: number; lng: number }
  contactId: string
  address: string
}

interface Props {
  contacts: Contact[]
  /** Embedded half-height vs full takeover. */
  expanded: boolean
  onToggleExpand: () => void
  onOpenContact: (id: string) => void
  /** End / final destination for this hop. */
  onPickEnd?: (pick: TripMapPick) => void
  /** Start from here. */
  onPickStart?: (pick: TripMapPick) => void
  /** Toggle a shop into the manual “my picks” basket. */
  onPickVia?: (pick: TripMapPick) => void
  /** Planned stop ids — drawn thicker / blue ring. */
  highlightIds?: Set<string>
  /** Contact ids currently chosen as start / end / mid stops (map rings). */
  routeMarks?: { startId?: string | null; endId?: string | null; viaIds?: string[] }
  /** Shops the user added by hand (purple rings). */
  selectedStopIds?: Set<string>
  tapMode: TripMapTapMode
  onTapModeChange: (mode: TripMapTapMode) => void
  filter: TripMapFilter
  onFilterChange: (filter: TripMapFilter) => void
  /** Desktop side panel uses fill height; mobile uses fraction. */
  fill?: boolean
  /** When false the panel may be CSS-hidden; remount is avoided but size must refresh. */
  active?: boolean
  /** Phone Trips: thinner chrome so the map itself gets ~half the screen. */
  compact?: boolean
  /** Planned multi-day routes — colored polylines + day badges on the map. */
  dayRoutes?: TripMapDayRoute[]
  /**
   * Only auto-fit the camera when this token changes (e.g. new itinerary id).
   * Reorder / add / delete keep the live trail redraw without zooming out.
   */
  routeFitToken?: string
  /** State / city / area from trip setup — drawn as a map outline. */
  boundaryFilter?: BoundaryFilter
  /** Saved home — always shown as a home icon on the map. */
  homePlace?: { label: string; point?: { lat: number; lng: number } | null }
  /** Persist home coords back into trip settings ('manual' = dragged on the map). */
  onHomeResolved?: (point: { lat: number; lng: number }, source?: 'building' | 'census' | 'manual' | 'search') => void
  /** Open the Home address editor in Trip setup. */
  onEditHome?: () => void
  /** Show only pins inside this wedge from your live position. */
  direction?: TripMapDirection | null
  /** Open this Google store's card (a trip stop was tapped). */
  focusLeadRequest?: { id: string; state: string; n: number } | null
  /** Bump to zoom back out to every pin (e.g. after deleting a trip). */
  fitAllToken?: number
}

function toPick(pin: CustomerMapPin): TripMapPick {
  return {
    label: pin.label,
    point: pin.point,
    contactId: pin.contactId,
    address: pin.address,
  }
}

export function TripMapPanel({
  contacts,
  expanded,
  onToggleExpand,
  onOpenContact,
  onPickEnd,
  onPickStart,
  onPickVia,
  highlightIds,
  routeMarks,
  selectedStopIds,
  tapMode,
  onTapModeChange,
  filter,
  onFilterChange,
  fill = false,
  active = true,
  compact = false,
  dayRoutes = [],
  routeFitToken = '',
  boundaryFilter = { state: '', city: '', area: '' },
  homePlace,
  onHomeResolved,
  onEditHome,
  direction = null,
  focusLeadRequest = null,
  fitAllToken = 0,
}: Props) {
  const { theme, toggle: toggleTheme } = useTheme()
  // Phone turned sideways (rotation lock off): map only, full screen. A corner
  // button flips back to the normal layout, and again to map-only.
  const isPhoneLandscape = useMediaQuery('(orientation: landscape) and (pointer: coarse) and (max-height: 540px)')
  const [landscapeChoice, setLandscapeChoice] = useState<'map' | 'normal'>('map')
  useEffect(() => { if (!isPhoneLandscape) setLandscapeChoice('map') }, [isPhoneLandscape])
  const mapOnly = isPhoneLandscape && landscapeChoice === 'map'
  const mapEl = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.LayerGroup | null>(null)
  const leadLayerRef = useRef<L.LayerGroup | null>(null)
  const leadRendererRef = useRef<L.SVG | null>(null)
  /** Top-most layer: the big marker on whatever was just searched / tapped. */
  const focusLayerRef = useRef<L.LayerGroup | null>(null)
  const routeLayerRef = useRef<L.LayerGroup | null>(null)
  const boundaryLayerRef = useRef<L.LayerGroup | null>(null)
  const homeLayerRef = useRef<L.LayerGroup | null>(null)
  const meLayerRef = useRef<L.LayerGroup | null>(null)
  const baseLayersRef = useRef<L.TileLayer[]>([])
  const [baseKind, setBaseKind] = useState<BaseMapKind>(loadBaseMapKind)
  /** Current zoom — pins grow as you zoom in so they stay easy to spot. */
  const [zoom, setZoom] = useState(5)
  const baseKindRef = useRef(baseKind)
  const meMarkerRef = useRef<L.Marker | null>(null)
  const meCircleRef = useRef<L.Circle | null>(null)
  const followMeRef = useRef(false)
  const zoomCtrlRef = useRef<L.Control.Zoom | null>(null)
  const onHomeResolvedRef = useRef(onHomeResolved)
  onHomeResolvedRef.current = onHomeResolved
  const onEditHomeRef = useRef(onEditHome)
  onEditHomeRef.current = onEditHome
  const fittedRef = useRef(false)
  /** Only auto-fit the itinerary route once per route fingerprint — never fight user zoom. */
  const routeFitKeyRef = useRef<string>('')
  const boundaryFitKeyRef = useRef<string>('')
  const userInteractingRef = useRef(false)
  const contactsRef = useRef(contacts)
  contactsRef.current = contacts
  const tapModeRef = useRef(tapMode)
  tapModeRef.current = tapMode
  const pickRef = useRef({ onPickStart, onPickEnd, onPickVia, onToggleExpand, expanded })
  pickRef.current = { onPickStart, onPickEnd, onPickVia, onToggleExpand, expanded }

  const [rawPins, setPins] = useState<CustomerMapPin[]>([])
  /** Cards just added or re-addressed, placed ahead of the full map pass. */
  const [freshPins, setFreshPins] = useState<Map<string, CustomerMapPin>>(() => new Map())
  /** Pins checked against the live cards — edits and deletes show at once. */
  const pins = useMemo(() => {
    const merged = freshPins.size
      ? [...rawPins.filter((p) => !freshPins.has(p.contactId)), ...freshPins.values()]
      : rawPins
    return reconcilePins(merged, contacts)
  }, [rawPins, freshPins, contacts])

  // When a card is added or its address edited, place just that card right
  // away instead of waiting for the whole map to re-resolve around it.
  const prevAddrRef = useRef<Map<string, string> | null>(null)
  useEffect(() => {
    const now = new Map(contacts.map((c) => [c.id, [c.address, c.city, c.state, c.zip].join('|')]))
    const prev = prevAddrRef.current
    prevAddrRef.current = now
    if (!prev) return
    const edited = contacts.filter((c) => prev.has(c.id) && prev.get(c.id) !== now.get(c.id))
    const added = contacts.filter((c) => !prev.has(c.id))
    // Many "new" ids at once = a filter switch or a cloud pull, not a fresh scan.
    const changed = [...edited, ...(added.length <= 3 ? added : [])].slice(0, 10)
    if (!changed.length) return
    const signal = freshAbortRef.current.signal
    void (async () => {
      for (const c of changed) {
        const pin = await resolveSinglePin(c, signal).catch(() => null)
        if (signal.aborted) return
        if (pin) setFreshPins((m) => new Map(m).set(c.id, pin))
      }
    })()
  }, [contacts])
  const freshAbortRef = useRef(new AbortController())
  useEffect(() => {
    const controller = new AbortController()
    freshAbortRef.current = controller
    return () => controller.abort()
  }, [])
  const [loading, setLoading] = useState(true)
  const [refining, setRefining] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null)
  const [selected, setSelected] = useState<CustomerMapPin | null>(null)
  /** A searched town / address with no card of its own ("Go to …"). */
  const [placeFocus, setPlaceFocus] = useState<{ point: { lat: number; lng: number }; label: string } | null>(null)
  /** What the map is pointing at: the selected card, else a searched place. */
  /** A grey "store to visit" pin that was tapped. */
  const [selectedLead, setSelectedLead] = useState<StoreLead | null>(null)
  const focusTarget = useMemo(
    () => (selected
      ? { point: selected.point, label: selected.label, contactId: selected.contactId }
      : selectedLead
        ? { point: { lat: selectedLead.lat, lng: selectedLead.lng }, label: selectedLead.name, contactId: undefined as string | undefined }
        : placeFocus ? { ...placeFocus, contactId: undefined as string | undefined } : null),
    [selected, selectedLead, placeFocus],
  )
  useEffect(() => { if (selected) setSelectedLead(null) }, [selected])
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const detailContactId = useStore((s) => s.detailContactId)
  const setDetailContactId = useStore((s) => s.setDetailContactId)
  const selectedIdRef = useRef<string | null>(null)
  selectedIdRef.current = selected?.contactId ?? null

  // Re-resolve when the contact set or anyone's address changes — not on every
  // store tick (visited flags, etc.) which would abort mid-geocode forever.
  // (Length + first/last id missed edits and new cards added mid-list.)
  const contactKey = useMemo(() => {
    let h = 0
    for (const c of contacts) {
      const s = `${c.id}|${c.address ?? ''}|${c.city ?? ''}|${c.state ?? ''}|${c.zip ?? ''}`
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
    }
    return `${contacts.length}:${h}`
  }, [contacts])
  // Pin spots arriving from another device → redraw with them.
  const [pinCacheVersion, setPinCacheVersion] = useState(0)
  useEffect(() => {
    const bump = () => setPinCacheVersion((v) => v + 1)
    window.addEventListener(PIN_CACHE_EVENT, bump)
    return () => window.removeEventListener(PIN_CACHE_EVENT, bump)
  }, [])

  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts])
  const allStatuses = useCustomStatuses()
  const { chips: statusChips, add: addStatusChip, remove: removeStatusChip } = useMapStatusChips()
  /** Chips whose status still exists (a status deleted elsewhere drops off). */
  const liveChips = useMemo(
    () => statusChips.filter((ch) => allStatuses.some((st) => st.id === ch.id)),
    [statusChips, allStatuses],
  )
  // A layer that's no longer on the bar can't stay selected.
  useEffect(() => {
    const gone = filterParts(filter).filter((f) => f.startsWith('status:') && !liveChips.some((ch) => statusFilter(ch.id) === f))
    if (gone.length) onFilterChange(gone.reduce((f, g) => withoutFilter(f, g), filter))
  }, [filter, liveChips, onFilterChange])
  const matchesFilter = (contactId: string) => {
    const c = contactById.get(contactId)
    return c ? contactMatchesMapFilter(c, filter) : filter === 'all'
  }

  // ── You are here (always on while location is allowed) ──
  const live = useLiveLocation(active)
  /** The "ahead of me" wedge, from where you are now (rounded so GPS jitter doesn't redraw). */
  const liveLat = live.location ? Math.round(live.location.lat * 1000) / 1000 : null
  const liveLng = live.location ? Math.round(live.location.lng * 1000) / 1000 : null
  const liveHeading = live.location?.heading != null ? Math.round(live.location.heading / 10) * 10 : null
  const cone = useMemo<DirectionCone | null>(() => {
    if (!direction || liveLat === null || liveLng === null) return null
    const bearing = direction.bearing ?? liveHeading
    if (bearing === null) return null
    return { center: { lat: liveLat, lng: liveLng }, bearing, halfAngle: direction.halfAngle, radiusMiles: direction.radiusMiles }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direction?.bearing, direction?.halfAngle, direction?.radiusMiles, liveLat, liveLng, liveHeading])

  // Search never hides pins — it lists matches to jump to. Only the
  // layer chips (Customers, Goods shown, added statuses…) filter what's drawn.
  const visible = useMemo(
    () => pins.filter((p) => {
      // Heading east? Only what's ahead is drawn (route stops always stay).
      if (cone && !inDirectionCone(p.point, cone) && !highlightIds?.has(p.contactId)) return false
      if (filter === 'all') return true
      const c = contactById.get(p.contactId)
      return c ? contactMatchesMapFilter(c, filter) : false
    }),
    [pins, filter, contactById, cone, highlightIds],
  )

  const pinById = useMemo(() => new Map(pins.map((p) => [p.contactId, p])), [pins])

  /** Every contact is searchable — placed on the map yet or not. */
  const searchHits = useMemo(() => {
    const q = query.trim()
    if (q.length < 2) return []
    return contacts
      .map((contact) => ({ contact, score: contactSearchScore(q, contact) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score
        || (a.contact.company || a.contact.name || '').localeCompare(b.contact.company || b.contact.name || ''))
      // Only results close to the best one — no loosely related filler.
      .filter((row, _i, all) => row.score >= all[0].score * 0.6)
      .slice(0, 8)
      .map((row) => row.contact)
  }, [query, contacts])

  const [searchBusy, setSearchBusy] = useState('')
  const [searchNote, setSearchNote] = useState('')
  useEffect(() => { setSearchNote('') }, [query])

  // Counts come from the cards themselves — the same rule as Stats
  // (customer = "Current Customer" on) — not from how many pins have been
  // placed so far, which is why the map said 100 while Stats said 103.
  const counts = useMemo(() => {
    let customer = 0
    let prospect = 0
    let goods = 0
    let goodsCustomers = 0
    const byStatus = new Map<string, number>()
    for (const c of contacts) {
      if (c.is_customer) customer++
      else prospect++
      if (c.visited) {
        goods++
        if (c.is_customer) goodsCustomers++
      }
      for (const id of c.custom_statuses ?? []) byStatus.set(id, (byStatus.get(id) ?? 0) + 1)
    }
    let exact = 0
    for (const p of pins) if (!p.approximate) exact++
    // Three groups that never overlap: customer + shownGoods + notShown = all.
    const shownGoods = goods - goodsCustomers
    return { customer, shownGoods, notShown: prospect - shownGoods, byStatus, all: contacts.length, exact, placed: pins.length }
  }, [contacts, pins])

  /** Cards that have no pin yet (no usable address, or it couldn't be found). */
  const unplaced = useMemo(() => {
    const placed = new Set(pins.map((p) => p.contactId))
    return contacts.filter((c) => !placed.has(c.id))
  }, [contacts, pins])
  const [showUnplaced, setShowUnplaced] = useState(false)

  // ── Stores to visit (every jewelry store in a state, minus your cards) ──
  const allContacts = useStore((s) => s.contacts)
  const lastScanner = useStore((s) => s.lastScanner)
  const setPendingLead = useStore((s) => s.setPendingLead)
  const setActiveScreen = useStore((s) => s.setActiveScreen)
  const setEditModal = useStore((s) => s.setEditModal)
  const showToast = useStore((s) => s.showToast)
  const mapsApiKey = useStore((s) => s.mapsApiKey)
  const hasMapsKey = useMemo(() => mapsKeyAvailable() || Boolean(mapsApiKey.trim()), [mapsApiKey])
  const leadUser = useLeadUserState()
  const placesUsage = useGoogleUsage()
  // Grey pins show by default whenever a state has been searched (any device).
  const [showLeads, setShowLeads] = useState(() => localStorage.getItem('cs_trip_show_leads_v1') !== '0')
  /** Grey dots draw on "All" and on the "Stores to visit" chip — not under Customers, Goods shown, … */
  const leadsShown = showLeads && (filter === 'all' || hasFilter(filter, 'leads'))
  const [leadsOpen, setLeadsOpen] = useState(false)
  const [leadState, setLeadState] = useState(() => (
    localStorage.getItem('cs_trip_leads_state_v1') || normalizeStateValue(boundaryFilter.state) || 'NJ'
  ))
  const [leadData, setLeadData] = useState<LoadedStateLeads | null>(null)
  const [leadBusy, setLeadBusy] = useState<{ source: LeadSource; progress?: FetchProgress } | null>(null)
  const [leadError, setLeadError] = useState('')
  const leadAbortRef = useRef<AbortController | null>(null)
  /** What the last search run did — shown in the strip so every tap gets an answer. */
  const [leadRunNote, setLeadRunNote] = useState<LeadRunNote | null>(null)
  useEffect(() => { setLeadRunNote(null) }, [leadState])
  useEffect(() => {
    try { localStorage.setItem('cs_trip_show_leads_v1', showLeads ? '1' : '0') } catch { /* ignore */ }
  }, [showLeads])
  useEffect(() => {
    let cancelled = false
    try { localStorage.setItem('cs_trip_leads_state_v1', leadState) } catch { /* ignore */ }
    setLeadError('')
    void (async () => {
      const local = await loadStateLeads(leadState)
      if (cancelled) return
      setLeadData(local)
      // Another device may have searched further — take its results.
      const newer = await syncStateLeadsFromCloud(leadState).catch(() => null)
      if (!cancelled && newer && !leadAbortRef.current) setLeadData(newer)
    })()
    return () => { cancelled = true }
  }, [leadState])
  useEffect(() => () => leadAbortRef.current?.abort(), [])

  const pointByContact = useMemo(() => new Map(pins.map((p) => [p.contactId, p.point])), [pins])
  // Match against every card (not just this scanner filter) — a store SG
  // already scanned isn't "left to visit" for AG either.
  const coverIndex = useMemo(
    () => buildCoverIndex(allContacts, pointByContact, leadUser.links),
    [allContacts, pointByContact, leadUser.links],
  )
  const leadStats = useMemo<LeadStats | null>(() => {
    if (!leadData) return null
    let covered = 0
    let closed = 0
    let dismissed = 0
    const left: StoreLead[] = []
    for (const l of leadData.leads) {
      if (coverIndex.match(l)) { covered++; continue }
      if (leadUser.dismissed[l.id]) { dismissed++; continue }
      if (l.closed === 'permanent') { closed++; continue }
      left.push(l)
    }
    return { total: leadData.leads.length, covered, closed, dismissed, chains: leadData.chains, left }
  }, [leadData, coverIndex, leadUser.dismissed])
  /** What the grey dots show: every searched state, or one of them. Separate from the search state. */
  const [leadView, setLeadView] = useState(() => localStorage.getItem('cs_trip_leads_view_v1') || 'ALL')
  useEffect(() => {
    try { localStorage.setItem('cs_trip_leads_view_v1', leadView) } catch { /* ignore */ }
  }, [leadView])
  const [searchedStates, setSearchedStates] = useState<string[]>([])
  const [otherStateLeads, setOtherStateLeads] = useState<Map<string, StoreLead[]>>(() => new Map())
  const leadDataStamp = `${leadData?.state ?? ''}|${leadData?.leads.length ?? 0}`
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const states = await listSearchedStates().catch(() => [] as string[])
      if (cancelled) return
      setSearchedStates(states)
      const need = leadView === 'ALL' ? states : [leadView]
      const next = new Map<string, StoreLead[]>()
      for (const st of need) {
        if (st === leadState) continue
        const data = await loadStateLeads(st)
        next.set(st, data?.leads ?? [])
      }
      if (!cancelled) setOtherStateLeads(next)
    })()
    return () => { cancelled = true }
  }, [leadView, leadState, leadDataStamp])
  // A view state that no longer exists falls back to all.
  useEffect(() => {
    if (leadView !== 'ALL' && searchedStates.length && !searchedStates.includes(leadView)) setLeadView('ALL')
  }, [leadView, searchedStates])

  // Picking a state zooms the map to its grey stores.
  const [viewFitToken, setViewFitToken] = useState(0)
  /** Grey dots for the chosen view, minus covered / hidden / closed. */
  const viewLeadsLeft = useMemo<StoreLead[] | undefined>(() => {
    const states = leadView === 'ALL' ? [...new Set([...searchedStates, ...(leadData ? [leadState] : [])])] : [leadView]
    const raw: StoreLead[] = []
    for (const st of states) {
      const list = st === leadState ? leadData?.leads : otherStateLeads.get(st)
      if (list) raw.push(...list)
    }
    if (!raw.length && !leadData) return undefined
    const seen = new Set<string>()
    return raw.filter((l) => {
      if (seen.has(l.id)) return false
      seen.add(l.id)
      return !coverIndex.match(l) && !leadUser.dismissed[l.id] && l.closed !== 'permanent'
    })
  }, [leadView, searchedStates, leadState, leadData, otherStateLeads, coverIndex, leadUser.dismissed])
  const leadsLeft = viewLeadsLeft
  useEffect(() => {
    if (!viewFitToken || !leadsLeft?.length) return
    // Wait until the picked state's stores are the ones loaded.
    if (leadView !== 'ALL' && !leadsLeft.some((l) => normalizeStateValue(l.state) === leadView)) return
    const b = L.latLngBounds(leadsLeft.map((l) => [l.lat, l.lng] as [number, number]))
    if (b.isValid()) mapRef.current?.fitBounds(b.pad(0.06), { maxZoom: 11, animate: true })
    // Once per pick, after that state's stores have loaded.
    setViewFitToken(0)
  }, [viewFitToken, leadsLeft, leadView])
  // A store that just got its card drops off the map, so close its sheet.
  useEffect(() => {
    if (selectedLead && leadsLeft && !leadsLeft.some((l) => l.id === selectedLead.id)) setSelectedLead(null)
  }, [leadsLeft, selectedLead])

  /** Stores to visit whose name / town matches the search (forgiving of spacing, "&" and typos). */
  const leadHits = useMemo(() => {
    const q = query.trim()
    if (q.length < 2 || !leadsLeft?.length) return []
    const digits = q.replace(/\D/g, '')
    const phoneSearch = digits.length >= 4 && digits.length >= q.replace(/[\s()+.-]/g, '').length - 1
    const scored: Array<{ lead: StoreLead; score: number }> = []
    for (const l of leadsLeft) {
      let score = phoneSearch && (l.phone ?? '').replace(/\D/g, '').includes(digits) ? 100 : 0
      if (!score) {
        score = fuzzyScore(q, [
          { text: l.name, weight: 100 },
          { text: l.city, weight: 80 },
          { text: l.fullAddress, weight: 60 },
          { text: l.zip, weight: 60 },
        ])
      }
      if (score > 0) scored.push({ lead: l, score })
    }
    scored.sort((a, b) => b.score - a.score || (b.lead.reviews ?? 0) - (a.lead.reviews ?? 0))
    const top = scored[0]?.score ?? 0
    return scored
      .filter((x) => x.score >= top * 0.6)
      .slice(0, 8)
      .map((x) => x.lead)
  }, [query, leadsLeft])

  const runLeadFetch = async (source: LeadSource, fresh = false) => {
    const g = leadData?.google
    if (source === 'google' && g && (fresh || g.complete)) {
      const ok = window.confirm(
        `Start ${leadState} over from scratch? That throws away the saved search and uses about ${Math.max(g.calls, 100)} Google searches again.`
          + '\n\nStores you already have stay hidden either way.',
      )
      if (!ok) return
      fresh = true
    }
    const left = googleCallsLeft('searches')
    if (source === 'google' && left <= 0) {
      setLeadError('This month\'s free Google searches are used up — searching is locked until the 1st so nothing is ever charged. Everything found so far is saved.')
      return
    }
    leadAbortRef.current?.abort()
    const controller = new AbortController()
    leadAbortRef.current = controller
    setLeadError('')
    setLeadRunNote(null)
    setLeadBusy({ source })
    try {
      const next = source === 'google'
        ? await fetchGoogleLeads(leadState, {
            fresh,
            signal: controller.signal,
            maxCalls: Math.min(600, left),
            onProgress: (progress) => setLeadBusy({ source, progress }),
          })
        : await fetchOsmLeads(leadState, controller.signal)
      setLeadData(next)
      setShowLeads(true)
      if (source === 'google') {
        // Say exactly what this run did — a run that changes nothing must not look like a dead button.
        const ng = next.google
        const searched = Math.max(0, (ng?.calls ?? 0) - (fresh ? 0 : g?.calls ?? 0))
        const added = Math.max(0, (ng?.count ?? 0) - (fresh ? 0 : g?.count ?? 0))
        const stateName = CODE_TO_NAME[leadState] ?? leadState
        let note: LeadRunNote
        if (ng?.complete) {
          note = { tone: 'done', text: `✓ ${stateName} is fully searched — ${ng.count} stores in total. Pick another state to keep going.` }
        } else if (ng?.lastError) {
          note = { tone: 'error', text: `Stopped after ${searched} searches (${added} new stores): ${ng.lastError}` }
        } else if (controller.signal.aborted) {
          note = { tone: 'info', text: `Stopped — ${searched} searches, ${added} new stores. Everything is saved; Continue carries on.` }
        } else if (googleCallsLeft('searches') <= 0) {
          note = { tone: 'error', text: `Free searches for this month used up (${searched} this run, ${added} new stores). Continue next month — still free.` }
        } else {
          note = { tone: 'info', text: `This run: ${searched} searches → ${added} new stores. ${ng?.pending ?? 0} map squares left — tap Continue.` }
        }
        setLeadRunNote(note)
        showToast(note.text, 5000)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err)
        setLeadError(msg)
        setLeadRunNote({ tone: 'error', text: msg })
        showToast(msg, 6000)
      }
    } finally {
      if (leadAbortRef.current === controller) {
        leadAbortRef.current = null
        setLeadBusy(null)
      }
    }
  }

  const leaveMapFor = () => {
    setSelectedLead(null)
    if (expanded) onToggleExpand()
  }
  const scanLead = (lead: StoreLead) => {
    leaveMapFor()
    setPendingLead(lead)
    setActiveScreen('scan')
  }
  const addLeadWithoutCard = (lead: StoreLead) => {
    const card = leadToContact(lead, lastScanner || 'AG')
    // Linked now; ignored if the edit is cancelled (no card with that id).
    linkLeadToContact(lead.id, card.id)
    leaveMapFor()
    setEditModal({ contact: card, isNew: true })
  }

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setRefining(false)
    setError('')
    fittedRef.current = false

    void (async () => {
      try {
        await resolveCustomerMapPins(contactsRef.current, controller.signal, {
          onProgress: (done, total, label) => setProgress({ done, total, label }),
          onUpdate: (next) => {
            if (controller.signal.aborted) return
            setPins(next)
            setLoading(false)
            setRefining(true)
          },
        })
        if (controller.signal.aborted) return
        setRefining(false)
        setProgress(null)
      } catch (err) {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : 'Could not build the map')
        setLoading(false)
        setRefining(false)
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
          setRefining(false)
          setProgress(null)
        }
      }
    })()

    return () => controller.abort()
  }, [contactKey, pinCacheVersion])

  useEffect(() => {
    if (!pins.length && !loading) {
      setError('No contacts have an address we can place on the map.')
    } else if (pins.length) {
      setError('')
    }
  }, [pins.length, loading])

  useEffect(() => {
    if (!mapEl.current || mapRef.current) return
    // A fingertip moves a few px during a tap; Leaflet's default (3 px) turned
    // those taps into tiny drags and swallowed them.
    if (COARSE_POINTER) (L.Draggable.prototype as unknown as { options: { clickTolerance: number } }).options.clickTolerance = 10
    // Zoom control bottom-right on all sizes — pinch alone was unreliable inside
    // the nested Trips scroll/overflow layout.
    const map = L.map(mapEl.current, {
      zoomControl: false,
      attributionControl: true,
      dragging: true,
      touchZoom: true,
      scrollWheelZoom: true,
      doubleClickZoom: true,
      boxZoom: true,
      keyboard: true,
      bounceAtZoomLimits: false,
      // Prefer canvas markers under the hood for smoother pan/zoom with hundreds of pins.
      preferCanvas: true,
    }).setView([39.5, -98.35], 4)

    baseLayersRef.current = createBaseLayers(baseKindRef.current)
    baseLayersRef.current.forEach((layer) => layer.addTo(map))

    // Track gestures so pin/route redraws never yank the camera mid-pinch.
    const markInteract = () => { userInteractingRef.current = true }
    const clearInteract = () => {
      window.setTimeout(() => { userInteractingRef.current = false }, 400)
    }
    map.on('zoomstart', markInteract)
    map.on('movestart', markInteract)
    map.on('dragstart', markInteract)
    map.on('zoomend', clearInteract)
    const onZoom = () => setZoom(map.getZoom())
    map.on('zoomend', onZoom)
    onZoom()
    map.on('moveend', clearInteract)
    // Every tap / click on the map picks the pin nearest the finger.
    const onMapTap = (e: L.LeafletMouseEvent) => tapRef.current(e)
    map.on('click', onMapTap)

    // Store-to-visit pins: SVG in their own pane just above the card pins'
    // canvas. (Under it they couldn't be hovered or tapped — a canvas eats
    // every mouse event over the whole map.) SVG only catches events on the
    // dots themselves, so card pins underneath still work.
    map.createPane('csLeads').style.zIndex = '450'
    leadRendererRef.current = L.svg({ pane: 'csLeads' })
    leadLayerRef.current = L.layerGroup().addTo(map)
    layerRef.current = L.layerGroup().addTo(map)
    routeLayerRef.current = L.layerGroup().addTo(map)
    boundaryLayerRef.current = L.layerGroup().addTo(map)
    homeLayerRef.current = L.layerGroup().addTo(map)
    meLayerRef.current = L.layerGroup().addTo(map)
    focusLayerRef.current = L.layerGroup().addTo(map)
    mapRef.current = map

    zoomCtrlRef.current = L.control.zoom({ position: 'bottomright' })
    zoomCtrlRef.current.addTo(map)

    const t = window.setTimeout(() => map.invalidateSize({ pan: false }), 80)
    return () => {
      window.clearTimeout(t)
      map.off('zoomstart', markInteract)
      map.off('movestart', markInteract)
      map.off('dragstart', markInteract)
      map.off('zoomend', clearInteract)
      map.off('zoomend', onZoom)
      map.off('moveend', clearInteract)
      map.off('click', onMapTap)
      map.remove()
      mapRef.current = null
      layerRef.current = null
      leadLayerRef.current = null
      leadRendererRef.current = null
      routeLayerRef.current = null
      boundaryLayerRef.current = null
      homeLayerRef.current = null
      meLayerRef.current = null
      coneLayerRef.current = null
      focusLayerRef.current = null
      meMarkerRef.current = null
      meCircleRef.current = null
      zoomCtrlRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    // Always keep +/- visible — compact phones still need a reliable zoom UI.
    if (!zoomCtrlRef.current) {
      zoomCtrlRef.current = L.control.zoom({ position: 'bottomright' })
      zoomCtrlRef.current.addTo(map)
    }
  }, [compact, active])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const t = window.setTimeout(() => map.invalidateSize({ pan: false }), 180)
    return () => window.clearTimeout(t)
  }, [expanded, fill, active, compact, detailContactId, mapOnly, isPhoneLandscape])

  // Any size change (menu folding away, card panel opening) → redraw tiles to fit.
  useEffect(() => {
    const el = mapEl.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let t = 0
    const ro = new ResizeObserver(() => {
      window.clearTimeout(t)
      t = window.setTimeout(() => mapRef.current?.invalidateSize({ pan: false }), 60)
    })
    ro.observe(el)
    return () => { ro.disconnect(); window.clearTimeout(t) }
  }, [])

  const focusId = focusTarget?.contactId

  const dayColorByContact = useMemo(() => {
    const map = new Map<string, { dayIndex: number; color: string; label: string }>()
    for (const day of dayRoutes) {
      const color = TRIP_DAY_COLORS[(day.dayIndex - 1) % TRIP_DAY_COLORS.length]
      for (const id of day.contactIds) {
        if (!map.has(id)) map.set(id, { dayIndex: day.dayIndex, color, label: day.label })
      }
    }
    return map
  }, [dayRoutes])

  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return

    layer.clearLayers()
    if (!visible.length) return

    const viaSet = new Set([
      ...(routeMarks?.viaIds ?? []),
      ...(selectedStopIds ? [...selectedStopIds] : []),
    ])
    const bounds = L.latLngBounds([])
    let focusMarker: L.CircleMarker | null = null
    for (const pin of visible) {
      const isStart = routeMarks?.startId === pin.contactId
      const isEnd = routeMarks?.endId === pin.contactId
      const isVia = viaSet.has(pin.contactId)
      const highlighted = highlightIds?.has(pin.contactId)
      const dayMeta = dayColorByContact.get(pin.contactId)
      const ring = isStart
        ? START_COLOR
        : isEnd
          ? END_COLOR
          : isVia
            ? VIA_COLOR
            : dayMeta
              ? dayMeta.color
              : highlighted
                ? HIGHLIGHT_COLOR
                : '#fff'
      const fill = dayMeta
        ? dayMeta.color
        : mapPinColor(contactById.get(pin.contactId), filter, liveChips)
      // The focused card is drawn bigger with a red ring; the others stay
      // fully solid (no fading).
      const isFocus = focusId === pin.contactId
      const special = isStart || isEnd || isVia || dayMeta || highlighted
      // Solid pins with a white ring and a dark edge + shadow (cs-map-pin) so
      // they stand out on both street and satellite maps, at every zoom.
      const grow = zoom >= 15 ? 4 : zoom >= 12 ? 2 : zoom >= 9 ? 1 : 0
      const marker = L.circleMarker([pin.point.lat, pin.point.lng], {
        radius: (isFocus ? 11 : special ? 10 : pin.kind === 'customer' ? 8 : 7) + grow,
        color: isFocus ? '#ff3b30' : ring,
        weight: isFocus ? 3 : special ? 3 : 2,
        opacity: 1,
        fillColor: fill,
        fillOpacity: 1,
        className: 'cs-map-pin',
        // Touch: the map's nearest-pin tap handler does the picking.
        interactive: !COARSE_POINTER,
      })
      const tip = isStart
        ? `START · ${pin.label}`
        : isEnd
          ? `END · ${pin.label}`
          : isVia
            ? `PICKED · ${pin.label}`
            : dayMeta
              ? `Day ${dayMeta.dayIndex} · ${pin.label}`
              : pin.label
      marker.bindTooltip(tip, { direction: 'top', opacity: 0.95 })
      marker.addTo(layer)
      if (isFocus) focusMarker = marker
      bounds.extend([pin.point.lat, pin.point.lng])
    }
    // The picked pin sits on top of its neighbours instead of fading them.
    focusMarker?.bringToFront()

    // Fit once when pins first appear — never again while refining or toggling
    // highlights (that was yanking the camera mid-zoom).
    if (bounds.isValid() && !fittedRef.current && !userInteractingRef.current) {
      map.fitBounds(bounds.pad(0.12), { maxZoom: 11, animate: false })
      fittedRef.current = true
    }
  }, [visible, highlightIds, routeMarks, selectedStopIds, dayColorByContact, contactById, filter, liveChips, focusId, zoom])

  // Grey pins: stores in the chosen state that aren't in your cards yet.
  useEffect(() => {
    const layer = leadLayerRef.current
    if (!layer) return
    layer.clearLayers()
    if (!leadsShown || !leadsLeft?.length) return
    const grow = zoom >= 15 ? 3 : zoom >= 12 ? 2 : zoom >= 9 ? 1 : 0
    let leadFocus: L.CircleMarker | null = null
    for (const lead of leadsLeft) {
      const isFocus = selectedLead?.id === lead.id
      const onRoute = dayColorByContact.get(`lead:${lead.id}`)
      if (cone && !onRoute && !isFocus && !inDirectionCone(lead, cone)) continue
      // "Not for me": stays on the map, faded and crossed out.
      const skipped = isLeadSkipped(leadUser, lead.id)
      const marker = L.circleMarker([lead.lat, lead.lng], {
        renderer: leadRendererRef.current ?? undefined,
        radius: (isFocus ? 10 : onRoute ? 8 : 6) + grow,
        color: isFocus ? '#ff3b30' : '#fff',
        weight: isFocus ? 3 : onRoute ? 2.5 : 1.5,
        opacity: 1,
        fillColor: isFocus ? '#ff3b30' : onRoute ? onRoute.color : skipped ? '#c7c7cc' : LEAD_COLOR,
        fillOpacity: skipped ? 0.6 : lead.closed ? 0.5 : 0.95,
        interactive: !COARSE_POINTER,
      })
      if (skipped) {
        const size = 2 * ((isFocus ? 10 : 6) + grow) + 4
        L.marker([lead.lat, lead.lng], {
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            className: '',
            iconSize: [size, size],
            iconAnchor: [size / 2, size / 2],
            html: `<svg width="${size}" height="${size}" viewBox="0 0 10 10" style="display:block;pointer-events:none"><path d="M2 2 L8 8 M8 2 L2 8" stroke="#d70015" stroke-width="1.6" stroke-linecap="round"/></svg>`,
          }),
        }).addTo(layer)
      }
      const rating = typeof lead.rating === 'number'
        ? `<div style="color:#b26b00;font-weight:700">★ ${lead.rating.toFixed(1)}${lead.reviews ? ` · ${lead.reviews} reviews` : ''}</div>`
        : ''
      const where = lead.city || lead.address
      marker.bindTooltip(
        `<div style="font-weight:800">${escapeHtml(lead.name)}</div>${rating}`
          + (skipped
            ? `<div style="color:#d70015;font-weight:700">✕ Not for me${where ? ` · ${escapeHtml(where)}` : ''}</div>`
            : `<div style="color:#666">Not visited yet${where ? ` · ${escapeHtml(where)}` : ''}</div>`)
          + '<div style="color:#888;font-size:11px">Click for photos, hours & actions</div>',
        { direction: 'top', opacity: 0.97, offset: [0, -4] },
      )
      marker.on('mouseover', () => marker.setStyle({ weight: 3, color: isFocus ? '#ff3b30' : '#111' }))
      marker.on('mouseout', () => marker.setStyle({ weight: isFocus ? 3 : 1.5, color: isFocus ? '#ff3b30' : '#fff' }))
      marker.addTo(layer)
      if (isFocus) leadFocus = marker
    }
    leadFocus?.bringToFront()
  }, [leadsShown, leadsLeft, zoom, selectedLead, cone, dayColorByContact, leadUser])

  // Big pulsing pin + name on the focused spot, above everything else.
  useEffect(() => {
    const layer = focusLayerRef.current
    if (!layer) return
    layer.clearLayers()
    if (!focusTarget) return
    ensureFocusPulseStyle()
    const icon = L.divIcon({
      className: '',
      iconSize: [44, 56],
      iconAnchor: [22, 50],
      html: `
        <div style="position:relative;width:44px;height:56px;pointer-events:none">
          <span class="cs-focus-pulse" style="position:absolute;left:7px;top:35px;width:30px;height:30px;border-radius:50%;background:rgba(255,59,48,.35)"></span>
          <svg width="44" height="50" viewBox="0 0 24 28" style="position:absolute;left:0;top:0;filter:drop-shadow(0 2px 4px rgba(0,0,0,.45))">
            <path d="M12 1C6.5 1 2 5.3 2 10.7 2 18 12 27 12 27s10-9 10-16.3C22 5.3 17.5 1 12 1z" fill="#ff3b30" stroke="#fff" stroke-width="1.6"/>
            <circle cx="12" cy="10.5" r="3.8" fill="#fff"/>
          </svg>
        </div>`,
    })
    const marker = L.marker([focusTarget.point.lat, focusTarget.point.lng], {
      icon, interactive: false, keyboard: false, zIndexOffset: 2000,
    })
    marker.bindTooltip(focusTarget.label, {
      permanent: true, direction: 'top', offset: [0, -52], opacity: 0.97, className: 'cs-focus-label',
    })
    marker.addTo(layer)
  }, [focusTarget])

  // The "ahead of me" wedge, drawn from your live position out to the miles.
  const coneLayerRef = useRef<L.LayerGroup | null>(null)
  const coneFitRef = useRef('')
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!coneLayerRef.current) coneLayerRef.current = L.layerGroup().addTo(map)
    const layer = coneLayerRef.current
    layer.clearLayers()
    if (!cone) { coneFitRef.current = ''; return }
    const { center, bearing, halfAngle, radiusMiles } = cone
    const ring: L.LatLngExpression[] = [[center.lat, center.lng]]
    const steps = 28
    for (let i = 0; i <= steps; i++) {
      const deg = bearing - halfAngle + (2 * halfAngle * i) / steps
      const rad = (deg * Math.PI) / 180
      const dLat = (radiusMiles / 69) * Math.cos(rad)
      const dLng = (radiusMiles / (69 * Math.cos((center.lat * Math.PI) / 180))) * Math.sin(rad)
      ring.push([center.lat + dLat, center.lng + dLng])
    }
    const poly = L.polygon(ring, {
      color: '#0a84ff', weight: 1.5, opacity: 0.7, fillColor: '#0a84ff', fillOpacity: 0.07,
      dashArray: '6 6', interactive: false,
    }).addTo(layer)
    const key = `${bearing}|${radiusMiles}`
    if (key !== coneFitRef.current && !userInteractingRef.current) {
      coneFitRef.current = key
      map.fitBounds(poly.getBounds().pad(0.08), { animate: true })
    }
  }, [cone])

  // Trip deleted: close any open sheet and show the whole map again.
  useEffect(() => {
    if (!fitAllToken) return
    setSelected(null)
    setSelectedLead(null)
    const map = mapRef.current
    if (!map) return
    const b = L.latLngBounds([])
    for (const p of pins) b.extend([p.point.lat, p.point.lng])
    if (b.isValid()) map.fitBounds(b.pad(0.08), { maxZoom: 11, animate: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitAllToken])

  // A Google stop was tapped in the trip list: open its store card.
  const pendingLeadRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusLeadRequest) return
    const hit = leadsLeft?.find((l) => l.id === focusLeadRequest.id)
    if (hit) {
      pendingLeadRef.current = null
      setSelected(null)
      setSelectedLead(hit)
      mapRef.current?.flyTo([hit.lat, hit.lng], Math.max(mapRef.current.getZoom(), 15), { duration: 0.6 })
      return
    }
    pendingLeadRef.current = focusLeadRequest.id
    // Not in the states being shown — show all searched states so it appears.
    if (leadView !== 'ALL') setLeadView('ALL')
    setShowLeads(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLeadRequest?.n])
  useEffect(() => {
    const id = pendingLeadRef.current
    if (!id || !leadsLeft) return
    const hit = leadsLeft.find((l) => l.id === id)
    if (!hit) return
    pendingLeadRef.current = null
    setSelected(null)
    setSelectedLead(hit)
    mapRef.current?.flyTo([hit.lat, hit.lng], Math.max(mapRef.current.getZoom(), 15), { duration: 0.6 })
  }, [leadsLeft])

  // Draw colored day paths once pins exist (order follows itinerary stop list).
  useEffect(() => {
    const map = mapRef.current
    const routeLayer = routeLayerRef.current
    if (!map || !routeLayer) return
    routeLayer.clearLayers()
    if (!dayRoutes.length) {
      routeFitKeyRef.current = ''
      return
    }

    const byId = new Map(pins.map((p) => [p.contactId, p]))
    const routeBounds = L.latLngBounds([])
    let drew = false
    let prevDayLast: L.LatLngExpression | null = null

    for (const day of dayRoutes) {
      const color = TRIP_DAY_COLORS[(day.dayIndex - 1) % TRIP_DAY_COLORS.length]
      const pts: L.LatLngExpression[] = []
      // Day 1: include Home / Start so the trail visibly leaves from there.
      if (day.fromPoint) {
        pts.push([day.fromPoint.lat, day.fromPoint.lng])
        routeBounds.extend([day.fromPoint.lat, day.fromPoint.lng])
      }
      for (const id of day.contactIds) {
        const extra = day.extraStops?.[id]
        const pt = byId.get(id)?.point ?? extra
        if (!pt) continue
        pts.push([pt.lat, pt.lng])
        routeBounds.extend([pt.lat, pt.lng])
        if (extra) {
          // Google store on the route — not one of your card pins, so draw it here.
          L.circleMarker([extra.lat, extra.lng], {
            radius: 7, color: '#fff', weight: 2.5, fillColor: color, fillOpacity: 1, interactive: true,
          }).bindTooltip(`${escapeHtml(extra.label)} · Google store, not visited yet`, { direction: 'top' }).addTo(routeLayer)
        }
      }
      if (!pts.length) continue

      const stopPts = day.fromPoint ? pts.slice(1) : pts

      // Dashed link from yesterday's last stop → today's first (whole trip connected).
      // Skip when today already draws from an explicit start (Home) at pts[0].
      if (prevDayLast && stopPts[0] && !day.fromPoint) {
        L.polyline([prevDayLast, stopPts[0]], {
          color: '#8e8e93',
          weight: 3,
          opacity: 0.55,
          dashArray: '8 10',
          lineJoin: 'round',
        }).bindTooltip('Overnight → next day', { sticky: true }).addTo(routeLayer)
        drew = true
      }

      if (pts.length >= 2) {
        drew = true
        L.polyline(pts, {
          color,
          weight: 4,
          opacity: 0.85,
          lineJoin: 'round',
        }).bindTooltip(day.label || `Day ${day.dayIndex}`, { sticky: true }).addTo(routeLayer)
      } else {
        drew = true
      }

      // D# sits on the first shop stop (not on the home icon).
      const firstStop = (stopPts[0] ?? pts[0]) as [number, number]
      L.marker(firstStop, {
        interactive: false,
        icon: L.divIcon({
          className: '',
          html: `<div style="
            background:${color};color:#fff;font:800 10px/1 system-ui,sans-serif;
            padding:4px 6px;border-radius:8px;border:1.5px solid #fff;
            box-shadow:0 2px 8px rgba(0,0,0,.35);white-space:nowrap;
          ">D${day.dayIndex}</div>`,
          iconSize: [28, 18],
          iconAnchor: [14, 22],
        }),
      }).addTo(routeLayer)

      prevDayLast = pts[pts.length - 1]
    }

    // Fit only when a *new* itinerary is built (token change) — never on
    // reorder / add / delete so the live trail updates in place.
    const token = routeFitToken || ''
    if (
      drew
      && routeBounds.isValid()
      && token
      && token !== routeFitKeyRef.current
      && !userInteractingRef.current
    ) {
      routeFitKeyRef.current = token
      map.fitBounds(routeBounds.pad(0.18), { maxZoom: 11, animate: true })
    }
  }, [dayRoutes, pins, routeFitToken])

  // Highlight the selected state / city / area as a map outline.
  useEffect(() => {
    const map = mapRef.current
    const layer = boundaryLayerRef.current
    if (!map || !layer) return

    let cancelled = false
    const key = `${boundaryFilter.state}|${boundaryFilter.city}|${boundaryFilter.area}`

    ;(async () => {
      layer.clearLayers()
      if (!boundaryFilter.state && !boundaryFilter.city && !boundaryFilter.area) {
        boundaryFitKeyRef.current = ''
        return
      }

      const pinById = new Map(pins.map((p) => [p.contactId, p]))
      const layers = await buildBoundaryLayers(
        boundaryFilter,
        contacts,
        (c) => {
          const pin = pinById.get(c.id)
          return pin ? pin.point : null
        },
      )
      if (cancelled) return

      const bounds = L.latLngBounds([])
      for (const item of layers) {
        const isPrimary = item.tone === 'primary'
        const geo = L.geoJSON(item.geojson as GeoJSON.GeoJsonObject, {
          // Outline only — never steal taps from shop pins underneath.
          interactive: false,
          style: {
            color: isPrimary ? '#ff3b30' : '#007aff',
            weight: isPrimary ? 3.5 : 2,
            opacity: isPrimary ? 0.95 : 0.55,
            fillColor: isPrimary ? '#ff3b30' : '#007aff',
            fillOpacity: isPrimary ? 0.08 : 0.04,
            dashArray: isPrimary ? undefined : '6 8',
          },
        })
        geo.addTo(layer)
        try {
          const b = geo.getBounds()
          if (b.isValid()) bounds.extend(b)
        } catch {
          /* ignore empty */
        }
      }

      if (
        bounds.isValid()
        && key
        && key !== boundaryFitKeyRef.current
        && !userInteractingRef.current
      ) {
        boundaryFitKeyRef.current = key
        map.fitBounds(bounds.pad(0.18), { maxZoom: 10, animate: true })
      }
    })()

    return () => { cancelled = true }
  }, [boundaryFilter.state, boundaryFilter.city, boundaryFilter.area, contacts, pins])

  // Home icon — fixed screen size at every zoom so the base is always obvious.
  useEffect(() => {
    const map = mapRef.current
    const layer = homeLayerRef.current
    if (!map || !layer) return

    let cancelled = false
    layer.clearLayers()

    const label = (homePlace?.label || '').trim()
    if (!label && !homePlace?.point) return

    ;(async () => {
      let point = homePlace?.point ?? null
      if (!point && label) {
        const hit = await geocodeAddressPrecise(label)
        point = hit?.point ?? null
        if (hit && !cancelled) onHomeResolvedRef.current?.(hit.point, hit.source)
      }
      if (cancelled || !point) return

      const icon = L.divIcon({
        className: 'trip-home-marker',
        html: `<div style="
          width:28px;height:28px;border-radius:50%;
          background:#007aff;border:2.5px solid #fff;
          box-shadow:0 2px 10px rgba(0,0,0,.4);
          display:flex;align-items:center;justify-content:center;
        ">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24"
            fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"
            aria-hidden="true">
            <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/>
            <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
          </svg>
        </div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      })

      // Tap for details; drag to drop it on the exact house.
      const marker = L.marker([point.lat, point.lng], {
        icon,
        interactive: true,
        draggable: true,
        autoPan: true,
        keyboard: false,
        zIndexOffset: 800,
      })
      marker.bindTooltip(label ? `Home · ${label}` : 'Home', {
        direction: 'top',
        opacity: 0.95,
        offset: [0, -12],
      })
      const popup = document.createElement('div')
      popup.style.cssText = 'font:13px/1.4 -apple-system,system-ui,sans-serif;min-width:190px;'
      const title = document.createElement('div')
      title.style.cssText = 'font-weight:800;margin-bottom:2px;'
      title.textContent = 'Home'
      const addr = document.createElement('div')
      addr.style.cssText = 'color:#555;margin-bottom:6px;'
      addr.textContent = label || 'No address saved'
      const hint = document.createElement('div')
      hint.style.cssText = 'color:#777;font-size:12px;margin-bottom:8px;'
      hint.textContent = 'Not on your house? Drag this pin to the exact spot.'
      const edit = document.createElement('button')
      edit.type = 'button'
      edit.textContent = 'Edit address'
      edit.style.cssText = 'border:none;background:#007aff;color:#fff;border-radius:8px;padding:6px 10px;font-weight:700;cursor:pointer;'
      edit.onclick = () => { map.closePopup(); onEditHomeRef.current?.() }
      popup.append(title, addr, hint, edit)
      marker.bindPopup(popup, { offset: [0, -10] })
      marker.on('dragstart', () => marker.closeTooltip())
      marker.on('dragend', () => {
        const ll = marker.getLatLng()
        onHomeResolvedRef.current?.({ lat: ll.lat, lng: ll.lng }, 'manual')
      })
      marker.addTo(layer)
    })()

    return () => { cancelled = true }
  }, [homePlace?.label, homePlace?.point?.lat, homePlace?.point?.lng])

  // ── You are here: blue dot + direction arrow, like Google / Apple Maps ──
  const [locating, setLocating] = useState(false)

  useEffect(() => {
    const layer = meLayerRef.current
    const loc = live.location
    if (!layer || !loc) return
    const latlng: L.LatLngExpression = [loc.lat, loc.lng]
    // Navigation arrow (like Apple / Google Maps' "you are here" cursor),
    // pointing the way you're heading; straight up (north) when unknown.
    const deg = Math.round(loc.heading ?? 0)
    const html = `<div style="width:44px;height:44px;display:flex;align-items:center;justify-content:center;transform:rotate(${deg}deg);">
        <svg width="30" height="30" viewBox="0 0 24 24" style="filter:drop-shadow(0 1px 3px rgba(0,0,0,.45));overflow:visible">
          <path d="M12 2 L20 21 L12 16.8 L4 21 Z" fill="#0a84ff" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
        </svg>
      </div>`
    const icon = L.divIcon({ className: '', html, iconSize: [44, 44], iconAnchor: [22, 22] })
    if (!meMarkerRef.current) {
      meMarkerRef.current = L.marker(latlng, { icon, interactive: false, zIndexOffset: 1000, keyboard: false }).addTo(layer)
      meMarkerRef.current.bindTooltip('You are here', { direction: 'top', offset: [0, -14] })
    } else {
      meMarkerRef.current.setLatLng(latlng)
      meMarkerRef.current.setIcon(icon)
    }
    const radius = Math.min(loc.accuracy || 0, 2000)
    if (!meCircleRef.current) {
      meCircleRef.current = L.circle(latlng, {
        radius, interactive: false, color: '#0a84ff', weight: 1, opacity: 0.4, fillColor: '#0a84ff', fillOpacity: 0.1,
      }).addTo(layer)
    } else {
      meCircleRef.current.setLatLng(latlng)
      meCircleRef.current.setRadius(radius)
    }
    if (followMeRef.current) {
      followMeRef.current = false
      mapRef.current?.flyTo(latlng, Math.max(mapRef.current.getZoom(), 14), { duration: 0.6 })
    }
  }, [live.location])

  const locateMe = async () => {
    setLocating(true)
    try {
      const ok = await live.start()
      if (!ok) return
      if (live.location) {
        mapRef.current?.flyTo([live.location.lat, live.location.lng], Math.max(mapRef.current.getZoom(), 14), { duration: 0.6 })
      } else {
        followMeRef.current = true
      }
    } finally {
      setLocating(false)
    }
  }

  const applyPick = (pin: CustomerMapPin, role: 'start' | 'end' | 'via') => {
    const pick = toPick(pin)
    if (role === 'start') onPickStart?.(pick)
    else if (role === 'end') onPickEnd?.(pick)
    else onPickVia?.(pick)
    setSelected(null)
    setQuery('')
    // Keep the map open when adding stops so the rep can keep tapping.
    if (role !== 'via' && expanded) onToggleExpand()
  }

  /** A card pin was tapped: apply the tap mode, or open / close its sheet. */
  const tapContactPin = (pin: CustomerMapPin) => {
    const mode = tapModeRef.current
    const h = pickRef.current
    const pick = toPick(pin)
    setSelectedLead(null)
    if (mode === 'start' && h.onPickStart) {
      h.onPickStart(pick)
      setSelected(null)
      setQuery('')
      if (h.expanded) h.onToggleExpand()
      return
    }
    if (mode === 'end' && h.onPickEnd) {
      h.onPickEnd(pick)
      setSelected(null)
      setQuery('')
      if (h.expanded) h.onToggleExpand()
      return
    }
    if (mode === 'via' && h.onPickVia) {
      h.onPickVia(pick)
      // Stay in Add mode so the rep can keep tapping shops.
      setSelected(null)
      setQuery('')
      return
    }
    setPlaceFocus(null)
    // Tap same pin again → close the action sheet.
    const again = selectedIdRef.current === pin.contactId
    setSelected(again ? null : pin)
    // Laptop: the business card opens on the right with the pick, and closes with it.
    if (DESKTOP_POINTER) setDetailContactId(again ? null : pin.contactId)
  }

  /**
   * One handler for every tap on the map: the pin whose centre is nearest the
   * finger wins (within a fingertip radius), card pin or grey store — so a tap
   * never opens a neighbour, and small pins are easy to hit.
   */
  const handleMapTap = (e: L.LeafletMouseEvent) => {
    const map = mapRef.current
    if (!map) return
    const at = e.containerPoint
    const reach = COARSE_POINTER ? 26 : 14
    let best: { d: number; pin?: CustomerMapPin; lead?: StoreLead } | null = null
    for (const pin of visible) {
      const pt = map.latLngToContainerPoint([pin.point.lat, pin.point.lng])
      const d = pt.distanceTo(at)
      if (d <= reach && (!best || d < best.d)) best = { d, pin }
    }
    if (leadsShown && leadsLeft) {
      for (const lead of leadsLeft) {
        if (cone && !inDirectionCone(lead, cone) && selectedLead?.id !== lead.id) continue
        const pt = map.latLngToContainerPoint([lead.lat, lead.lng])
        // Card pins sit visually on top, so a store needs to be a bit closer to win a tie.
        const d = pt.distanceTo(at) + 2
        if (d <= reach && (!best || d < best.d)) best = { d, lead }
      }
    }
    if (best?.pin) { tapContactPin(best.pin); return }
    if (best?.lead) {
      const lead = best.lead
      // A store not visited yet has no business card to show.
      if (DESKTOP_POINTER) setDetailContactId(null)
      setSelected(null)
      setPlaceFocus(null)
      setSelectedLead((prev) => (prev?.id === lead.id ? null : lead))
      return
    }
    // Tap on empty map: close whatever sheet is open.
    if (DESKTOP_POINTER && selectedIdRef.current) setDetailContactId(null)
    setSelected(null)
    setSelectedLead(null)
  }
  const tapRef = useRef(handleMapTap)
  tapRef.current = handleMapTap

  const focusPin = (pin: CustomerMapPin) => {
    setSelected((prev) => {
      if (prev?.contactId === pin.contactId) return null
      return pin
    })
    // Don't dump the name into search — that filtered the map and looked broken.
    mapRef.current?.flyTo([pin.point.lat, pin.point.lng], 14, { duration: 0.6 })
  }

  /** Search hit tapped: fly to its pin, placing it first if it isn't on the map yet. */
  const openSearchHit = async (contact: Contact) => {
    const existing = pinById.get(contact.id)
    if (existing) {
      if (!matchesFilter(existing.contactId)) onFilterChange('all')
      setPlaceFocus(null)
      setSelected(existing)
      mapRef.current?.flyTo([existing.point.lat, existing.point.lng], 16, { duration: 0.6 })
      setQuery('')
      return
    }
    setSearchBusy(contact.id)
    try {
      const pin = await resolveSinglePin(contact)
      if (!pin) {
        setSearchNote(`Couldn't find ${contact.company || contact.name || 'this card'}'s address on the map — check the street, city and ZIP on the card.`)
        return
      }
      setPins((prev) => [...prev.filter((p) => p.contactId !== pin.contactId), pin])
      if (!matchesFilter(pin.contactId)) onFilterChange('all')
      setPlaceFocus(null)
      setSelected(pin)
      mapRef.current?.flyTo([pin.point.lat, pin.point.lng], 16, { duration: 0.6 })
      setQuery('')
    } finally {
      setSearchBusy('')
    }
  }

  /** "Go to Honesdale" — any town / address, even with no saved shop there. */
  const goToPlace = async () => {
    const q = query.trim()
    if (q.length < 2) return
    setSearchBusy('__place__')
    try {
      // A street address goes to the building itself; a town to its centre.
      const isAddress = /^\s*\d+[a-z]?\s+\S/i.test(q)
      const point = isAddress
        ? (await geocodeAddressPrecise(q))?.point ?? null
        : await geocodePlace(q)
      if (!point) {
        setSearchNote(`No place called “${q}” found. Try adding the state, e.g. “${q}, PA”.`)
        return
      }
      setSelected(null)
      setPlaceFocus({ point, label: q })
      mapRef.current?.flyTo([point.lat, point.lng], isAddress ? 17 : 12, { duration: 0.6 })
      setSearchNote('')
    } finally {
      setSearchBusy('')
    }
  }

  const shellStyle: CSSProperties = mapOnly
    ? {
        // Above the tab bar (50–60), under card details (200), edit (300) and toasts (500).
        position: 'fixed', inset: 0, zIndex: 150,
        display: 'flex', flexDirection: 'column', background: 'var(--bg)',
      }
    : expanded
    ? {
        position: 'fixed', inset: 0, zIndex: 85,
        display: 'flex', flexDirection: 'column', background: 'var(--bg)',
      }
    : fill
      ? {
          position: 'relative', height: '100%', minHeight: 0,
          display: 'flex', flexDirection: 'column',
          borderRight: '1px solid var(--border2)', background: 'var(--bg2)',
        }
      : {
          position: 'relative', height: '100%', minHeight: 0,
          display: 'flex', flexDirection: 'column',
          borderBottom: '1px solid var(--border2)', background: 'var(--bg2)',
        }

  const statusText = loading
    ? (progress ? `Placing… ${progress.done}/${progress.total}` : 'Placing pins…')
    : refining
      ? `Refining ${counts.exact}/${counts.placed}`
      : `${visible.length} pins · tap pin`

  return (
    <div style={shellStyle}>
      {!mapOnly && (<>
      <div style={{
        padding: compact ? '5px 8px' : '8px 12px',
        borderBottom: '1px solid var(--border2)',
        display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0,
        background: 'var(--bg2)',
      }}>
        {compact ? (
          // Phone: the tap-mode buttons live in this bar — one less row over the map.
          <div style={{ flex: 1, minWidth: 0, display: 'flex', gap: 4, overflowX: 'auto' }}>
            <ModeChip active={tapMode === 'pick'} label="Info" compact onClick={() => onTapModeChange('pick')} />
            <ModeChip active={tapMode === 'start'} label="Start" color={START_COLOR} compact onClick={() => onTapModeChange('start')} />
            <ModeChip active={tapMode === 'end'} label="End" color={END_COLOR} compact onClick={() => onTapModeChange('end')} />
            {onPickVia && (
              <ModeChip
                active={tapMode === 'via'}
                label={selectedStopIds?.size ? `Add (${selectedStopIds.size})` : 'Add stop'}
                color={VIA_COLOR}
                compact
                onClick={() => onTapModeChange('via')}
              />
            )}
          </div>
        ) : (
          <>
            <MapPin className="size-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
            <div style={{
              flex: 1, minWidth: 0,
              fontSize: 12.5, fontWeight: 750, color: 'var(--text2)',
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            }}>
              {statusText}
            </div>
          </>
        )}
        {compact && (
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            style={{ ...iconBtnStyle, width: 28, height: 28 }}
          >
            {theme === 'dark'
              ? <Sun className="size-3.5" aria-hidden />
              : <Moon className="size-3.5" aria-hidden />}
          </button>
        )}
        <button
          type="button"
          onClick={onToggleExpand}
          aria-label={expanded ? 'Minimize map' : 'Maximize map'}
          style={{ ...iconBtnStyle, width: compact ? 28 : 30, height: compact ? 28 : 30 }}
        >
          {expanded
            ? <Minimize2 className="size-3.5" aria-hidden />
            : <Maximize2 className="size-3.5" aria-hidden />}
        </button>
      </div>

      <div style={{
        display: 'flex', gap: compact ? 4 : 6,
        padding: compact ? '5px 8px' : '8px 10px',
        flexShrink: 0,
        overflowX: 'auto', borderBottom: '1px solid var(--border2)',
      }}>
        <FilterChip
          active={filter === 'all'}
          label={compact ? `All ${counts.all}` : `All (${counts.all})`}
          compact={compact}
          onClick={() => onFilterChange('all')}
        />
        <FilterChip
          active={hasFilter(filter, 'customer')}
          label={compact ? `Cust ${counts.customer}` : `Customers (${counts.customer})`}
          title="Current Customer is on"
          color={CUSTOMER_COLOR}
          compact={compact}
          onClick={() => onFilterChange(toggleFilter(filter, 'customer'))}
        />
        <FilterChip
          active={hasFilter(filter, 'goods')}
          label={compact ? `Shown ${counts.shownGoods}` : `Goods shown, not customer (${counts.shownGoods})`}
          title="Showed Goods is on, but not a customer yet"
          color={GOODS_COLOR}
          compact={compact}
          onClick={() => onFilterChange(toggleFilter(filter, 'goods'))}
        />
        <FilterChip
          active={hasFilter(filter, 'prospect')}
          label={compact ? `Not shown ${counts.notShown}` : `Not shown goods yet (${counts.notShown})`}
          title="Not a customer, and goods not shown yet"
          color={PROSPECT_COLOR}
          compact={compact}
          onClick={() => onFilterChange(toggleFilter(filter, 'prospect'))}
        />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
          <FilterChip
            active={hasFilter(filter, 'leads')}
            label={leadsLeft
              ? (compact ? `To visit ${leadsLeft.length}` : `Stores to visit (${leadsLeft.length})`)
              : (compact ? 'To visit' : 'Stores to visit')}
            title="Only the grey stores you've never visited (none of your cards). Tap again for everything."
            color={LEAD_COLOR}
            compact={compact}
            onClick={() => {
              if (!leadsLeft && !searchedStates.length) {
                // Nothing searched yet: open the panel to pick a state.
                setShowLeads(true)
                setLeadsOpen(true)
                return
              }
              if (hasFilter(filter, 'leads')) {
                onFilterChange(withoutFilter(filter, 'leads'))
                return
              }
              setShowLeads(true)
              onFilterChange(withFilter(filter, 'leads'))
            }}
          />
          <button
            type="button"
            onClick={() => {
              const next = !showLeads
              setShowLeads(next)
              if (!next) {
                setSelectedLead(null)
                setLeadsOpen(false)
                if (hasFilter(filter, 'leads')) onFilterChange(withoutFilter(filter, 'leads'))
              }
            }}
            aria-label={showLeads ? 'Hide grey stores' : 'Show grey stores'}
            title={showLeads ? 'Grey stores on — tap to hide them' : 'Grey stores off — tap to show them'}
            style={{
              width: compact ? 24 : 28, height: compact ? 24 : 28, borderRadius: 99, flexShrink: 0, cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: `1px solid ${showLeads ? LEAD_COLOR : 'var(--border)'}`,
              background: showLeads ? 'var(--bg3)' : 'transparent',
              color: showLeads ? 'var(--text)' : 'var(--text3)',
            }}
          >
            {showLeads ? <Eye className="size-3.5" aria-hidden /> : <EyeOff className="size-3.5" aria-hidden />}
          </button>
          {searchedStates.length > 0 && (
            <select
              value={leadView}
              onChange={(e) => {
                const v = e.target.value
                setLeadView(v)
                setShowLeads(true)
                setSelectedLead(null)
                setViewFitToken((n) => n + 1)
              }}
              aria-label="Which states' grey stores to show"
              title="Grey stores from every state you've searched, or just one"
              style={{
                flexShrink: 0, height: compact ? 24 : 28, borderRadius: 99, padding: '0 8px', cursor: 'pointer',
                fontSize: compact ? 11 : 12, fontWeight: 700,
                border: `1px solid ${showLeads ? LEAD_COLOR : 'var(--border)'}`,
                background: 'var(--bg3)', color: 'var(--text)',
              }}
            >
              <option value="ALL">All searched states</option>
              {searchedStates.map((st) => (
                <option key={st} value={st}>{CODE_TO_NAME[st] ?? st}</option>
              ))}
            </select>
          )}
        </span>
        {(liveChips.length > 0 || allStatuses.length > 0) && (
          <span
            aria-hidden
            title="Your statuses are tags — a card can have several, so these overlap"
            style={{
              flexShrink: 0, alignSelf: 'center', padding: '0 2px 0 6px', borderLeft: '1px solid var(--border)',
              fontSize: 10.5, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: 0.3,
            }}
          >
            Tags
          </span>
        )}
        {liveChips.map((ch) => {
          const st = allStatuses.find((x) => x.id === ch.id)!
          const value = statusFilter(ch.id)
          return (
            <FilterChip
              key={ch.id}
              active={hasFilter(filter, value)}
              label={`${st.label} ${compact ? '' : '('}${counts.byStatus.get(ch.id) ?? 0}${compact ? '' : ')'}`}
              color={ch.color}
              compact={compact}
              onClick={() => onFilterChange(toggleFilter(filter, value))}
              onRemove={() => {
                if (hasFilter(filter, value)) onFilterChange(withoutFilter(filter, value))
                removeStatusChip(ch.id)
              }}
            />
          )
        })}
        {allStatuses.some((st) => !liveChips.some((ch) => ch.id === st.id)) && (
          <label
            title="Show one of your statuses on the map in its own color"
            style={{
              position: 'relative', flexShrink: 0, display: 'inline-flex', alignItems: 'center',
              padding: compact ? '4px 8px' : '6px 10px', borderRadius: 99, cursor: 'pointer',
              fontSize: compact ? 11 : 11.5, fontWeight: 750, whiteSpace: 'nowrap',
              border: '1.5px dashed var(--border)', background: 'var(--bg3)', color: 'var(--accent)',
            }}
          >
            + Status
            <select
              aria-label="Add a status to the map"
              value=""
              onChange={(e) => {
                const id = e.target.value
                if (!id) return
                addStatusChip(id)
                onFilterChange(withFilter(filter, statusFilter(id)))
              }}
              style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer', width: '100%' }}
            >
              <option value="">Add a status…</option>
              {allStatuses
                .filter((st) => !liveChips.some((ch) => ch.id === st.id))
                .map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.label} ({counts.byStatus.get(st.id) ?? 0})
                  </option>
                ))}
            </select>
          </label>
        )}
        {!loading && unplaced.length > 0 && (
          <FilterChip
            active={showUnplaced}
            label={compact ? `${unplaced.length} off map` : `${unplaced.length} not on map`}
            color="#8e8e93"
            compact={compact}
            onClick={() => setShowUnplaced((v) => !v)}
          />
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 4, flexShrink: 0 }}>
          {(['streets', 'satellite'] as const).map((kind) => (
            <FilterChip
              key={kind}
              active={baseKind === kind}
              label={kind === 'streets' ? 'Map' : 'Satellite'}
              compact={compact}
              onClick={() => {
                if (baseKind === kind) return
                const map = mapRef.current
                if (map) baseLayersRef.current = setBaseMap(map, baseLayersRef.current, kind)
                baseKindRef.current = kind
                saveBaseMapKind(kind)
                setBaseKind(kind)
              }}
            />
          ))}
        </div>
      </div>

      {showUnplaced && unplaced.length > 0 && (
        <div style={{
          maxHeight: compact ? 150 : 200, overflowY: 'auto', flexShrink: 0,
          borderBottom: '1px solid var(--border2)', background: 'var(--bg2)',
        }}>
          <div style={{ padding: '7px 12px', fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.4 }}>
            These cards are counted above but have no pin — their address is missing or couldn’t be found.
            Tap one to open it and fix the street, city or ZIP.
          </div>
          {unplaced.map((c) => {
            const where = [c.address, c.city, c.state, c.zip].filter(Boolean).join(', ')
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onOpenContact(c.id)}
                style={{
                  display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px',
                  border: 'none', borderTop: '1px solid var(--border2)', background: 'transparent',
                  color: 'var(--text)', cursor: 'pointer',
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                  {(c.company || c.name || 'Contact').trim()}
                  {c.is_customer && <span style={{ color: CUSTOMER_COLOR, fontWeight: 700 }}> · Customer</span>}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
                  {where || 'No address on this card'}
                </div>
              </button>
            )
          })}
        </div>
      )}

      {showLeads && !leadsOpen && (
        <LeadsStrip
          state={leadState}
          stats={leadStats}
          data={leadData}
          usage={placesUsage}
          busy={leadBusy}
          hasKey={hasMapsKey}
          note={leadRunNote}
          compact={compact}
          onContinue={() => void runLeadFetch('google')}
          onOpen={() => setLeadsOpen(true)}
        />
      )}
      {leadsOpen && (
        <StoreLeadsPanel
          state={leadState}
          onStateChange={(code) => { setSelectedLead(null); setLeadState(code) }}
          data={leadData}
          stats={leadStats}
          busy={leadBusy}
          error={leadError}
          hasKey={hasMapsKey}
          usage={placesUsage}
          compact={compact}
          onGoogle={(fresh) => void runLeadFetch('google', fresh)}
          onOsm={() => void runLeadFetch('osm')}
          onStop={() => leadAbortRef.current?.abort()}
          onDownload={() => leadStats && downloadLeadsCsv(leadStats.left, leadState)}
          onUnhide={() => {
            for (const l of leadData?.leads ?? []) if (leadUser.dismissed[l.id]) undismissLead(l.id)
          }}
          onClose={() => setLeadsOpen(false)}
        />
      )}

      {!compact && (
      <div style={{
        display: 'flex', gap: 4,
        padding: '6px 10px',
        flexShrink: 0, overflowX: 'auto',
        borderBottom: '1px solid var(--border2)',
        background: 'var(--bg3)',
      }}>
        <ModeChip
          active={tapMode === 'pick'}
          label="Tap info"
          compact={compact}
          onClick={() => onTapModeChange('pick')}
        />
        <ModeChip
          active={tapMode === 'start'}
          label="Start"
          color={START_COLOR}
          compact={compact}
          onClick={() => onTapModeChange('start')}
        />
        <ModeChip
          active={tapMode === 'end'}
          label="End"
          color={END_COLOR}
          compact={compact}
          onClick={() => onTapModeChange('end')}
        />
        {onPickVia && (
          <ModeChip
            active={tapMode === 'via'}
            label={selectedStopIds?.size ? `Add (${selectedStopIds.size})` : 'Add stop'}
            color={VIA_COLOR}
            compact={compact}
            onClick={() => onTapModeChange('via')}
          />
        )}
      </div>
      )}
      </>)}

      <div style={{ position: 'relative', flex: 1, minHeight: 0, isolation: 'isolate' }}>
        {isPhoneLandscape && (
          <button
            type="button"
            onClick={() => setLandscapeChoice((v) => (v === 'map' ? 'normal' : 'map'))}
            aria-label={mapOnly ? 'Show the full Trips screen' : 'Show only the map'}
            title={mapOnly ? 'Full Trips screen' : 'Map only'}
            style={{
              position: 'absolute', right: 10, top: 10, zIndex: 600,
              width: 40, height: 40, borderRadius: 10, border: '1px solid rgba(0,0,0,.2)',
              background: 'var(--bg2)', color: 'var(--text)', cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: '0 2px 10px rgba(0,0,0,.3)',
            }}
          >
            {mapOnly ? <Minimize2 className="size-4" aria-hidden /> : <Maximize2 className="size-4" aria-hidden />}
          </button>
        )}
        {/* Search floats on the map. Zoom is bottom-right (desktop only). */}
        <div style={{
          position: 'absolute', left: 8, right: isPhoneLandscape ? 58 : 8, top: 8, zIndex: 550,
          display: mapOnly ? 'none' : undefined,
        }}>
          {placeFocus && !selected && !query.trim() && (
            <button
              type="button"
              onClick={() => setPlaceFocus(null)}
              aria-label={`Clear marker for ${placeFocus.label}`}
              style={{
                position: 'absolute', top: compact ? 36 : 42, left: 0, maxWidth: '100%',
                display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 10px',
                borderRadius: 99, border: '1.5px solid #ff3b30', background: 'var(--bg2)',
                color: 'var(--text)', fontSize: 12, fontWeight: 750, cursor: 'pointer',
                boxShadow: '0 1px 4px rgba(0,0,0,.2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}
            >
              <span style={{ width: 8, height: 8, borderRadius: 99, background: '#ff3b30', flexShrink: 0 }} />
              Showing {placeFocus.label} <span style={{ color: 'var(--text3)' }}>×</span>
            </button>
          )}
          <div style={{ position: 'relative' }}>
            <Search
              className="size-3.5"
              style={{
                position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)',
                color: 'var(--text3)', pointerEvents: 'none',
              }}
              aria-hidden
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={leadsLeft?.length ? 'Search your cards & Google stores…' : 'Search shop, city…'}
              aria-label="Search map pins"
              style={{
                width: '100%', boxSizing: 'border-box',
                padding: compact ? '7px 30px 7px 28px' : '9px 34px 9px 32px',
                borderRadius: 10,
                border: '1.5px solid var(--border)',
                background: 'var(--bg2)',
                color: 'var(--text)',
                fontSize: compact ? 12.5 : 13,
                fontWeight: 600,
                boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
              }}
            />
            {query.trim() && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                style={{
                  position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)',
                  ...iconBtnStyle, width: 24, height: 24,
                }}
              >
                <X className="size-3" aria-hidden />
              </button>
            )}
          </div>
          {query.trim().length >= 2 && (
            <div style={{
              marginTop: 4, borderRadius: 12, overflow: 'hidden',
              background: 'var(--bg2)', border: '1px solid var(--border)',
              boxShadow: '0 12px 28px rgba(0,0,0,0.35)',
              maxHeight: compact ? 200 : 280, overflowY: 'auto',
            }}>
              {searchHits.length === 0 && leadHits.length === 0 && (
                <div style={{ padding: '11px 11px 4px', fontSize: 13, fontWeight: 750, color: 'var(--text)' }}>
                  No results for “{query.trim()}”
                  <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text3)', marginTop: 2 }}>
                    Nothing in your cards{leadsLeft?.length ? ' or the Google stores' : ''} is close to that.
                  </div>
                </div>
              )}
              {searchHits.length > 0 && leadHits.length > 0 && (
                <div style={sectionHead}>Your cards</div>
              )}
              {searchHits.map((contact) => {
                const pin = pinById.get(contact.id)
                const where = [contact.city, contact.state].filter(Boolean).join(', ')
                return (
                  <button
                    key={contact.id}
                    type="button"
                    disabled={Boolean(searchBusy)}
                    onClick={() => void openSearchHit(contact)}
                    style={{
                      display: 'block', width: '100%', textAlign: 'left',
                      padding: '9px 11px', border: 'none', borderBottom: '1px solid var(--border2)',
                      background: 'transparent', cursor: 'pointer', color: 'var(--text)',
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 750, display: 'flex', alignItems: 'center', gap: 6 }}>
                      {(contact.company || contact.name || 'Contact').trim()}
                      {searchBusy === contact.id && <Loader2 className="size-3 animate-spin" aria-hidden />}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
                      {contact.is_customer ? 'Customer' : 'Non-customer'}
                      {where ? ` · ${where}` : ''}
                      {!pin ? ' · not on map yet — tap to place' : ''}
                    </div>
                  </button>
                )
              })}
              {leadHits.length > 0 && (
                <div style={{ ...sectionHead, color: '#4285f4', background: 'rgba(66,133,244,.08)' }}>
                  From Google · not visited yet ({leadView === 'ALL' ? 'all searched states' : leadView})
                </div>
              )}
              {leadHits.map((lead) => (
                <button
                  key={lead.id}
                  type="button"
                  onClick={() => {
                    setShowLeads(true)
                    setSelected(null)
                    setPlaceFocus(null)
                    setSelectedLead(lead)
                    // Close enough to see the storefront's block.
                    mapRef.current?.flyTo([lead.lat, lead.lng], 17, { duration: 0.6 })
                    setQuery('')
                  }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '9px 11px', border: 'none', borderBottom: '1px solid var(--border2)',
                    borderLeft: '3px solid #4285f4',
                    background: 'rgba(66,133,244,.04)', cursor: 'pointer', color: 'var(--text)',
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 750, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={isLeadSkipped(leadUser, lead.id) ? { textDecoration: 'line-through', opacity: 0.6 } : undefined}>{lead.name}</span>
                    <GoogleLeadBadge small />
                    {isLeadSkipped(leadUser, lead.id) && (
                      <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--chip-danger-fg)' }}>✕ Not for me</span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    {typeof lead.rating === 'number' && (
                      <>
                        <b style={{ color: 'var(--text2)' }}>{lead.rating.toFixed(1)}</b>
                        <Stars value={lead.rating} size={10.5} />
                        {lead.reviews ? `(${lead.reviews})` : ''}
                        <span>·</span>
                      </>
                    )}
                    <span>{lead.fullAddress || lead.city || 'Address on Google Maps'}</span>
                    {lead.closed && <b style={{ color: 'var(--chip-danger-fg)' }}>· closed</b>}
                  </div>
                </button>
              ))}
              <button
                type="button"
                disabled={Boolean(searchBusy)}
                onClick={() => void goToPlace()}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6, width: '100%', textAlign: 'left',
                  padding: '9px 11px', border: 'none',
                  background: 'transparent', cursor: 'pointer', color: 'var(--accent)',
                  fontSize: 12.5, fontWeight: 750,
                }}
              >
                {searchBusy === '__place__'
                  ? <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  : <MapPin className="size-3.5" aria-hidden />}
                {searchHits.length === 0 && leadHits.length === 0
                  ? `Is “${query.trim()}” a town or address? Jump there`
                  : `Go to “${query.trim()}” on the map`}
              </button>
              {searchNote && (
                <div style={{ padding: '0 11px 9px', fontSize: 11, color: 'var(--text3)', lineHeight: 1.4 }}>
                  {searchNote}
                </div>
              )}
            </div>
          )}
        </div>

        <div
          ref={mapEl}
          style={{
            position: 'absolute', inset: 0,
            // Keep pinch/pan on the map — don't let parent Trips scroll steal gestures.
            touchAction: 'none',
            zIndex: 1,
          }}
        />

        {/* Locate me — sits above the +/- zoom control. */}
        <button
          type="button"
          onClick={() => void locateMe()}
          aria-label="Show my location"
          title={live.error || 'Show my location'}
          style={{
            position: 'absolute', right: 10, bottom: 96, zIndex: 560,
            width: 36, height: 36, borderRadius: 8,
            border: '2px solid rgba(0,0,0,0.2)', background: '#fff',
            color: live.location ? '#0a84ff' : '#333',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'pointer', boxShadow: '0 1px 5px rgba(0,0,0,0.25)',
          }}
        >
          {locating
            ? <Loader2 className="size-4 animate-spin" aria-hidden />
            : <LocateFixed className="size-4" aria-hidden />}
        </button>
        {live.error && (
          <div style={{
            position: 'absolute', right: 52, bottom: 96, zIndex: 560, maxWidth: 240,
            padding: '6px 9px', borderRadius: 8, background: 'var(--bg2)',
            border: '1px solid var(--border)', color: 'var(--text2)',
            fontSize: 11.5, fontWeight: 600, lineHeight: 1.35,
          }}>
            {live.error}
          </div>
        )}

        {loading && (
          <div style={{
            position: 'absolute', inset: 0, zIndex: 500,
            background: 'rgba(0,0,0,0.28)',
            display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 10,
          }}>
            <Loader2 className="size-5 animate-spin" style={{ color: 'var(--accent)' }} aria-hidden />
            <div style={{ fontSize: 12, fontWeight: 700, color: '#fff' }}>
              {progress ? `${progress.done} / ${progress.total}` : 'Starting…'}
            </div>
          </div>
        )}

        {refining && !loading && (
          // Phones get a small pill in the corner instead of a bar across the map.
          <div style={compact || mapOnly ? {
            position: 'absolute', left: 8, bottom: 24, zIndex: 500,
            padding: '3px 8px', borderRadius: 99, fontSize: 10.5, fontWeight: 700,
            background: 'var(--bg2)', border: '1px solid var(--border)', color: 'var(--text2)',
            display: 'flex', alignItems: 'center', gap: 5, opacity: 0.92,
          } : {
            position: 'absolute', left: 8, right: 8, top: 52, zIndex: 500,
            padding: '7px 10px', borderRadius: 10,
            fontSize: 11.5, fontWeight: 700,
            background: 'var(--bg2)', border: '1px solid var(--border)', color: 'var(--text2)',
            display: 'flex', alignItems: 'center', gap: 7,
          }}>
            <Loader2 className="size-3.5 animate-spin" style={{ color: 'var(--accent)' }} aria-hidden />
            {compact || mapOnly ? 'Refining' : 'Improving accuracy'}{progress ? ` · ${progress.done}/${progress.total}` : ''}
          </div>
        )}

        {error && !loading && (
          <div style={{
            position: 'absolute', left: 8, right: 8, top: compact ? 46 : 52, zIndex: 500,
            padding: '10px 12px', borderRadius: 10, fontSize: 12, fontWeight: 650,
            background: 'var(--chip-danger-bg)', color: 'var(--chip-danger-fg)',
          }}>
            {error}
          </div>
        )}

        {selectedLead && !selected && (
          <LeadSheet
            lead={selectedLead}
            onScan={() => scanLead(selectedLead)}
            onAdd={() => addLeadWithoutCard(selectedLead)}
            onDismiss={() => {
              dismissLead(selectedLead.id)
              setSelectedLead(null)
              showToast(`${selectedLead.name} hidden — “show again” in Stores to visit brings it back`)
            }}
            onClose={() => setSelectedLead(null)}
            skipped={isLeadSkipped(leadUser, selectedLead.id)}
            onToggleSkip={() => {
              const next = !isLeadSkipped(leadUser, selectedLead.id)
              setLeadSkipped(selectedLead.id, next)
              showToast(next
                ? `${selectedLead.name} crossed out — stays on the map with ✕, never planned`
                : `${selectedLead.name} is back on your list`)
            }}
          />
        )}

        {selected && (
          <div style={{
            position: 'absolute', left: 10, right: 10, bottom: 10, zIndex: 500,
            background: 'var(--bg2)', borderRadius: 14, padding: 12,
            border: '1px solid var(--border)',
            boxShadow: '0 10px 28px rgba(0,0,0,0.28)',
          }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)' }}>{selected.label}</div>
            <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 3, lineHeight: 1.4 }}>
              {selected.kind === 'customer' ? 'Customer' : 'Non-customer'}
              {selected.approximate ? ' · city pin' : ' · street pin'}
              {selected.address ? ` · ${selected.address}` : ''}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
              {onPickStart && (
                <button
                  type="button"
                  onClick={() => applyPick(selected, 'start')}
                  style={actionBtn(true)}
                >
                  <Navigation className="size-3.5 shrink-0" aria-hidden />
                  Start here
                </button>
              )}
              {onPickEnd && (
                <button
                  type="button"
                  onClick={() => applyPick(selected, 'end')}
                  style={actionBtn(false)}
                >
                  <Flag className="size-3.5 shrink-0" aria-hidden />
                  End here
                </button>
              )}
              {onPickVia && (
                <button
                  type="button"
                  onClick={() => applyPick(selected, 'via')}
                  style={actionBtn(false)}
                >
                  <Plus className="size-3.5 shrink-0" aria-hidden />
                  {selectedStopIds?.has(selected.contactId) ? 'Remove stop' : 'Add stop'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenContact(selected.contactId)}
                style={actionBtn(false)}
              >
                Business card
              </button>
              <a
                href={googleMapsSearchUrl(selected)}
                target="_blank"
                rel="noreferrer"
                style={{ ...actionBtn(false), textDecoration: 'none' }}
              >
                <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                Directions
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function FilterChip({
  active, label, color, onClick, compact, onRemove, title,
}: {
  title?: string
  active: boolean
  label: string
  color?: string
  onClick: () => void
  compact?: boolean
  /** Shows a small × that takes this chip off the bar. */
  onRemove?: () => void
}) {
  if (onRemove) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
        <FilterChip active={active} label={label} color={color} onClick={onClick} compact={compact} />
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${label} from the map`}
          title="Remove from the map bar"
          style={{
            marginLeft: -6, width: 18, height: 18, borderRadius: 99, flexShrink: 0,
            border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text3)',
            fontSize: 11, lineHeight: 1, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
            alignSelf: 'flex-start',
          }}
        >
          ×
        </button>
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        flexShrink: 0,
        padding: compact ? '4px 8px' : '6px 10px',
        borderRadius: 99, cursor: 'pointer',
        fontSize: compact ? 11 : 11.5, fontWeight: 750, whiteSpace: 'nowrap',
        border: `1.5px solid ${active ? (color || 'var(--accent)') : 'var(--border)'}`,
        background: active ? 'var(--chip-accent-bg)' : 'var(--bg3)',
        color: active ? (color || 'var(--accent)') : 'var(--text2)',
        display: 'inline-flex', alignItems: 'center', gap: 5,
      }}
    >
      {color && <span style={{ width: 7, height: 7, borderRadius: 99, background: color }} />}
      {label}
    </button>
  )
}

function ModeChip({
  active, label, color, onClick, compact,
}: {
  active: boolean
  label: string
  color?: string
  onClick: () => void
  compact?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        flexShrink: 0,
        padding: compact ? '5px 9px' : '6px 11px',
        borderRadius: 10, cursor: 'pointer',
        fontSize: compact ? 11 : 11.5, fontWeight: 800, whiteSpace: 'nowrap',
        border: `1.5px solid ${active ? (color || 'var(--accent)') : 'var(--border)'}`,
        background: active ? (color ? `${color}22` : 'var(--chip-accent-bg)') : 'var(--bg2)',
        color: active ? (color || 'var(--accent)') : 'var(--text2)',
      }}
    >
      {label}
    </button>
  )
}

const sectionHead: CSSProperties = {
  padding: '5px 11px', fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 0.3,
  color: 'var(--text3)', background: 'var(--bg3)', borderBottom: '1px solid var(--border2)',
}

const iconBtnStyle: CSSProperties = {
  width: 30, height: 30, borderRadius: 8, border: '1px solid var(--border)',
  background: 'var(--bg3)', color: 'var(--text2)', cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
}

function actionBtn(primary: boolean): CSSProperties {
  return {
    padding: '8px 10px', borderRadius: 10, cursor: 'pointer',
    border: primary ? 'none' : '1.5px solid var(--border)',
    background: primary ? 'var(--accent)' : 'var(--bg3)',
    color: primary ? '#fff' : 'var(--text)',
    fontSize: 12, fontWeight: 800,
    display: 'inline-flex', alignItems: 'center', gap: 5,
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!))
}

/** Keyframes for the searched-spot pulse (Leaflet markers live outside React). */
function ensureFocusPulseStyle() {
  if (document.getElementById('cs-focus-pulse-style')) return
  const style = document.createElement('style')
  style.id = 'cs-focus-pulse-style'
  style.textContent = `
    @keyframes csFocusPulse { 0% { transform: scale(.6); opacity: .9 } 100% { transform: scale(2.6); opacity: 0 } }
    .cs-focus-pulse { animation: csFocusPulse 1.6s ease-out infinite; transform-origin: center; }
    .cs-focus-label { font-weight: 800; font-size: 12.5px; border-radius: 8px; padding: 4px 8px; }
  `
  document.head.appendChild(style)
}
