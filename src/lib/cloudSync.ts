import type { CallLog } from '../types/call'
import type { Contact } from '../types/contact'
import type { SavedInvoice } from '../types/invoice'
import { normalizeTermsDays } from './invoiceTerms'
import { syncCallLogs } from './callSync'
import {
  ensureSupabaseClient,
  mapCallLogRow,
  mapContactRow,
  saveContactsToDB,
  syncContactsFromDB,
  syncInvoicesFromDB,
} from './supabase'
import {
  clearInvoiceDeletion,
  getDeletedInvoiceIds,
  reconcileInvoiceDeletions,
} from './invoiceSync'
import { stripCallDerivedFollowups, stripGenericFollowups } from './followupCleanup'
import { dedupeContacts, mergeContact, normalizeContact } from './utils'
import { deletedContactTest, syncDeletedContacts } from './contactDeletion'
import { deleteContactFromDB } from './supabase'

const POLL_MS = 30_000

export function contactUpdatedAt(c: Contact): number {
  const raw = c.updated_at || c.created_at || c.scanned_at
  if (!raw) return 0
  const t = new Date(raw).getTime()
  return Number.isFinite(t) ? t : 0
}

function mergePair(existing: Contact, incoming: Contact): Contact {
  const newer = contactUpdatedAt(incoming) >= contactUpdatedAt(existing) ? incoming : existing
  const older = newer === incoming ? existing : incoming
  return normalizeContact({
    ...mergeContact(older, newer),
    ...newer,
    id: existing.id,
    updated_at: newer.updated_at || incoming.updated_at || existing.updated_at,
  })
}

/** Merge local + cloud; newer `updated_at` wins per contact id. */
export function mergeCloudAndLocalContacts(local: Contact[], cloud: Contact[]): Contact[] {
  const byId = new Map<string, Contact>()

  const ingest = (raw: Contact) => {
    const c = normalizeContact(mapContactRow(raw as Contact & Record<string, unknown>))
    const prev = byId.get(c.id)
    byId.set(c.id, prev ? mergePair(prev, c) : c)
  }

  local.forEach(ingest)
  cloud.forEach(ingest)

  return dedupeContacts(Array.from(byId.values()))
}

function invoiceTime(inv: SavedInvoice): number {
  const t = new Date(inv.saved_at).getTime()
  return Number.isFinite(t) ? t : 0
}

function sameContactLibrary(prev: Contact[], next: Contact[]): boolean {
  if (prev === next) return true
  if (prev.length !== next.length) return false
  const prevById = new Map(prev.map((c) => [c.id, c]))
  for (const contact of next) {
    const existing = prevById.get(contact.id)
    if (!existing) return false
    if ((existing.updated_at || '') !== (contact.updated_at || '')) return false
  }
  return true
}

function sameInvoiceLibrary(prev: SavedInvoice[], next: SavedInvoice[]): boolean {
  if (prev === next) return true
  if (prev.length !== next.length) return false
  const prevById = new Map(prev.map((inv) => [inv.id, inv]))
  for (const invoice of next) {
    const existing = prevById.get(invoice.id)
    if (!existing) return false
    if (existing.saved_at !== invoice.saved_at) return false
  }
  return true
}

export function mergeCloudAndLocalInvoices(local: SavedInvoice[], cloud: SavedInvoice[]): SavedInvoice[] {
  const deleted = getDeletedInvoiceIds()
  const cloudFiltered = cloud.filter((inv) => !deleted.has(inv.id))

  const byId = new Map<string, SavedInvoice>()
  for (const inv of [...local, ...cloudFiltered]) {
    const prev = byId.get(inv.id)
    if (!prev || invoiceTime(inv) >= invoiceTime(prev)) byId.set(inv.id, inv)
  }

  for (const id of deleted) {
    if (!cloud.some((c) => c.id === id)) clearInvoiceDeletion(id)
  }

  return Array.from(byId.values()).sort((a, b) => b.saved_at.localeCompare(a.saved_at))
}

