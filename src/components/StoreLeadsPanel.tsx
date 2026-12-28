import type { CSSProperties } from 'react'
import { Download, ExternalLink, Loader2, Navigation, Phone, Plus, ScanLine, X } from 'lucide-react'
import { CODE_TO_NAME } from '../lib/mapBoundaries'
import type { FetchProgress, LeadSource, LoadedStateLeads, StoreLead } from '../lib/storeLeads'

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
  state, onStateChange, data, stats, busy, error, hasKey, compact,
  onGoogle, onOsm, onStop, onDownload, onUnhide, onClose,
}: {
  state: string
  onStateChange: (code: string) => void
  data: LoadedStateLeads | null
  stats: LeadStats | null
  busy: { source: LeadSource; progress?: FetchProgress } | null
  error: string
  hasKey: boolean
  compact?: boolean
  onGoogle: () => void
  onOsm: () => void
  onStop: () => void
  onDownload: () => void
  onUnhide: () => void
  onClose: () => void
}) {
  const p = busy?.progress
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
            onClick={onGoogle}
            disabled={!hasKey}
            title={hasKey ? 'Find every jewelry store Google lists in this state' : 'Add a Google Maps key in Settings first'}
            style={{ ...btn(true), opacity: hasKey ? 1 : 0.5 }}
          >
            {data?.google ? 'Search Google again' : 'Search Google'}
          </button>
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
            {data?.google && <>Google: {data.google.count} stores, {when(data.google.fetchedAt)}
              {!data.google.complete && ' (stopped early — search again to finish)'}. </>}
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
  const dir = `https://www.google.com/maps/dir/?api=1&destination=${lead.lat},${lead.lng}`
    + (lead.source === 'google' ? `&destination_place_id=${encodeURIComponent(lead.id.slice(2))}` : '')
  return (
    <div style={{
      position: 'absolute', left: 10, right: 10, bottom: 10, zIndex: 500,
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
