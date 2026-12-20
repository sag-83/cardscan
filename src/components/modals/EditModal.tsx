import { useState, useEffect } from 'react'
import { Check, Trash2, X } from 'lucide-react'
import { useStore } from '../../store/useStore'
import { normalizeContact } from '../../lib/utils'
import { saveContactToDB } from '../../lib/supabase'
import { deleteContactsEverywhere } from '../../lib/contactDeletion'
import { IS_DEMO_MODE } from '../../lib/demo'
import { Contact } from '../../types/contact'
import { ReplaceCardPhotoButton } from '../ReplaceCardPhotoButton'
import { profilesInUse, scannedBy, useScannerProfiles } from '../../lib/scannerProfiles'

const TEXT_FIELDS: { key: keyof Contact; label: string; type?: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'title', label: 'Job Title' },
  { key: 'company', label: 'Company' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'phone_mobile', label: 'Mobile Phone', type: 'tel' },
  { key: 'phone_work', label: 'Work Phone', type: 'tel' },
  { key: 'phone_fax', label: 'Fax', type: 'tel' },
  { key: 'website', label: 'Website' },
  { key: 'instagram', label: 'Instagram (handle or profile link)' },
  { key: 'address', label: 'Address' },
]

export function EditModal() {
  const editModal = useStore((s) => s.editModal)
  const setEditModal = useStore((s) => s.setEditModal)
  const addContacts = useStore((s) => s.addContacts)
  const updateContact = useStore((s) => s.updateContact)
  const setDetailContactId = useStore((s) => s.setDetailContactId)
  const showToast = useStore((s) => s.showToast)

  const [form, setForm] = useState<Contact | null>(null)
  const scannerProfiles = useScannerProfiles()
  const lastScanner = useStore((s) => s.lastScanner)

  useEffect(() => {
    if (!editModal) return
    const c = editModal.contact
    // A manually added card is credited to whoever scanned last on this device.
    setForm({ ...c, scanned_by: c.scanned_by || (editModal.isNew ? lastScanner : '') || scannedBy(c) })
  }, [editModal, lastScanner])

  if (!editModal || !form) return null

  const { isNew } = editModal

  const set = (key: keyof Contact, val: string) =>
    setForm((prev) => prev ? { ...prev, [key]: val } : prev)

  const handleSave = async () => {
    const normalized = normalizeContact(form)

    // Apply locally first — an edit the client just typed shouldn't vanish
    // just because Supabase couldn't be reached right now.
    if (isNew) {
      addContacts([normalized])
    } else {
      updateContact(normalized.id, normalized)
    }
    setEditModal(null)
    if (!isNew) {
      // Re-open detail with fresh data
      setDetailContactId(normalized.id)
    }

    const saved = IS_DEMO_MODE ? true : await saveContactToDB(normalized)
    showToast(
      IS_DEMO_MODE ? 'Demo mode: saved locally'
      : saved ? 'Saved!'
      : 'Saved on this device — Supabase backup failed, will retry later'
    )
  }

  const handleDelete = async () => {
    if (!confirm("Delete this contact? It's removed from every device and from the Supabase backup. This can't be undone.")) return
    setEditModal(null)
    setDetailContactId(null)
    const { cloudOk } = await deleteContactsEverywhere([editModal.contact])
    showToast(cloudOk || IS_DEMO_MODE ? 'Deleted' : 'Deleted here — Supabase will be cleaned up on the next sync')
  }

  return (
    <div
      onClick={() => setEditModal(null)}
      style={{
        position: 'fixed', inset: 0, background: 'var(--modal-bg)',
        zIndex: 300, display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
        animation: 'fadeIn 0.18s ease',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--bg2)', borderRadius: '22px 22px 0 0',
          width: '100%', maxWidth: 480, maxHeight: '90dvh',
          overflowY: 'auto', overscrollBehavior: 'none', padding: '16px 16px 44px',
          animation: 'sheetUp 0.3s cubic-bezier(0.16,1,0.3,1)',
        }}
      >
        {/* Handle */}
        <div style={{ width: 36, height: 4, borderRadius: 4,
          background: 'var(--bg4)', margin: '0 auto 14px' }} />

        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between',
          alignItems: 'center', marginBottom: 16 }}>
          <div style={{ fontSize: 19, fontWeight: 800 }}>
            {isNew ? 'Add Contact' : 'Edit Contact'}
          </div>
          <button type="button" onClick={() => setEditModal(null)} style={{
            background: 'none', border: 'none', color: 'var(--text3)',
            cursor: 'pointer', padding: '2px 6px', display: 'flex', alignItems: 'center',
          }} aria-label="Close"><X size={22} strokeWidth={2} /></button>
        </div>

        {/* Card photos — swap a side; the new photo is rescanned and any
            changed details are filled into the form below. */}
        {!isNew && (
          <div style={{ marginBottom: 14 }}>
            <label style={labelStyle}>Card photos</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {(['front', 'back'] as const).map((side) => {
                const b64 = side === 'front' ? form.front_image : form.back_image
                const url = side === 'front' ? (form.front_thumb_url || form.front_image_url) : form.back_image_url
                const src = b64 ? `data:image/jpeg;base64,${b64}` : url
                return (
                  <div key={side} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{
                      height: 86, borderRadius: 10, border: '1px solid var(--border2)', background: 'var(--bg3)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
                      fontSize: 12, color: 'var(--text3)',
                    }}>
                      {src
                        ? <img src={src} alt={`Card ${side}`} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                        : `No ${side} photo`}
                    </div>
                    <ReplaceCardPhotoButton
                      contactId={form.id}
                      side={side}
                      hasPhoto={Boolean(src)}
                      compact
                      onUpdated={(patch) => setForm((prev) => (prev ? { ...prev, ...patch } : prev))}
                    />
                  </div>
                )
              })}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 6, lineHeight: 1.4 }}>
              A new photo is re-read automatically — any details that changed on the card replace the old ones.
            </div>
          </div>
        )}

        {/* Scanned by — whose outreach this card counts toward */}
        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Scanned by</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {profilesInUse([form], scannerProfiles).map((p) => {
              const on = scannedBy(form) === p
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => set('scanned_by', p)}
                  aria-pressed={on}
                  style={{
                    minWidth: 64, height: 36, padding: '0 14px', borderRadius: 10, fontWeight: 800, fontSize: 14,
                    cursor: 'pointer',
                    border: on ? '1px solid var(--accent)' : '1px solid var(--border2)',
                    background: on ? 'var(--accent)' : 'var(--bg3)',
                    color: on ? '#fff' : 'var(--text)',
                  }}
                >
                  {p}
                </button>
              )
            })}
          </div>
        </div>

        {/* Simple text fields */}
        {TEXT_FIELDS.map(({ key, label, type }) => (
          <div key={key} style={{ marginBottom: 11 }}>
            <label style={labelStyle}>{label}</label>
            <input
              type={type ?? 'text'}
              value={String(form[key] ?? '')}
              onChange={(e) => set(key, e.target.value)}
              style={inputStyle}
            />
          </div>
        ))}

        {/* City + State row */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 11 }}>
          <div>
            <label style={labelStyle}>City</label>
            <input value={form.city} onChange={(e) => set('city', e.target.value)} style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>State</label>
            <input value={form.state} onChange={(e) => set('state', e.target.value)} style={inputStyle} />
          </div>
        </div>

        {/* ZIP + Country row */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 11 }}>
          <div>
            <label style={labelStyle}>ZIP</label>
            <input value={form.zip ?? ''} onChange={(e) => set('zip', e.target.value)} style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>Country</label>
            <input value={form.country} onChange={(e) => set('country', e.target.value)} style={inputStyle} />
          </div>
        </div>

        {/* Area */}
        <div style={{ marginBottom: 11 }}>
          <label style={labelStyle}>Area (e.g. Staten Island, Downtown)</label>
          <input value={form.area ?? ''} onChange={(e) => set('area', e.target.value)} style={inputStyle} placeholder="Custom area / neighborhood" />
        </div>

        {/* Notes */}
        <div style={{ marginBottom: 11 }}>
          <label style={labelStyle}>Notes (from card)</label>
          <textarea
            value={form.notes}
            onChange={(e) => set('notes', e.target.value)}
            rows={3}
            style={{ ...inputStyle, resize: 'none' }}
          />
        </div>
        <div style={{ marginBottom: 11 }}>
          <label style={labelStyle}>Your Personal Notes</label>
          <textarea
            value={form.user_notes}
            onChange={(e) => set('user_notes', e.target.value)}
            rows={3}
            style={{ ...inputStyle, resize: 'none' }}
          />
        </div>

        {/* Actions */}
        <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
          <button type="button" onClick={handleSave} style={{ ...btn('primary'), flex: 2, gap: 8 }}>
            <Check size={18} strokeWidth={2.5} aria-hidden />
            Save
          </button>
          {!isNew && (
            <button type="button" onClick={handleDelete} style={{ ...btn('danger'), flex: 1, gap: 8 }}>
              <Trash2 size={18} aria-hidden />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

const labelStyle: React.CSSProperties = {
  display: 'block', fontSize: 11, color: 'var(--text3)', marginBottom: 5,
  fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px',
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '12px 14px', background: 'var(--bg3)',
  border: '1.5px solid var(--border)', borderRadius: 10,
  color: 'var(--text)', fontSize: 15,
}

function btn(v: 'primary' | 'danger'): React.CSSProperties {
  return {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    gap: 7, padding: '13px 18px', borderRadius: 10, border: 'none',
    fontWeight: 700, fontSize: 15, cursor: 'pointer', transition: '0.18s',
    background: v === 'primary' ? 'var(--accent)' : 'var(--danger)',
    color: '#fff',
  }
}
