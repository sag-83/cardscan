import { useEffect, useRef, useState } from 'react'
import { LayoutGrid } from 'lucide-react'
import { useStore } from './store/useStore'
import { initSupabase, saveContactsToDB } from './lib/supabase'
import { startCloudRealtimeSync } from './lib/cloudSync'
import { loadImages } from './lib/imageStore'
import { DEMO_CONTACTS, IS_DEMO_MODE } from './lib/demo'
import {
  hasRunCallDerivedFollowupCleanup,
  hasRunGenericFollowupCleanup,
  markCallDerivedFollowupCleanupDone,
  markGenericFollowupCleanupDone,
  stripCallDerivedFollowups,
  stripGenericFollowups,
} from './lib/followupCleanup'
import {
  registerReminderServiceWorker,
  startFollowupReminderPolling,
  syncFollowupReminders,
} from './lib/reminderNotifications'

import { Header } from './components/Header'
import { NavBar } from './components/NavBar'
import { Sidebar, SIDEBAR_WIDTH } from './components/Sidebar'
import { useIsDesktop } from './hooks/useIsDesktop'
import { Toast } from './components/Toast'
import { UpdateBanner } from './components/UpdateBanner'
import { checkForUpdate, takeUpdateResult } from './lib/appUpdate'
import { ScrollToTopButton } from './components/ScrollToTopButton'
import { ContactDetail, DETAIL_PANEL_WIDTH } from './components/ContactDetail'
import { EditModal } from './components/modals/EditModal'
import { ContactMenuModal } from './components/modals/ContactMenuModal'
import { BulkMessageModal } from './components/modals/BulkMessageModal'
import { FollowupModal } from './components/modals/FollowupModal'
import { InvoiceModal } from './components/modals/InvoiceModal'

import { ScanScreen } from './components/screens/ScanScreen'
import { ContactsScreen } from './components/screens/ContactsScreen'
import { CallingScreen } from './components/screens/CallingScreen'
import { TripScreen } from './components/screens/TripScreen'
import { DashboardScreen } from './components/screens/DashboardScreen'
import { BulkScreen } from './components/screens/BulkScreen'
import { SettingsScreen } from './components/screens/SettingsScreen'
import { lockAllRevenueAccess } from './lib/revenueLock'
import { AUTH_PREF_CHANGED_EVENT } from './lib/authenticatorPreference'
import { isAppLoginRequired, isAppSessionUnlocked, lockAppSession } from './lib/appAuth'
import { AppLoginGate } from './components/AppLoginGate'

const INACTIVITY_LOCK_MS = 5 * 60_000 // 5 minutes
const BUILD_CHECK_INTERVAL_MS = 60_000