export type CloudSyncStore = {
  getContacts: () => Contact[]
  setContacts: (contacts: Contact[]) => void
  getInvoices: () => SavedInvoice[]
  setInvoices: (invoices: SavedInvoice[]) => void
  deleteContact: (id: string) => void
  deleteInvoice: (id: string) => void
  getCallLogs: () => CallLog[]
  mergeCallLogs: (logs: CallLog[]) => void
  markCallLogSynced: (id: string) => void
  deleteCallLog: (id: string) => void
}

export async function pullAndMergeFromCloud(store: CloudSyncStore): Promise<{
  contacts: number
  invoices: number
}> {
  const [rawCloudContacts, cloudInvoices, tombstones] = await Promise.all([
    syncContactsFromDB(),
    syncInvoicesFromDB(),
    syncDeletedContacts(),
  ])

  // Deleted cards (here or on another device) must not come back — not from
  // their own row, and not from a duplicate row of the same shop.
  const isDeleted = deletedContactTest(tombstones)
  const cloudContacts = rawCloudContacts.filter((c) => {
    if (!isDeleted(c)) return true
    void deleteContactFromDB(c.id) // finish a delete that didn't reach Supabase
    return false
  })
  const stillHere = store.getContacts().filter(isDeleted)
  for (const c of stillHere) store.deleteContact(c.id)

  // Shared custom-status list (separate table — failure must not block contacts).
  void import('./customStatuses')
    .then((m) => m.syncCustomStatusesFromCloud())
    .catch(() => {})
  void import('./scannerProfiles')
    .then((m) => m.syncScannerProfilesFromCloud())
    .catch(() => {})
  void import('./storeLeads')
    .then((m) => Promise.all([m.syncLeadUserState(), m.syncMapsKeyFromCloud(), m.syncPlacesUsage(), m.shareLocalStateLeads()]))
    .catch(() => {})
  // Map pin spots: a new device shows every pin at once instead of re-placing ~800 cards.
  void import('./customerMapPins')
    .then((m) => m.syncPinCacheFromCloud())
    .catch(() => {})

  await reconcileInvoiceDeletions(cloudInvoices.map((i) => i.id))

  const localContacts = store.getContacts()
  const localInvoices = store.getInvoices()
  let mergedContacts = mergeCloudAndLocalContacts(localContacts, cloudContacts)
  const mergedInvoices = mergeCloudAndLocalInvoices(localInvoices, cloudInvoices)

  // Cloud may still hold bulk stamps or call-note reminders — strip them so a
  // pull can't put them back into Reminders after local cleanup.
  const cleaned = stripGenericFollowups(mergedContacts)
  if (cleaned.clearedCount > 0) {
    mergedContacts = cleaned.contacts
    const cleared = cleaned.contacts.filter((c) => cleaned.clearedIds.includes(c.id))
    void saveContactsToDB(cleared, { skipDedupe: true })
  }
  const fromCalls = stripCallDerivedFollowups(mergedContacts, store.getCallLogs())
  if (fromCalls.clearedCount > 0) {
    mergedContacts = fromCalls.contacts
    const cleared = fromCalls.contacts.filter((c) => fromCalls.clearedIds.includes(c.id))
    void saveContactsToDB(cleared, { skipDedupe: true })
  }

  // Polling every 30s used to replace the whole library even when nothing
  // changed — that stringify + 700-row reconcile is what froze the nav
  // after a call or text.
  if (!sameContactLibrary(localContacts, mergedContacts)) {
    store.setContacts(mergedContacts)
  }
  if (!sameInvoiceLibrary(localInvoices, mergedInvoices)) {
    store.setInvoices(mergedInvoices)
  }

  await syncCallLogs(store.getCallLogs(), {
    merge: store.mergeCallLogs,
    markSynced: store.markCallLogSynced,
  })

  return { contacts: cloudContacts.length, invoices: cloudInvoices.length }
}

function applyContactRow(store: CloudSyncStore, row: Record<string, unknown>, event: string) {
  const id = String(row.id ?? '')
  if (!id) return

  if (event === 'DELETE') {
    store.deleteContact(id)
    return
  }

  const incoming = mapContactRow(row)
  if (deletedContactTest()(incoming)) {
    // Another device (or a stale upload) re-sent a deleted card.
    void deleteContactFromDB(id)
    return
  }
  const current = store.getContacts()
  const existing = current.find((c) => c.id === id)
  const nextContact = existing ? mergePair(existing, incoming) : incoming
  const next = existing
    ? current.map((c) => (c.id === id ? nextContact : c))
    : [...current, nextContact]

  store.setContacts(dedupeContacts(next))
}

