import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { useStore } from '../store/useStore'
import { addScannerProfile, removeScannerProfile, scannedBy, useScannerProfiles } from '../lib/scannerProfiles'

/** Settings → Scanned by: the people a new scan can be credited to. */
export function ScannerProfilesPanel() {
  const profiles = useScannerProfiles()
  const contacts = useStore((s) => s.contacts)
  const showToast = useStore((s) => s.showToast)
  const [draft, setDraft] = useState('')

  const countFor = (p: string) => contacts.filter((c) => scannedBy(c) === p).length

  const add = async () => {
    const res = await addScannerProfile(draft)
    if (!res.ok) { showToast(res.error ?? 'Could not add'); return }
    setDraft('')
  }

  return (
    <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 13, color: 'var(--text3)', lineHeight: 1.4 }}>
        Every new scan asks who scanned it. Older cards count as AG.
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {profiles.map((p) => (
          <span
            key={p}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, height: 34, padding: '0 6px 0 12px',
              borderRadius: 999, border: '1px solid var(--border2)', background: 'var(--bg3)', fontWeight: 800,
            }}
          >
            {p}
            <span style={{ fontWeight: 600, fontSize: 12, color: 'var(--text3)' }}>{countFor(p)} cards</span>
            <button
              type="button"
              aria-label={`Remove ${p}`}
              disabled={profiles.length <= 1}
              onClick={() => {
                if (!window.confirm(`Remove ${p} from the scan picker? Cards ${p} already scanned keep their label.`)) return
                void removeScannerProfile(p)
              }}
              style={{
                width: 24, height: 24, borderRadius: 999, border: 'none', background: 'transparent',
                color: 'var(--text3)', cursor: profiles.length <= 1 ? 'default' : 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: profiles.length <= 1 ? 0.35 : 1,
              }}
            >
              <X size={14} />
            </button>
          </span>
        ))}
      </div>
      <form
        onSubmit={(e) => { e.preventDefault(); void add() }}
        style={{ display: 'flex', gap: 8 }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add a person (initials, e.g. RK)"
          maxLength={6}
          style={{
            flex: 1, height: 38, borderRadius: 10, border: '1px solid var(--border2)', background: 'var(--bg3)',
            color: 'var(--text)', padding: '0 12px', fontSize: 15, textTransform: 'uppercase',
          }}
        />
        <button
          type="submit"
          aria-label="Add person"
          style={{
            width: 38, height: 38, borderRadius: 10, border: 'none', background: 'var(--accent)', color: '#fff',
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
          }}
        >
          <Plus size={18} strokeWidth={2.5} />
        </button>
      </form>
    </div>
  )
}
