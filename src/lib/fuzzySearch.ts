/**
 * Forgiving search used by the Trips map (your cards and Google stores):
 *
 *  - spacing and punctuation don't matter: "A and J jewelers", "A & J",
 *    "A&J", "aj jewelers" all find "A&J JEWELERS"
 *  - small typos are OK: "metuchn", "jewlers", "A and Y jewelers"
 *  - anything that isn't close enough scores 0 — no filler results
 */

export interface SearchField { text: string; weight: number }

/** Lowercase, "&" → "and", letters/digits only. */
function compactAnd(s: string): string {
  return s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '')
}
/** Same, with "and" / "&" removed — so "A&J" also matches "AJ". */
function compactNoAnd(s: string): string {
  return s.toLowerCase().replace(/&/g, ' ').replace(/\band\b/g, ' ').replace(/[^a-z0-9]/g, '')
}
function tokensOf(s: string): string[] {
  return s.toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
}

/** Edit distance, giving up early once it passes `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      cur.push(v)
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

/** Overlap of letter pairs, 0–1 (Dice). Good at "same name, a letter off". */
function bigramDice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0
  const grams = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2)
    grams.set(g, (grams.get(g) ?? 0) + 1)
  }
  let hit = 0
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2)
    const n = grams.get(g) ?? 0
    if (n > 0) { hit++; grams.set(g, n - 1) }
  }
  return (2 * hit) / (a.length - 1 + b.length - 1)
}

/** Words that carry no meaning on their own in a store name. */
const FILLER = new Set(['and', 'the', 'of', 'inc', 'llc', 'co'])

/** Trade words every store shares — they don't tell two shops apart. */
const GENERIC = new Set([
  'and', 'the', 'of', 'inc', 'llc', 'co', 'corp', 'company', 'jewelers', 'jeweler', 'jewellers',
  'jeweller', 'jewelry', 'jewellery', 'jewels', 'diamond', 'diamonds', 'gold', 'gems', 'gem',
  'store', 'shop', 'fine', 'and', 'son', 'sons',
])
function distinctive(s: string): string {
  return tokensOf(s).filter((t) => !GENERIC.has(t) || t === 'and').join('')
    .replace(/^and|and$/g, '')
}
function distinctiveClose(query: string, text: string): boolean {
  const q = distinctive(query)
  const h = distinctive(text)
  if (!q) return true
  if (!h) return false
  const allowed = q.length >= 7 ? 2 : 1
  return editDistance(q, h.slice(0, q.length), allowed) <= allowed || editDistance(q, h, allowed) <= allowed
}

function tokenMatches(q: string, field: string[]): boolean {
  for (const t of field) {
    if (t === q || t.startsWith(q)) return true
    if (q.length >= 4) {
      const allowed = q.length >= 7 ? 2 : 1
      if (editDistance(q, t.slice(0, q.length + allowed), allowed) <= allowed) return true
      if (editDistance(q, t, allowed) <= allowed) return true
    }
  }
  return false
}

/** How closely one field matches, 0–1. */
function fieldScore(query: string, text: string): number {
  if (!text) return 0
  const qa = compactAnd(query)
  const qn = compactNoAnd(query)
  const ha = compactAnd(text)
  const hn = compactNoAnd(text)
  if (!qa || !ha) return 0
  if (qa === ha || (qn && qn === hn)) return 1
  if (ha.startsWith(qa) || (qn.length >= 2 && hn.startsWith(qn))) return 0.92
  // (The "and"-less form only counts from the start: "ay jewelers" must
  // not land inside "kAY JEWELERS".)
  if (qa.length >= 3 && ha.includes(qa)) return 0.82

  // Every meaningful word of the search appears (allowing a typo each).
  const qt = tokensOf(query).filter((t) => !FILLER.has(t))
  const ht = tokensOf(text)
  if (qt.length && qt.every((t) => tokenMatches(t, ht))) {
    // Single letters ("a", "j") alone are too weak to count.
    if (qt.some((t) => t.length >= 3) || qt.length >= 2) return 0.72
  }

  // Whole name a letter or two off ("a and y jewelers" ~ "A&J JEWELERS").
  // The distinctive part ("a and y" vs "a&j") must be close too, so a
  // shared "jewelers" alone never makes a match.
  if (qa.length >= 5) {
    const best = Math.max(bigramDice(qa, ha), qn.length >= 5 ? bigramDice(qn, hn) : 0)
    if (best >= 0.72 && distinctiveClose(query, text)) return 0.5 + 0.2 * best
  }
  return 0
}

/** Best weighted score over the fields; 0 = not a real match. */
export function fuzzyScore(query: string, fields: SearchField[]): number {
  const q = query.trim()
  if (q.length < 2) return 0
  let best = 0
  for (const f of fields) best = Math.max(best, fieldScore(q, f.text) * f.weight)
  return best
}