function applyInvoiceRow(store: CloudSyncStore, row: Record<string, unknown>, event: string) {
  const id = String(row.id ?? '')
  if (!id) return

  if (event === 'DELETE') {
    store.deleteInvoice(id)
    return
  }

  const incoming: SavedInvoice = {
    id,
    contactId: String(row.contact_id ?? ''),
    company: String(row.company ?? ''),
    contactName: String(row.contact_name ?? ''),
    state: String(row.state ?? ''),
    city: String(row.city ?? ''),
    date: String(row.date ?? ''),
    docKind: (row.doc_kind as SavedInvoice['docKind']) ?? 'invoice',
    paidBy: (row.paid_by as SavedInvoice['paidBy']) ?? 'cash',
    termsDays: normalizeTermsDays(row.terms_days),
    items: (row.items as SavedInvoice['items']) ?? [],
    shipping: Number(row.shipping ?? 0),
    total: Number(row.total ?? 0),
    notes: String(row.notes ?? ''),
    saved_at: String(row.saved_at ?? new Date().toISOString()),
  }

  const current = store.getInvoices()
  const existing = current.find((i) => i.id === id)
  if (!existing) {
    store.setInvoices(mergeCloudAndLocalInvoices(current, [incoming]))
    return
  }
  if (invoiceTime(incoming) >= invoiceTime(existing)) {
    store.setInvoices(current.map((i) => (i.id === id ? incoming : i)))
  }
}

let syncing = false

export async function runCloudSync(store: CloudSyncStore, quiet = false): Promise<void> {
  if (syncing) return
  syncing = true
  try {
    await pullAndMergeFromCloud(store)
  } catch (err) {
    if (!quiet) console.warn('Cloud sync failed:', err)
  } finally {
    syncing = false
  }
}

/** Realtime + periodic polling so all devices stay in sync without manual backup/restore. */
export function startCloudRealtimeSync(
  store: CloudSyncStore,
  onStatus?: (connected: boolean) => void
): () => void {
  const sb = ensureSupabaseClient()
  if (!sb) return () => {}

  void runCloudSync(store, true)

  const channel = sb
    .channel('cardscan-live-sync')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'contacts' },
      (payload: { new: Record<string, unknown> | null; old: Record<string, unknown> | null; eventType: string }) => {
        const row = (payload.new ?? payload.old) as Record<string, unknown>
        if (row) applyContactRow(store, row, payload.eventType)
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'invoices' },
      (payload: { new: Record<string, unknown> | null; old: Record<string, unknown> | null; eventType: string }) => {
        const row = (payload.new ?? payload.old) as Record<string, unknown>
        if (row) applyInvoiceRow(store, row, payload.eventType)
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'call_logs' },
      (payload: { new: Record<string, unknown> | null; old: Record<string, unknown> | null; eventType: string }) => {
        const row = (payload.new ?? payload.old) as Record<string, unknown>
        if (!row) return
        const id = String(row.id ?? '')
        if (!id) return
        if (payload.eventType === 'DELETE') {
          store.deleteCallLog(id)
          return
        }
        store.mergeCallLogs([mapCallLogRow(row)])
      }
    )
    .subscribe((status: string) => {
      const live = status === 'SUBSCRIBED'
      onStatus?.(live)
      if (live) void runCloudSync(store, true)
    })

  const pollId = window.setInterval(() => {
    if (document.visibilityState === 'visible') void runCloudSync(store, true)
  }, POLL_MS)

  const onVisible = () => {
    if (document.visibilityState === 'visible') void runCloudSync(store, true)
  }
  document.addEventListener('visibilitychange', onVisible)

  return () => {
    window.clearInterval(pollId)
    document.removeEventListener('visibilitychange', onVisible)
    void sb.removeChannel(channel)
  }
}
