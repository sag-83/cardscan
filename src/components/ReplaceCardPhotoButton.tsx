import { useRef, useState } from 'react'
import { ImagePlus, Loader2, RefreshCw } from 'lucide-react'
import { useStore } from '../store/useStore'
import { replaceCardPhoto, type CardSide } from '../lib/replaceCardPhoto'
import type { Contact } from '../types/contact'

/**
 * "Replace photo" for one side of a card. Opens the phone's picker (Photo
 * Library / Take Photo / Choose File), swaps the photo, and rescans it so
 * any new details on the card overwrite the old ones.
 */
export function ReplaceCardPhotoButton({
  contactId, side, hasPhoto, compact = false, onUpdated,
}: {
  contactId: string
  side: CardSide
  hasPhoto: boolean
  compact?: boolean
  /** Fields that the replace + rescan changed (before → after), for forms holding a copy. */
  onUpdated?: (patch: Partial<Contact>) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const showToast = useStore((s) => s.showToast)
  const sideLabel = side === 'front' ? 'front' : 'back'

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    const before = useStore.getState().contacts.find((c) => c.id === contactId)
    try {
      const res = await replaceCardPhoto(contactId, side, file)
      const after = useStore.getState().contacts.find((c) => c.id === contactId)
      if (onUpdated && before && after) {
        const patch: Partial<Contact> = {}
        for (const key of Object.keys(after) as Array<keyof Contact>) {
          if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) {
            (patch as Record<string, unknown>)[key] = after[key]
          }
        }
        onUpdated(patch)
      }
      const parts: string[] = [`New ${sideLabel} photo saved`]
      if (res.rescanned) {
        parts.push(res.changed.length
          ? `updated ${res.changed.slice(0, 4).join(', ')}${res.changed.length > 4 ? ` +${res.changed.length - 4} more` : ''}`
          : 'no new details found on the card')
      } else if (res.rescanError) {
        parts.push(res.rescanError)
      }
      if (!res.synced) parts.push('cloud backup will retry later')
      showToast(parts.join(' · '), 5000)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Couldn’t replace the photo', 4000)
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const label = busy
    ? 'Reading card…'
    : hasPhoto ? `Replace ${sideLabel}` : `Add ${sideLabel} photo`

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => void onFile(e.target.files?.[0])}
      />
      <button
        type="button"
        disabled={busy}
        onClick={(e) => { e.stopPropagation(); inputRef.current?.click() }}
        aria-label={hasPhoto ? `Replace ${sideLabel} photo and rescan` : `Add ${sideLabel} photo and scan it`}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
          padding: compact ? '6px 10px' : '9px 12px', borderRadius: 9,
          border: '1px solid var(--border)', background: 'var(--bg3)',
          color: 'var(--accent)', fontSize: compact ? 12.5 : 13.5, fontWeight: 700,
          cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.7 : 1, whiteSpace: 'nowrap',
        }}
      >
        {busy
          ? <Loader2 size={14} className="animate-spin" aria-hidden />
          : hasPhoto ? <RefreshCw size={14} aria-hidden /> : <ImagePlus size={14} aria-hidden />}
        {label}
      </button>
    </>
  )
}
