import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { Contact, Screen } from '../types/contact'
import type { CallLog } from '../types/call'
import { SavedInvoice } from '../types/invoice'
import type { ChargeInvoice, ChargePayment } from '../types/chargeAccount'
import type { TripItinerary, TripLog } from '../types/trip'
import { EMPTY_STATUS_LIST, type CustomStatusList } from '../types/status'
import { mergeTripLogs } from '../lib/tripHistory'
import type { StoreLead } from '../lib/storeLeads'
import { dedupeContacts, normalizeContact, sortContactsAlphabetically } from '../lib/utils'
import { IS_DEMO_MODE } from '../lib/demo'
import { writeCallLogBackup } from '../lib/callLogBackup'
import { debouncedPersistStorage, flushPersistedStore } from '../lib/debouncedStorage'

function persistCallLogsNow(logs: CallLog[]) {
  writeCallLogBackup(logs)
  // Don't wait for the 400ms debounce — call history must survive a kill.
  flushPersistedStore()
}

interface EditModalState {
  contact: Contact
  isNew: boolean
}

interface AppState {
  // ─── Contacts ────────────────────────────────────────────────────
  contacts: Contact[]
  addContacts: (contacts: Contact[]) => void
  updateContact: (id: string, updates: Partial<Contact>) => void
  deleteContact: (id: string) => void
  setContacts: (contacts: Contact[]) => void

  // ─── Custom statuses (user-added toggles under "Status") ────────
  customStatusList: CustomStatusList
  setCustomStatusList: (list: CustomStatusList) => void

  // ─── Who scans cards (profile initials) ─────────────────────────
  scannerProfiles: string[]
  setScannerProfiles: (profiles: string[]) => void
  /** Last profile picked on this device — preselected next scan. */
  lastScanner: string
  setLastScanner: (profile: string) => void
  /** App-wide "Scanned by" filter ('' = everyone). Shared by every screen. */
  scannerFilter: string
  setScannerFilter: (profile: string) => void

  // ─── Cold-call log ───────────────────────────────────────────────
  callLogs: CallLog[]
  addCallLog: (log: CallLog) => void
  /** Union-merges by id; cloud rows win on conflict. */
  mergeCallLogs: (logs: CallLog[]) => void
  markCallLogSynced: (id: string) => void
  deleteCallLog: (id: string) => void

  // ─── Field trip history ──────────────────────────────────────────
  tripLogs: TripLog[]
  addTripLog: (log: TripLog) => void
  mergeTripLogs: (logs: TripLog[]) => void
  deleteTripLog: (id: string) => void
  clearTripLogs: () => void
  savedItinerary: TripItinerary | null
  setSavedItinerary: (itinerary: TripItinerary | null) => void

  // ─── Invoices ────────────────────────────────────────────────────
  invoices: SavedInvoice[]
  addInvoice: (invoice: SavedInvoice) => void
  setInvoices: (invoices: SavedInvoice[]) => void
  updateInvoice: (id: string, patch: Partial<SavedInvoice>) => void
  deleteInvoice: (id: string) => void

  // ─── Charge accounts (AR) ─────────────────────────────────────────
  chargeInvoices: ChargeInvoice[]
  chargePayments: ChargePayment[]
  setChargeInvoices: (invoices: ChargeInvoice[]) => void
  setChargePayments: (payments: ChargePayment[]) => void
  addChargeInvoice: (invoice: ChargeInvoice) => void
  addChargePayment: (payment: ChargePayment) => void
  removeChargeInvoice: (id: string) => void
  removeChargePayment: (id: string) => void

  // ─── Settings ────────────────────────────────────────────────────
  apiKey: string
  apiKey2: string
  apiKey3: string
  setApiKey: (key: string) => void
  setApiKey2: (key: string) => void
  setApiKey3: (key: string) => void

  sbUrl: string
  setSbUrl: (url: string) => void
  sbKey: string
  setSbKey: (key: string) => void

  sheetsWebhook: string
  setSheetsWebhook: (url: string) => void

  invoiceSheetsWebhook: string
  setInvoiceSheetsWebhook: (url: string) => void

