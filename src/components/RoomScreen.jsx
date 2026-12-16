import { useEffect, useRef, useState } from 'react'
import { sendPulse } from '../lib/db'

function isOnline(lastSeen) {
  if (!lastSeen) return false
  return Date.now() - new Date(lastSeen).getTime() < 60_000
}

export default function RoomScreen({ roomId, me, members, incomingPulse, onLeave }) {
  const [pulsing, setPulsing] = useState(false)
  const [glow, setGlow] = useState(false)
  const glowTimer = useRef(null)

  // Incoming pulse from partner: vibrate + soft glow
  useEffect(() => {
    if (!incomingPulse) return
    navigator.vibrate?.([200, 100, 200])
    setGlow(true)
    clearTimeout(glowTimer.current)
    glowTimer.current = setTimeout(() => setGlow(false), 2500)
    return () => clearTimeout(glowTimer.current)
  }, [incomingPulse])

  const pulse = async () => {
    setPulsing(true)
    try {
      await sendPulse(roomId)
      navigator.vibrate?.(80)
    } finally {
      setTimeout(() => setPulsing(false), 600)
    }
  }

  const partner = members.find((m) => m.auth_id !== me.auth_id)

  return (
    <div className="screen room">
      <header className="room-header">
        <h1 className="app-title small">Izzyanna</h1>
        <div className="header-right">
          <span className="room-code">Room {(roomId || '').slice(0, 8)}</span>
          <button className="leave-btn" onClick={onLeave}>Leave</button>
        </div>
      </header>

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

      {glow && <div className="pulse-glow" />}
    </div>
  )
}
