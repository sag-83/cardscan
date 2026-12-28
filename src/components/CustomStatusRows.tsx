import { useRef, useState } from 'react'
import { Handshake, History, Package, Plus, RotateCcw, Tag, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useStore } from '../store/useStore'
import {
  addStatusToCard,
  removeStatusFromCard,
  restoreBuiltInStatus,
  toggleContactStatus,
  useCustomStatuses,
  useVisibleBuiltIns,
} from '../lib/customStatuses'
import { saveContactToDB } from '../lib/supabase'
import { IS_DEMO_MODE } from '../lib/demo'
import type { Contact } from '../types/contact'
import { BUILT_IN_STATUS_LABELS, type BuiltInStatusKey, type CustomStatus } from '../types/status'

const SWIPE_TO_DELETE_PX = 70

const BUILT_IN_STYLE: Record<BuiltInStatusKey, { color: string; icon: ReactNode }> = {
  visited: { color: 'var(--chip-success-fg)', icon: <Package size={16} strokeWidth={2} /> },
  is_customer: { color: 'var(--accent)', icon: <Handshake size={16} strokeWidth={2} /> },
  is_old_customer: { color: 'var(--chip-warning-fg)', icon: <History size={16} strokeWidth={2} /> },
}
const BUILT_IN_ORDER: BuiltInStatusKey[] = ['visited', 'is_customer', 'is_old_customer']

/**
 * Status rows on a card and "+ Add status".
 * The three built-ins always show as toggles. A user-added status only shows
 * on cards that have it, so the list doesn't grow on every card. Everything
 * else is one tap away as a chip under "+ Add status".
 */
