/** Name shown under iOS Settings → Privacy → Location Services for the home-screen app. */
export const PWA_DISPLAY_NAME = 'CardHolder'

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

type Device = 'ios' | 'android' | 'mac' | 'windows' | 'other'
type Browser = 'safari' | 'chrome' | 'edge' | 'firefox' | 'arc' | 'other'

function detectDevice(): Device {
  if (typeof navigator === 'undefined') return 'other'
  const ua = navigator.userAgent
  if (/iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac'
  if (/Windows/i.test(ua)) return 'windows'
  return 'other'
}

function detectBrowser(): Browser {
  if (typeof navigator === 'undefined') return 'other'
  const ua = navigator.userAgent
  if (/Edg\//.test(ua)) return 'edge'
  if (/Firefox\//.test(ua)) return 'firefox'
  if (/Arc\//.test(ua) || (typeof document !== 'undefined' && getComputedStyle(document.documentElement).getPropertyValue('--arc-palette-title'))) return 'arc'
  if (/Chrome\//.test(ua)) return 'chrome'
  if (/Safari\//.test(ua)) return 'safari'
  return 'other'
}

const BROWSER_NAMES: Record<Browser, string> = {
  safari: 'Safari', chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', arc: 'Arc', other: 'your browser',
}

/** Turn location back on for this site, in the browser the user is actually using. */
function sitePermissionSteps(browser: Browser, host: string): string[] {
  switch (browser) {
    case 'safari':
      return [`Safari menu → Settings → Websites → Location → ${host} → Allow`]
    case 'firefox':
      return ['Click the location / lock icon left of the address → clear the “Blocked” location permission']
    case 'edge':
      return ['Click the lock icon left of the address → Permissions for this site → Location → Allow']
    default:
      // Chrome, Arc, Brave and other Chromium browsers.
      return ['Click the icon left of the address (tune / lock) → Site settings → Location → Allow']
  }
}

/**
 * Shown when Enable fails — instructions for the device the user is on
 * (it used to show iPhone steps on every device, including a MacBook).
 */
export function getLocationBlockedHelp(reason: 'blocked' | 'unavailable' = 'blocked'): string {
  const host = typeof window !== 'undefined' ? window.location.host : 'this site'
  const device = detectDevice()
  const browser = detectBrowser()
  const name = BROWSER_NAMES[browser]

  if (device === 'ios') {
    return [
      'No popup = iPhone already blocked location for this app.',
      '',
      'Reset (do in order):',
      '1. Settings → Privacy → Location Services → ON',
      `2. Settings → Safari → Location → find ${host} → Ask Next Time`,
      '3. Delete the CardHolder icon from Home Screen',
      '4. Open the site in Safari → Share → Add to Home Screen',
      '5. Open the NEW icon → Settings → Enable → Allow',
    ].join('\n')
  }

  if (device === 'mac') {
    return [
      reason === 'unavailable'
        ? `Your Mac didn’t give ${name} a location.`
        : `Location is blocked for this site in ${name}.`,
      '',
      'Fix (do in order):',
      `1. Apple menu → System Settings → Privacy & Security → Location Services → turn ON, and switch ON ${name} in the list`,
      `2. ${sitePermissionSteps(browser, host)[0]}`,
      `3. Reload this page, then tap Enable again and choose Allow`,
      '',
      'Wi-Fi must be on — Macs find their location from nearby Wi-Fi networks.',
    ].join('\n')
  }

  if (device === 'windows') {
    return [
      reason === 'unavailable' ? 'Windows didn’t give the browser a location.' : `Location is blocked for this site in ${name}.`,
      '',
      'Fix (do in order):',
      '1. Settings → Privacy & security → Location → Location services ON, and “Let desktop apps access your location” ON',
      `2. ${sitePermissionSteps(browser, host)[0]}`,
      '3. Reload this page, then tap Enable again and choose Allow',
    ].join('\n')
  }

  if (device === 'android') {
    return [
      'Location is blocked for this site.',
      '',
      '1. Phone Settings → Location → ON',
      `2. In ${name}: tap the icon left of the address → Permissions → Location → Allow`,
      '3. Reload, then tap Enable again',
    ].join('\n')
  }

  return [
    'Location is blocked for this site.',
    `Allow location for ${host} in your browser’s site settings, reload, then tap Enable again.`,
  ].join('\n')
}

/** iOS uses different location permission for Safari vs Add to Home Screen. */
export function getLocationPermissionHelp(): string {
  if (isStandalonePwa()) {
    return [
      'Safari Websites → While Using does NOT always apply to this Home Screen icon.',
      '',
      '1. Settings → Privacy → Location Services → Safari Websites → your site → Ask Next Time',
      '2. Delete this Home Screen icon, re-add from Safari',
      '3. Open from the NEW icon only → tap Near Me → tap Allow on the popup',
      '',
      'No popup? Use Near Me in Safari until iOS 16.4+ or try updating iOS.',
    ].join('\n')
  }
  return [
    'Settings → Location Services → Safari Websites → your site → While Using or Ask Next Time.',
    '',
    'Then Add to Home Screen, open the icon, tap Near Me, and Allow on the popup there too.',
  ].join('\n')
}
