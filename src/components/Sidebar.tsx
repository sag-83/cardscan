import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useStore } from '../store/useStore'
import { NAV_TABS } from './NavBar'

export const SIDEBAR_WIDTH = 240

/**
 * Laptop menu. On Trips it folds away (`tucked`) so the map gets the room;
 * a small arrow on the left edge brings it back while the cursor is over it.
 */
export function Sidebar({ tucked = false }: { tucked?: boolean }) {
  const activeScreen = useStore((s) => s.activeScreen)
  const setActiveScreen = useStore((s) => s.setActiveScreen)
  const [peek, setPeek] = useState(false)
  const leaveTimer = useRef(0)
  useEffect(() => { if (!tucked) setPeek(false) }, [tucked])
  useEffect(() => () => window.clearTimeout(leaveTimer.current), [])

  const open = !tucked || peek
  const show = () => { window.clearTimeout(leaveTimer.current); setPeek(true) }
  const hideSoon = () => {
    window.clearTimeout(leaveTimer.current)
    leaveTimer.current = window.setTimeout(() => setPeek(false), 350)
  }

  return (
    <>
      {tucked && (
        <div
          onMouseEnter={show}
          onClick={show}
          aria-label="Show menu"
          role="button"
          style={{
            position: 'fixed', top: 0, left: 0, bottom: 0, width: 14, zIndex: 49, cursor: 'pointer',
            display: 'flex', alignItems: 'center',
          }}
        >
          <div style={{
            width: 18, height: 56, borderRadius: '0 10px 10px 0',
            background: 'var(--bg2)', border: '1px solid var(--border2)', borderLeft: 'none',
            boxShadow: '2px 0 10px rgba(0,0,0,.25)', color: 'var(--text2)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <ChevronRight size={14} aria-hidden />
          </div>
        </div>
      )}
      <nav
        onMouseEnter={tucked ? show : undefined}
        onMouseLeave={tucked ? hideSoon : undefined}
        style={{
          position: 'fixed', top: 0, left: 0, bottom: 0, width: SIDEBAR_WIDTH,
          display: 'flex', flexDirection: 'column', gap: 4,
          background: 'var(--bg2)', borderRight: '1px solid var(--border2)',
          padding: '16px 10px', zIndex: 50,
          transform: open ? 'translateX(0)' : `translateX(-${SIDEBAR_WIDTH + 2}px)`,
          transition: 'transform 0.25s ease',
          boxShadow: tucked && peek ? '6px 0 24px rgba(0,0,0,.35)' : undefined,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text)', padding: '6px 10px 18px' }}>
          CardHolder
        </div>
        {NAV_TABS.map(({ id, label, Icon }) => {
          const active = activeScreen === id
          return (
            <button
              key={id}
              onClick={() => { setActiveScreen(id); setPeek(false) }}
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '10px 12px', borderRadius: 10, border: 'none',
                background: active ? 'var(--chip-accent-bg)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text2)',
                fontSize: 14, fontWeight: 600, cursor: 'pointer',
                textAlign: 'left', transition: 'background 0.15s, color 0.15s',
              }}
            >
              <Icon size={19} strokeWidth={active ? 2.25 : 1.85} aria-hidden />
              {label}
            </button>
          )
        })}
      </nav>
    </>
  )
}
