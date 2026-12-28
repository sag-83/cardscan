/**
 * Loose text matching for Trips — cards are typed by hand (and by OCR), so
 * "HONESDALE", "Honesdale " and "honesdale" must all be the same city, and
 * "Jerryland" must find "Jerry Land Jewelers".
 */

import type { Contact } from '../types/contact'
import { fuzzyScore } from './fuzzySearch'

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
  return fuzzyScore(query, [
    { text: contact.company ?? '', weight: 100 },
    { text: contact.name ?? '', weight: 95 },
    { text: contact.city ?? '', weight: 80 },
    { text: contact.address ?? '', weight: 60 },
    { text: contact.zip ?? '', weight: 60 },
    { text: contact.area ?? '', weight: 50 },
  ])
}
