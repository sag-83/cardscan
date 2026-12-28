import { useEffect, useState, type CSSProperties } from 'react'
import { Download, ExternalLink, Loader2, Navigation, Phone, Plus, ScanLine, X } from 'lucide-react'
import { CODE_TO_NAME } from '../lib/mapBoundaries'
import { GOOGLE_FREE_PER_MONTH, KIND_LABEL, hardCap, type GoogleCallKind, type GoogleUsage } from '../lib/googleUsage'
import { fetchLeadDetails, type FetchProgress, type LeadDetails, type LeadSource, type LoadedStateLeads, type StoreLead } from '../lib/storeLeads'

export const LEAD_COLOR = '#4b5563'

export interface LeadStats {
  total: number
  covered: number
  closed: number
  dismissed: number
  left: StoreLead[]
}

const STATE_OPTIONS = Object.entries(CODE_TO_NAME).sort((a, b) => a[1].localeCompare(b[1]))

function when(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Trips map → "Stores to visit": pick a state, load its shops, see what's left, export. */
export function StoreLeadsPanel({
  state, onStateChange, data, stats, busy, error, hasKey, usage, compact,
  onGoogle, onOsm, onStop, onDownload, onUnhide, onClose,
}: {
  state: string
  onStateChange: (code: string) => void
  data: LoadedStateLeads | null
  stats: LeadStats | null
  busy: { source: LeadSource; progress?: FetchProgress } | null
  error: string
  hasKey: boolean
  usage: GoogleUsage
  compact?: boolean
  /** fresh = start the state over instead of continuing. */
  onGoogle: (fresh: boolean) => void
  onOsm: () => void
  onStop: () => void
  onDownload: () => void
  onUnhide: () => void
  onClose: () => void
}) {
  const p = busy?.progress
  const g = data?.google
  const unfinished = Boolean(g && !g.complete)
  return (
    <div style={{
      flexShrink: 0, maxHeight: compact ? 230 : 280, overflowY: 'auto',
      borderBottom: '1px solid var(--border2)', background: 'var(--bg2)', padding: compact ? '8px 10px' : '10px 12px',
      display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 9, height: 9, borderRadius: 99, background: LEAD_COLOR, flexShrink: 0 }} />
        <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text)' }}>Stores to visit in</div>
        <select
          value={state}
          onChange={(e) => onStateChange(e.target.value)}
          disabled={Boolean(busy)}
          aria-label="State"
          style={{
            padding: '5px 8px', borderRadius: 8, border: '1.5px solid var(--border)',
            background: 'var(--bg3)', color: 'var(--text)', fontSize: 13, fontWeight: 700,
          }}
        >
          {STATE_OPTIONS.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
        <button type="button" onClick={onClose} aria-label="Close stores panel" style={{ ...ghost, marginLeft: 'auto' }}>
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      {hasKey && <UsageMeter usage={usage} />}

      {busy ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, color: 'var(--text2)' }}>
          <Loader2 className="size-4 animate-spin shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
          <div style={{ flex: 1, minWidth: 0 }}>
            {busy.source === 'google'
              ? `Searching Google… ${p?.calls ?? 0} searches · ${p?.found ?? 0} stores found${p?.pending ? ` · ${p.pending} areas left` : ''}`
              : 'Loading OpenStreetMap shops…'}
          </div>
          <button type="button" onClick={onStop} style={btn(false)}>Stop</button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            onClick={() => onGoogle(false)}
            disabled={!hasKey}
            title={hasKey
              ? (unfinished ? 'Carry on from where the last search stopped — stores already found are kept' : 'Find every jewelry store Google lists in this state')
              : 'Add a Google Maps key in Settings first'}
            style={{ ...btn(true), opacity: hasKey ? 1 : 0.5 }}
          >
            {unfinished
              ? `Continue Google search${g?.pending ? ` (${g.pending} areas left)` : ''}`
              : g ? 'Refresh from Google' : 'Search Google'}
          </button>
          {unfinished && hasKey && (
            <button type="button" onClick={() => onGoogle(true)} style={{ ...btn(false), color: 'var(--text3)' }}>
              Start over
            </button>
          )}
          <button type="button" onClick={onOsm} style={btn(false)}>
            {data?.osm ? 'Reload free map shops' : 'Free: OpenStreetMap shops'}
          </button>
          {stats && stats.left.length > 0 && (
            <button type="button" onClick={onDownload} style={btn(false)}>
              <Download className="size-3.5 shrink-0" aria-hidden />
              Excel ({stats.left.length})
            </button>
          )}
        </div>
      )}

      {!busy && unfinished && g?.lastError && !error && (
        <div style={{
          padding: '8px 10px', borderRadius: 8, fontSize: 12, fontWeight: 650, lineHeight: 1.4,
          background: 'var(--chip-danger-bg)', color: 'var(--chip-danger-fg)',
        }}>
          Last search stopped: {g.lastError}
        </div>
      )}

      {error && (
        <div style={{
          padding: '8px 10px', borderRadius: 8, fontSize: 12, fontWeight: 650, lineHeight: 1.4,
          background: 'var(--chip-danger-bg)', color: 'var(--chip-danger-fg)',
        }}>
          {error}
        </div>
      )}

      {stats ? (
        <div style={{ fontSize: 12.5, color: 'var(--text2)', lineHeight: 1.5 }}>
          <b style={{ color: 'var(--text)' }}>{stats.left.length} left to visit</b>
          {' · '}{stats.total} stores found · {stats.covered} already in your cards
          {stats.closed > 0 && ` · ${stats.closed} closed`}
          {stats.dismissed > 0 && (
            <> · {stats.dismissed} hidden (<button type="button" onClick={onUnhide} style={linkBtn}>show again</button>)</>
          )}
          <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
            {g && <>Google: {g.count} stores, {when(g.fetchedAt)}
              {unfinished ? ` — not finished, ${g.calls} searches so far. Continue picks up where it stopped` : ` — whole state done (${g.calls} searches)`}. </>}
            {data?.osm && <>OpenStreetMap: {data.osm.count}, {when(data.osm.fetchedAt)}. </>}
            Grey pins on the map are stores not in your cards yet.
          </div>
        </div>
      ) : !busy && (
        <div style={{ fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.5 }}>
          {hasKey
            ? 'Search Google to find every jewelry store in this state (about 100–300 searches for a state like New Jersey, within Google’s free monthly allowance). Stores already in your cards are left out.'
            : 'Add your Google Maps key in Settings → Google Maps to search Google. Until then, the free OpenStreetMap list works but misses many smaller shops.'}
        </div>
      )}
    </div>
  )
}

