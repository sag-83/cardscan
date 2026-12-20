/**
 * Swap a card's front or back photo, then re-read the new photo and update
 * the card. A field is overwritten only when the new scan found a value AND
 * it differs from what's saved — a blank in the new scan never erases data.
 * Your own notes, stars, statuses and follow-ups are never touched.
 */

import type { Contact } from '../types/contact'
import { useStore } from '../store/useStore'
import { callGemini, fileToBase64, resizeImage, type GeminiAddress, type GeminiCardExtraction } from './gemini'
import { saveContactToDB, uploadCardPhoto } from './supabase'
import { saveImage } from './imageStore'
import { normalizeContact, normalizeInstagramField } from './utils'
import { STORE_MAX_WIDTH, STORE_QUALITY, THUMB_MAX_WIDTH, THUMB_QUALITY } from './imageSizing'
import { IS_DEMO_MODE } from './demo'

export type CardSide = 'front' | 'back'

export interface ReplacePhotoResult {
  /** Human labels of fields the rescan changed, e.g. ["Phone", "Email"]. */
  changed: string[]
  /** False when the new photo is saved but reading it failed (no key, quota…). */
  rescanned: boolean
  rescanError?: string
  /** False when the cloud upload/save failed (kept on this device). */
  synced: boolean
}

const MAX_BYTES = 15 * 1024 * 1024

const ENV_GEMINI_KEYS = [
  (import.meta.env.VITE_GEMINI_KEY as string) || (import.meta.env.VITE_GEMINI_API_KEY as string),
  (import.meta.env.VITE_GEMINI_KEY2 as string) || (import.meta.env.VITE_GEMINI_API_KEY2 as string),
  (import.meta.env.VITE_GEMINI_KEY3 as string) || (import.meta.env.VITE_GEMINI_API_KEY3 as string),
].filter(Boolean)

function geminiKeys(): string[] {
  const s = useStore.getState()
  return [s.apiKey, s.apiKey2, s.apiKey3, ...ENV_GEMINI_KEYS]
    .map((k) => (k ?? '').trim())
    .filter((k, i, all) => Boolean(k) && all.indexOf(k) === i)
}

/** Same casing the scanner uses for names / companies / addresses. */
function scanText(value: unknown): string {
  return typeof value === 'string' ? value.toUpperCase().trim() : ''
}
function rawStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Public URLs are cached for a year — a new query string makes every device fetch the new photo. */
function bust(url: string | null): string | null {
  if (!url) return null
  return `${url.split('?')[0]}?v=${Date.now()}`
}

const FIELD_LABELS: Partial<Record<keyof Contact, string>> = {
  name: 'Name', title: 'Job title', company: 'Company', email: 'Email',
  phone_mobile: 'Mobile', phone_work: 'Work phone', phone_fax: 'Fax',
  website: 'Website', instagram: 'Instagram',
  address: 'Address', city: 'City', state: 'State', zip: 'ZIP', country: 'Country',
  notes: 'Card notes', back_notes: 'Back notes', extra_addresses: 'Other addresses',
}

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Apply a fresh extraction on top of a card; returns the updated card + changed labels. */
export function applyRescan(
  card: Contact,
  raw: GeminiCardExtraction,
  side: CardSide,
): { next: Contact; changed: string[] } {
  const next: Contact = { ...card }
  const changed = new Set<string>()
  const put = (key: keyof Contact, value: string) => {
    if (!value) return
    const current = String(next[key] ?? '')
    if (sameText(current, value)) return
    ;(next as unknown as Record<string, unknown>)[key] = value
    changed.add(FIELD_LABELS[key] ?? String(key))
  }

  put('name', scanText(raw.name))
  put('title', scanText(raw.title))
  put('company', scanText(raw.company))
  put('email', rawStr(raw.email).toLowerCase())
  put('phone_mobile', rawStr(raw.phone_mobile))
  put('phone_work', rawStr(raw.phone_work))
  put('phone_fax', rawStr(raw.phone_fax))
  put('website', rawStr(raw.website))
  put('instagram', normalizeInstagramField(rawStr(raw.instagram)))

  const addresses = Array.isArray(raw.addresses) ? (raw.addresses as GeminiAddress[]) : []
  const primary = addresses[0]
  put('address', scanText(primary ? primary.address : raw.address))
  put('city', scanText(primary ? primary.city : raw.city))
  put('state', scanText(primary ? primary.state : raw.state))
  put('zip', scanText(primary ? primary.zip : raw.zip))
  put('country', scanText(primary ? primary.country : raw.country))
  if (addresses.length > 1) {
    const extra = addresses.slice(1).map((a) => ({
      address: scanText(a.address), city: scanText(a.city), state: scanText(a.state),
      zip: scanText(a.zip), country: scanText(a.country),
    }))
    if (JSON.stringify(extra) !== JSON.stringify(next.extra_addresses ?? [])) {
      next.extra_addresses = extra
      changed.add(FIELD_LABELS.extra_addresses!)
    }
  }

  // The card's own printed notes belong to the side they were read from.
  put(side === 'front' ? 'notes' : 'back_notes', scanText(raw.notes))

  return { next: normalizeContact(next), changed: [...changed] }
}

