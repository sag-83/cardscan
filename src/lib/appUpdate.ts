/**
 * "Is there a newer version of the app, and did updating actually work?"
 *
 * The live index.html names the current build's main script
 * (/assets/main-<hash>.js). Comparing it with the script this page loaded
 * tells us whether a newer deploy exists. Before reloading we leave a note,
 * so after the reload we can say "Updated" or "Still the old version".
 */

import { flushPersistedStore } from './debouncedStorage'

const PENDING_KEY = 'cs_app_update_pending_v1'
/** The built entry script, e.g. /assets/main-CxPb55J1.js. */
const ENTRY_RE = /<script[^>]*type="module"[^>]*src="(\/assets\/[^"]+\.js)"/

/** This page's main build script (null in dev, where there's no build). */
export function currentBuildEntry(): string | null {
  const el = document.querySelector('script[type="module"][src^="/assets/"]')
  return el?.getAttribute('src')?.trim() || null
}

/** Short label for the running build, e.g. "a1b2c3d · Dec 28, 4:10 PM". */
export function currentBuildLabel(): string {
  const sha = (typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : '').slice(0, 7)
  const at = typeof __BUILD_TIME__ === 'string' && __BUILD_TIME__
    ? new Date(__BUILD_TIME__).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : ''
  return [sha, at && `built ${at}`].filter(Boolean).join(' · ') || 'development build'
}

export type UpdateCheck =
  | { status: 'latest' }
  | { status: 'available'; latest: string }
  | { status: 'offline' }
  | { status: 'unknown' }

/** Ask the server which build is live right now. */
export async function checkForUpdate(): Promise<UpdateCheck> {
  const current = currentBuildEntry()
  if (!current) return { status: 'unknown' }
  try {
    const res = await fetch(`/index.html?check=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return { status: 'offline' }
    const latest = (await res.text()).match(ENTRY_RE)?.[1]?.trim()
    if (!latest) return { status: 'unknown' }
    return latest === current ? { status: 'latest' } : { status: 'available', latest }
  } catch {
    return { status: 'offline' }
  }
}

/** Save everything, drop any cached files, and reload into the newest build. */
export async function applyUpdate(): Promise<void> {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ from: currentBuildEntry(), at: Date.now() }))
  } catch { /* ignore */ }
  flushPersistedStore()
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? []
    await Promise.all(regs.map((r) => r.update().catch(() => {})))
  } catch { /* ignore */ }
  try {
    if ('caches' in window) {
      for (const key of await caches.keys()) await caches.delete(key)
    }
  } catch { /* ignore */ }
  // A fresh URL so nothing (iOS home-screen apps included) reuses the old page.
  window.location.replace(`${window.location.pathname}?v=${Date.now()}`)
}

/**
 * Right after a reload started by {@link applyUpdate}: did the build change?
 * Returns null when no update was in progress.
 */
export function takeUpdateResult(): 'updated' | 'unchanged' | null {
  let pending: { from?: string | null; at?: number } | null = null
  try {
    pending = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null')
    localStorage.removeItem(PENDING_KEY)
  } catch { /* ignore */ }
  if (!pending || !pending.at || Date.now() - pending.at > 5 * 60_000) return null
  const now = currentBuildEntry()
  if (!now || !pending.from) return null
  // Tidy the ?v= off the address bar.
  try {
    if (/[?&]v=\d+/.test(window.location.search)) window.history.replaceState(null, '', window.location.pathname)
  } catch { /* ignore */ }
  return now === pending.from ? 'unchanged' : 'updated'
}