/** Google usage this month (all devices) against the free allowance. */
export function UsageMeter({ usage, detailed = false }: { usage: GoogleUsage; detailed?: boolean }) {
  const used = usage.used.searches
  const pct = Math.min(100, (used / Math.max(1, usage.limit)) * 100)
  const tone = pct >= 100 ? '#ff3b30' : pct >= 80 ? '#ff9500' : '#34c759'
  const resets = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)
    .toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const others: GoogleCallKind[] = ['details', 'photos', 'findPlace', 'basic']
  return (
    <div title="Counted on all your devices. Google gives these free every month; the app stops before the free amount runs out.">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, fontWeight: 700, color: 'var(--text2)' }}>
        <span>
          Free Google store searches: <b style={{ color: 'var(--text)' }}>{used.toLocaleString()}</b> of {usage.limit.toLocaleString()} used
        </span>
        <span style={{ color: tone }}>{usage.left.toLocaleString()} left</span>
      </div>
      <div style={{ height: 7, borderRadius: 99, background: 'var(--bg3)', marginTop: 4, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: tone, transition: 'width .3s' }} />
      </div>
      <div style={{ fontSize: 10.5, color: 'var(--text3)', marginTop: 3, lineHeight: 1.45 }}>
        {usage.left <= 0
          ? <b style={{ color: '#ff3b30' }}>Free searches used up — locked until {resets} so nothing is ever charged.</b>
          : <>Hard stop before Google&apos;s free {GOOGLE_FREE_PER_MONTH.searches.toLocaleString()}/month — never paid. Resets {resets}.</>}
      </div>
      {detailed && (
        <div style={{ marginTop: 6, display: 'grid', gridTemplateColumns: '1fr auto', gap: '2px 10px', fontSize: 11, color: 'var(--text3)' }}>
          {others.map((k) => (
            <FragmentRow key={k} label={KIND_LABEL[k]} used={usage.used[k]} cap={hardCap(k)} />
          ))}
        </div>
      )}
    </div>
  )
}

function FragmentRow({ label, used, cap }: { label: string; used: number; cap: number }) {
  return (
    <>
      <span>{label}</span>
      <span style={{ textAlign: 'right', fontWeight: 700, color: used >= cap ? '#ff3b30' : 'var(--text2)' }}>
        {used.toLocaleString()} / {cap.toLocaleString()} free
      </span>
    </>
  )
}