export function CustomStatusRows({ contact }: { contact: Contact }) {
  const statuses = useCustomStatuses()
  const showToast = useStore((s) => s.showToast)

  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [addError, setAddError] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const visibleBuiltIns = useVisibleBuiltIns()
  const updateContact = useStore((s) => s.updateContact)
  const allContacts = useStore((s) => s.contacts)

  const onToggleBuiltIn = async (key: BuiltInStatusKey) => {
    const next = { ...contact, [key]: !contact[key] }
    updateContact(contact.id, { [key]: next[key] } as Partial<Contact>)
    if (IS_DEMO_MODE) return
    const saved = await saveContactToDB(next)
    if (!saved) showToast('Saved on this device — Supabase backup failed, will retry later')
  }

  const hiddenHere = new Set(contact.hidden_statuses ?? [])

  const saveCard = async (next: Contact) => {
    if (IS_DEMO_MODE) return
    const saved = await saveContactToDB(next)
    if (!saved) showToast('Saved on this device — Supabase backup failed, will retry later')
  }

  /** Remove from this card only. */
  const confirmRemove = async (statusId: string, label: string) => {
    setBusy(true)
    try {
      const next = removeStatusFromCard(contact, statusId)
      setConfirmId(null)
      showToast(`Removed “${label}” from this card`)
      await saveCard(next)
    } finally {
      setBusy(false)
    }
  }

  const restoreBuiltIn = async (key: BuiltInStatusKey) => {
    setBusy(true)
    try {
      const res = await restoreBuiltInStatus(key)
      showToast(`Restored “${BUILT_IN_STATUS_LABELS[key]}”${res.cardsUpdated ? ` on ${res.cardsUpdated} card${res.cardsUpdated === 1 ? '' : 's'}` : ''}`, 4000)
    } finally {
      setBusy(false)
    }
  }

  /** Take a user-added status off this card; it goes back to the + chips. */
  const takeOff = async (status: CustomStatus) => {
    const next = toggleContactStatus(contact, status.id)
    setConfirmId(null)
    showToast(`Removed “${status.label}” — tap + Add status to put it back`)
    await saveCard(next)
  }

  const submitAdd = async (label = draft) => {
    setBusy(true)
    try {
      const res = await addStatusToCard(contact, label)
      if (!res.contact) {
        setAddError(res.error ?? 'Could not add that status.')
        return
      }
      setDraft('')
      setAddError('')
      setAdding(false)
      showToast(res.synced === false
        ? `Created “${res.label}” on this device only — Supabase didn’t save it (check the app_settings table). It retries on next sync.`
        : res.reused
          ? `“${res.label}” added to this card`
          : `Created “${res.label}” — other cards can add it from + Add status`, res.synced === false ? 7000 : undefined)
      await saveCard(res.contact)
    } finally {
      setBusy(false)
    }
  }

  const onCard = new Set(contact.custom_statuses ?? [])
  /** Cards using each status — most-used chips come first. */
  const usage = new Map<string, number>()
  for (const other of allContacts) for (const id of other.custom_statuses ?? []) usage.set(id, (usage.get(id) ?? 0) + 1)

  /** One-tap chips: every status this card doesn't have yet. */
  const available = [
    ...BUILT_IN_ORDER.filter((k) => visibleBuiltIns[k] && hiddenHere.has(k)).map((k) => BUILT_IN_STATUS_LABELS[k]),
    ...statuses
      .filter((st) => !onCard.has(st.id))
      .sort((a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) || a.label.localeCompare(b.label))
      .map((st) => st.label),
  ]
  const draftKey = draft.trim().toLowerCase()
  const suggestions = available.filter((l) => !draftKey || l.toLowerCase().includes(draftKey))
  const exactExists = Boolean(draftKey) && [...available, ...statuses.map((st) => st.label)]
    .some((l) => l.toLowerCase() === draftKey)

  const hiddenBuiltIns = BUILT_IN_ORDER.filter((key) => !visibleBuiltIns[key])

  return (
    <>
      {BUILT_IN_ORDER.filter((key) => visibleBuiltIns[key] && !hiddenHere.has(key)).map((key) => (
        <StatusRow
          key={key}
          label={BUILT_IN_STATUS_LABELS[key]}
          color={BUILT_IN_STYLE[key].color}
          icon={BUILT_IN_STYLE[key].icon}
          active={Boolean(contact[key])}
          confirming={confirmId === key}
          busy={busy}
          onToggle={() => void onToggleBuiltIn(key)}
          onAskDelete={() => setConfirmId(key)}
          onCancelDelete={() => setConfirmId(null)}
          onConfirmDelete={() => void confirmRemove(key, BUILT_IN_STATUS_LABELS[key])}
        />
      ))}

      {statuses.filter((status) => onCard.has(status.id)).map((status) => (
        <StatusRow
          key={status.id}
          label={status.label}
          color={status.color}
          icon={<Tag size={15} strokeWidth={2} />}
          active
          hint="Tap or 🗑 to take it off this card"
          confirming={false}
          busy={busy}
          onToggle={() => void takeOff(status)}
          onAskDelete={() => void takeOff(status)}
          onCancelDelete={() => setConfirmId(null)}
          onConfirmDelete={() => void takeOff(status)}
        />
      ))}

      {adding ? (
        <div style={{ padding: '10px 16px 12px', borderBottom: '1px solid var(--border2)' }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              autoFocus={!available.length}
              value={draft}
              onChange={(e) => { setDraft(e.target.value); setAddError('') }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitAdd()
                if (e.key === 'Escape') { setAdding(false); setDraft(''); setAddError('') }
              }}
              placeholder={available.length ? 'Pick below, or type a new status' : 'New status, e.g. VIP'}
              aria-label="New status name"
              maxLength={40}
              style={{
                flex: 1, minWidth: 0, padding: '9px 11px', borderRadius: 10,
                border: '1.5px solid var(--border)', background: 'var(--bg3)',
                color: 'var(--text)', fontSize: 15,
              }}
            />
            <button
              type="button"
              disabled={busy || !draft.trim()}
              onClick={() => void submitAdd()}
              style={smallBtn('var(--accent)', '#fff', busy || !draft.trim())}
            >
              {exactExists || !draftKey ? 'Add' : 'Create'}
            </button>
            <button
              type="button"
              onClick={() => { setAdding(false); setDraft(''); setAddError('') }}
              style={smallBtn('var(--bg3)', 'var(--text2)', false)}
            >
              Cancel
            </button>
          </div>
          <div style={{ fontSize: 12, marginTop: 6, color: addError ? 'var(--danger, #ff453a)' : 'var(--text3)' }}>
            {addError
              || (available.length
                ? 'Tap one you’ve used before, or type a new name and press Add.'
                : 'Type a name and press Add. Typing an existing name (any capitals) reuses it.')}
          </div>
          {draftKey && !suggestions.length && !exactExists && (
            <div style={{ fontSize: 12, marginTop: 6, color: 'var(--text3)' }}>
              No saved status matches — Create makes “{draft.trim()}”.
            </div>
          )}
          {suggestions.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
              {suggestions.map((label) => (
                <button
                  key={label}
                  type="button"
                  disabled={busy}
                  onClick={() => void submitAdd(label)}
                  style={{
                    padding: '7px 12px', borderRadius: 999, border: '1px solid var(--border)',
                    background: 'var(--bg3)', color: 'var(--text)', fontSize: 13.5, fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  + {label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          style={{
            display: 'flex', alignItems: 'center', gap: 12, width: '100%',
            padding: '12px 16px', border: 'none', borderBottom: '1px solid var(--border2)',
            background: 'transparent', cursor: 'pointer', color: 'var(--accent)',
            fontSize: 15, fontWeight: 600, textAlign: 'left',
          }}
        >
          <span style={{
            width: 32, height: 32, borderRadius: '50%', background: 'var(--bg4)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          }}>
            <Plus size={16} strokeWidth={2.4} />
          </span>
          Add status
        </button>
      )}
      {hiddenBuiltIns.length > 0 && (
        <div style={{
          padding: '10px 16px', borderBottom: '1px solid var(--border2)',
          fontSize: 12.5, color: 'var(--text3)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8,
        }}>
          <span>Deleted:</span>
          {hiddenBuiltIns.map((key) => (
            <button
              key={key}
              type="button"
              disabled={busy}
              onClick={() => void restoreBuiltIn(key)}
              aria-label={`Restore ${BUILT_IN_STATUS_LABELS[key]}`}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 9px',
                borderRadius: 999, border: '1px solid var(--border)', background: 'var(--bg3)',
                color: 'var(--text2)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
              }}
            >
              <RotateCcw size={12} aria-hidden /> Restore {BUILT_IN_STATUS_LABELS[key]}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function StatusRow({
  label, color, icon, active, confirming, busy, hint,
  onToggle, onAskDelete, onCancelDelete, onConfirmDelete,
}: {
  hint?: string
  label: string
  color: string
  icon: ReactNode
  active: boolean
  confirming: boolean
  busy: boolean
  onToggle: () => void
  onAskDelete: () => void
  onCancelDelete: () => void
  onConfirmDelete: () => void
}) {
  // Swipe right on the row → ask to delete (same as tapping the trash can).
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const swiped = useRef(false)
  const [dragX, setDragX] = useState(0)

  if (confirming) {
    return (
      <div style={{
        padding: '12px 16px', borderBottom: '1px solid var(--border2)',
        background: 'color-mix(in srgb, var(--danger, #ff453a) 10%, transparent)',
      }}>
        <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--text)', lineHeight: 1.4 }}>
          Remove “{label}” from this card?
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text3)', marginTop: 2, lineHeight: 1.4 }}>
          Only this card changes — every other card keeps it. To bring it back, tap Add status and type the same name.
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button type="button" onClick={onCancelDelete} disabled={busy} style={smallBtn('var(--bg3)', 'var(--text)', busy)}>
            No, keep it
          </button>
          <button type="button" onClick={onConfirmDelete} disabled={busy} style={smallBtn('var(--danger, #ff453a)', '#fff', busy)}>
            {busy ? 'Removing…' : 'Yes, remove'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      onClick={() => {
        if (swiped.current) { swiped.current = false; return }
        onToggle()
      }}
      onTouchStart={(e) => {
        const t = e.touches[0]
        touchStart.current = { x: t.clientX, y: t.clientY }
      }}
      onTouchMove={(e) => {
        const start = touchStart.current
        if (!start) return
        const t = e.touches[0]
        const dx = t.clientX - start.x
        const dy = Math.abs(t.clientY - start.y)
        if (dy > 30) { touchStart.current = null; setDragX(0); return }
        setDragX(Math.max(0, Math.min(dx, 110)))
      }}
      onTouchEnd={() => {
        if (dragX >= SWIPE_TO_DELETE_PX) {
          swiped.current = true
          onAskDelete()
        }
        touchStart.current = null
        setDragX(0)
      }}
      style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px',
        borderBottom: '1px solid var(--border2)', cursor: 'pointer',
        transform: dragX ? `translateX(${dragX}px)` : undefined,
        transition: dragX ? undefined : 'transform 0.18s ease',
        background: dragX >= SWIPE_TO_DELETE_PX ? 'color-mix(in srgb, var(--danger, #ff453a) 12%, transparent)' : undefined,
      }}
    >
      <div style={{
        width: 32, height: 32, borderRadius: '50%',
        background: active ? color : 'var(--bg4)',
        color: active ? '#fff' : 'var(--text2)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        flexShrink: 0, transition: 'background 0.2s',
      }}>
        {icon}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          fontSize: 15, fontWeight: 600, color: active ? color : 'var(--text)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {label}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 1 }}>
          {hint ?? 'Tap to toggle · swipe right or 🗑 to remove from this card'}
        </div>
      </div>
      <button
        type="button"
        aria-label={`Delete status ${label}`}
        onClick={(e) => { e.stopPropagation(); onAskDelete() }}
        style={{
          width: 32, height: 32, borderRadius: 8, border: 'none', flexShrink: 0,
          background: 'transparent', color: 'var(--text3)', cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        <Trash2 size={16} strokeWidth={2} />
      </button>
      <div style={{
        width: 44, height: 26, borderRadius: 13,
        background: active ? color : 'var(--bg4)',
        position: 'relative', transition: 'background 0.2s', flexShrink: 0,
      }}>
        <div style={{
          position: 'absolute', top: 3, left: active ? 21 : 3,
          width: 20, height: 20, borderRadius: '50%',
          background: '#fff', transition: 'left 0.2s',
          boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
        }} />
      </div>
    </div>
  )
}

function smallBtn(bg: string, fg: string, disabled: boolean): React.CSSProperties {
  return {
    padding: '8px 12px', borderRadius: 10, border: 'none', background: bg, color: fg,
    fontSize: 13.5, fontWeight: 700, cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.5 : 1, flexShrink: 0,
  }
}