  /** Browser key for Google Maps / Places (Trips → stores to visit). */
  mapsApiKey: string
  setMapsApiKey: (key: string) => void

  /** Shop from "Stores to visit" whose card is being scanned / added right now. */
  pendingLead: StoreLead | null
  setPendingLead: (lead: StoreLead | null) => void

  theme: 'light' | 'dark'
  setTheme: (theme: 'light' | 'dark') => void

  // ─── Navigation ──────────────────────────────────────────────────
  activeScreen: Screen
  setActiveScreen: (screen: Screen) => void

  // ─── Overlays ────────────────────────────────────────────────────
  detailContactId: string | null
  setDetailContactId: (id: string | null) => void

  editModal: EditModalState | null
  setEditModal: (modal: EditModalState | null) => void

  menuContactId: string | null
  setMenuContactId: (id: string | null) => void

  followupContactId: string | null
  setFollowupContactId: (id: string | null) => void

  invoiceContactId: string | null
  setInvoiceContactId: (id: string | null) => void

  bulkMessageType: 'email' | 'sms' | null
  setBulkMessageType: (type: 'email' | 'sms' | null) => void

  // ─── Scan state ──────────────────────────────────────────────────
  isScanning: boolean
  setIsScanning: (v: boolean) => void

  previewCards: Contact[]
  setPreviewCards: (cards: Contact[]) => void

  /** ID of front-scanned contact whose back we're about to scan */
  pendingBackId: string | null
  setPendingBackId: (id: string | null) => void

  /** Signal ScanScreen to open the back-of-card file picker */
  triggerBackScan: boolean
  setTriggerBackScan: (v: boolean) => void

  // ─── Bulk selection ──────────────────────────────────────────────
  selectedIds: string[]
  toggleSelected: (id: string) => void
  clearSelected: () => void

  // ─── Toast ───────────────────────────────────────────────────────
  toastMessage: string
  toastVisible: boolean
  showToast: (msg: string, durationMs?: number) => void
}