export default function App() {
  const isDesktop = useIsDesktop()
  const activeScreen = useStore((s) => s.activeScreen)
  // Laptop Trips: the left menu folds away after a moment so the map gets the room.
  const navAutoHide = isDesktop && activeScreen === 'trips'
  const [navTucked, setNavTucked] = useState(false)
  useEffect(() => {
    if (!navAutoHide) { setNavTucked(false); return }
    const t = window.setTimeout(() => setNavTucked(true), 2500)
    return () => window.clearTimeout(t)
  }, [navAutoHide])
  const detailContactId = useStore((s) => s.detailContactId)
  const sbUrl = useStore((s) => s.sbUrl)
  const sbKey = useStore((s) => s.sbKey)
  const setContacts = useStore((s) => s.setContacts)
  const setInvoices = useStore((s) => s.setInvoices)
  const deleteContact = useStore((s) => s.deleteContact)
  const deleteInvoice = useStore((s) => s.deleteInvoice)
  const showToast = useStore((s) => s.showToast)
  const sheetsWebhook = useStore((s) => s.sheetsWebhook)
  const setSheetsWebhook = useStore((s) => s.setSheetsWebhook)
  const [isUnlocked, setIsUnlocked] = useState(() => {
    if (IS_DEMO_MODE) return true
    if (!isAppLoginRequired()) return false
    return isAppSessionUnlocked()
  })
  const notifiedBuildRef = useRef('')
  // On Trips (phone): show the tab bar briefly, then tuck it away so the map
  // can use ~half the screen. A floating orb brings tabs back.
  const [tripsNavOpen, setTripsNavOpen] = useState(true)

  useEffect(() => {
    // Entering Trips on phone: show tabs, then auto-tuck after 3s.
    if (!isDesktop && activeScreen === 'trips') setTripsNavOpen(true)
    else setTripsNavOpen(true)
  }, [activeScreen, isDesktop])

  useEffect(() => {
    if (isDesktop || activeScreen !== 'trips' || !tripsNavOpen) return
    const t = window.setTimeout(() => setTripsNavOpen(false), 3000)
    return () => window.clearTimeout(t)
  }, [activeScreen, isDesktop, tripsNavOpen])

  // New-build check. (It used to look for /assets/index-*.js, but the build
  // names the entry main-*.js, so it never fired.)
  const [updateReady, setUpdateReady] = useState(false)
  useEffect(() => {
    if (!isUnlocked) return

    // Just reloaded from "Update now" / Settings: say whether it worked.
    const result = takeUpdateResult()
    if (result === 'updated') showToast('✓ Updated to the latest version', 3500)
    else if (result === 'unchanged') {
      showToast('Still on the same version — the newest one may still be publishing. Try again in a minute, or close the app fully and reopen it.', 6500)
    }

    const checkForNewBuild = async () => {
      const check = await checkForUpdate()
      if (check.status !== 'available') return
      if (notifiedBuildRef.current === check.latest) return
      notifiedBuildRef.current = check.latest
      setUpdateReady(true)
    }

    const intervalId = window.setInterval(checkForNewBuild, BUILD_CHECK_INTERVAL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkForNewBuild()
    }
    document.addEventListener('visibilitychange', onVisible)
    void checkForNewBuild()

    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [isUnlocked, showToast])

  useEffect(() => {
    if (!isAppLoginRequired() || !isUnlocked) return

    let lockTimer: ReturnType<typeof setTimeout>

    const lock = () => {
      lockAppSession()
      lockAllRevenueAccess()
      setIsUnlocked(false)
    }

    const resetTimer = () => {
      clearTimeout(lockTimer)
      lockTimer = setTimeout(lock, INACTIVITY_LOCK_MS)
    }

    const activityEvents = ['click', 'keydown', 'touchstart', 'scroll']

    resetTimer()
    activityEvents.forEach((eventName) => {
      window.addEventListener(eventName, resetTimer, { passive: true })
    })

    return () => {
      clearTimeout(lockTimer)
      activityEvents.forEach((eventName) => {
        window.removeEventListener(eventName, resetTimer)
      })
    }
  }, [isUnlocked])

  useEffect(() => {
    const onAuthPrefChanged = () => {
      lockAppSession()
      lockAllRevenueAccess()
      setIsUnlocked(false)
    }
    window.addEventListener(AUTH_PREF_CHANGED_EVENT, onAuthPrefChanged)
    return () => window.removeEventListener(AUTH_PREF_CHANGED_EVENT, onAuthPrefChanged)
  }, [])

  useEffect(() => {
    if (!isUnlocked) return
    void (async () => {
      await registerReminderServiceWorker()

      // Strip mass "Follow up" stamps and call-note reminders that belong in Calls.
      // Re-runs if cloud sync brings junk back; toast only the first time each.
      if (!IS_DEMO_MODE) {
        const before = useStore.getState()
        let contacts = before.contacts
        const generic = stripGenericFollowups(contacts)
        if (generic.clearedCount > 0) {
          contacts = generic.contacts
          const cleared = contacts.filter((c) => generic.clearedIds.includes(c.id))
          void saveContactsToDB(cleared, { skipDedupe: true })
          if (!hasRunGenericFollowupCleanup()) {
            showToast(
              `Cleared ${generic.clearedCount} bulk follow-up${generic.clearedCount === 1 ? '' : 's'}`
              + (generic.keptCount ? ` · kept ${generic.keptCount} real one${generic.keptCount === 1 ? '' : 's'}` : ''),
              5000,
            )
          }
          markGenericFollowupCleanupDone()
        } else if (!hasRunGenericFollowupCleanup()) {
          markGenericFollowupCleanupDone()
        }

        const fromCalls = stripCallDerivedFollowups(contacts, before.callLogs)
        if (fromCalls.clearedCount > 0) {
          contacts = fromCalls.contacts
          const cleared = contacts.filter((c) => fromCalls.clearedIds.includes(c.id))
          void saveContactsToDB(cleared, { skipDedupe: true })
          if (!hasRunCallDerivedFollowupCleanup()) {
            showToast(
              `Moved ${fromCalls.clearedCount} call note${fromCalls.clearedCount === 1 ? '' : 's'} out of Reminders`
              + (fromCalls.keptCount ? ` · ${fromCalls.keptCount} manual reminder${fromCalls.keptCount === 1 ? '' : 's'} kept` : ''),
              6000,
            )
          }
          markCallDerivedFollowupCleanupDone()
        } else if (!hasRunCallDerivedFollowupCleanup()) {
          markCallDerivedFollowupCleanupDone()
        }

        if (contacts !== before.contacts) setContacts(contacts)
      }

      const state = useStore.getState()
      await syncFollowupReminders(state.contacts, state.invoices)
    })()
    return startFollowupReminderPolling(
      () => useStore.getState().contacts,
      () => useStore.getState().invoices,
    )
  }, [isUnlocked, setContacts, showToast])

  useEffect(() => {
    if (!isUnlocked) return

    async function init() {
      if (IS_DEMO_MODE) {
        if (useStore.getState().contacts.length === 0) setContacts(DEMO_CONTACTS)
        return
      }

      // If env var is set but localStorage has stale empty string, fix it
      const envWebhook = import.meta.env.VITE_SHEETS_WEBHOOK as string
      if (envWebhook && !sheetsWebhook) setSheetsWebhook(envWebhook)

      let finalContacts = useStore.getState().contacts

      // Prefer env vars — persisted Zustand values may be stale/empty
      const effectiveUrl = (import.meta.env.VITE_SUPABASE_URL as string) || sbUrl
      const effectiveKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || sbKey
      if (effectiveUrl && effectiveKey) {
        initSupabase(effectiveUrl, effectiveKey)
      }

      // Restore card images from IndexedDB for contacts that lost their base64 on refresh
      const keys: string[] = []
      finalContacts.forEach((c) => {
        if (!c.front_image && !c.front_image_url) keys.push(`${c.id}_front`)
        if (!c.back_image && !c.back_image_url) keys.push(`${c.id}_back`)
      })
      if (keys.length) {
        try {
          const images = await loadImages(keys)
          if (Object.keys(images).length) {
            setContacts(
              finalContacts.map((c) => ({
                ...c,
                front_image: images[`${c.id}_front`] ?? c.front_image,
                back_image: images[`${c.id}_back`] ?? c.back_image,
              }))
            )
          }
        } catch (err) {
          console.warn('IndexedDB image restore failed:', err)
        }
      }
    }

    init()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isUnlocked])

  useEffect(() => {
    if (!isUnlocked || IS_DEMO_MODE) return

    const effectiveUrl = (import.meta.env.VITE_SUPABASE_URL as string) || sbUrl
    const effectiveKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || sbKey
    if (!effectiveUrl || !effectiveKey) return

    initSupabase(effectiveUrl, effectiveKey)

    const storeApi = {
      getContacts: () => useStore.getState().contacts,
      setContacts,
      getInvoices: () => useStore.getState().invoices,
      setInvoices,
      deleteContact,
      deleteInvoice,
      getCallLogs: () => useStore.getState().callLogs,
      mergeCallLogs: useStore.getState().mergeCallLogs,
      markCallLogSynced: useStore.getState().markCallLogSynced,
      deleteCallLog: useStore.getState().deleteCallLog,
    }

    return startCloudRealtimeSync(storeApi, (live) => {
      if (live) console.info('CardScan: live cloud sync connected')
    })
  }, [isUnlocked, sbUrl, sbKey, setContacts, setInvoices, deleteContact, deleteInvoice])

  if (!isUnlocked) {
    return <AppLoginGate onUnlock={() => setIsUnlocked(true)} />
  }

  // On desktop the detail panel docks to the right instead of covering the
  // screen. The content column is centered *within the space between the
  // sidebar and the (possibly panel-occupied) right edge* via flexbox, rather
  // than left-anchored against the sidebar — anchoring left off-centers the
  // whole app and leaves a large lopsided gap on wide monitors.
  const detailPanelOpen = isDesktop && !!detailContactId


  return (
    <>
      {isDesktop && <Sidebar tucked={navTucked} />}

      <div
        style={{
          marginLeft: isDesktop ? (navTucked ? 0 : SIDEBAR_WIDTH) : undefined,
          marginRight: detailPanelOpen ? DETAIL_PANEL_WIDTH : 0,
          minHeight: '100dvh',
          display: isDesktop ? 'flex' : undefined,
          justifyContent: isDesktop ? 'center' : undefined,
          transition: 'margin-right 0.2s ease-out, margin-left 0.25s ease',
        }}
      >
        <div
          style={{
            width: '100%',
            // Trips needs the full viewport for map + plan (My Maps–style).
            // Other screens stay centered in a readable column.
            maxWidth: activeScreen === 'trips'
              ? undefined
              : isDesktop ? 900 : 480,
            margin: isDesktop || activeScreen === 'trips' ? undefined : '0 auto',
            paddingBottom: isDesktop || activeScreen === 'trips' ? 0 : 86,
            display: activeScreen === 'trips' ? 'flex' : undefined,
            flexDirection: activeScreen === 'trips' ? 'column' : undefined,
            // When the Trips tab bar is tucked away, use the full phone height.
            height: activeScreen === 'trips'
              ? (isDesktop
                ? '100dvh'
                : tripsNavOpen ? 'calc(100dvh - 72px)' : '100dvh')
              : undefined,
            minHeight: activeScreen === 'trips' ? 0 : undefined,
            overflow: activeScreen === 'trips' ? 'hidden' : undefined,
            transition: activeScreen === 'trips' ? 'height 0.28s ease' : undefined,
          }}
        >
          <Header />

          {/* One screen at a time. Keeping all seven mounted meant a 700-card
              Contacts list (and the Stats/Scan/Trips trees) still reconciled
              on every call log, toast, and star tap — which is what made the
              nav feel stuck after a phone or text action. */}
          <div style={activeScreen === 'trips'
            ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }
            : undefined}
          >
            {activeScreen === 'scan' && <ScanScreen />}
            {activeScreen === 'contacts' && <ContactsScreen />}
            {activeScreen === 'calls' && <CallingScreen />}
            {activeScreen === 'trips' && <TripScreen />}
            {activeScreen === 'dashboard' && <DashboardScreen />}
            {activeScreen === 'bulk' && <BulkScreen />}
            {activeScreen === 'settings' && <SettingsScreen />}
          </div>

          {!isDesktop && (activeScreen !== 'trips' || tripsNavOpen) && <NavBar />}

          {!isDesktop && activeScreen === 'trips' && !tripsNavOpen && (
            <button
              type="button"
              onClick={() => setTripsNavOpen(true)}
              aria-label="Show navigation"
              style={{
                position: 'fixed',
                right: 14,
                bottom: 'max(18px, env(safe-area-inset-bottom))',
                zIndex: 60,
                width: 52,
                height: 52,
                borderRadius: 999,
                border: '1.5px solid var(--border)',
                background: 'var(--bg2)',
                color: 'var(--accent)',
                boxShadow: '0 8px 28px rgba(0,0,0,0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <LayoutGrid size={22} strokeWidth={2.2} aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* Global overlays — rendered outside the max-width container */}
      <Toast />
      {updateReady && <UpdateBanner onLater={() => setUpdateReady(false)} />}
      <ScrollToTopButton />
      <ContactDetail />
      <EditModal />
      <ContactMenuModal />
      <BulkMessageModal />
      <FollowupModal />
      <InvoiceModal />
    </>
  )
}
