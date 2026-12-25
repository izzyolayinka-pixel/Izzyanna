import { useCallback, useEffect, useRef, useState } from 'react'
import { sendPulse } from '../lib/db'
import { fetchRoomPrefs, saveRoomPrefs, subscribeRoomPrefs, subscribeGameActivity } from '../lib/game'
import { uploadMedia, getMediaUrl } from '../lib/chat'
import { subscribeToPush, getPushDebug, sendTestNotification } from '../lib/push'
import ChatPanel from './ChatPanel'
import GamePanel from './GamePanel'

const THEMES = [
  ['dark', '🌙 Dark'],
  ['light', '☀️ Light'],
  ['amoled', '🖤 Black'],
  ['midnight', '🌌 Midnight'],
  ['violet', '🔮 Violet'],
  ['forest', '🌿 Forest'],
  ['rose', '🌹 Rose'],
  ['sunset', '🌅 Sunset'],
  ['ocean', '🌊 Ocean'],
  ['mocha', '☕ Mocha'],
  ['sky', '💠 Sky'],
  ['sand', '🏜️ Sand'],
  ['custom', '🖼️ Custom'],
]

function isOnline(lastSeen) {
  if (!lastSeen) return false
  return Date.now() - new Date(lastSeen).getTime() < 60_000
}

