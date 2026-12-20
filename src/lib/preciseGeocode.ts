/**
 * Most accurate free lookup for one typed address: the U.S. Census geocoder
 * (street-level, via /api/geocode-batch), falling back to the general place
 * search when it has no match (non-US, a business name, a town only…).
 */

import { geocodePlace, type GeoPoint } from './geocode'

export type PreciseSource = 'census' | 'search'

export async function geocodeAddressPrecise(text: string): Promise<{ point: GeoPoint; source: PreciseSource } | null> {
  const query = text.trim()
  if (!query) return null
  try {
    const res = await fetch('/api/geocode-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oneline: query }),
    })
    if (res.ok) {
      const data = await res.json() as { result?: { lat: number; lng: number } | null }
      const r = data.result
      if (r && Number.isFinite(r.lat) && Number.isFinite(r.lng)) {
        return { point: { lat: r.lat, lng: r.lng }, source: 'census' }
      }
    }
  } catch {
    /* offline or local dev without /api — fall through */
  }
  const point = await geocodePlace(query)
  return point ? { point, source: 'search' } : null
}
