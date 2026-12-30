import { useEffect, useState, type CSSProperties } from 'react'
import { Ban, Clock, Download, RotateCcw, ExternalLink, EyeOff, Globe, Loader2, LocateFixed, MapPin, Navigation, Phone, Plus, ScanLine, Share2, X } from 'lucide-react'
import { CODE_TO_NAME } from '../lib/mapBoundaries'
import { GOOGLE_FREE_PER_MONTH, KIND_LABEL, hardCap, type GoogleCallKind, type GoogleUsage } from '../lib/googleUsage'
import { fetchLeadDetails, type FetchProgress, type LeadDetails, type LeadSource, type LoadedStateLeads, type StoreLead } from '../lib/storeLeads'

export const LEAD_COLOR = '#4b5563'

export interface LeadStats {
  total: number
  covered: number
  closed: number
  dismissed: number
  /** Kay, Jared, Michael Kors, Macy's… never shown. */
  chains?: number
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
      {hasKey && <SearchMathHelp data={data} />}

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
          {(stats.chains ?? 0) > 0 && ` · ${stats.chains} chains & non-shops left out (casting, suppliers, gold buyers…)`}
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

/** ★★★★☆ with partial-star rounding to the nearest half. */
export function Stars({ value, size = 12 }: { value: number; size?: number }) {
  const full = Math.floor(value + 0.25)
  const half = value - full >= 0.25 && value - full < 0.75
  return (
    <span aria-label={`${value.toFixed(1)} stars`} style={{ color: '#f4b400', fontSize: size, letterSpacing: -0.5, whiteSpace: 'nowrap' }}>
      {'★'.repeat(Math.min(5, full))}{half ? '⯪' : ''}
      <span style={{ color: 'var(--border)' }}>{'★'.repeat(Math.max(0, 5 - full - (half ? 1 : 0)))}</span>
    </span>
  )
}

/** Small "from Google · not visited yet" tag — marks data that isn't one of your cards. */
export function GoogleLeadBadge({ small = false }: { small?: boolean }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0,
      padding: small ? '1px 6px' : '2px 8px', borderRadius: 99,
      fontSize: small ? 10 : 10.5, fontWeight: 800, letterSpacing: 0.2,
      background: 'rgba(66,133,244,.13)', color: '#4285f4', border: '1px solid rgba(66,133,244,.35)',
    }}>
      <span aria-hidden style={{ fontWeight: 900 }}>
        <span style={{ color: '#4285f4' }}>G</span>
      </span>
      Google · not visited yet
    </span>
  )
}

/** "Open · 10 AM – 7 PM today" from Google's weekday lines. */
function todayLine(info: LeadDetails | null): string {
  if (!info?.hours.length) return ''
  const line = info.hours[(new Date().getDay() + 6) % 7] ?? ''
  return line.replace(/^[^:]+:\s*/, '').replace(/:00/g, '')
}

