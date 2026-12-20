/**
 * Base maps for the in-app maps. Esri's World Street Map is built from
 * commercial data (HERE, Garmin, TomTom, USGS…) and is more detailed for US
 * streets than the OpenStreetMap tiles we used before; Satellite shows the
 * actual storefront a pin sits on. Both are free with attribution.
 */

import L from 'leaflet'

export type BaseMapKind = 'streets' | 'satellite'

const STORAGE_KEY = 'cs_base_map_v1'
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services'
const ESRI_ATTRIBUTION = 'Tiles &copy; Esri — Esri, HERE, Garmin, TomTom, USGS, METI/NASA, &copy; OpenStreetMap contributors'

export function loadBaseMapKind(): BaseMapKind {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'satellite' ? 'satellite' : 'streets'
  } catch {
    return 'streets'
  }
}

export function saveBaseMapKind(kind: BaseMapKind): void {
  try { localStorage.setItem(STORAGE_KEY, kind) } catch { /* private mode */ }
}

/** Build the tile layers for one base map (satellite = imagery + road/place labels). */
export function createBaseLayers(kind: BaseMapKind): L.TileLayer[] {
  const common = { maxZoom: 20, maxNativeZoom: 19, attribution: ESRI_ATTRIBUTION, crossOrigin: true as const }
  if (kind === 'satellite') {
    return [
      L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, common),
      L.tileLayer(`${ESRI}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`, { ...common, opacity: 0.9 }),
      L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, common),
    ]
  }
  return [L.tileLayer(`${ESRI}/World_Street_Map/MapServer/tile/{z}/{y}/{x}`, common)]
}

/** Swap the base map on a live Leaflet map; returns the layers now shown. */
export function setBaseMap(map: L.Map, current: L.TileLayer[], kind: BaseMapKind): L.TileLayer[] {
  for (const layer of current) map.removeLayer(layer)
  const next = createBaseLayers(kind)
  // Tile layers live in their own pane under every pin; add order = stack order.
  for (const layer of next) layer.addTo(map)
  return next
}
