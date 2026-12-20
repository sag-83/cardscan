import { useMemo } from 'react'
import { useStore } from '../store/useStore'
import { profilesInUse, scannedBy, useScannerProfiles } from '../lib/scannerProfiles'

/**
 * "Scanned by" chips — Everyone / AG / SG … The choice is app-wide, so
 * picking SG here also scopes Contacts, Trips, Calls and Stats.
 */
export function ScannedByFilter({ compact = false }: { compact?: boolean }) {
  const contacts = useStore((s) => s.contacts)
  const filter = useStore((s) => s.scannerFilter)
  const setFilter = useStore((s) => s.setScannerFilter)
  const profiles = useScannerProfiles()

  const counts = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of contacts) m.set(scannedBy(c), (m.get(scannedBy(c)) ?? 0) + 1)
    return m
  }, [contacts])
  const options = useMemo(() => profilesInUse(contacts, profiles), [contacts, profiles])

  const chip = (value: string, label: string, count: number) => {
    const on = filter === value
    return (
      <button
        key={value || 'all'}
        type="button"
        aria-pressed={on}
        onClick={() => setFilter(value)}
        style={{
          height: compact ? 28 : 30,
          padding: '0 11px',
          borderRadius: 999,
          fontSize: 13,
          fontWeight: 700,
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          border: on ? '1px solid var(--accent)' : '1px solid var(--border2)',
          background: on ? 'var(--accent)' : 'var(--bg3)',
          color: on ? '#fff' : 'var(--text)',
        }}
      >
        {label} <span style={{ opacity: 0.75, fontWeight: 600 }}>{count}</span>
      </button>
    )
  }

  return (
    <div
      role="group"
      aria-label="Scanned by"
      style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', paddingBottom: 2 }}
    >
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text3)', whiteSpace: 'nowrap', marginRight: 2 }}>
        Scanned by
      </span>
      {chip('', 'Everyone', contacts.length)}
      {options.map((p) => chip(p, p, counts.get(p) ?? 0))}
    </div>
  )
}