/** Google Maps–style card for a tapped grey store (pin or search result). */
export function LeadSheet({
  lead, onScan, onAdd, onDismiss, onClose, skipped = false, onToggleSkip,
}: {
  lead: StoreLead
  onScan: () => void
  onAdd: () => void
  onDismiss: () => void
  onClose: () => void
  /** Marked "Not for me": stays on the map crossed out, never planned. */
  skipped?: boolean
  onToggleSkip?: () => void
}) {
  const [details, setDetails] = useState<LeadDetails | null | 'loading'>(lead.source === 'google' ? 'loading' : null)
  const [allHours, setAllHours] = useState(false)
  const [openReview, setOpenReview] = useState<number | null>(null)
  const [tab, setTab] = useState<'overview' | 'reviews'>('overview')
  useEffect(() => {
    let alive = true
    setAllHours(false)
    setOpenReview(null)
    setTab('overview')
    if (lead.source !== 'google') { setDetails(null); return }
    // Already decided against it — don't spend a Google lookup on photos / hours.
    if (skipped) { setDetails(null); return }
    setDetails('loading')
    void fetchLeadDetails(lead).then((d) => { if (alive) setDetails(d) })
    return () => { alive = false }
  }, [lead])
  const info = details && details !== 'loading' ? details : null
  const today = todayLine(info)
  const dir = `https://www.google.com/maps/dir/?api=1&destination=${lead.lat},${lead.lng}`
    + (lead.source === 'google' ? `&destination_place_id=${encodeURIComponent(lead.id.slice(2))}` : '')
  const site = lead.website?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')

  return (
    <div style={{
      position: 'absolute', left: 10, right: 10, bottom: 10, zIndex: 500,
      maxWidth: 560, maxHeight: '78%', overflowY: 'auto', overscrollBehavior: 'contain',
      background: 'var(--bg2)', borderRadius: 16, border: '1.5px solid rgba(66,133,244,.45)',
      boxShadow: '0 12px 32px rgba(0,0,0,0.32)',
    }}>
      {/* Photos, like the top of a Google Maps place */}
      {info && info.photos.length > 0 && (
        <div style={{ display: 'flex', gap: 3, overflowX: 'auto', borderRadius: '14px 14px 0 0' }}>
          {info.photos.map((ph, i) => (
            <a key={i} href={lead.mapsUrl || dir} target="_blank" rel="noreferrer"
              title={ph.by ? `Photo: ${ph.by}` : 'Open in Google Maps'}
              style={{ flex: info.photos.length === 1 ? 1 : '0 0 auto', position: 'relative', display: 'block' }}>
              <img src={ph.url} alt={`${lead.name} photo ${i + 1}`} loading="lazy"
                style={{ height: 130, width: info.photos.length === 1 ? '100%' : 'auto', maxWidth: info.photos.length === 1 ? undefined : 260, objectFit: 'cover', display: 'block', background: 'var(--bg3)' }} />
              {ph.by && (
                <span style={{ position: 'absolute', left: 6, bottom: 4, right: 6, fontSize: 9, color: '#fff', textShadow: '0 1px 2px rgba(0,0,0,.85)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {ph.by}
                </span>
              )}
            </a>
          ))}
        </div>
      )}

      <div style={{ padding: 12 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--text)', lineHeight: 1.25 }}>{lead.name}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 3, fontSize: 12, color: 'var(--text2)' }}>
              {typeof lead.rating === 'number' && (
                <>
                  <b>{lead.rating.toFixed(1)}</b>
                  <Stars value={lead.rating} />
                  {lead.reviews ? <span style={{ color: 'var(--text3)' }}>({lead.reviews.toLocaleString()})</span> : null}
                  <span style={{ color: 'var(--text3)' }}>·</span>
                </>
              )}
              <span style={{ color: 'var(--text3)' }}>{info?.category || 'Jewelry store'}</span>
            </div>
            <div style={{ marginTop: 5 }}><GoogleLeadBadge /></div>
            {skipped && (
              <div style={{
                marginTop: 7, padding: '6px 9px', borderRadius: 9, fontSize: 12, fontWeight: 700, lineHeight: 1.35,
                background: 'var(--chip-danger-bg)', color: 'var(--chip-danger-fg)', display: 'inline-flex', alignItems: 'center', gap: 6,
              }}>
                <X className="size-3.5 shrink-0" aria-hidden />
                You marked this “Not for me” — it’s left out of trips.
              </div>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={ghost}>
            <X className="size-3.5" aria-hidden />
          </button>
        </div>

        {/* Overview / Reviews, like Google Maps */}
        <div role="tablist" style={{ display: 'flex', gap: 18, marginTop: 10, borderBottom: '1px solid var(--border2)' }}>
          {(['overview', 'reviews'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              style={{
                background: 'none', border: 'none', padding: '6px 2px', cursor: 'pointer', fontSize: 13, fontWeight: 750,
                color: tab === t ? 'var(--accent)' : 'var(--text3)',
                borderBottom: `2.5px solid ${tab === t ? 'var(--accent)' : 'transparent'}`, marginBottom: -1,
              }}
            >
              {t === 'overview' ? 'Overview' : `Reviews${info?.reviews.length ? ` (${info.reviews.length})` : ''}`}
            </button>
          ))}
        </div>

        {tab === 'overview' && (<>
        {/* Round action buttons, Google Maps style */}
        <div style={{ display: 'flex', gap: 6, marginTop: 10, overflowX: 'auto', paddingBottom: 2 }}>
          <RoundAction primary label="Directions" href={dir} icon={<Navigation className="size-4" aria-hidden />} />
          <RoundAction primary label="Scan card" onClick={onScan} icon={<ScanLine className="size-4" aria-hidden />} />
          <RoundAction
            label="Share"
            onClick={() => {
              const url = lead.mapsUrl || dir
              const text = [lead.name, lead.fullAddress].filter(Boolean).join(' — ')
              if (navigator.share) void navigator.share({ title: lead.name, text, url }).catch(() => {})
              else void navigator.clipboard?.writeText(`${text}\n${url}`)
            }}
            icon={<Share2 className="size-4" aria-hidden />}
          />
          <RoundAction label="Add" onClick={onAdd} icon={<Plus className="size-4" aria-hidden />} />
          {lead.phone && <RoundAction label="Call" href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`} icon={<Phone className="size-4" aria-hidden />} />}
          {lead.website && <RoundAction label="Website" href={lead.website} icon={<Globe className="size-4" aria-hidden />} />}
          {lead.mapsUrl && <RoundAction label="Google Maps" href={lead.mapsUrl} icon={<ExternalLink className="size-4" aria-hidden />} />}
          {onToggleSkip && (
            <RoundAction
              label={skipped ? 'Undo ✕' : 'Not for me'}
              onClick={onToggleSkip}
              icon={skipped ? <RotateCcw className="size-4" aria-hidden /> : <Ban className="size-4" aria-hidden />}
            />
          )}
          <RoundAction label="Hide" onClick={onDismiss} icon={<EyeOff className="size-4" aria-hidden />} />
        </div>

        {/* Info rows */}
        <div style={{ marginTop: 8, borderTop: '1px solid var(--border2)' }}>
          {lead.fullAddress && (
            <InfoRow icon={<MapPin className="size-4" aria-hidden />}>
              <a href={lead.mapsUrl || dir} target="_blank" rel="noreferrer" style={{ color: 'var(--text)', textDecoration: 'none' }}>{lead.fullAddress}</a>
            </InfoRow>
          )}
          {lead.closed && (
            <InfoRow icon={<Clock className="size-4" aria-hidden />}>
              <b style={{ color: 'var(--chip-danger-fg)' }}>{lead.closed === 'permanent' ? 'Permanently closed' : 'Temporarily closed'}</b>
            </InfoRow>
          )}
          {!lead.closed && info && info.hours.length > 0 && (
            <InfoRow icon={<Clock className="size-4" aria-hidden />}>
              <button type="button" onClick={() => setAllHours((v) => !v)} style={{ ...linkBtn, color: 'var(--text)', fontWeight: 500, textAlign: 'left' }}>
                <StatusLine text={info.statusLine || (today ? `Today ${today}` : 'Hours')} />{' '}
                <span style={{ color: 'var(--accent)' }}>{allHours ? '▲' : '▼'}</span>
              </button>
              {allHours && (
                <div style={{ marginTop: 3, color: 'var(--text2)', fontSize: 12, lineHeight: 1.55 }}>
                  {info.hours.map((h, i) => (
                    <div key={h} style={{ fontWeight: i === (new Date().getDay() + 6) % 7 ? 800 : 400 }}>{h}</div>
                  ))}
                </div>
              )}
            </InfoRow>
          )}
          {lead.phone && (
            <InfoRow icon={<Phone className="size-4" aria-hidden />}>
              <a href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`} style={{ color: 'var(--text)', textDecoration: 'none' }}>{lead.phone}</a>
            </InfoRow>
          )}
          {site && (
            <InfoRow icon={<Globe className="size-4" aria-hidden />}>
              <a href={lead.website} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', textDecoration: 'none', wordBreak: 'break-all' }}>{site}</a>
            </InfoRow>
          )}
          {info?.plusCode && (
            <InfoRow icon={<LocateFixed className="size-4" aria-hidden />}>
              <span style={{ color: 'var(--text2)' }}>{info.plusCode}</span>
            </InfoRow>
          )}
        </div>

        {details === 'loading' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 11.5, color: 'var(--text3)' }}>
            <Loader2 className="size-3.5 animate-spin" aria-hidden /> Loading photos, hours and reviews from Google…
          </div>
        )}
        {info?.limited && (
          <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--text3)' }}>
            Free photo, hours &amp; review lookups are used up this month — tap Google Maps to see them there.
          </div>
        )}
        {info?.summary && <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text2)', lineHeight: 1.45 }}>{info.summary}</div>}
        </>)}

        {tab === 'reviews' && info && info.reviews.length === 0 && details !== 'loading' && (
          <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--text3)' }}>
            {info.limited ? 'Free review lookups are used up this month.' : 'No written reviews from Google yet.'}{' '}
            {lead.mapsUrl && <a href={lead.mapsUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>Open in Google Maps</a>}
          </div>
        )}
        {tab === 'reviews' && info && info.reviews.length > 0 && (
          <div style={{ marginTop: 8 }}>
            {typeof lead.rating === 'number' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <span style={{ fontSize: 28, fontWeight: 800, color: 'var(--text)' }}>{lead.rating.toFixed(1)}</span>
                <div>
                  <Stars value={lead.rating} size={14} />
                  <div style={{ fontSize: 11.5, color: 'var(--text3)' }}>{lead.reviews?.toLocaleString() ?? ''} reviews on Google</div>
                </div>
              </div>
            )}
            {info.reviews.map((r, i) => (
              <div key={i} style={{ padding: '6px 0', borderBottom: i < info.reviews.length - 1 ? '1px solid var(--border2)' : 'none' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text2)' }}>
                  <b style={{ color: 'var(--text)' }}>{r.author}</b>
                  {typeof r.rating === 'number' && <Stars value={r.rating} size={11} />}
                  {r.when && <span style={{ color: 'var(--text3)' }}>{r.when}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => setOpenReview((v) => (v === i ? null : i))}
                  style={{
                    ...linkBtn, color: 'var(--text2)', fontWeight: 400, textAlign: 'left', fontSize: 12, lineHeight: 1.45, marginTop: 2,
                    display: '-webkit-box', WebkitLineClamp: openReview === i ? 'unset' : 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                  } as CSSProperties}
                >
                  {r.text}
                </button>
              </div>
            ))}
            {lead.mapsUrl && (
              <a href={lead.mapsUrl} target="_blank" rel="noreferrer" style={{ display: 'inline-block', marginTop: 4, fontSize: 12, fontWeight: 700, color: 'var(--accent)', textDecoration: 'none' }}>
                All {lead.reviews ? lead.reviews.toLocaleString() : ''} reviews on Google Maps →
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** First word ("Open" / "Closed") in green / red, the rest plain — like Google Maps. */
function StatusLine({ text }: { text: string }) {
  const m = text.match(/^(Open 24 hours|Open|Closed)(.*)$/)
  if (!m) return <span>{text}</span>
  const open = m[1].startsWith('Open')
  return (
    <span>
      <b style={{ color: open ? '#1e8e3e' : 'var(--chip-danger-fg)' }}>{m[1]}</b>{m[2]}
    </span>
  )
}

function RoundAction({ label, icon, onClick, href, primary = false }: {
  label: string; icon: React.ReactNode; onClick?: () => void; href?: string; primary?: boolean
}) {
  const circle: CSSProperties = {
    width: 38, height: 38, borderRadius: 99, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: primary ? 'var(--accent)' : 'rgba(66,133,244,.12)', color: primary ? '#fff' : 'var(--accent)',
    border: primary ? 'none' : '1px solid rgba(66,133,244,.3)',
  }
  const wrap: CSSProperties = {
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, minWidth: 58, flexShrink: 0,
    fontSize: 10.5, fontWeight: 700, color: 'var(--text2)', textDecoration: 'none',
    background: 'none', border: 'none', padding: 0, cursor: 'pointer',
  }
  const body = (<><span style={circle}>{icon}</span>{label}</>)
  return href
    ? <a href={href} target="_blank" rel="noreferrer" style={wrap}>{body}</a>
    : <button type="button" onClick={onClick} style={wrap}>{body}</button>
}

function InfoRow({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '8px 2px', borderBottom: '1px solid var(--border2)', fontSize: 12.5 }}>
      <span style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 1 }}>{icon}</span>
      <div style={{ minWidth: 0, flex: 1 }}>{children}</div>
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

export interface LeadRunNote { tone: 'done' | 'info' | 'error'; text: string }

/** One line under the map chips while grey pins are on: progress + free searches left. */
export function LeadsStrip({
  state, stats, data, usage, busy, hasKey, note, compact, onContinue, onOpen,
}: {
  state: string
  stats: LeadStats | null
  data: LoadedStateLeads | null
  usage: GoogleUsage
  busy: { source: LeadSource; progress?: FetchProgress } | null
  hasKey: boolean
  note: LeadRunNote | null
  compact?: boolean
  onContinue: () => void
  onOpen: () => void
}) {
  const g = data?.google
  const done = Boolean(g?.complete)
  const unfinished = Boolean(g && !g.complete)
  const pct = Math.min(100, (usage.used.searches / Math.max(1, usage.limit)) * 100)
  const tone = pct >= 100 ? '#ff3b30' : pct >= 80 ? '#ff9500' : '#34c759'
  const noteColor = note?.tone === 'error' ? 'var(--chip-danger-fg)' : note?.tone === 'done' ? '#34c759' : 'var(--text2)'
  const lastError = !note && unfinished ? g?.lastError : ''
  return (
    <div style={{ flexShrink: 0, borderBottom: '1px solid var(--border2)', background: 'var(--bg2)' }}>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: compact ? '4px 8px' : '6px 10px',
        fontSize: compact ? 11.5 : 12, whiteSpace: 'nowrap', overflow: 'hidden',
      }}>
        <span style={{ width: 8, height: 8, borderRadius: 99, background: LEAD_COLOR, flexShrink: 0 }} />
        <button
          type="button"
          onClick={onOpen}
          title="Open the stores panel"
          style={{
            border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--text)', font: 'inherit',
            fontWeight: 800, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', display: 'inline-flex', alignItems: 'center', gap: 6,
          }}
        >
          {state}: {stats ? `${stats.left.length} to visit` : 'not searched'}
          {!compact && stats && (
            <span style={{ color: 'var(--text3)', fontWeight: 500 }}>
              · {stats.total} found · {stats.covered} yours
            </span>
          )}
          {done && <span style={{ color: '#34c759', fontWeight: 800 }}>✓ done</span>}
        </button>
        {busy && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--text2)', fontWeight: 700, flexShrink: 0 }}>
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            {busy.progress ? `${busy.progress.calls} · ${busy.progress.found}` : '…'}
          </span>
        )}
        {hasKey && (
          <span
            title={`${usage.used.searches} of ${usage.limit} free store searches used this month (all devices)`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--text3)', flexShrink: 0 }}
          >
            <span style={{ width: compact ? 36 : 60, height: 5, borderRadius: 99, background: 'var(--bg3)', overflow: 'hidden', display: 'inline-block' }}>
              <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: tone }} />
            </span>
            <b style={{ color: tone }}>{usage.left}</b>{compact ? ' free' : ' free searches left'}
          </span>
        )}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 5, flexShrink: 0 }}>
          {hasKey && unfinished && !busy && usage.left > 0 && (
            <button type="button" onClick={onContinue} style={{ ...btn(true), padding: compact ? '4px 8px' : '5px 9px', fontSize: 11.5 }}>
              Continue
            </button>
          )}
          {done && !busy && (
            <button type="button" onClick={onOpen} style={{ ...btn(true), padding: compact ? '4px 8px' : '5px 9px', fontSize: 11.5 }}>
              Next state
            </button>
          )}
          <button type="button" onClick={onOpen} style={{ ...btn(false), padding: compact ? '4px 8px' : '5px 9px', fontSize: 11.5 }}>
            {compact ? 'More' : 'Details'}
          </button>
        </span>
      </div>
      {(note || lastError) && (
        <div style={{
          padding: compact ? '0 8px 4px 24px' : '0 10px 6px 26px', fontSize: 11, lineHeight: 1.35, fontWeight: 650,
          color: note ? noteColor : 'var(--chip-danger-fg)',
        }}>
          {note ? note.text : `Last search stopped: ${lastError}`}
        </div>
      )}
    </div>
  )
}

