import { useState, type CSSProperties } from 'react'
import { useStore } from '../store/useStore'
import { saveMapsKeyToCloud } from '../lib/storeLeads'
import { hardCap, setSearchLimit, useGoogleUsage } from '../lib/googleUsage'
import { UsageMeter } from './StoreLeadsPanel'

/** Settings → Google Maps key: used by Trips → Stores to visit (and shop hours). */
export function MapsKeyPanel() {
  const mapsApiKey = useStore((s) => s.mapsApiKey)
  const setMapsApiKey = useStore((s) => s.setMapsApiKey)
  const showToast = useStore((s) => s.showToast)
  const [draft, setDraft] = useState(mapsApiKey)
  const [show, setShow] = useState(false)
  const dirty = draft.trim() !== mapsApiKey.trim()
  const usage = useGoogleUsage()
  const [limitDraft, setLimitDraft] = useState(String(usage.limit))

  const save = async () => {
    const key = draft.trim()
    if (key && !/^AIza[0-9A-Za-z_-]{30,}$/.test(key)) {
      showToast('That doesn\'t look like a Google key — it starts with "AIza"')
      return
    }
    setMapsApiKey(key)
    const synced = await saveMapsKeyToCloud(key)
    showToast(key
      ? (synced ? 'Google Maps key saved — your other devices get it too' : 'Google Maps key saved on this device')
      : 'Google Maps key removed')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '13px 16px' }}>
      <label style={labelStyle} htmlFor="maps-key">Google Maps API key</label>
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          id="maps-key"
          type={show ? 'text' : 'password'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="AIza…"
          autoComplete="off"
          spellCheck={false}
          style={inputStyle}
        />
        <button type="button" onClick={() => setShow((v) => !v)} style={smallBtn(false)}>
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
      {dirty && (
        <button type="button" onClick={() => void save()} style={smallBtn(true)}>
          Save key
        </button>
      )}
      <div style={{ fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.5 }}>
        Used by Trips → <b>Stores to visit</b> to find every jewelry store in a state. The key needs
        <b> Places API (New)</b> and <b>Maps JavaScript API</b> turned on, and should be limited to this
        app's web address in Google Cloud.
      </div>
      {mapsApiKey && (
        <>
          <UsageMeter usage={usage} detailed />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label htmlFor="places-limit" style={{ fontSize: 12.5, color: 'var(--text2)', fontWeight: 700 }}>
              Monthly store-search limit (max {hardCap('searches')})
            </label>
            <input
              id="places-limit"
              type="number"
              min={1}
              max={hardCap('searches')}
              step={50}
              value={limitDraft}
              onChange={(e) => setLimitDraft(e.target.value)}
              style={{ ...inputStyle, flex: '0 0 110px', fontFamily: 'inherit', padding: '8px 10px' }}
            />
            {Number(limitDraft) > 0 && Number(limitDraft) !== usage.limit && (
              <button
                type="button"
                onClick={() => {
                  const n = Math.min(hardCap('searches'), Number(limitDraft))
                  setSearchLimit(n)
                  setLimitDraft(String(n))
                  showToast(`Limit set to ${n.toLocaleString()} store searches a month`)
                }}
                style={smallBtn(true)}
              >
                Save limit
              </button>
            )}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text3)', lineHeight: 1.5 }}>
            Every Google call the app makes is counted on all your devices together, and each kind stops
            before Google&apos;s free monthly amount — so this key stays free. You can set the store-search
            limit lower, never higher than the free amount.
          </div>
        </>
      )}
    </div>
  )
}

const labelStyle: CSSProperties = {
  fontSize: 11, color: 'var(--text3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px',
}
const inputStyle: CSSProperties = {
  flex: 1, minWidth: 0, padding: '12px 14px', background: 'var(--bg3)', border: '1.5px solid var(--border)',
  borderRadius: 10, color: 'var(--text)', fontSize: 15, fontFamily: 'ui-monospace, monospace',
}
function smallBtn(primary: boolean): CSSProperties {
  return {
    padding: '10px 14px', borderRadius: 10, fontSize: 13.5, fontWeight: 800, cursor: 'pointer',
    border: primary ? 'none' : '1.5px solid var(--border)',
    background: primary ? 'var(--accent)' : 'var(--bg3)', color: primary ? '#fff' : 'var(--text)',
  }
}
