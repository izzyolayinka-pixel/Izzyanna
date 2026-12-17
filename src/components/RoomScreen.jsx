import { useCallback, useEffect, useRef, useState } from 'react'
import { sendPulse } from '../lib/db'
import ChatPanel from './ChatPanel'
import GamePanel from './GamePanel'

function isOnline(lastSeen) {
  if (!lastSeen) return false
  return Date.now() - new Date(lastSeen).getTime() < 60_000
}

export default function RoomScreen({ roomId, me, members, incomingPulse, onLeave }) {
  const [pulsing, setPulsing] = useState(false)
  const [glow, setGlow] = useState(false)
  const [tab, setTab] = useState('room') // 'room' | 'chat' | 'game'
  const [unread, setUnread] = useState(0)
  const glowTimer = useRef(null)
  const wasHidden = useRef(false)

  // Incoming pulse from partner: vibrate + soft glow
  useEffect(() => {
    if (!incomingPulse) return
    navigator.vibrate?.([200, 100, 200])
    setGlow(true)
    clearTimeout(glowTimer.current)
    glowTimer.current = setTimeout(() => setGlow(false), 2500)
    return () => clearTimeout(glowTimer.current)
  }, [incomingPulse])

  // Track visibility so we can nudge on incoming messages while app is hidden
  useEffect(() => {
    const onVis = () => { wasHidden.current = document.visibilityState === 'hidden'; if (document.visibilityState === 'visible') setUnread(0) }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const pulse = async () => {
    setPulsing(true)
    try {
      await sendPulse(roomId, me.id)
      navigator.vibrate?.(80)
    } finally {
      setTimeout(() => setPulsing(false), 600)
    }
  }

  const partner = members.find((m) => m.auth_id !== me.auth_id)

  const tabRef = useRef(tab)
  tabRef.current = tab

  const onIncomingMessage = useCallback(() => {
    // count unread whenever you're not looking at the chat (other tab or app hidden)
    if (tabRef.current !== 'chat' || document.visibilityState === 'hidden') {
      if (document.visibilityState === 'hidden') navigator.vibrate?.(60)
      setUnread((u) => u + 1)
    }
  }, [])

  return (
    <div className="screen room">
      <header className="room-header">
        <h1 className="app-title small">Izzyanna</h1>
        <div className="header-right">
          <span className="room-code">Room {(roomId || '').slice(0, 8)}</span>
          <button className="leave-btn" onClick={onLeave}>Leave</button>
        </div>
      </header>

      <div className="tab-content">
      <div className={`tab-pane ${tab === 'room' ? 'active' : ''}`}>
        <div className="member-cards">
          <div className="member-card self">
            <div className={`avatar ${isOnline(me.last_seen) ? 'online' : 'offline'}`}>
              {me.name?.[0]?.toUpperCase() || '?'}
            </div>
            <div className="member-info">
              <span className="member-name">{me.name} (you)</span>
              <span className="member-status">{isOnline(me.last_seen) ? 'Online' : 'Away'}</span>
            </div>
          </div>
          <div className="member-card">
            <div className={`avatar ${partner && isOnline(partner.last_seen) ? 'online' : 'offline'}`}>
              {partner ? partner.name[0].toUpperCase() : '·'}
            </div>
            <div className="member-info">
              <span className="member-name">{partner ? partner.name : 'Waiting for partner…'}</span>
              <span className="member-status">
                {partner ? (isOnline(partner.last_seen) ? 'Online' : 'Away') : 'Share your room PIN'}
              </span>
            </div>
          </div>
        </div>

        {!partner && (
          <p className="hint center-hint">
            Your partner joins by opening this app and tapping <strong>Join Room</strong> with the PIN you created.
          </p>
        )}

        <button className={`pulse-btn ${pulsing ? 'sent' : ''}`} onClick={pulse}>
          Send a Pulse
        </button>
        <p className="hint">Tapping pulses your partner's phone — a little "thinking of you".</p>
      </div>

      {/* Chat stays mounted (visibility-hidden) so scroll position & state survive tab switches */}
      <div className={`tab-pane ${tab === 'chat' ? 'active' : ''}`}>
        <ChatPanel
          roomId={roomId}
          me={me}
          partner={partner}
          onIncomingMessage={onIncomingMessage}
        />
      </div>

      <div className={`tab-pane ${tab === 'game' ? 'active' : ''}`}>
        <GamePanel roomId={roomId} me={me} partner={partner} />
      </div>
      </div>

      <nav className="tab-bar">
        <button className={tab === 'room' ? 'tab active' : 'tab'} onClick={() => setTab('room')}>
          💞 Us
        </button>
        <button className={tab === 'chat' ? 'tab active' : 'tab'} onClick={() => { setTab('chat'); setUnread(0) }}>
          💬 Chat {unread > 0 && <span className="badge">{unread}</span>}
        </button>
        <button className={tab === 'game' ? 'tab active' : 'tab'} onClick={() => setTab('game')}>
          🎲 Play
        </button>
      </nav>

      {glow && <div className="pulse-glow" />}
    </div>
  )
}
