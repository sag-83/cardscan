import { useRef, useEffect, useState, lazy, Suspense, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  Check,
  ContactRound,
  CornerDownLeft,
  Loader2,
  Mail,
  MapPin,
  Sparkles,
} from 'lucide-react'
import { useStore } from '../../store/useStore'
import { AmbientShadowOverlay } from '@/components/ui/ambient-shadow-overlay'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { callGemini, fileToBase64, resizeImage, type GeminiAddress, type GeminiCardExtraction } from '../../lib/gemini'
import {
  findDuplicateContact,
  normalizeContact,
  uid,
  blankContact,
  normalizeInstagramField,
  extractInstagramFromText,
  deriveInstagramFromNotes,
} from '../../lib/utils'
import { deriveSocialMediaFromNotes, extractSocialFromText } from '../../lib/socialPlatforms'
import {
  findDuplicateContactInDB,
  getLastSupabaseError,
  saveContactToDB,
  saveContactsToDB,
  uploadCardPhoto,
} from '../../lib/supabase'
import { saveImage } from '../../lib/imageStore'
import { demoScannedContact, IS_DEMO_MODE } from '../../lib/demo'
import { STORE_MAX_WIDTH, STORE_QUALITY, THUMB_MAX_WIDTH, THUMB_QUALITY } from '../../lib/imageSizing'
import type { Contact } from '../../types/contact'
import { DEFAULT_SCANNER, normalizeProfile, useScannerProfiles } from '../../lib/scannerProfiles'
import { fillCardFromLead, linkLeadToContact } from '../../lib/storeLeads'

const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_PDF_BYTES = 6 * 1024 * 1024
const SUPPORTED_SCAN_TYPES = ['application/pdf']

const ENV_GEMINI_KEYS = [
  (import.meta.env.VITE_GEMINI_KEY as string) || (import.meta.env.VITE_GEMINI_API_KEY as string),
  (import.meta.env.VITE_GEMINI_KEY2 as string) || (import.meta.env.VITE_GEMINI_API_KEY2 as string),
  (import.meta.env.VITE_GEMINI_KEY3 as string) || (import.meta.env.VITE_GEMINI_API_KEY3 as string),
].filter(Boolean)

const ScannerCardStreamLazy = lazy(() =>
  import('@/components/ui/scanner-card-stream').then((m) => ({ default: m.ScannerCardStream }))
)

function isSupportedScanFile(file: File): boolean {
  return file.type.startsWith('image/') || SUPPORTED_SCAN_TYPES.includes(file.type)
}

function mostRecentlyAddedContact(contacts: Contact[]): Contact | undefined {
  return contacts.reduce<Contact | undefined>((newest, contact) => {
    if (!newest) return contact
    const contactTime = Date.parse(contact.created_at || contact.scanned_at || '')
    const newestTime = Date.parse(newest.created_at || newest.scanned_at || '')
    return (Number.isFinite(contactTime) ? contactTime : 0) >
      (Number.isFinite(newestTime) ? newestTime : 0)
      ? contact
      : newest
  }, undefined)
}

function scanText(value: string | undefined): string {
  return (value ?? '').toUpperCase().trim()
}

function rawStr(value: string | GeminiAddress[] | undefined): string {
  return typeof value === 'string' ? value : ''
}

function rawAddresses(value: string | GeminiAddress[] | undefined): GeminiAddress[] {
  return Array.isArray(value) ? value : []
}

async function filterUniqueAgainstLocalAndCloud(
  cards: Contact[],
  contacts: Contact[]
): Promise<{ unique: Contact[]; localDuplicates: Contact[]; restoredFromCloud: Contact[] }> {
  const unique: Contact[] = []
  const localDuplicates: Contact[] = []
  const restoredFromCloud: Contact[] = []

  for (const card of cards) {
    const localDuplicate = findDuplicateContact(card, contacts)
    if (localDuplicate) {
      localDuplicates.push(localDuplicate)
      continue
    }

    if (findDuplicateContact(card, unique) || findDuplicateContact(card, restoredFromCloud)) {
      continue
    }

    const cloudDuplicate = await findDuplicateContactInDB(card)
    if (cloudDuplicate) {
      restoredFromCloud.push(normalizeContact(cloudDuplicate))
      continue
    }

    unique.push(card)
  }

  return { unique, localDuplicates, restoredFromCloud }
}