export default function RoomScreen({ roomId, me, members, incomingPulse, onLeave }) {
  const [pulsing, setPulsing] = useState(false)
  const [glow, setGlow] = useState(false)
  const [tab, setTab] = useState('room') // 'room' | 'chat' | 'game'
  const [unread, setUnread] = useState(0)
  const [gamePing, setGamePing] = useState(0)
  const [kbOpen, setKbOpen] = useState(false)
  const [toasts, setToasts] = useState([])
  const toastId = useRef(0)
  const pushToast = useCallback((icon, text) => {
    const id = ++toastId.current
    setToasts((t) => [...t.slice(-2), { id, icon, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200)
  }, [])
  const glowTimer = useRef(null)
  const wasHidden = useRef(false)
  const handledPulseRef = useRef(null)
  const membersRef = useRef(members)
  membersRef.current = members

  // Incoming pulse from partner: vibrate + soft glow.
  // Deduped by pulse id — `members` refreshes every heartbeat, which used to
  // re-fire this effect and replay the "thinking of you" toast/vibrate forever.
  useEffect(() => {
    if (!incomingPulse) return
    const key = incomingPulse.id || `${incomingPulse.member_id}-${incomingPulse.created_at}`
    if (handledPulseRef.current === key) return
    if (incomingPulse.created_at && Date.now() - new Date(incomingPulse.created_at).getTime() > 20000) return
    handledPulseRef.current = key
    navigator.vibrate?.([200, 100, 200])
    setGlow(true)
    clearTimeout(glowTimer.current)
    glowTimer.current = setTimeout(() => setGlow(false), 2500)
    // A "call to play" pulse also flags the Games tab + toast
    if (incomingPulse.kind === 'game' && tabRef.current !== 'game') {
      setGamePing((g) => g + 1)
    }
    const senderName = membersRef.current.find((m) => m.id === incomingPulse.member_id)?.name || partnerRef.current?.name || 'Your partner'
    pushToast(incomingPulse.kind === 'game' ? '📳' : '💗', `${senderName} is ${incomingPulse.kind === 'game' ? 'calling you to play 🎲' : 'thinking of you'}`)
    return () => clearTimeout(glowTimer.current)
  }, [incomingPulse, pushToast])

  // Track visibility so we can nudge on incoming messages while app is hidden
  useEffect(() => {
    const onVis = () => { wasHidden.current = document.visibilityState === 'hidden'; if (document.visibilityState === 'visible') setUnread(0) }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  // Hide the tab bar while the keyboard is open — it shouldn't ride up and crowd the chat.
  // Under Android adjustResize BOTH innerHeight and vv.height shrink together, so we
  // compare against the tallest viewport we've seen instead of the difference.
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    let fullH = vv.height
    const onResize = () => {
      if (vv.height > fullH * 0.98) fullH = vv.height // keyboard closed / rotated
      setKbOpen(vv.height < fullH * 0.72)
    }
    vv.addEventListener('resize', onResize)
    return () => vv.removeEventListener('resize', onResize)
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

  // ---- Room theme (synced via room_prefs) ----
  const [prefs, setPrefs] = useState(null)
  const [pushDebug, setPushDebug] = useState(null)
  const [pushBusy, setPushBusy] = useState(false)
  useEffect(() => {
    let dead = false
    const load = () => fetchRoomPrefs(roomId).then((p) => !dead && setPrefs(p)).catch(() => {})
    load()
    const unsub = subscribeRoomPrefs(roomId, load)
    return () => { dead = true; unsub() }
  }, [roomId])

  const refreshPushDebug = useCallback(() => {
    getPushDebug(me.id, roomId).then(setPushDebug).catch(() => {})
  }, [me.id, roomId])
  useEffect(() => { refreshPushDebug() }, [refreshPushDebug])

  const resubscribePush = async () => {
    setPushBusy(true)
    try {
      await subscribeToPush(me.id, roomId)
      await new Promise((r) => setTimeout(r, 3000))
      refreshPushDebug()
    } finally { setPushBusy(false) }
  }

  const testGamePulse = async () => {
    setPushBusy(true)
    try {
      await sendPulse(roomId, me.id, 'game')
    } catch (e) { console.error(e) } finally {
      setPushBusy(false)
    }
  }

  const [testResult, setTestResult] = useState(null)
  const testNotifyFunction = async () => {
    setPushBusy(true)
    setTestResult(null)
    try {
      const r = await sendTestNotification(me.id, roomId)
      setTestResult(r)
    } finally { setPushBusy(false) }
  }

  useEffect(() => {
    // Fall back to the last-used theme while prefs load — never flash dark
    const theme = prefs?.theme || localStorage.getItem('iz_theme') || 'dark'
    // Freeze transitions for a beat so the switch doesn't half-fade (my-chat trick)
    const still = document.documentElement
    still.classList.add('theme-still')
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('iz_theme', theme) } catch {}
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      const cs = getComputedStyle(document.documentElement)
      meta.content = cs.getPropertyValue('--bg').trim() || meta.content
    }
    let dead = false
    if (theme === 'custom' && prefs?.bg_image) {
      getMediaUrl(prefs.bg_image).then((u) => {
        if (!dead) document.body.style.backgroundImage = `url(${u})`
      }).catch(() => {})
    } else {
      document.body.style.backgroundImage = ''
    }
    const t = setTimeout(() => still.classList.remove('theme-still'), 60)
    return () => { dead = true; clearTimeout(t) }
  }, [prefs])

  const setTheme = async (t) => {
    try { await saveRoomPrefs(roomId, { theme: t }) } catch (e) { console.error(e) }
  }
  const onBgImage = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const ext = (file.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')
      const path = await uploadMedia(roomId, me.id, file, ext)
      await saveRoomPrefs(roomId, { theme: 'custom', bg_image: path })
    } catch (err) { console.error(err) }
  }

  const tabRef = useRef(tab)
  tabRef.current = tab

  const partnerRef = useRef(partner)
  partnerRef.current = partner

  const onIncomingMessage = useCallback((msg) => {
    const name = partnerRef.current?.name || 'Your partner'
    // in-app toast + unread count whenever you're not looking at the chat
    if (tabRef.current !== 'chat' || document.visibilityState === 'hidden') {
      if (document.visibilityState === 'hidden') navigator.vibrate?.(60)
      setUnread((u) => u + 1)
      const preview = msg?.kind === 'text'
        ? (msg.body || '').slice(0, 60)
        : { image: '📷 Photo', video: '🎬 Video', voice: '🎤 Voice note', file: '📄 File' }[msg?.kind] || 'Message'
      pushToast('💬', `${name}: ${preview}`)
    }
  }, [pushToast])

  // Game activity → pulse the Play tab when it needs attention
  const lastGameDrawRef = useRef(null)
  useEffect(() => {
    const partnerId = partner?.id
    const unsub = subscribeGameActivity(roomId, (type, payload) => {
      if (tabRef.current === 'game') return
      const rec = payload.new
      if (!rec) return
      if (type === 'answer') {
        // partner answered something — needs eyes
        if (partnerId && rec.member_id === partnerId) {
          navigator.vibrate?.(60)
          setGamePing((g) => g + 1)
          pushToast('🎲', `${partnerRef.current?.name || 'Your partner'} answered in the game`)
        }
      } else if (type === 'state') {
        // partner just drew a prompt (phase=answering with a question) — ping.
        // Turn-passes are ignored: we can't tell who caused them, and the
        // draw event itself already pings when it's genuinely partner's move.
        if (partnerId && rec.picker_id === partnerId && rec.phase === 'answering' && rec.question_id) {
          // game_state updates several times per round — ping once per question
          const key = `${rec.question_id}-${rec.round || ''}`
          if (lastGameDrawRef.current === key) return
          lastGameDrawRef.current = key
          navigator.vibrate?.(60)
          setGamePing((g) => g + 1)
          pushToast('🎲', `${partnerRef.current?.name || 'Your partner'} drew a game prompt`)
        }
      }
    })
    return unsub
  }, [roomId, partner?.id, me.id, pushToast])

  const switchTab = (t) => {
    setTab(t)
    if (t === 'chat') setUnread(0)
    if (t === 'game') setGamePing(0)
  }

  // Bridge: game answer → chat tab with the answer as a reply quote draft
  const [chatDraft, setChatDraft] = useState(null)
  const replyToChat = useCallback((target) => {
    setChatDraft({ ...target, ts: Date.now() })
    switchTab('chat')
  }, [])

  return (
    <div className={`screen room ${kbOpen ? 'kb-open' : ''}`}>
      <div className="tab-content">
      <div className={`tab-pane ${tab === 'room' ? 'active' : ''}`}>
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
              <span className="member-name">{me.name} (me)</span>
              <span className="member-status">{isOnline(me.last_seen) ? 'Online' : 'Away'}</span>
            </div>
          </div>
          <div className="member-card">
            <div className={`avatar ${partner && isOnline(partner.last_seen) ? 'online' : 'offline'}`}>
              {partner ? partner.name[0].toUpperCase() : '·'}
            </div>
            <div className="member-info">
              <span className="member-name">{partner ? partner.name : 'Waiting for them…'}</span>
              <span className="member-status">
                {partner ? (isOnline(partner.last_seen) ? 'Online' : 'Away') : 'Share our PIN'}
              </span>
            </div>
          </div>
        </div>

        {!partner && (
          <p className="hint center-hint">
            They join by opening this app and tapping <strong>Join Room</strong> with the PIN you created.
          </p>
        )}

        <button className={`pulse-btn ${pulsing ? 'sent' : ''}`} onClick={pulse}>
          Send a Pulse
        </button>
        <p className="hint">Tapping sends — a little "thinking of you".</p>

        <div className="theme-row">
          {THEMES.map(([t, label]) => (
            <button
              key={t}
              className={`theme-btn ${(prefs?.theme || 'dark') === t ? 'on' : ''}`}
              onClick={() => setTheme(t)}
            >{label}</button>
          ))}
          {prefs?.theme === 'custom' && (
            <label className="theme-btn ghost-label">
              🖼️ Change photo
              <input type="file" accept="image/*" hidden onChange={onBgImage} />
            </label>
          )}
        </div>

        {pushDebug && (
          <div className="push-debug">
            <p className="push-debug-title">🔔 Notifications</p>
            <p className="push-debug-line">{pushDebug.platform} · permission: <strong>{pushDebug.permission}</strong></p>
            <p className="push-debug-line">Saved subscriptions: <strong>{pushDebug.subscriptions}</strong></p>
            {pushDebug.token && (
              <p className="push-debug-line push-debug-token">Token: {String(pushDebug.token).slice(0, 24)}…</p>
            )}
            {pushDebug.permission !== 'granted' && (
              <button className="btn primary push-enable" onClick={resubscribePush} disabled={pushBusy}>
                {pushBusy ? 'Asking…' : '🔔 Enable notifications'}
              </button>
            )}
            <div className="push-debug-actions">
              <button className="btn ghost" onClick={resubscribePush} disabled={pushBusy}>
                {pushBusy ? 'Working…' : '🔄 Re-subscribe'}
              </button>
              <button className="btn ghost" onClick={testGamePulse} disabled={pushBusy}>
                📳 Test "call to play"
              </button>
              <button className="btn ghost" onClick={testNotifyFunction} disabled={pushBusy}>
                🧪 Test notify function
              </button>
            </div>
            {testResult && (
              <p className={`push-debug-line ${testResult.ok ? 'ok' : 'err'}`}>
                {testResult.ok ? '✅' : '❌'} HTTP {testResult.status} — {testResult.body || '(empty)'}
              </p>
            )}
          </div>
        )}

        <p className="credit">Created by Israel Olayinka 💕</p>
      </div>

      {/* Chat stays mounted (visibility-hidden) so scroll position & state survive tab switches */}
      <div className={`tab-pane ${tab === 'chat' ? 'active' : ''}`}>
        <ChatPanel
          roomId={roomId}
          me={me}
          partner={partner}
          onIncomingMessage={onIncomingMessage}
          isActive={tab === 'chat'}
          draftReply={chatDraft}
        />
      </div>

      <div className={`tab-pane ${tab === 'game' ? 'active' : ''}`}>
        <GamePanel roomId={roomId} me={me} partner={partner} onReplyToChat={replyToChat} />
      </div>
      </div>

      <nav className="tab-bar">
        <button className={tab === 'room' ? 'tab active' : 'tab'} onClick={() => switchTab('room')}>
          💞 Us
        </button>
        <button
          className={tab === 'chat' ? 'tab active' : `tab ${unread > 0 ? 'alert' : ''}`}
          onClick={() => switchTab('chat')}
        >
          💬 Chat {unread > 0 && <span className="badge">{unread}</span>}
        </button>
        <button
          className={tab === 'game' ? 'tab active' : `tab ${gamePing > 0 ? 'alert' : ''}`}
          onClick={() => switchTab('game')}
        >
          🎲 Play {gamePing > 0 && <span className="badge">{gamePing}</span>}
        </button>
      </nav>

      {glow && <div className="pulse-glow" />}

      {toasts.length > 0 && (
        <div className="toast-stack">
          {toasts.map((t) => (
            <div key={t.id} className="toast">{t.icon} {t.text}</div>
          ))}
        </div>
      )}
    </div>
  )
}