/** Bottom sheet for a tapped grey store pin. */
export function LeadSheet({
  lead, onScan, onAdd, onDismiss, onClose,
}: {
  lead: StoreLead
  onScan: () => void
  onAdd: () => void
  onDismiss: () => void
  onClose: () => void
}) {
  const [details, setDetails] = useState<LeadDetails | null | 'loading'>(lead.source === 'google' ? 'loading' : null)
  const [allHours, setAllHours] = useState(false)
  useEffect(() => {
    let alive = true
    setAllHours(false)
    if (lead.source !== 'google') { setDetails(null); return }
    setDetails('loading')
    void fetchLeadDetails(lead).then((d) => { if (alive) setDetails(d) })
    return () => { alive = false }
  }, [lead])
  const info = details && details !== 'loading' ? details : null
  const today = info?.hours.length ? info.hours[(new Date().getDay() + 6) % 7] : ''
  const dir = `https://www.google.com/maps/dir/?api=1&destination=${lead.lat},${lead.lng}`
    + (lead.source === 'google' ? `&destination_place_id=${encodeURIComponent(lead.id.slice(2))}` : '')
  return (
    <div style={{
      position: 'absolute', left: 10, right: 10, bottom: 10, zIndex: 500,
      maxWidth: 620, maxHeight: '70%', overflowY: 'auto',
      background: 'var(--bg2)', borderRadius: 14, padding: 12,
      border: `1.5px solid ${LEAD_COLOR}`, boxShadow: '0 10px 28px rgba(0,0,0,0.28)',
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text)' }}>{lead.name}</div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 3, lineHeight: 1.4 }}>
            Not visited yet
            {typeof lead.rating === 'number' && ` · ★ ${lead.rating.toFixed(1)}${lead.reviews ? ` (${lead.reviews})` : ''}`}
            {lead.fullAddress ? ` · ${lead.fullAddress}` : ''}
          </div>
          {lead.closed && (
            <div style={{ fontSize: 11.5, fontWeight: 750, color: 'var(--chip-danger-fg)', marginTop: 3 }}>
              Google says {lead.closed === 'permanent' ? 'permanently' : 'temporarily'} closed
            </div>
          )}
        </div>
        <button type="button" onClick={onClose} aria-label="Close" style={ghost}>
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
      {details === 'loading' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 11.5, color: 'var(--text3)' }}>
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Loading photos and hours from Google…
        </div>
      )}
      {info?.limited && (
        <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--text3)' }}>
          Free photo &amp; hours lookups are used up this month — use Google Maps below to see the store.
        </div>
      )}
      {info && info.photos.length > 0 && (
        <div style={{ display: 'flex', gap: 6, marginTop: 8, overflowX: 'auto' }}>
          {info.photos.map((ph, i) => (
            <a
              key={i}
              href={lead.mapsUrl || dir}
              target="_blank"
              rel="noreferrer"
              title={ph.by ? `Photo: ${ph.by}` : 'Open in Google Maps'}
              style={{ flexShrink: 0, position: 'relative', display: 'block' }}
            >
              <img
                src={ph.url}
                alt={`${lead.name} photo ${i + 1}`}
                loading="lazy"
                style={{ height: 96, width: 'auto', maxWidth: 170, borderRadius: 8, objectFit: 'cover', display: 'block', background: 'var(--bg3)' }}
              />
              {ph.by && (
                <span style={{
                  position: 'absolute', left: 4, bottom: 4, right: 4, fontSize: 9, color: '#fff',
                  textShadow: '0 1px 2px rgba(0,0,0,.8)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                }}>
                  {ph.by}
                </span>
              )}
            </a>
          ))}
        </div>
      )}
      {info && (info.hours.length > 0 || info.summary) && (
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text2)', lineHeight: 1.45 }}>
          {info.summary && <div style={{ marginBottom: 3 }}>{info.summary}</div>}
          {info.hours.length > 0 && (
            <div>
              {typeof info.openNow === 'boolean' && (
                <b style={{ color: info.openNow ? '#34c759' : 'var(--chip-danger-fg)' }}>
                  {info.openNow ? 'Open now' : 'Closed now'}{' · '}
                </b>
              )}
              {allHours
                ? info.hours.map((h) => <div key={h}>{h}</div>)
                : <>Today: {today.replace(/^[^:]+:\s*/, '')}</>}
              {' '}
              <button type="button" onClick={() => setAllHours((v) => !v)} style={linkBtn}>
                {allHours ? 'less' : 'all hours'}
              </button>
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
        <button type="button" onClick={onScan} style={btn(true)}>
          <ScanLine className="size-3.5 shrink-0" aria-hidden />
          Visited — scan card
        </button>
        <button type="button" onClick={onAdd} style={btn(false)}>
          <Plus className="size-3.5 shrink-0" aria-hidden />
          Add without card
        </button>
        {lead.phone && (
          <a href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`} style={{ ...btn(false), textDecoration: 'none' }}>
            <Phone className="size-3.5 shrink-0" aria-hidden />
            Call
          </a>
        )}
        <a href={dir} target="_blank" rel="noreferrer" style={{ ...btn(false), textDecoration: 'none' }}>
          <Navigation className="size-3.5 shrink-0" aria-hidden />
          Directions
        </a>
        {lead.mapsUrl && (
          <a href={lead.mapsUrl} target="_blank" rel="noreferrer" style={{ ...btn(false), textDecoration: 'none' }}>
            <ExternalLink className="size-3.5 shrink-0" aria-hidden />
            Google Maps
          </a>
        )}
        <button type="button" onClick={onDismiss} style={{ ...btn(false), color: 'var(--text3)' }}>
          Not a fit — hide
        </button>
      </div>
    </div>
  )
}

const ghost: CSSProperties = {
  width: 26, height: 26, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg3)',
  color: 'var(--text2)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
}
const linkBtn: CSSProperties = {
  border: 'none', background: 'none', padding: 0, color: 'var(--accent)', fontWeight: 700, cursor: 'pointer', fontSize: 'inherit',
}
function btn(primary: boolean): CSSProperties {
  return {
    padding: '8px 10px', borderRadius: 10, cursor: 'pointer',
    border: primary ? 'none' : '1.5px solid var(--border)',
    background: primary ? 'var(--accent)' : 'var(--bg3)',
    color: primary ? '#fff' : 'var(--text)',
    fontSize: 12, fontWeight: 800,
    display: 'inline-flex', alignItems: 'center', gap: 5,
  }
}

/** One line under the map chips while grey pins are on: progress + free searches left. */
export function LeadsStrip({
  state, stats, data, usage, busy, hasKey, onContinue, onOpen,
}: {
  state: string
  stats: LeadStats | null
  data: LoadedStateLeads | null
  usage: GoogleUsage
  busy: { source: LeadSource; progress?: FetchProgress } | null
  hasKey: boolean
  onContinue: () => void
  onOpen: () => void
}) {
  const g = data?.google
  const unfinished = Boolean(g && !g.complete)
  const pct = Math.min(100, (usage.used.searches / Math.max(1, usage.limit)) * 100)
  const tone = pct >= 100 ? '#ff3b30' : pct >= 80 ? '#ff9500' : '#34c759'
  return (
    <div style={{
      flexShrink: 0, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
      padding: '6px 10px', borderBottom: '1px solid var(--border2)', background: 'var(--bg2)', fontSize: 12,
    }}>
      <span style={{ width: 8, height: 8, borderRadius: 99, background: LEAD_COLOR, flexShrink: 0 }} />
      <span style={{ fontWeight: 800, color: 'var(--text)' }}>
        {state}: {stats ? `${stats.left.length} left to visit` : 'not searched yet'}
      </span>
      {stats && (
        <span style={{ color: 'var(--text3)' }}>
          {stats.total} found · {stats.covered} yours{g ? ` · ${unfinished ? 'search not finished' : 'whole state searched'}` : ''}
        </span>
      )}
      {busy && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--text2)', fontWeight: 700 }}>
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {busy.progress ? `${busy.progress.found} found…` : 'Loading…'}
        </span>
      )}
      {hasKey && (
        <span title="Free Google store searches this month, all devices" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text2)' }}>
          <span style={{ width: 70, height: 6, borderRadius: 99, background: 'var(--bg3)', overflow: 'hidden', display: 'inline-block' }}>
            <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: tone }} />
          </span>
          <b style={{ color: tone }}>{usage.left}</b> free searches left
        </span>
      )}
      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6 }}>
        {hasKey && unfinished && !busy && usage.left > 0 && (
          <button type="button" onClick={onContinue} style={{ ...btn(true), padding: '5px 9px' }}>Continue search</button>
        )}
        <button type="button" onClick={onOpen} style={{ ...btn(false), padding: '5px 9px' }}>Details</button>
      </span>
    </div>
  )
}