export function ScanScreen() {
  const frontInputRef = useRef<HTMLInputElement | null>(null)
  const frontFileInputRef = useRef<HTMLInputElement | null>(null)
  const backInputRef = useRef<HTMLInputElement | null>(null)
  const backFileInputRef = useRef<HTMLInputElement | null>(null)
  const [isSavingPreview, setIsSavingPreview] = useState(false)
  const [addressPickerCardId, setAddressPickerCardId] = useState<string | null>(null)
  const seenAddressPickerIds = useRef<Set<string>>(new Set())

  const contactCount = useStore((s) => s.contacts.length)
  const apiKey = useStore((s) => s.apiKey)
  const apiKey2 = useStore((s) => s.apiKey2)
  const apiKey3 = useStore((s) => s.apiKey3)
  const isScanning = useStore((s) => s.isScanning)
  const setIsScanning = useStore((s) => s.setIsScanning)
  const previewCards = useStore((s) => s.previewCards)
  const setPreviewCards = useStore((s) => s.setPreviewCards)
  const addContacts = useStore((s) => s.addContacts)
  const updateContact = useStore((s) => s.updateContact)
  const pendingBackId = useStore((s) => s.pendingBackId)
  const setPendingBackId = useStore((s) => s.setPendingBackId)
  const triggerBackScan = useStore((s) => s.triggerBackScan)
  const setTriggerBackScan = useStore((s) => s.setTriggerBackScan)
  const setActiveScreen = useStore((s) => s.setActiveScreen)
  const setDetailContactId = useStore((s) => s.setDetailContactId)
  const showToast = useStore((s) => s.showToast)
  const theme = useStore((s) => s.theme)
  const scannerProfiles = useScannerProfiles()
  const lastScanner = useStore((s) => s.lastScanner)
  const setLastScanner = useStore((s) => s.setLastScanner)
  /** Front scan waiting on "who's scanning?" — holds the source to open after the pick. */
  const [askScanner, setAskScanner] = useState<'camera' | 'files' | null>(null)
  const scannerRef = useRef<string>(lastScanner || DEFAULT_SCANNER)
  /** Store picked on the Trips map ("Visited — scan card"). */
  const pendingLead = useStore((s) => s.pendingLead)
  const setPendingLead = useStore((s) => s.setPendingLead)
  /** The cards being previewed came from a Trips store — go back there after saving. */
  const fromLeadRef = useRef(false)
  const liveContacts = () => useStore.getState().contacts

  const geminiKeys = [apiKey, apiKey2, apiKey3, ...ENV_GEMINI_KEYS]
    .map((key) => key?.trim())
    .filter((key, index, allKeys): key is string => Boolean(key) && allKeys.indexOf(key) === index)

  // Arriving from a store on the map: ask who's scanning straight away (that
  // tap then opens the camera, keeping the iOS user gesture).
  useEffect(() => {
    if (pendingLead && !isScanning && !previewCards.length) setAskScanner('camera')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingLead?.id])

  useEffect(() => {
    if (triggerBackScan) {
      setTriggerBackScan(false)
      backInputRef.current?.click()
    }
  }, [triggerBackScan, setTriggerBackScan])

  // If a scanned card has more than one address, ask which one should be
  // primary (used by the Map button) before the preview is accepted/saved.
  useEffect(() => {
    if (addressPickerCardId) return
    const needsPick = previewCards.find(
      (c) => c.extra_addresses.length > 0 && !seenAddressPickerIds.current.has(c.id)
    )
    if (needsPick) setAddressPickerCardId(needsPick.id)
  }, [previewCards, addressPickerCardId])

  const resolveAddressPicker = (cardId: string, chosenIndex: number | null) => {
    seenAddressPickerIds.current.add(cardId)
    setAddressPickerCardId(null)
    if (chosenIndex === null || chosenIndex === 0) return

    const card = previewCards.find((c) => c.id === cardId)
    if (!card) return
    const allAddresses = [
      { address: card.address, city: card.city, state: card.state, zip: card.zip, country: card.country },
      ...card.extra_addresses,
    ]
    const chosen = allAddresses[chosenIndex]
    const rest = allAddresses.filter((_, i) => i !== chosenIndex)
    setPreviewCards(previewCards.map((c) => (c.id === cardId ? { ...c, ...chosen, extra_addresses: rest } : c)))
  }

  const startScan = (side: 'front' | 'back', source: 'camera' | 'files' = 'camera') => {
    if (IS_DEMO_MODE) {
      if (side === 'back' && liveContacts().length) {
        const lastContact = mostRecentlyAddedContact(liveContacts())
        if (lastContact) {
          updateContact(lastContact.id, {
            back_notes: 'Demo back-side scan: booth number, extra phone, and follow-up notes.',
          })
          showToast('Demo mode: back side notes added')
        }
        return
      }

      setPreviewCards([{ ...demoScannedContact(), scanned_by: scannerRef.current }])
      showToast('Demo mode: fake AI scan generated')
      return
    }

    if (!geminiKeys.length) {
      showToast('Set Gemini API key in Settings')
      setActiveScreen('settings')
      return
    }

    if (side === 'back') {
      if (!liveContacts().length) {
        showToast('Scan a front side first')
        return
      }

      if (!pendingBackId) {
        const lastContact = mostRecentlyAddedContact(liveContacts())
        if (!lastContact) {
          showToast('Scan a front side first')
          return
        }

        setPendingBackId(lastContact.id)
      }

      ;(source === 'files' ? backFileInputRef : backInputRef).current?.click()
    } else {
      setPendingBackId(null)
      ;(source === 'files' ? frontFileInputRef : frontInputRef).current?.click()
    }
  }

  const handleFile = async (file: File, side: 'front' | 'back') => {
    if (IS_DEMO_MODE) {
      setPreviewCards([{ ...demoScannedContact(), scanned_by: scannerRef.current }])
      showToast('Demo mode: file upload simulated')
      return
    }

    if (!isSupportedScanFile(file)) {
      showToast('Please choose an image or PDF scan')
      return
    }

    if (file.type === 'application/pdf' && file.size > MAX_PDF_BYTES) {
      showToast('PDF scan is too large — save/export one card as an image instead')
      return
    }

    if (file.size > MAX_IMAGE_BYTES) {
      showToast('Image is too large — use a smaller photo')
      return
    }

    setPreviewCards([])
    setIsScanning(true)

    try {
      const b64 = await fileToBase64(file)

      const isPdf = file.type === 'application/pdf'

      // OCR-quality image (1600px) — sent to Gemini, never stored or uploaded
      const scanB64 = isPdf ? b64 : await resizeImage(b64, file.type, 1600)

      const extracted = await callGemini(scanB64, isPdf ? 'application/pdf' : 'image/jpeg', geminiKeys)

      // Smaller pass for what's actually stored/displayed — nothing in the
      // app renders this wider than ~180px tall, so 1600px was pure waste.
      // Small thumbnail only for PDF placeholder (PDFs can't render as <img>)
      const thumb = isPdf ? '' : await resizeImage(scanB64, 'image/jpeg', STORE_MAX_WIDTH, STORE_QUALITY)
      // Back-side merge stores the raw PDF file (front has no such fallback need)
      const storeB64 = isPdf ? scanB64 : thumb

      if (!extracted.length) {
        showToast('No card detected — try a clearer photo')
        setIsScanning(false)
        return
      }

      if (side === 'back' && pendingBackId) {
        const target = liveContacts().find((c) => c.id === pendingBackId)

        if (!target) {
          showToast('Original contact not found — try again')
          setPendingBackId(null)
          setIsScanning(false)
          return
        }

        if (target) {
          const bd = (extracted[0] ?? {}) as unknown as Record<string, string>

          await saveImage(`${pendingBackId}_back`, storeB64).catch(() => {})
          const backUrl = await uploadCardPhoto(pendingBackId, 'back', storeB64)

          const merged: Contact = {
            ...target,
            back_image: storeB64,
            ...(backUrl ? { back_image_url: backUrl } : {}),
          }

          const newPhones = [bd.phone_mobile, bd.phone_work, bd.phone_fax].filter(Boolean)

          newPhones.forEach((ph) => {
            if (!merged.phone_mobile) {
              merged.phone_mobile = ph
            } else if (!merged.phone_work && merged.phone_mobile !== ph) {
              merged.phone_work = ph
            } else if (
              !merged.phone_fax &&
              merged.phone_mobile !== ph &&
              merged.phone_work !== ph
            ) {
              merged.phone_fax = ph
            }
          })

          const fillFields: Array<keyof Contact> = ['address', 'city', 'state', 'zip', 'country']

          fillFields.forEach((f) => {
            const value = bd[f as string]
            if (value && !merged[f]) {
              merged[f] = scanText(value) as never
            }
          })

          if (bd.email && !merged.email) merged.email = bd.email.toLowerCase().trim()
          if (bd.website && !merged.website) merged.website = bd.website
          if (bd.name && !merged.name) merged.name = scanText(bd.name)
          if (bd.title && !merged.title) merged.title = scanText(bd.title)
          if (bd.company && !merged.company) merged.company = scanText(bd.company)
          if (!merged.instagram) {
            merged.instagram = normalizeInstagramField(bd.instagram) || extractInstagramFromText(bd.notes)
          }
          merged.social_media = { ...extractSocialFromText(bd.notes), ...merged.social_media }

          if (bd.notes?.trim()) {
            merged.back_notes = [merged.back_notes, scanText(bd.notes)].filter(Boolean).join(' | ')
          }

          const saved = await saveContactToDB(merged)

          // Keep the merge on-device even if the cloud write failed — same
          // reasoning as the front-side save below: a temporarily
          // Supabase-only-unsynced contact beats silently losing the back
          // scan the client just took.
          updateContact(pendingBackId, merged)
          showToast(saved
            ? 'Back side merged into contact!'
            : (getLastSupabaseError() || 'Back side merged locally — Supabase backup failed, will retry later'))
        }

        setPendingBackId(null)
        setIsScanning(false)
        return
      }

      const newCards: Contact[] = extracted.map((raw: GeminiCardExtraction) => {
        const notes = scanText(rawStr(raw.notes))
        const addressList = rawAddresses(raw.addresses)
        const [primaryAddr, ...restAddr] = addressList.map((a) => ({
          address: scanText(a.address), city: scanText(a.city), state: scanText(a.state),
          zip: scanText(a.zip), country: scanText(a.country),
        }))
        return normalizeContact({
          ...blankContact(),
          id: uid(),
          scanned_by: scannerRef.current || DEFAULT_SCANNER,
          name: scanText(rawStr(raw.name)),
          title: scanText(rawStr(raw.title)),
          company: scanText(rawStr(raw.company)),
          email: rawStr(raw.email),
          phone_mobile: rawStr(raw.phone_mobile),
          phone_work: rawStr(raw.phone_work),
          phone_fax: rawStr(raw.phone_fax),
          website: rawStr(raw.website),
          instagram: normalizeInstagramField(rawStr(raw.instagram)) || deriveInstagramFromNotes({ notes, back_notes: '', user_notes: '' }),
          social_media: deriveSocialMediaFromNotes({ notes, back_notes: '', user_notes: '' }),
          address: primaryAddr ? primaryAddr.address : scanText(rawStr(raw.address)),
          city: primaryAddr ? primaryAddr.city : scanText(rawStr(raw.city)),
          state: primaryAddr ? primaryAddr.state : scanText(rawStr(raw.state)),
          zip: primaryAddr ? primaryAddr.zip : scanText(rawStr(raw.zip)),
          country: primaryAddr ? primaryAddr.country : scanText(rawStr(raw.country)),
          extra_addresses: restAddr,
          notes,
          front_image: thumb,
        })
      })

      // Scanned at a store picked on the Trips map: Google fills the blanks
      // (address, phone, website) and the store is linked to this card.
      const lead = useStore.getState().pendingLead
      if (lead && newCards[0]) newCards[0] = fillCardFromLead(newCards[0], lead)

      const {
        unique: uniqueCards,
        localDuplicates,
        restoredFromCloud,
      } = await filterUniqueAgainstLocalAndCloud(
        newCards,
        liveContacts()
      )

      if (lead) {
        const linkId = uniqueCards[0]?.id ?? localDuplicates[0]?.id ?? restoredFromCloud[0]?.id
        if (linkId) linkLeadToContact(lead.id, linkId)
        fromLeadRef.current = uniqueCards.length > 0
        setPendingLead(null)
      }

      setIsScanning(false)

      if (restoredFromCloud.length) {
        addContacts(restoredFromCloud)
      }

      if (!uniqueCards.length) {
        if (restoredFromCloud.length) {
          showToast('Already in Supabase — restored to app')
          setActiveScreen('contacts')
          setDetailContactId(restoredFromCloud[0].id)
        } else if (localDuplicates.length) {
          showToast('Already saved — opening existing contact')
          setActiveScreen('contacts')
          setDetailContactId(localDuplicates[0].id)
        } else {
          showToast('Already saved — duplicate card skipped')
        }
        return
      }

      if (localDuplicates.length) {
        showToast(`${localDuplicates.length} duplicate card(s) skipped`)
      }

      setPreviewCards(uniqueCards)
    } catch (err) {
      showToast('Scan failed: ' + (err as Error).message)
      setIsScanning(false)
    }
  }

  const acceptPreview = async () => {
    if (!previewCards.length || isSavingPreview) return

    setIsSavingPreview(true)

    try {
      if (IS_DEMO_MODE) {
        addContacts(previewCards)
        showToast(`${previewCards.length} demo contact(s) added locally`)
        setPreviewCards([])
        setActiveScreen('contacts')
        return
      }

      const {
        unique: uniquePreviewCards,
        localDuplicates,
        restoredFromCloud,
      } = await filterUniqueAgainstLocalAndCloud(
        previewCards,
        liveContacts()
      )

      if (restoredFromCloud.length) {
        addContacts(restoredFromCloud)
      }

      if (!uniquePreviewCards.length) {
        if (restoredFromCloud.length) {
          showToast('Already in Supabase — restored to app')
          setActiveScreen('contacts')
          setDetailContactId(restoredFromCloud[0].id)
        } else if (localDuplicates.length) {
          showToast('Already saved — opening existing contact')
          setActiveScreen('contacts')
          setDetailContactId(localDuplicates[0].id)
        } else {
          showToast('Already saved — duplicate card skipped')
        }
        setPreviewCards([])
        return
      }

      if (localDuplicates.length) {
        showToast(`${localDuplicates.length} duplicate card(s) skipped`)
      }

      let photoUploadFailed = false
      const enriched = await Promise.all(
        uniquePreviewCards.map(async (c) => {
          if (c.front_image) {
            await saveImage(`${c.id}_front`, c.front_image).catch(() => {})
            const url = await uploadCardPhoto(c.id, 'front', c.front_image)
            if (!url) {
              photoUploadFailed = true
              return c
            }
            // A small, heavily-compressed copy for list-row thumbnails — the
            // list is scrolled far more often than any single contact is
            // opened, so this is the single biggest lever on Storage egress.
            const thumbB64 = await resizeImage(c.front_image, 'image/jpeg', THUMB_MAX_WIDTH, THUMB_QUALITY)
            const thumbUrl = await uploadCardPhoto(c.id, 'front', thumbB64, 'image/jpeg', 'thumb')
            return { ...c, front_image_url: url, front_thumb_url: thumbUrl ?? '' }
          }
          return c
        })
      )

      const saved = await saveContactsToDB(enriched)

      // Always keep the scan on-device, even if Supabase couldn't be
      // reached — losing a card the client just scanned because the cloud
      // backup failed is worse than a contact that's temporarily
      // local-only. "Force backup to Supabase" in Settings re-pushes
      // anything that didn't make it up once the cloud is reachable again.
      addContacts(enriched)
      setPreviewCards([])
      setActiveScreen(fromLeadRef.current ? 'trips' : 'contacts')
      fromLeadRef.current = false

      if (saved.failed > 0) {
        showToast(`${enriched.length} contact(s) saved on this device — ${saved.failed} didn't back up to Supabase yet (will retry, or use "Force backup to Supabase" in Settings)`)
      } else {
        showToast(photoUploadFailed
          ? `${enriched.length} contact(s) added! (photo stored locally only — check Supabase storage bucket)`
          : `${enriched.length} contact(s) added!`)
      }
    } catch (err) {
      showToast('Cloud save failed: ' + (err as Error).message)
    } finally {
      setIsSavingPreview(false)
    }
  }

  const cancelPreview = () => {
    fromLeadRef.current = false
    setPreviewCards([])
  }

  if (isScanning) {
    return createPortal(
      <div
        className="fixed inset-0 z-[300] flex flex-col bg-[#050508]"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Suspense
            fallback={
              <div className="flex h-full min-h-[40vh] flex-1 items-center justify-center bg-[#050508]">
                <Loader2 className="h-10 w-10 animate-spin text-violet-400" aria-hidden />
              </div>
            }
          >
            <ScannerCardStreamLazy repeat={5} initialSpeed={120} friction={0.97} />
          </Suspense>
        </div>
        <div
          className="pointer-events-none shrink-0 px-6 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-4 text-center"
          style={{ paddingBottom: 'calc(88px + env(safe-area-inset-bottom))' }}
        >
          <div className="mx-auto max-w-sm rounded-2xl border border-white/10 bg-black/45 px-5 py-4 text-white shadow-lg backdrop-blur-md">
            <div className="text-lg font-extrabold tracking-tight">Extracting contacts…</div>
            <div className="mt-1 text-sm text-white/70">Gemini AI is reading your card</div>
          </div>
        </div>
      </div>,
      document.body
    )
  }

  if (previewCards.length) {
    const addressPickerCard = addressPickerCardId
      ? previewCards.find((c) => c.id === addressPickerCardId)
      : undefined

    return (
      <>
        <PreviewPanel
          cards={previewCards}
          onAccept={acceptPreview}
          onCancel={cancelPreview}
          isSaving={isSavingPreview}
        />
        {addressPickerCard && (
          <AddressPickerModal
            cardName={addressPickerCard.name || addressPickerCard.company || 'This card'}
            addresses={[
              {
                address: addressPickerCard.address, city: addressPickerCard.city,
                state: addressPickerCard.state, zip: addressPickerCard.zip, country: addressPickerCard.country,
              },
              ...addressPickerCard.extra_addresses,
            ]}
            onSelect={(index) => resolveAddressPicker(addressPickerCard.id, index)}
            onSkip={() => resolveAddressPicker(addressPickerCard.id, null)}
          />
        )}
      </>
    )
  }

  return (
    <div
      className="relative"
      style={{
        minHeight: '100%',
        display: 'grid',
        placeItems: 'center',
        padding: 20,
      }}
    >
      <div
        className="pointer-events-none absolute inset-0 -z-0 overflow-hidden rounded-[20px] opacity-[0.92] sm:rounded-[24px]"
        aria-hidden
      >
        <AmbientShadowOverlay
          color={
            theme === 'dark' ? 'rgba(10, 132, 255, 0.14)' : 'rgba(0, 122, 255, 0.11)'
          }
          animation={{ scale: 42, speed: 58 }}
          noise={{ opacity: 0.22, scale: 1 }}
        />
      </div>

      <input
        ref={frontInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0]
          if (f) handleFile(f, 'front')
          e.target.value = ''
        }}
      />

      <input
        ref={frontFileInputRef}
        type="file"
        accept="image/*,application/pdf"
        style={{ display: 'none' }}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0]
          if (f) handleFile(f, 'front')
          e.target.value = ''
        }}
      />

      <input
        ref={backInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0]
          if (f) handleFile(f, 'back')
          e.target.value = ''
        }}
      />

      <input
        ref={backFileInputRef}
        type="file"
        accept="image/*,application/pdf"
        style={{ display: 'none' }}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0]
          if (f) handleFile(f, 'back')
          e.target.value = ''
        }}
      />

      {askScanner && createPortal(
        <div
          className="fixed inset-0 z-[1000] flex items-end justify-center bg-black/45 p-3 sm:items-center"
          onClick={() => setAskScanner(null)}
        >
          <div
            role="dialog"
            aria-label="Who is scanning this card?"
            className="w-full max-w-[420px] rounded-2xl border border-b2 bg-bg2 p-5 text-tx1 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-center text-[17px] font-extrabold">Who's scanning this card?</div>
            <div className="mt-1 text-center text-[13px] text-tx3">
              Tracks each person's outreach. Add people in Settings → Scanned by.
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              {scannerProfiles.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`h-14 rounded-xl border text-[18px] font-extrabold ${
                    p === normalizeProfile(lastScanner || DEFAULT_SCANNER)
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-b1 bg-bg3 text-tx1'
                  }`}
                  onClick={() => {
                    const source = askScanner
                    scannerRef.current = p
                    setLastScanner(p)
                    setAskScanner(null)
                    // Same tap opens the camera / file picker (keeps the user gesture on iOS).
                    startScan('front', source)
                  }}
                >
                  {p}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="mt-3 h-10 w-full rounded-xl text-[14px] font-semibold text-tx3"
              onClick={() => setAskScanner(null)}
            >
              Cancel
            </button>
          </div>
        </div>,
        document.body,
      )}

      {pendingLead && (
        <div className="relative z-10 mb-3 flex w-full max-w-[460px] items-start gap-3 rounded-2xl border border-[var(--accent)] bg-bg2 px-4 py-3 text-tx1">
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-extrabold">Card for {pendingLead.name}</div>
            <div className="mt-0.5 text-[12.5px] leading-snug text-tx3">
              {[pendingLead.address, pendingLead.city].filter(Boolean).join(', ') || 'From Trips → Stores to visit'}
              {' · '}Google details fill in anything the card leaves out.
            </div>
          </div>
          <button
            type="button"
            className="shrink-0 rounded-lg px-2 py-1 text-[13px] font-bold text-tx3"
            onClick={() => setPendingLead(null)}
          >
            Cancel
          </button>
        </div>
      )}

      <Card className="relative z-10 w-full max-w-[460px] border border-b2 bg-bg2 text-tx1 shadow-[0_10px_30px_rgba(0,0,0,0.12)] dark:shadow-[0_10px_32px_rgba(0,0,0,0.45)] ring-0">
        <CardHeader className="pb-2 text-center">
          <div className="mx-auto mb-2 flex h-[52px] items-center justify-center text-[var(--accent)]">
            <ContactRound className="h-12 w-12" strokeWidth={1.75} aria-hidden />
          </div>
          <CardTitle className="text-[28px] font-extrabold leading-tight text-tx1">Scan Business Cards</CardTitle>
          <CardDescription className="text-base leading-relaxed text-tx3">
            Point your camera at a card.
            <br />
            AI extracts all contacts instantly.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2.5 px-[22px] pb-2 pt-0">
          <Button
            type="button"
            className="h-12 w-full rounded-[10px] border-0 bg-[var(--accent)] text-[15px] font-bold text-white shadow-none hover:bg-[var(--accent)]/90"
            onClick={() => setAskScanner('camera')}
          >
            Scan Card (Front)
          </Button>

          <Button
            type="button"
            variant="outline"
            className="h-12 w-full rounded-[10px] border-b1 bg-bg3 text-[15px] font-bold text-tx1 shadow-none hover:bg-bg4"
            onClick={() => setAskScanner('files')}
          >
            Choose Better Scan / Files
          </Button>

          {contactCount > 0 && (
            <Button
              type="button"
              variant="outline"
              className="h-12 w-full rounded-[10px] border-b1 bg-bg3 text-[15px] font-bold text-tx1 shadow-none hover:bg-bg4"
              onClick={() => startScan('back')}
            >
              <CornerDownLeft className="size-4 shrink-0" aria-hidden />
              Scan Back of Last Card
            </Button>
          )}

          {contactCount > 0 && (
            <Button
              type="button"
              variant="outline"
              className="h-12 w-full rounded-[10px] border-b1 bg-bg3 text-[15px] font-bold text-tx1 shadow-none hover:bg-bg4"
              onClick={() => startScan('back', 'files')}
            >
              Choose Back from Files
            </Button>
          )}

          <p className="mt-1 text-center text-xs leading-snug text-tx3">
            Tip: for iPhone document scan quality, scan in Files first, then use “Choose Better Scan / Files.”
          </p>
        </CardContent>

        {contactCount > 0 && (
          <CardFooter className="flex flex-col gap-0 border-t-0 bg-transparent px-[22px] pb-[22px] pt-0">
            <div className="w-full rounded-xl border border-b1 bg-bg3 py-3.5 text-center">
              <div className="text-2xl font-extrabold">{contactCount}</div>
              <div className="text-[13px] text-tx3">Total Contacts</div>
            </div>
          </CardFooter>
        )}
      </Card>
    </div>
  )
}

