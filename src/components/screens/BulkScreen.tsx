import { useState } from 'react'
import {
  BarChart3,
  Bell,
  Download,
  Loader2,
  Mail,
  MapPin,
  MessageSquare,
  Trash2,
} from 'lucide-react'
import { shallow } from 'zustand/shallow'
import { useStore } from '../../store/useStore'
import {
  exportToCSV,
  exportForGoogleMyMaps,
  sendToGoogleSheets,
  filterUnsentContactsForSheets,
  markContactsSentToSheets,
} from '../../lib/export'
import { saveContactsToDB } from '../../lib/supabase'
import { deleteContactsEverywhere } from '../../lib/contactDeletion'
import { IS_DEMO_MODE } from '../../lib/demo'
import { CustomerMapModal } from '../CustomerMapModal'

export function BulkScreen() {
  const [isSendingSheets, setIsSendingSheets] = useState(false)
  const [mapOpen, setMapOpen] = useState(false)
  const {
    contacts, selectedIds, clearSelected,
    deleteContact, setContacts, setBulkMessageType, setDetailContactId, showToast,
  } = useStore((s) => ({
    contacts: s.contacts,
    selectedIds: s.selectedIds,
    clearSelected: s.clearSelected,
    deleteContact: s.deleteContact,
    setContacts: s.setContacts,
    setBulkMessageType: s.setBulkMessageType,
    setDetailContactId: s.setDetailContactId,
    showToast: s.showToast,
  }), shallow)

  const targetContacts = selectedIds.length
    ? contacts.filter((c) => selectedIds.includes(c.id))
    : contacts
  const unsentTargetContacts = filterUnsentContactsForSheets(targetContacts)

  const handleExportCSV = () => {
    if (!targetContacts.length) { showToast('No contacts'); return }
    exportToCSV(targetContacts)
    showToast('CSV downloaded!')
  }

  const handleExportMyMaps = () => {
    if (!targetContacts.length) { showToast('No contacts'); return }
    const { exported, skipped } = exportForGoogleMyMaps(targetContacts)
    if (!exported) {
      showToast('No contacts have an address My Maps can pin')
      return
    }
    showToast(
      skipped
        ? `My Maps CSV ready · ${exported} pin${exported === 1 ? '' : 's'} · ${skipped} skipped (no address)`
        : `My Maps CSV ready · ${exported} pin${exported === 1 ? '' : 's'}`,
    )
  }

  const handleSendToSheets = async () => {
    if (isSendingSheets) return
    if (!targetContacts.length) { showToast('No contacts to send'); return }
    if (!unsentTargetContacts.length) {
      showToast('All selected contacts are already in Google Sheets')
      return
    }
    if (IS_DEMO_MODE) {
      showToast(`Demo mode: ${unsentTargetContacts.length} unsent contact(s) would sync to Sheets`)
      return
    }

    showToast(`Sending ${unsentTargetContacts.length} unsent contact(s)...`)
    setIsSendingSheets(true)
    try {
      const sent = await sendToGoogleSheets(unsentTargetContacts)
      const sentIds = new Set(unsentTargetContacts.map((contact) => contact.id))
      markContactsSentToSheets(Array.from(sentIds))
      const updatedContacts = contacts.map((contact) => (
        sentIds.has(contact.id)
          ? { ...contact, sent_to_sheets: true }
          : contact
      ))
      setContacts(updatedContacts)

      // Persist the flag to Supabase too — otherwise it only lives in this
      // browser's localStorage/state, and opening the app in a different
      // browser or device (no shared localStorage) sees every contact as
      // unsent again and re-sends them, creating duplicate rows in the sheet.
      if (!IS_DEMO_MODE) {
        const sentContacts = updatedContacts.filter((contact) => sentIds.has(contact.id))
        void saveContactsToDB(sentContacts, { skipDedupe: true })
      }

      showToast(`${sent} new contact(s) sent to Sheets`)
    } catch (err) {
      showToast('Failed: ' + (err as Error).message)
    } finally {
      setIsSendingSheets(false)
    }
  }

  const handleDeleteSelected = async () => {
    if (!selectedIds.length) return
    if (!confirm(`Delete ${selectedIds.length} contact(s)? They're removed from every device and from the Supabase backup. This can't be undone.`)) return

    const picked = contacts.filter((c) => selectedIds.includes(c.id))
    clearSelected()
    const { cloudOk } = await deleteContactsEverywhere(picked)
    showToast(cloudOk || IS_DEMO_MODE
      ? `Deleted ${picked.length} contact${picked.length === 1 ? '' : 's'}`
      : 'Deleted here — Supabase will be cleaned up on the next sync')
  }

  return (
    <div style={{ padding: '20px 16px' }}>
      <div style={{ fontSize: 22, fontWeight: 800, marginBottom: 4 }}>Bulk Actions</div>
      <div style={{ fontSize: 14, color: 'var(--text3)', marginBottom: 20 }}>
        {selectedIds.length
          ? `${selectedIds.length} contact${selectedIds.length !== 1 ? 's' : ''} selected`
          : 'Actions apply to all contacts.'}
      </div>

      <ActionButton
        icon={<MapPin className="size-[18px] shrink-0" />}
        label="Show on map"
        onClick={() => {
          if (!targetContacts.length) { showToast('No contacts'); return }
          setMapOpen(true)
        }}
      />
      <ActionButton icon={<Download className="size-[18px] shrink-0" />} label="Export CSV" onClick={handleExportCSV} />
      <ActionButton
        icon={<Download className="size-[18px] shrink-0" />}
        label="Export CSV for My Maps (computer)"
        onClick={handleExportMyMaps}
      />
      <ActionButton
        icon={isSendingSheets ? <Loader2 className="size-[18px] shrink-0 animate-spin" /> : <BarChart3 className="size-[18px] shrink-0" />}
        label={isSendingSheets ? 'Sending to Google Sheets...' : 'Send to Google Sheets'}
        onClick={handleSendToSheets}
        disabled={isSendingSheets}
      />
      <ActionButton icon={<Mail className="size-[18px] shrink-0" />} label="Bulk Email (copy list)" onClick={() => setBulkMessageType('email')} />
      <ActionButton icon={<MessageSquare className="size-[18px] shrink-0" />} label="Bulk numbers (copy for iMessage)" onClick={() => setBulkMessageType('sms')} />

      <div style={{
        marginBottom: 14, padding: '12px 14px', borderRadius: 12,
        background: 'var(--bg3)', border: '1px solid var(--border2)',
        fontSize: 12.5, color: 'var(--text3)', lineHeight: 1.5,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, color: 'var(--text2)', marginBottom: 4 }}>
          <Mail className="size-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
          Outreach tips
        </div>
        Filter the pool (state, area, customers, goods shown…). Then copy emails / subject / body (or numbers + text) and paste into the Gmail or iMessage account you want — attach the brochure, send.
      </div>

      <div style={{
        marginBottom: 14, padding: '12px 14px', borderRadius: 12,
        background: 'var(--bg3)', border: '1px solid var(--border2)',
        fontSize: 12.5, color: 'var(--text3)', lineHeight: 1.5,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, color: 'var(--text2)', marginBottom: 4 }}>
          <MapPin className="size-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
          Map tips
        </div>
        Plan trips from the map on the <span style={{ fontWeight: 700, color: 'var(--text2)' }}>Trips</span> tab
        (pick pins as start/destination). Here, <span style={{ fontWeight: 700, color: 'var(--text2)' }}>Show on map</span> is
        view-only. For Google My Maps on a computer: google.com/mymaps → Create map → Import the My Maps CSV
        twice (Category = Customer, then Non-customer) as two layers → phone: Maps → Saved → Maps.
      </div>

      <div style={{
        marginBottom: 14, padding: '12px 14px', borderRadius: 12,
        background: 'var(--bg3)', border: '1px solid var(--border2)',
        fontSize: 12.5, color: 'var(--text3)', lineHeight: 1.5,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, color: 'var(--text2)', marginBottom: 4 }}>
          <Bell className="size-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
          Reminders are manual only
        </div>
        Open a contact → set Follow-up. Call notes and “call back later” stay in the Calls tab — they no longer create Reminders.
      </div>

      {IS_DEMO_MODE && <SheetsPreview contacts={targetContacts} />}

      {selectedIds.length > 0 && (
        <button
          type="button"
          onClick={handleDeleteSelected}
          style={{
            ...btnBase,
            background: 'var(--danger)', color: '#fff', marginTop: 8,
            gap: 8,
          }}
        >
          <Trash2 className="size-[18px] shrink-0" aria-hidden />
          Delete Selected ({selectedIds.length})
        </button>
      )}

      {mapOpen && (
        <CustomerMapModal
          contacts={targetContacts}
          onClose={() => setMapOpen(false)}
          onOpenContact={(id) => {
            // Keep the map mounted under ContactDetail so Back returns here.
            setDetailContactId(id)
          }}
        />
      )}
    </div>
  )
}

