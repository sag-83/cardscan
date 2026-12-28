import { useState } from 'react'
import { Plus, RotateCcw, Trash2 } from 'lucide-react'
import { useStore } from '../store/useStore'
import {
  addCustomStatus,
  deleteBuiltInStatus,
  deleteCustomStatus,
  restoreBuiltInStatus,
} from '../lib/customStatuses'
import { BUILT_IN_STATUS_LABELS, type BuiltInStatusKey } from '../types/status'

const BUILT_IN_ORDER: BuiltInStatusKey[] = ['is_customer', 'visited', 'is_old_customer']

/**
 * Settings → Statuses: every status in one list. Deleting one takes it off
 * every card and out of every dropdown, on all devices.
 */
export function StatusManagerPanel() {
  const list = useStore((s) => s.customStatusList)
  const contacts = useStore((s) => s.contacts)
  const showToast = useStore((s) => s.showToast)
  const [busy, setBusy] = useState('')
  const [draft, setDraft] = useState('')

  const customCount = new Map<string, number>()
  for (const c of contacts) for (const id of c.custom_statuses ?? []) customCount.set(id, (customCount.get(id) ?? 0) + 1)
  const builtInCount = (key: BuiltInStatusKey) => contacts.filter((c) => Boolean(c[key])).length

  const removeCustom = async (id: string, label: string) => {
    const n = customCount.get(id) ?? 0
    if (!confirm(`Delete “${label}”?\n\nIt disappears from every dropdown${n ? ` and is switched off on ${n} card${n === 1 ? '' : 's'}` : ''}, on all your devices. This can’t be undone.`)) return
    setBusy(id)
    try {
      const res = await deleteCustomStatus(id)
      showToast(res.synced
        ? `Deleted “${label}”${res.cardsUpdated ? ` · removed from ${res.cardsUpdated} card${res.cardsUpdated === 1 ? '' : 's'}` : ''}`
        : `Deleted “${label}” here — Supabase didn’t save it yet, it retries on next sync`, 4500)
    } finally {
      setBusy('')
    }
  }

  const toggleBuiltIn = async (key: BuiltInStatusKey, hidden: boolean) => {
    const label = BUILT_IN_STATUS_LABELS[key]
    if (!hidden) {
      const n = builtInCount(key)
      if (!confirm(`Delete “${label}”?\n\nIt’s hidden everywhere${n ? ` and switched off on ${n} card${n === 1 ? '' : 's'}` : ''}. You can restore it here later — those cards get it back.`)) return
    }
    setBusy(key)
    try {
      const res = hidden ? await restoreBuiltInStatus(key) : await deleteBuiltInStatus(key)
      showToast(`${hidden ? 'Restored' : 'Deleted'} “${label}”${res.cardsUpdated ? ` · ${res.cardsUpdated} card${res.cardsUpdated === 1 ? '' : 's'}` : ''}`)
    } finally {
      setBusy('')
    }
  }

  const add = async () => {
    const res = await addCustomStatus(draft)
    if (!res.status) {
      showToast(res.error ?? 'Could not add that status')
      return
    }
    setDraft('')
    showToast(res.synced ? `Added “${res.status.label}”` : `Added “${res.status.label}” on this device — Supabase didn’t save it yet`)
  }

  const rowStyle = { display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px', borderTop: '1px solid var(--border2)' } as const
  const btn = (danger: boolean) => ({
    display: 'flex', alignItems: 'center', gap: 5, padding: '6px 10px', borderRadius: 9, cursor: 'pointer',
    fontSize: 12, fontWeight: 750, background: 'transparent',
    border: `1px solid ${danger ? 'var(--chip-danger-fg)' : 'var(--accent)'}`,
    color: danger ? 'var(--chip-danger-fg)' : 'var(--accent)',
  }) as const

  return (
    <div id="settings-statuses">
      <div style={{ padding: '11px 16px', fontSize: 12.5, color: 'var(--text3)', lineHeight: 1.45 }}>
        The statuses (filters) on every card and in the Type dropdowns. Delete the ones you don’t use any more.
      </div>

      {BUILT_IN_ORDER.map((key) => {
        const hidden = Boolean(list.builtIns?.[key]?.hidden)
        return (
          <div key={key} style={{ ...rowStyle, opacity: hidden ? 0.6 : 1 }}>
            <span style={{ width: 10, height: 10, borderRadius: 99, background: 'var(--text3)', flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 650, color: 'var(--text)' }}>
              {BUILT_IN_STATUS_LABELS[key]}
              <span style={{ color: 'var(--text3)', fontWeight: 500, fontSize: 12 }}>
                {hidden ? ' · deleted' : ` · ${builtInCount(key)} cards · built in`}
              </span>
            </span>
            <button type="button" disabled={Boolean(busy)} onClick={() => void toggleBuiltIn(key, hidden)} style={btn(!hidden)}>
              {hidden ? <RotateCcw className="size-3.5" aria-hidden /> : <Trash2 className="size-3.5" aria-hidden />}
              {busy === key ? '…' : hidden ? 'Restore' : 'Delete'}
            </button>
          </div>
        )
      })}

      {list.statuses.map((st) => (
        <div key={st.id} style={rowStyle}>
          <span style={{ width: 10, height: 10, borderRadius: 99, background: st.color, flexShrink: 0 }} />
          <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 650, color: 'var(--text)' }}>
            {st.label}
            <span style={{ color: 'var(--text3)', fontWeight: 500, fontSize: 12 }}> · {customCount.get(st.id) ?? 0} cards</span>
          </span>
          <button type="button" disabled={Boolean(busy)} onClick={() => void removeCustom(st.id, st.label)} style={btn(true)}>
            <Trash2 className="size-3.5" aria-hidden />
            {busy === st.id ? '…' : 'Delete'}
          </button>
        </div>
      ))}

      <div style={{ ...rowStyle, gap: 8 }}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void add() }}
          placeholder="New status, e.g. Supplier"
          aria-label="New status name"
          style={{
            flex: 1, minWidth: 0, padding: '9px 12px', borderRadius: 10, fontSize: 14,
            background: 'var(--bg3)', border: '1.5px solid var(--border)', color: 'var(--text)',
          }}
        />
        <button type="button" onClick={() => void add()} disabled={!draft.trim()} style={btn(false)}>
          <Plus className="size-3.5" aria-hidden />
          Add
        </button>
      </div>
    </div>
  )
}
