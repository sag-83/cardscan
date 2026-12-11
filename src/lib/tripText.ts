/**
 * Loose text matching for Trips — cards are typed by hand (and by OCR), so
 * "HONESDALE", "Honesdale " and "honesdale" must all be the same city, and
 * "Jerryland" must find "Jerry Land Jewelers".
 */

import type { Contact } from '../types/contact'

/** Trim, lowercase, collapse whitespace. */
export function normText(text: string | null | undefined): string {
  return (text ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Letters and digits only — "S.N.Y. Jovi" → "snyjovi". */
export function compactText(text: string | null | undefined): string {
  return normText(text).replace(/[^a-z0-9]/g, '')
}

/** Same city regardless of case / spacing / punctuation. Empty filter matches everything. */
export function sameCity(contactCity: string | null | undefined, filterCity: string | null | undefined): boolean {
  const want = compactText(filterCity)
  if (!want) return true
  return compactText(contactCity) === want
}

/** Same area label regardless of case / spacing. Empty filter matches everything. */
export function sameArea(contactArea: string | null | undefined, filterArea: string | null | undefined): boolean {
  const want = normText(filterArea)
  if (!want) return true
  return normText(contactArea) === want
}

/** "HONESDALE" → "Honesdale", "new york" → "New York" (keeps already-mixed case). */
export function displayCity(city: string): string {
  const t = city.trim().replace(/\s+/g, ' ')
  if (t !== t.toUpperCase() && t !== t.toLowerCase()) return t
  return t.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase())
}

/**
 * Distinct cities, merged case-insensitively. Returns display labels sorted
 * alphabetically — the most common spelling (mixed case preferred) wins.
 */
export function distinctCities(contacts: Contact[]): string[] {
  const byKey = new Map<string, Map<string, number>>()
  for (const c of contacts) {
    const raw = (c.city ?? '').trim()
    const key = compactText(raw)
    if (!key) continue
    const spellings = byKey.get(key) ?? new Map<string, number>()
    const label = displayCity(raw)
    spellings.set(label, (spellings.get(label) ?? 0) + 1)
    byKey.set(key, spellings)
  }
  const out: string[] = []
  for (const spellings of byKey.values()) {
    const best = [...spellings.entries()].sort((a, b) => b[1] - a[1])[0][0]
    out.push(best)
  }
  return out.sort((a, b) => a.localeCompare(b))
}

/**
 * Score how well a free-text query matches a contact (0 = no match).
 * Looks at company, name, city, street and ZIP.
 */
export function contactSearchScore(query: string, contact: Contact): number {
  const q = normText(query)
  if (q.length < 2) return 0
  const qc = compactText(q)
  const tokens = q.split(' ').filter(Boolean)

  const fields: Array<[string, number]> = [
    [contact.company ?? '', 100],
    [contact.name ?? '', 95],
    [contact.city ?? '', 80],
    [contact.address ?? '', 60],
    [contact.zip ?? '', 60],
    [contact.area ?? '', 50],
  ]

  let best = 0
  for (const [raw, weight] of fields) {
    const hay = normText(raw)
    if (!hay) continue
    const hc = compactText(hay)
    let s = 0
    if (hay === q || (qc && hc === qc)) s = 1
    else if (hay.startsWith(q) || (qc.length >= 3 && hc.startsWith(qc))) s = 0.9
    else if (hay.includes(q) || (qc.length >= 3 && hc.includes(qc))) s = 0.75
    else if (tokens.length > 1 && tokens.every((t) => hay.includes(t))) s = 0.7
    best = Math.max(best, s * weight)
  }
  return best
}