function AddressPickerModal({ cardName, addresses, onSelect, onSkip }: {
  cardName: string
  addresses: GeminiAddress[]
  onSelect: (index: number) => void
  onSkip: () => void
}) {
  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'var(--modal-bg)', zIndex: 500,
      display: 'flex', alignItems: 'flex-end', justifyContent: 'center', animation: 'fadeIn 0.18s ease',
    }}>
      <div style={{
        background: 'var(--bg2)', borderRadius: '22px 22px 0 0', width: '100%', maxWidth: 480,
        padding: '16px 16px 36px', animation: 'sheetUp 0.3s cubic-bezier(0.16,1,0.3,1)',
      }}>
        <div style={{ width: 36, height: 4, borderRadius: 4, background: 'var(--bg4)', margin: '0 auto 16px' }} />
        <div style={{ fontSize: 17, fontWeight: 800, marginBottom: 4 }}>Multiple Addresses Found</div>
        <div style={{ fontSize: 13, color: 'var(--text3)', marginBottom: 16 }}>
          {cardName} lists {addresses.length} addresses. Which should be primary — used by the Map button?
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {addresses.map((addr, i) => (
            <button
              key={i}
              type="button"
              onClick={() => onSelect(i)}
              style={{
                textAlign: 'left', padding: '12px 14px', borderRadius: 12,
                border: i === 0 ? '2px solid var(--accent)' : '1.5px solid var(--border)',
                background: 'var(--bg3)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10,
              }}
            >
              <MapPin size={16} strokeWidth={2} color={i === 0 ? 'var(--accent)' : 'var(--text3)'} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text)' }}>
                  {[addr.address, addr.city, addr.state].filter(Boolean).join(', ')}
                </div>
                {i === 0 && (
                  <div style={{ fontSize: 11, color: 'var(--accent)', marginTop: 2, fontWeight: 700 }}>
                    CURRENT DEFAULT
                  </div>
                )}
              </div>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onSkip}
          style={{
            marginTop: 14, width: '100%', padding: '11px', borderRadius: 10, border: 'none',
            background: 'none', color: 'var(--text3)', fontSize: 13, fontWeight: 600, cursor: 'pointer',
          }}
        >
          Keep default
        </button>
      </div>
    </div>
  )
}

