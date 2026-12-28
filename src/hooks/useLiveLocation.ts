import { useCallback, useEffect, useRef, useState } from 'react'
import {
  enableLocationAccess,
  isLocationAccessEnabled,
  isLocationAccessTurnedOff,
  queryGeolocationPermission,
  setLocationAccessEnabled,
  supportsLocationAccess,
} from '../lib/locationAccess'
import { getLocationBlockedHelp } from '../lib/pwa'

export interface LiveLocation {
  lat: number
  lng: number
  /** Meters (95%-ish radius the browser reports). */
  accuracy: number
  /** Degrees clockwise from north, or null when unknown. */
  heading: number | null
}

type OrientationEventWithCompass = DeviceOrientationEvent & { webkitCompassHeading?: number }
type OrientationCtor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> }

/** Moving faster than this (m/s) → trust GPS course over the compass. */
const MOVING_SPEED = 1.5

/**
 * Follows the device's position (and which way it's facing) while `active`.
 * Starts on its own when location access is already on; otherwise `start()`
 * — called from a tap — asks for permission first (iOS needs a gesture).
 */
export function useLiveLocation(active: boolean) {
  const [location, setLocation] = useState<LiveLocation | null>(null)
  const [error, setError] = useState('')
  const [enabled, setEnabled] = useState(() => supportsLocationAccess() && isLocationAccessEnabled())
  const compassRef = useRef<number | null>(null)
  const gpsHeadingRef = useRef<number | null>(null)

  // Browser already allows location? Show the "you are here" arrow without a tap.
  useEffect(() => {
    if (enabled || !active || !supportsLocationAccess() || isLocationAccessTurnedOff()) return
    let cancelled = false
    void queryGeolocationPermission().then((state) => {
      if (cancelled || state !== 'granted') return
      setLocationAccessEnabled(true)
      setEnabled(true)
    })
    return () => { cancelled = true }
  }, [active, enabled])

  // GPS position.
  useEffect(() => {
    if (!active || !enabled || !navigator.geolocation) return
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy, heading, speed } = pos.coords
        const moving = typeof speed === 'number' && speed > MOVING_SPEED
        gpsHeadingRef.current = moving && typeof heading === 'number' && Number.isFinite(heading) ? heading : null
        setError('')
        setLocation({
          lat: latitude,
          lng: longitude,
          accuracy: accuracy || 0,
          heading: gpsHeadingRef.current ?? compassRef.current,
        })
      },
      (err) => {
        setError(err.code === err.PERMISSION_DENIED
          ? 'Location is blocked for this site — allow it in your browser settings.'
          : 'Couldn’t get your location right now.')
      },
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [active, enabled])

  // Compass heading (when standing still the GPS has no course).
  useEffect(() => {
    if (!active || !enabled) return
    let last = 0
    const onOrient = (raw: Event) => {
      const e = raw as OrientationEventWithCompass
      let deg: number | null = null
      if (typeof e.webkitCompassHeading === 'number') deg = e.webkitCompassHeading
      else if (e.absolute && typeof e.alpha === 'number') deg = (360 - e.alpha) % 360
      if (deg === null) return
      compassRef.current = deg
      const now = Date.now()
      if (now - last < 120 || gpsHeadingRef.current !== null) return
      last = now
      setLocation((prev) => (prev ? { ...prev, heading: deg } : prev))
    }
    const evt = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation'
    window.addEventListener(evt, onOrient)
    return () => window.removeEventListener(evt, onOrient)
  }, [active, enabled])

  /** From a tap: ask for location (and iOS compass) permission, then track. */
  const start = useCallback(async (): Promise<boolean> => {
    const Ctor = (window as unknown as { DeviceOrientationEvent?: OrientationCtor }).DeviceOrientationEvent
    if (Ctor?.requestPermission) {
      try { await Ctor.requestPermission() } catch { /* compass optional */ }
    }
    if (enabled) return true
    const result = await enableLocationAccess()
    if (result === 'granted') {
      setEnabled(true)
      return true
    }
    setError(
      result === 'need-standalone'
        ? 'On iPhone, add CardHolder to your Home Screen to use your location.'
        : result === 'blocked' || result === 'denied' || result === 'unavailable'
          ? getLocationBlockedHelp(result === 'unavailable' ? 'unavailable' : 'blocked').split('\n').filter(Boolean).slice(0, 4).join(' ')
          : result === 'unsupported'
            ? 'This browser can’t share your location.'
            : 'Location permission wasn’t granted.',
    )
    return false
  }, [enabled])

  return { location, error, enabled, start }
}
