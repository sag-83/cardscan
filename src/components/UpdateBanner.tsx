import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, RefreshCw, X } from 'lucide-react'
import { applyUpdate } from '../lib/appUpdate'

/** "A new version is ready" bar — replaces the old confirm() pop-up. */
export function UpdateBanner({ onLater }: { onLater: () => void }) {
  const [updating, setUpdating] = useState(false)
  return createPortal(
    <div
      role="status"
      style={{
        position: 'fixed', left: 10, right: 10, top: 'calc(env(safe-area-inset-top, 0px) + 10px)', zIndex: 2000,
        maxWidth: 460, margin: '0 auto',
        display: 'flex', alignItems: 'center', gap: 10, padding: '10px 10px 10px 14px', borderRadius: 14,
        background: 'var(--bg2)', border: '1.5px solid var(--accent)', color: 'var(--text)',
        boxShadow: '0 10px 30px rgba(0,0,0,.3)',
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 800 }}>
          {updating ? 'Updating…' : 'A new version is ready'}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 1 }}>
          {updating ? 'Saving your data and loading the latest app' : 'Your data stays — takes a second.'}
        </div>
      </div>
      <button
        type="button"
        disabled={updating}
        onClick={() => { setUpdating(true); void applyUpdate() }}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 12px', borderRadius: 10,
          border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13.5, fontWeight: 800,
          cursor: updating ? 'default' : 'pointer', opacity: updating ? 0.8 : 1, flexShrink: 0,
        }}
      >
        {updating
          ? <Loader2 className="size-4 animate-spin" aria-hidden />
          : <RefreshCw className="size-4" aria-hidden />}
        {updating ? 'Updating' : 'Update now'}
      </button>
      {!updating && (
        <button
          type="button"
          onClick={onLater}
          aria-label="Later"
          style={{
            width: 30, height: 30, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg3)',
            color: 'var(--text2)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0,
          }}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </div>,
    document.body,
  )
}