let toastTimer: ReturnType<typeof setTimeout> | null = null

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      // ─── Contacts ──────────────────────────────────────────────
      contacts: [],

      addContacts: (newContacts) =>
        set((s) => ({
          contacts: sortContactsAlphabetically(dedupeContacts([...newContacts, ...s.contacts])),
        })),

      updateContact: (id, updates) =>
        set((s) => ({
          contacts: s.contacts.map((c) =>
            c.id === id
              ? normalizeContact({ ...c, ...updates, updated_at: new Date().toISOString() })
              : c
          ),
        })),

      deleteContact: (id) =>
        set((s) => ({
          contacts: s.contacts.filter((c) => c.id !== id),
          selectedIds: s.selectedIds.filter((x) => x !== id),
        })),

      setContacts: (contacts) =>
        set((s) => {
          if (s.contacts === contacts) return s
          return { contacts: sortContactsAlphabetically(dedupeContacts(contacts)) }
        }),

      customStatusList: EMPTY_STATUS_LIST,
      setCustomStatusList: (customStatusList) => set({ customStatusList }),

      scannerProfiles: ['AG', 'SG'],
      setScannerProfiles: (scannerProfiles) => set({ scannerProfiles }),
      lastScanner: 'AG',
      setLastScanner: (lastScanner) => set({ lastScanner }),
      scannerFilter: '',
      setScannerFilter: (scannerFilter) => set({ scannerFilter }),

      callLogs: [],

      addCallLog: (log) =>
        set((s) => {
          const callLogs = [log, ...s.callLogs]
          // Defer flush until after Zustand persist queues this write.
          void Promise.resolve().then(() => persistCallLogsNow(get().callLogs))
          return { callLogs }
        }),

      mergeCallLogs: (incoming) =>
        set((s) => {
          if (!incoming.length) return s
          // Call rows are never edited after the fact, so a union by id is a
          // complete merge — no field-level conflict to resolve.
          const merged = new Map(s.callLogs.map((log) => [log.id, log]))
          let changed = false
          for (const log of incoming) {
            const prev = merged.get(log.id)
            if (
              prev &&
              prev.synced === log.synced &&
              prev.called_at === log.called_at &&
              prev.outcome === log.outcome &&
              prev.note === log.note &&
              prev.contact_id === log.contact_id &&
              prev.callback_at === log.callback_at
            ) {
              continue
            }
            merged.set(log.id, log)
            changed = true
          }
          if (!changed) return s
          const callLogs = [...merged.values()].sort((a, b) => b.called_at.localeCompare(a.called_at))
          void Promise.resolve().then(() => persistCallLogsNow(get().callLogs))
          return { callLogs }
        }),

      markCallLogSynced: (id) =>
        set((s) => {
          const current = s.callLogs.find((log) => log.id === id)
          if (!current || current.synced) return s
          const callLogs = s.callLogs.map((log) => (log.id === id ? { ...log, synced: true } : log))
          void Promise.resolve().then(() => persistCallLogsNow(get().callLogs))
          return { callLogs }
        }),

      deleteCallLog: (id) =>
        set((s) => {
          const callLogs = s.callLogs.filter((log) => log.id !== id)
          void Promise.resolve().then(() => persistCallLogsNow(get().callLogs))
          return { callLogs }
        }),

      tripLogs: [],
      addTripLog: (log) => set((s) => ({ tripLogs: [log, ...s.tripLogs] })),
      mergeTripLogs: (incoming) =>
        set((s) => {
          if (!incoming.length) return s
          return { tripLogs: mergeTripLogs(s.tripLogs, incoming) }
        }),
      deleteTripLog: (id) => set((s) => ({ tripLogs: s.tripLogs.filter((log) => log.id !== id) })),
      clearTripLogs: () => set({ tripLogs: [] }),
      savedItinerary: null,
      setSavedItinerary: (savedItinerary) => set({ savedItinerary }),

      // ─── Invoices ──────────────────────────────────────────────
      invoices: [],
      addInvoice: (invoice) =>
        set((s) => ({ invoices: [invoice, ...s.invoices] })),
      setInvoices: (invoices) => set((s) => (s.invoices === invoices ? s : { invoices })),
      updateInvoice: (id, patch) =>
        set((s) => ({ invoices: s.invoices.map((inv) => inv.id === id ? { ...inv, ...patch } : inv) })),
      deleteInvoice: (id) =>
        set((s) => ({ invoices: s.invoices.filter((inv) => inv.id !== id) })),

      // ─── Charge accounts ───────────────────────────────────────
      chargeInvoices: [],
      chargePayments: [],
      setChargeInvoices: (chargeInvoices) => set({ chargeInvoices }),
      setChargePayments: (chargePayments) => set({ chargePayments }),
      addChargeInvoice: (invoice) =>
        set((s) => ({ chargeInvoices: [invoice, ...s.chargeInvoices] })),
      addChargePayment: (payment) =>
        set((s) => ({ chargePayments: [payment, ...s.chargePayments] })),
      removeChargeInvoice: (id) =>
        set((s) => ({ chargeInvoices: s.chargeInvoices.filter((inv) => inv.id !== id) })),
      removeChargePayment: (id) =>
        set((s) => ({ chargePayments: s.chargePayments.filter((p) => p.id !== id) })),

      // ─── Settings ──────────────────────────────────────────────
      apiKey: ((import.meta.env.VITE_GEMINI_KEY as string) || (import.meta.env.VITE_GEMINI_API_KEY as string)) ?? '',
      apiKey2: ((import.meta.env.VITE_GEMINI_KEY2 as string) || (import.meta.env.VITE_GEMINI_API_KEY2 as string)) ?? '',
      apiKey3: ((import.meta.env.VITE_GEMINI_KEY3 as string) || (import.meta.env.VITE_GEMINI_API_KEY3 as string)) ?? '',

      setApiKey: (apiKey) => set({ apiKey }),
      setApiKey2: (apiKey2) => set({ apiKey2 }),
      setApiKey3: (apiKey3) => set({ apiKey3 }),

      sbUrl: (import.meta.env.VITE_SUPABASE_URL as string) ?? '',
      setSbUrl: (sbUrl) => set({ sbUrl }),

      sbKey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string) ?? '',
      setSbKey: (sbKey) => set({ sbKey }),

      sheetsWebhook: (import.meta.env.VITE_SHEETS_WEBHOOK as string) ?? '',
      setSheetsWebhook: (sheetsWebhook) => set({ sheetsWebhook }),

      mapsApiKey: '',
      setMapsApiKey: (mapsApiKey) => set({ mapsApiKey }),
      pendingLead: null,
      setPendingLead: (pendingLead) => set({ pendingLead }),

      invoiceSheetsWebhook: (import.meta.env.VITE_INVOICE_SHEETS_WEBHOOK as string) ?? '',
      setInvoiceSheetsWebhook: (invoiceSheetsWebhook) => set({ invoiceSheetsWebhook }),

      theme: 'light',
      setTheme: (theme) => set({ theme }),

      // ─── Navigation ────────────────────────────────────────────
      activeScreen: 'scan',
      setActiveScreen: (activeScreen) => set({ activeScreen }),

      // ─── Overlays ──────────────────────────────────────────────
      detailContactId: null,
      setDetailContactId: (detailContactId) => set({ detailContactId }),

      editModal: null,
      setEditModal: (editModal) => set({ editModal }),

      menuContactId: null,
      setMenuContactId: (menuContactId) => set({ menuContactId }),

      followupContactId: null,
      setFollowupContactId: (followupContactId) => set({ followupContactId }),

      invoiceContactId: null,
      setInvoiceContactId: (invoiceContactId) => set({ invoiceContactId }),

      bulkMessageType: null,
      setBulkMessageType: (bulkMessageType) => set({ bulkMessageType }),

      // ─── Scan ──────────────────────────────────────────────────
      isScanning: false,
      setIsScanning: (isScanning) => set({ isScanning }),

      previewCards: [],
      setPreviewCards: (previewCards) => set({ previewCards }),

      pendingBackId: null,
      setPendingBackId: (pendingBackId) => set({ pendingBackId }),

      triggerBackScan: false,
      setTriggerBackScan: (triggerBackScan) => set({ triggerBackScan }),

      // ─── Bulk selection ────────────────────────────────────────
      selectedIds: [],
      toggleSelected: (id) =>
        set((s) => ({
          selectedIds: s.selectedIds.includes(id)
            ? s.selectedIds.filter((x) => x !== id)
            : [...s.selectedIds, id],
        })),

      clearSelected: () => set({ selectedIds: [] }),

      // ─── Toast ─────────────────────────────────────────────────
      toastMessage: '',
      toastVisible: false,
      showToast: (msg, durationMs = 2700) => {
        if (toastTimer) clearTimeout(toastTimer)
        set({ toastMessage: msg, toastVisible: true })
        toastTimer = setTimeout(() => set({ toastVisible: false }), durationMs)
      },
    }),
    {
      name: IS_DEMO_MODE ? 'cs_store_demo_v2' : 'cs_store_v2',
      version: 1,
      storage: debouncedPersistStorage,
      migrate: (persistedState: unknown) => {
        if (!persistedState || typeof persistedState !== 'object') return persistedState as AppState
        const state = persistedState as Partial<AppState>
        if (!Array.isArray(state.contacts)) return state as AppState
        return {
          ...state,
          contacts: sortContactsAlphabetically(dedupeContacts(state.contacts)),
        } as AppState
      },

      // Only persist data that should survive a page refresh
      // Keep array refs so persist can skip toast/nav writes. Images are
      // stripped later, only when a real persist flush runs.
      partialize: (s) => ({
        contacts: s.contacts,
        customStatusList: s.customStatusList,
        scannerProfiles: s.scannerProfiles,
        lastScanner: s.lastScanner,
        scannerFilter: s.scannerFilter,
        callLogs: s.callLogs,
        tripLogs: s.tripLogs,
        savedItinerary: s.savedItinerary,
        invoices: s.invoices,
        apiKey: s.apiKey,
        apiKey2: s.apiKey2,
        apiKey3: s.apiKey3,
        sbUrl: s.sbUrl,
        sbKey: s.sbKey,
        sheetsWebhook: s.sheetsWebhook,
        invoiceSheetsWebhook: s.invoiceSheetsWebhook,
        mapsApiKey: s.mapsApiKey,
        theme: s.theme,
      }),
    }
  )
)