/**
 * Replace one side's photo and rescan it. Updates the store right away (so the
 * new photo shows), then saves to the cloud.
 */
export async function replaceCardPhoto(contactId: string, side: CardSide, file: File): Promise<ReplacePhotoResult> {
  if (!file.type.startsWith('image/')) throw new Error('Pick a photo (JPG, PNG or HEIC).')
  if (file.size > MAX_BYTES) throw new Error('That photo is too large — pick a smaller one.')

  const state = useStore.getState()
  const card = state.contacts.find((c) => c.id === contactId)
  if (!card) throw new Error('This card no longer exists.')

  const original = await fileToBase64(file)
  // Same sizes the scanner uses: 1600px to read, 900px to keep, 280px list thumb.
  const scanB64 = await resizeImage(original, file.type, 1600)
  const storeB64 = await resizeImage(scanB64, 'image/jpeg', STORE_MAX_WIDTH, STORE_QUALITY)

  // 1. Show the new photo immediately on this device.
  const photoPatch: Partial<Contact> = side === 'front'
    ? { front_image: storeB64 }
    : { back_image: storeB64 }
  state.updateContact(contactId, photoPatch)
  await saveImage(`${contactId}_${side}`, storeB64).catch(() => {})

  // 2. Upload (fresh URL so other devices don't keep the cached old photo).
  let synced = !IS_DEMO_MODE
  if (!IS_DEMO_MODE) {
    const url = bust(await uploadCardPhoto(contactId, side, storeB64))
    if (url) {
      const urlPatch: Partial<Contact> = side === 'front' ? { front_image_url: url } : { back_image_url: url }
      if (side === 'front') {
        const thumbB64 = await resizeImage(storeB64, 'image/jpeg', THUMB_MAX_WIDTH, THUMB_QUALITY)
        const thumbUrl = bust(await uploadCardPhoto(contactId, 'front', thumbB64, 'image/jpeg', 'thumb'))
        if (thumbUrl) urlPatch.front_thumb_url = thumbUrl
      }
      useStore.getState().updateContact(contactId, urlPatch)
    } else {
      synced = false
    }
  }

  // 3. Rescan the new photo and overwrite whatever changed.
  let changed: string[] = []
  let rescanned = false
  let rescanError: string | undefined
  const keys = geminiKeys()
  if (!keys.length) {
    rescanError = 'No Gemini key set in Settings, so the new photo wasn’t read.'
  } else {
    try {
      const extracted = await callGemini(scanB64, 'image/jpeg', keys)
      rescanned = true
      if (extracted[0]) {
        const latest = useStore.getState().contacts.find((c) => c.id === contactId) ?? card
        const res = applyRescan(latest, extracted[0], side)
        changed = res.changed
        if (changed.length) useStore.getState().updateContact(contactId, res.next)
      }
    } catch (err) {
      rescanError = err instanceof Error ? err.message : 'Couldn’t read the new photo.'
    }
  }

  // 4. Save the final card to the cloud.
  if (!IS_DEMO_MODE) {
    const finalCard = useStore.getState().contacts.find((c) => c.id === contactId)
    if (finalCard) {
      const saved = await saveContactToDB(finalCard)
      if (!saved) synced = false
    }
  }

  return { changed, rescanned, rescanError, synced }
}