/** Plain-words explainer of what a "search" is and what the free amount covers. */
export function SearchMathHelp({ data }: { data: LoadedStateLeads | null }) {
  const g = data?.google
  const perSearch = g && g.calls > 0 ? g.count / g.calls : null
  return (
    <details style={{ fontSize: 11.5, color: 'var(--text2)', lineHeight: 1.5 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 750, color: 'var(--accent)' }}>How searches work (and what the free 950 means)</summary>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
        <li>One <b>search</b> = Google looks inside one square of the map and returns <b>up to 20 stores</b>.</li>
        <li>If a square comes back with 20 (it&apos;s full), it&apos;s split into 4 smaller squares and each is searched, until every square has fewer than 20. Busy areas (Edison, Jersey City…) need many small squares; empty areas need one.</li>
        <li>Because a full square&apos;s 20 stores show up again in its smaller squares, a whole state averages about <b>1–2 new stores per search</b>
          {perSearch ? <> — {data?.state} so far: {g!.count} stores from {g!.calls} searches ({perSearch.toFixed(1)} per search)</> : null}.
        </li>
        <li>Google gives <b>1,000 of these searches free every month</b>; the app stops at 950 to be safe, counted on all your devices. A state like New Jersey takes roughly 600–1,000, so it may finish over two months — still free.</li>
        <li>Each run does up to 600, then pauses. <b>Continue</b> picks up the squares not searched yet — no square is searched twice. When there are none left, the state shows <b>✓ done</b>.</li>
        <li>Opening a store&apos;s photos &amp; hours is a separate free allowance (950 a month), so it doesn&apos;t use up searches.</li>
      </ul>
    </details>
  )
}