function PreviewPanel({
  cards,
  onAccept,
  onCancel,
  isSaving,
}: {
  cards: Contact[]
  onAccept: () => void
  onCancel: () => void
  isSaving: boolean
}) {
  return (
    <div className="min-h-full p-[18px]">
      <Card className="mx-auto w-full max-w-[680px] border border-b2 bg-bg2 text-tx1 ring-0">
        <CardHeader className="pb-3">
          <div className="mb-1 flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="flex items-center gap-1.5 rounded-lg px-1 py-1 text-sm font-semibold text-tx3 transition-colors hover:text-tx1 active:opacity-70"
              aria-label="Back"
            >
              <ArrowLeft className="size-4" aria-hidden />
              Back
            </button>
          </div>
          <CardTitle className="flex items-center gap-2 text-[22px] font-extrabold text-tx1">
            <Sparkles className="size-6 shrink-0 text-[var(--star)]" aria-hidden />
            Found {cards.length} card{cards.length > 1 ? 's' : ''}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 px-[18px]">
          {cards.map((c, i) => (
            <div
              key={c.id || i}
              className="grid items-start gap-3 rounded-[14px] border border-b1 bg-bg3 p-3"
              style={{
                gridTemplateColumns: c.front_image ? '92px 1fr' : '1fr',
              }}
            >
              {c.front_image && (
                <img
                  src={`data:image/jpeg;base64,${c.front_image}`}
                  alt={c.name || `Scanned card ${i + 1}`}
                  className="h-[68px] w-[92px] rounded-[10px] border border-b1 object-cover"
                />
              )}

              <div>
                <div className="mb-1 text-lg font-extrabold">{c.name || 'Unknown'}</div>

                {(c.title || c.company) && (
                  <div className="mb-2 text-tx3">
                    {c.title}
                    {c.company ? (c.title ? ' · ' : '') + c.company : ''}
                  </div>
                )}

                {c.email && (
                  <div className="mb-1 flex items-center gap-2">
                    <Mail className="size-3.5 shrink-0 text-[var(--accent)]" aria-hidden />
                    {c.email}
                  </div>
                )}
                {c.phone_mobile && <div className="mb-1">{c.phone_mobile}</div>}
                {c.phone_work && <div className="mb-1">{c.phone_work}</div>}

                {c.city && (
                  <div className="text-tx3">
                    {c.city}
                    {c.state ? ', ' + c.state : ''}
                    {c.zip ? ' ' + c.zip : ''}
                  </div>
                )}
              </div>
            </div>
          ))}
        </CardContent>
        <CardFooter className="grid grid-cols-2 gap-2.5 border-t-0 px-[18px] pb-[18px] pt-2">
          <Button
            type="button"
            variant="outline"
            className="h-12 rounded-[10px] border-b1 bg-bg3 text-[15px] font-bold"
            onClick={onCancel}
          >
            Rescan / Back
          </Button>

          <Button
            type="button"
            disabled={isSaving}
            className="h-12 rounded-[10px] border-0 bg-[var(--accent)] text-[15px] font-bold text-white hover:bg-[var(--accent)]/90 disabled:opacity-65"
            onClick={onAccept}
          >
            {isSaving ? (
              'Saving...'
            ) : (
              <>
                <Check className="size-4 shrink-0" aria-hidden />
                Add {cards.length > 1 ? 'All' : 'Contact'}
              </>
            )}
          </Button>
        </CardFooter>
      </Card>
    </div>
  )
}
