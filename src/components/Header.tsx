import { Contact, Download, Loader2, Moon, QrCode, Share2, Sun, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTheme } from '../hooks/useTheme'
import { useStore } from '../store/useStore'
import { IS_DEMO_MODE } from '../lib/demo'
import { useIsDesktop } from '../hooks/useIsDesktop'

/** My electronic business card — replace these files to update it. */
const CARD_PDF_URL = '/ak-gems-business-card.pdf'
const CARD_IMAGE_URL = '/ak-gems-business-card.jpg'
const CARD_FILE_NAME = 'AK Gems Inc - Amit Gandhi.pdf'
const CARD_TITLE = 'AK Gems Inc. — Amit Gandhi'
/** Contact QR (opens https://qr1.be/42V2VM) — crisp black-on-white so phones scan it fast. */
const CONTACT_QR_URL = '/ak-gems-contact-qr.png'

export function Header() {
  const [showCard, setShowCard] = useState(false)
  const [showQr, setShowQr] = useState(false)
  const [qrPressed, setQrPressed] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [sharing, setSharing] = useState(false)
  const { theme, toggle } = useTheme()
  const contactCount = useStore((s) => s.contacts.length)
  const activeScreen = useStore((s) => s.activeScreen)
  const showToast = useStore((s) => s.showToast)
  const isDesktop = useIsDesktop()
  // Fetched ahead of the tap: iOS only opens the share sheet if share() runs
  // right inside the tap, with no network wait in between.
  const cardFileRef = useRef<File | null>(null)

  // Trips on phone: no header at all — theme lives in the map toolbar.
  const tripsCompact = activeScreen === 'trips' && !isDesktop
  const showCardButton = activeScreen === 'contacts'

  useEffect(() => {
    if (!showCardButton) { setShowCard(false); setShowQr(false) }
  }, [showCardButton])

  useEffect(() => {
    if (!showCardButton || cardFileRef.current) return
    let cancelled = false
    void fetch(CARD_PDF_URL)
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return
        cardFileRef.current = new File([blob], CARD_FILE_NAME, { type: 'application/pdf' })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [showCardButton])

  useEffect(() => {
    if (!showCard && !showQr) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setShowCard(false); setShowQr(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [showCard, showQr])

  /**
   * Opens the phone's own share sheet with the card PDF attached — AirDrop,
   * Messages, WhatsApp, Mail, etc. Falls back to a preview with a download
   * link where the browser can't share files (most desktop browsers).
   */
  const shareCard = async () => {
    const file = cardFileRef.current
    const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean }
    if (file && typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
      try {
        // Files only — adding text makes some apps (WhatsApp) drop the PDF.
        await nav.share({ files: [file], title: CARD_TITLE })
      } catch (err) {
        if ((err as DOMException)?.name !== 'AbortError') setShowCard(true)
      }
      return
    }
    if (!file) {
      // Not downloaded yet (first tap on a slow connection) — fetch, then show
      // the preview, whose Share button is a fresh tap iOS will accept.
      setSharing(true)
      try {
        const res = await fetch(CARD_PDF_URL)
        if (res.ok) cardFileRef.current = new File([await res.blob()], CARD_FILE_NAME, { type: 'application/pdf' })
      } catch {
        showToast('Couldn’t load the business card — check your connection')
      } finally {
        setSharing(false)
      }
    }
    setShowCard(true)
  }

  const canShareFiles = (() => {
    const file = cardFileRef.current
    const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean }
    return Boolean(file && typeof nav.share === 'function' && nav.canShare?.({ files: [file] }))
  })()

  if (tripsCompact) return null
  return (
    <header
      style={{
        display: 'flex',
        alignItems: 'center',
        padding: '10px 14px',
        background: 'var(--bg2)',
        borderBottom: '1px solid var(--border2)',
        position: 'sticky',
        top: 0,
        zIndex: 50,
        backdropFilter: 'blur(20px)',
      }}
    >
      <button
        onClick={toggle}
        style={{
          width: 32, height: 32, borderRadius: '50%', border: 'none',
          background: 'var(--bg3)', color: 'var(--text2)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: 'pointer', fontSize: 15, flexShrink: 0, transition: '0.15s',
        }}
        aria-label="Toggle theme"
      >
        {theme === 'dark' ? <Sun size={18} strokeWidth={2.25} /> : <Moon size={18} strokeWidth={2.25} />}
      </button>

      <h1
        style={{
          fontSize: 17, fontWeight: 700, flex: 1,
          textAlign: 'center', color: 'var(--text)',
        }}
      >
        CardHolder {IS_DEMO_MODE ? 'Demo' : ''}
      </h1>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: showCardButton ? undefined : 32 }}>
        {showCardButton && (
          <button
            type="button"
            onClick={() => setShowQr(true)}
            onPointerDown={() => setQrPressed(true)}
            onPointerUp={() => setQrPressed(false)}
            onPointerCancel={() => setQrPressed(false)}
            style={{
              width: 32, height: 32, borderRadius: '50%', border: 'none',
              background: 'var(--bg3)', color: 'var(--text2)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', flexShrink: 0, transition: '0.12s',
              transform: qrPressed ? 'scale(0.93)' : 'scale(1)',
              boxShadow: qrPressed ? 'inset 0 0 0 2px rgba(0,122,255,0.35)' : 'none',
            }}
            aria-label="Show my QR code"
            title="Show my QR code"
          >
            <QrCode size={18} strokeWidth={2.1} />
          </button>
        )}
        {showCardButton && (
          <button
            type="button"
            onClick={() => void shareCard()}
            onPointerDown={() => setPressed(true)}
            onPointerUp={() => setPressed(false)}
            onPointerCancel={() => setPressed(false)}
            style={{
              width: 32, height: 32, borderRadius: '50%', border: 'none',
              background: 'var(--bg3)', color: 'var(--text2)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', flexShrink: 0,
              transition: '0.12s',
              transform: pressed ? 'scale(0.93)' : 'scale(1)',
              boxShadow: pressed ? 'inset 0 0 0 2px rgba(0,122,255,0.35)' : 'none',
            }}
            aria-label="Share my business card"
            title="Share my business card"
          >
            {sharing ? <Loader2 size={17} className="animate-spin" /> : <Contact size={18} strokeWidth={2.1} />}
          </button>
        )}
        {contactCount > 0 && (
          <span
            style={{
              background: 'var(--accent)', color: '#fff',
              borderRadius: 99, padding: '2px 9px', fontSize: 12, fontWeight: 700,
            }}
          >
            {contactCount}
          </span>
        )}
      </div>

      {showQr && showCardButton && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="My contact QR code"
          onClick={() => setShowQr(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 10000,
            background: 'rgba(0,0,0,0.92)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14,
            padding: 'max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left))',
            boxSizing: 'border-box', animation: 'fadeIn 0.18s ease', cursor: 'pointer',
          }}
        >
          <button
            type="button"
            onClick={() => setShowQr(false)}
            aria-label="Close QR"
            style={{
              position: 'fixed',
              top: 'max(16px, env(safe-area-inset-top))',
              right: 'max(16px, env(safe-area-inset-right))',
              width: 44, height: 44, borderRadius: '50%', border: 'none',
              background: 'rgba(255,255,255,0.14)', color: '#fff',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', zIndex: 1,
            }}
          >
            <X size={22} strokeWidth={2.25} />
          </button>
          <img
            src={CONTACT_QR_URL}
            alt="AK Gems Inc. contact QR code"
            onClick={(e) => e.stopPropagation()}
            draggable={false}
            style={{
              display: 'block', width: 'min(86vw, 420px)', height: 'auto',
              maxHeight: 'min(76dvh, 420px)', aspectRatio: '1 / 1', objectFit: 'contain',
              borderRadius: 16, background: '#fff', padding: 10,
              // Keep modules razor-sharp when scaled up — easier for cameras.
              imageRendering: 'pixelated',
              boxShadow: '0 24px 64px rgba(0,0,0,0.45)', cursor: 'default', userSelect: 'none',
            }}
          />
          <div style={{ color: 'rgba(255,255,255,0.8)', fontSize: 14, fontWeight: 700, letterSpacing: 0.3 }}>
            AK Gems Inc. · Scan to save contact
          </div>
        </div>,
        document.body,
      )}

      {showCard && showCardButton && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="My business card"
          onClick={() => setShowCard(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 10000,
            background: 'rgba(0,0,0,0.92)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16,
            padding: 'max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left))',
            boxSizing: 'border-box', animation: 'fadeIn 0.18s ease',
          }}
        >
          <button
            type="button"
            onClick={() => setShowCard(false)}
            aria-label="Close business card"
            style={{
              position: 'fixed',
              top: 'max(16px, env(safe-area-inset-top))',
              right: 'max(16px, env(safe-area-inset-right))',
              width: 44, height: 44, borderRadius: '50%', border: 'none',
              background: 'rgba(255,255,255,0.14)', color: '#fff',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', zIndex: 1,
            }}
          >
            <X size={22} strokeWidth={2.25} />
          </button>
          <img
            src={CARD_IMAGE_URL}
            alt="AK Gems Inc. business card"
            onClick={(e) => e.stopPropagation()}
            draggable={false}
            style={{
              display: 'block', width: 'min(90vw, 460px)', height: 'auto',
              maxHeight: '70dvh', objectFit: 'contain', borderRadius: 14,
              boxShadow: '0 24px 64px rgba(0,0,0,0.45)', userSelect: 'none',
            }}
          />
          <div onClick={(e) => e.stopPropagation()} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
            {canShareFiles && (
              <button
                type="button"
                onClick={() => void shareCard()}
                style={cardActionStyle('#0a84ff', '#fff')}
              >
                <Share2 size={17} strokeWidth={2.2} /> Share
              </button>
            )}
            <a
              href={CARD_PDF_URL}
              download={CARD_FILE_NAME}
              style={{ ...cardActionStyle('rgba(255,255,255,0.14)', '#fff'), textDecoration: 'none' }}
            >
              <Download size={17} strokeWidth={2.2} /> Download PDF
            </a>
          </div>
        </div>,
        document.body,
      )}
    </header>
  )
}

function cardActionStyle(bg: string, fg: string): React.CSSProperties {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 8,
    padding: '12px 20px', borderRadius: 12, border: 'none',
    background: bg, color: fg, fontSize: 15, fontWeight: 700, cursor: 'pointer',
  }
}