function SheetsPreview({ contacts }: { contacts: Array<{
  name: string
  title: string
  company: string
  email: string
  phone_mobile: string
  city: string
  state: string
}> }) {
  const previewRows = contacts.slice(0, 4)

  return (
    <div style={{
      marginTop: 14,
      border: '1px solid var(--border)',
      background: 'var(--bg2)',
      borderRadius: 14,
      overflow: 'hidden',
    }}>
      <div style={{
        padding: '12px 14px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottom: '1px solid var(--border2)',
      }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 800 }}>Google Sheets Preview</div>
          <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>
            Demo-only view of synced rows
          </div>
        </div>
        <div style={{ color: '#188038', fontSize: 24 }}>▦</div>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: 560, borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ background: 'var(--bg3)', color: 'var(--text3)', textAlign: 'left' }}>
              {['Name', 'Title', 'Company', 'Email', 'Phone', 'Location'].map((header) => (
                <th key={header} style={{ padding: '9px 10px', borderBottom: '1px solid var(--border2)' }}>
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {previewRows.map((contact) => (
              <tr key={`${contact.email}-${contact.phone_mobile}`}>
                <td style={cellStyle}>{contact.name || 'Unknown'}</td>
                <td style={cellStyle}>{contact.title}</td>
                <td style={cellStyle}>{contact.company}</td>
                <td style={{ ...cellStyle, color: 'var(--accent)', textDecoration: 'underline' }}>
                  {contact.email}
                </td>
                <td style={cellStyle}>{contact.phone_mobile}</td>
                <td style={cellStyle}>{[contact.city, contact.state].filter(Boolean).join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

import type { ReactNode } from 'react'

function ActionButton({ icon, label, onClick, disabled }: {
  icon: ReactNode; label: string; onClick: () => void; disabled?: boolean
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} style={{ ...btnBase, marginBottom: 10, opacity: disabled ? 0.65 : 1 }}>
      {icon}
      {label}
    </button>
  )
}

const btnBase: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  gap: 7, padding: '13px 18px', borderRadius: 10,
  background: 'var(--bg3)', color: 'var(--text)',
  border: '1px solid var(--border)', fontWeight: 700,
  fontSize: 15, cursor: 'pointer', width: '100%',
  transition: '0.18s',
}

const cellStyle: React.CSSProperties = {
  padding: '9px 10px',
  borderBottom: '1px solid var(--border2)',
  whiteSpace: 'nowrap',
}
