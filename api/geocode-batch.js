/**
 * Street-level US geocoding via the U.S. Census Bureau batch geocoder.
 * Free, no API key, and far more accurate for US street addresses than
 * OpenStreetMap/Nominatim. The Census API sends no CORS headers, so the
 * browser calls this proxy instead.
 *
 * POST { rows: [{ id, street, city, state, zip }] }  (max 1000 per call)
 * → { results: { [id]: { lat, lng, exact } } }   (misses are omitted)
 * POST { oneline: "full address" } → { result: { lat, lng, matchedAddress } | null }
 */

export const config = { maxDuration: 60 }

const CENSUS_BATCH_URL = 'https://geocoding.geo.census.gov/geocoder/locations/addressbatch'
const MAX_ROWS = 1000

function csvField(value) {
  const text = String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
  return `"${text.replace(/"/g, '""')}"`
}

/** Minimal CSV line parser (quoted fields, "" escapes). */
function parseCsvLine(line) {
  const out = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur)
  return out
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  // Single full address: { oneline: "61 Main St, Town, NJ 07073" } → { result }
  if (typeof req.body?.oneline === 'string' && req.body.oneline.trim()) {
    const url = new URL('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress')
    url.searchParams.set('address', req.body.oneline.trim().slice(0, 300))
    url.searchParams.set('benchmark', 'Public_AR_Current')
    url.searchParams.set('format', 'json')
    try {
      const upstream = await fetch(url)
      if (!upstream.ok) return res.status(502).json({ error: `Census geocoder returned ${upstream.status}` })
      const data = await upstream.json()
      const match = data?.result?.addressMatches?.[0]
      const lat = Number(match?.coordinates?.y)
      const lng = Number(match?.coordinates?.x)
      res.setHeader('Cache-Control', 'no-store')
      return res.status(200).json({
        result: Number.isFinite(lat) && Number.isFinite(lng)
          ? { lat, lng, matchedAddress: String(match.matchedAddress || '') }
          : null,
      })
    } catch (err) {
      return res.status(502).json({ error: `Census geocoder unreachable: ${err?.message || err}` })
    }
  }

  const rows = Array.isArray(req.body?.rows) ? req.body.rows : []
  if (!rows.length) return res.status(200).json({ results: {} })
  if (rows.length > MAX_ROWS) return res.status(400).json({ error: `Send at most ${MAX_ROWS} rows per call` })

  // Census IDs must be simple; map our ids to row numbers and back.
  const csv = rows
    .map((r, i) => [i + 1, r.street, r.city, r.state, r.zip].map(csvField).join(','))
    .join('\n')

  const form = new FormData()
  form.append('addressFile', new Blob([csv], { type: 'text/csv' }), 'addresses.csv')
  form.append('benchmark', 'Public_AR_Current')

  let text
  try {
    const upstream = await fetch(CENSUS_BATCH_URL, { method: 'POST', body: form })
    if (!upstream.ok) {
      return res.status(502).json({ error: `Census geocoder returned ${upstream.status}` })
    }
    text = await upstream.text()
  } catch (err) {
    return res.status(502).json({ error: `Census geocoder unreachable: ${err?.message || err}` })
  }

  const results = {}
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const cols = parseCsvLine(line)
    // id, input, Match|No_Match|Tie, Exact|Non_Exact, matched address, "lng,lat", tigerId, side
    const idx = Number(cols[0]) - 1
    if (!(idx >= 0 && idx < rows.length) || cols[2] !== 'Match') continue
    const [lngText, latText] = String(cols[5] || '').split(',')
    const lat = Number(latText)
    const lng = Number(lngText)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    results[String(rows[idx].id)] = { lat, lng, exact: true, matchType: cols[3] || '' }
  }

  res.setHeader('Cache-Control', 'no-store')
  return res.status(200).json({ results })
}
