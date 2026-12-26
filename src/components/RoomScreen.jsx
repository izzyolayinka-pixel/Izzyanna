import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { sendPulse, saveMemberStatus } from '../lib/db'
import { fetchRoomPrefs, saveRoomPrefs, subscribeRoomPrefs, subscribeGameActivity } from '../lib/game'
import { uploadMedia, getMediaUrl } from '../lib/chat'
import { subscribeToPush, getPushDebug, sendTestNotification, openAppSettings } from '../lib/push'
import ChatPanel from './ChatPanel'
import GamePanel from './GamePanel'

// Long-distance date-night ideas — the deck on the Us tab
const DATE_IDEAS = [
  // ── Movie & media nights ──
  '🎬 Watch a movie together — pick one, press play at the same time, text reactions live',
  '🍿 Pick a theme night — 90s rom-com, horror, anime — queue 3 picks each and vote',
  '📺 Binge a series — one episode a night, no skipping, discuss after',
  '🎵 Music swap — each send 3 songs that feel like "us", make a shared playlist',
  '🎧 Listen to the same song at the same time — share what it makes you feel',
  '📖 Read the same book or article — discuss one chapter a week',
  '🎙️ Podcast night — find one episode, listen separately, compare notes',
  '🎭 Watch the same live event — game, concert stream, award show — react together',
  '🖼️ Museum date — pick an online museum, tour it together on a call',
  // ── Cook & eat together ──
  '🍳 Cook the same recipe on video call — judge each other\'s plating',
  '🥘 Mystery basket challenge — each gets 3 random ingredients, 30 minutes, vote winner',
  '🍽️ Order takeout from the same chain — compare meals on camera',
  '☕ Coffee date — brew your favorite drink at the same time, catch up slow',
  '🧁 Bake-off — same simple recipe, photos to the group chat by deadline',
  '🍷 Wine (or hot chocolate) tasting — same bottle/box if possible, rate together',
  // ── Play & compete ──
  '🎮 Have a game night — Questions mode, loser picks the next dare',
  '🎲 Truth or Dare marathon — truths-only round, then dares-only, keep score',
  '🧠 Would-you-rather marathon — 10 rounds, no mercy',
  '🧩 Puzzle or quiz night — take turns quizzing each other',
  '🏆 Mini tournament — best-of-5 in any game mode, loser does a dare',
  '🎤 Karaoke battle — take turns sending voice notes of your best chorus',
  '✍️ Story chain — each writes one sentence, send it to the other, build a story',
  '🎭 Role-play — pick characters, improv a scene over voice notes',
  '📸 Photo challenge — each take a pic of your view right now, swap, compliment it',
  '🔍 Scavenger hunt — each finds something in your home matching a theme, show it',
  // ── Deep & emotional ──
  '💌 Mail something real — a letter, a photo, a small gift',
  '✍️ Write each other a letter, seal it, open it on your next call',
  '💬 20 questions deep — no skimming, real answers only',
  '🌙 Stargaze together — find constellations over video call',
  '🌅 Sunrise/sunset sync — screenshot your sky at the same moment',
  '💭 Share your screen — walk each other through your day, photos, playlists',
  '🎂 Celebrate tiny wins — finished a project, got good news, survived a week',
  '🧸 Childhood swap — show each other your favorite childhood photo or toy',
  '📓 Bucket list interview — ask "what\'s on your bucket list" and really listen',
  '💑 Relationship review — what\'s been your favorite moment this month?',
  // ── Plan & dream ──
  '🗺️ Plan a trip together — pick a city, budget it, save for it',
  '📋 Make a bucket list of 50 things to do when you meet',
  '🏠 Design your dream home together on the canvas',
  '🎁 Plan a future gift for each other — secret until the day',
  '📅 Plan your next visit — dates, places, things to do, things to eat',
  '💍 Talk about the future — 5-year plan, dream life, silly details too',
  '🗳️ Pick your next 3 date ideas together from this deck — plan them for real',
  // ── Creative & silly ──
  '🎨 Draw your dream home together on the canvas',
  '🖌️ Collaborative doodle — one draws half a picture, other finishes it blind',
  '📹 Video call dress-up — wear your most embarrassing/funniest outfit',
  '🤡 Silly challenge — send each other dares from Truth or Dare mode and film it',
  '🌮 Taco Tuesday (any day) — same fillings, build yours on camera',
  '🎪 Talent show — 60 seconds each, whatever you\'ve got, judge fairly',
  '📻 Radio show — take turns being DJ, dedicate songs with stories',
  '🧘 Slow morning — wake up call, coffee, no phones for the first hour',
  '🌃 Late night call — just talk about nothing until you fall asleep on call',
  '🎪 Random act sync — do the same small kindness at the same time, report back',
]

// Chat wallpaper + bubble presets (stored as keys in room_prefs)
const CHAT_WALLS = {
  '': 'Default',
  midnight: '#0b141a',
  slate: '#1f2c34',
  forest: '#183a37',
  violet: '#2b2540',
  mocha: '#3a2a1f',
  cream: '#efeae2',
  sky: '#d9e6f2',
  sunset: 'linear-gradient(160deg,#ff9966,#ff5e62)',
  ocean: 'linear-gradient(160deg,#134e5e,#71b280)',
  grape: 'linear-gradient(160deg,#42275a,#734b6d)',
  blush: 'linear-gradient(160deg,#f7c6d0,#e8a0b4)',
  dots: 'radial-gradient(rgba(255,255,255,.07) 1.2px, transparent 1.2px) 0 0 / 22px 22px, #0b141a',
}
const BUBBLE_COLORS = ['', '#005c4b', '#1565c0', '#6a1b9a', '#c62828', '#ef6c00', '#00838f', '#37474f', '#ad1457', '#2e7d32', '#7b1fa2', '#004d40']

const STATUS_IDEAS = ['💭 Missing you', '😊 Happy', '🥰 In love', '😴 Sleepy', '🤒 Sick', '💼 Busy', '🎉 Celebrating', '🌙 Up late', '☀️ Good morning']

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

// Readable text colors for a custom bubble hex — dark bubble gets light text,
// light bubble gets dark text, so nothing is ever invisible
function bubbleContrast(hex) {
  const n = parseInt(String(hex || '').replace('#', ''), 16)
  if (Number.isNaN(n) || String(hex).length < 7) return { fg: '#f5f5f7', dim: 'rgba(245,245,247,0.72)' }
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return lum > 0.62
    ? { fg: '#1d1d24', dim: 'rgba(29,29,36,0.68)' }
    : { fg: '#f5f5f7', dim: 'rgba(245,245,247,0.72)' }
}

export default function RoomScreen({ roomId, me, members, incomingPulse, onLeave }) {
  const [pulsing, setPulsing] = useState(false)
  const [glow, setGlow] = useState(false)
  const [tab, setTab] = useState('room') // 'room' | 'chat' | 'game'
  const [unread, setUnread] = useState(0)
  const [gamePing, setGamePing] = useState(0)
  const [kbOpen, setKbOpen] = useState(false)
  const [toasts, setToasts] = useState([])
  const [editingStatus, setEditingStatus] = useState(false)
  const [statusDraft, setStatusDraft] = useState('')
  const [dateIdea, setDateIdea] = useState(null)
  const annivRef = useRef(null)
  const bgRef = useRef(null)
  const [prefs, setPrefs] = useState(null)
  // Personal style (theme, chat wallpaper, bubble color) — per-device, never synced
  const [style, setStyle] = useState(() => {
    try { return JSON.parse(localStorage.getItem('iz_style') || '{}') } catch { return {} }
  })
  const saveStyle = (patch) => {
    setStyle((s) => {
      const next = { ...s, ...patch }
      try { localStorage.setItem('iz_style', JSON.stringify(next)) } catch {}
      return next
    })
  }
  const [pushDebug, setPushDebug] = useState(null)
  const [pushBusy, setPushBusy] = useState(false)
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

  // Anniversary date (prefs.anniversary = 'YYYY-MM-DD') — also the "together since" date
  const annivDate = useMemo(() => {
    const a = prefs?.anniversary
    if (!a) return null
    const [y, mo, d] = a.split('-').map(Number)
    const dt = new Date(y, mo - 1, d)
    return isNaN(dt.getTime()) ? null : dt
  }, [prefs?.anniversary])

  // "Together for X years, Y months, Z days" — counts from the earliest of:
  // the anniversary date (if set & already passed) or the first member join
  const togetherText = useMemo(() => {
    const dates = members.map((m) => m.created_at).filter(Boolean)
    if (annivDate && annivDate.getTime() <= Date.now()) dates.push(annivDate.toISOString())
    if (!dates.length) return null
    const start = new Date(dates.sort()[0])
    const now = new Date()
    let y = now.getFullYear() - start.getFullYear()
    let mo = now.getMonth() - start.getMonth()
    let d = now.getDate() - start.getDate()
    if (d < 0) { mo -= 1; d += new Date(now.getFullYear(), now.getMonth(), 0).getDate() }
    if (mo < 0) { y -= 1; mo += 12 }
    const parts = []
    if (y > 0) parts.push(`${y} year${y === 1 ? '' : 's'}`)
    if (mo > 0) parts.push(`${mo} month${mo === 1 ? '' : 's'}`)
    if (d > 0) parts.push(`${d} day${d === 1 ? '' : 's'}`)
    return parts.length ? parts.join(', ') : '1 day'
  }, [members, annivDate])

  const annivLabel = useMemo(() => {
    const a = prefs?.anniversary
    if (!a) return ''
    const [y, mo, d] = a.split('-').map(Number)
    return new Date(y, mo - 1, d).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
  }, [prefs?.anniversary])

  // ---- Personal theme (per-device, stored in localStorage — never synced) ----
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
    // Personal theme — each person picks their own, nothing is synced
    const theme = style.theme || localStorage.getItem('iz_theme') || 'dark'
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
    if (theme === 'custom' && style.bg_image) {
      getMediaUrl(style.bg_image).then((u) => {
        if (!dead) document.body.style.backgroundImage = `url(${u})`
      }).catch(() => {})
    } else {
      document.body.style.backgroundImage = ''
    }
    const t = setTimeout(() => still.classList.remove('theme-still'), 60)

    // Chat wallpaper + bubble color (personal style)
    const wallCss = CHAT_WALLS[style.chat_wall ?? '']
    document.documentElement.style.setProperty('--chat-wall', wallCss && wallCss !== 'Default' ? wallCss : 'transparent')
    if (style.chat_bubble) {
      document.documentElement.style.setProperty('--bubble-mine', style.chat_bubble)
      const c = bubbleContrast(style.chat_bubble)
      document.documentElement.style.setProperty('--bubble-mine-fg', c.fg)
      document.documentElement.style.setProperty('--bubble-mine-dim', c.dim)
    } else {
      document.documentElement.style.removeProperty('--bubble-mine')
      document.documentElement.style.removeProperty('--bubble-mine-fg')
      document.documentElement.style.removeProperty('--bubble-mine-dim')
    }
    return () => { dead = true; clearTimeout(t) }
  }, [style, roomId])

  const setTheme = (t) => saveStyle({ theme: t })
  const onBgImage = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const ext = (file.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')
      const path = await uploadMedia(roomId, me.id, file, ext)
      saveStyle({ theme: 'custom', bg_image: path })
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
              {editingStatus ? (
                <span className="status-edit">
                  <input
                    autoFocus
                    value={statusDraft}
                    onChange={(e) => setStatusDraft(e.target.value)}
                    onKeyDown={async (e) => {
                      if (e.key === 'Enter') {
                        try { await saveMemberStatus(statusDraft.trim()); setEditingStatus(false) } catch {}
                      }
                      if (e.key === 'Escape') setEditingStatus(false)
                    }}
                    onBlur={async () => {
                      try { await saveMemberStatus(statusDraft.trim()); setEditingStatus(false) } catch {}
                    }}
                    placeholder="your vibe…"
                    maxLength={40}
                  />
                  <span className="status-ideas">
                    {STATUS_IDEAS.map((s) => (
                      <button
                        key={s}
                        className="status-idea"
                        onMouseDown={async (e) => {
                          e.preventDefault()
                          try { await saveMemberStatus(s); setEditingStatus(false) } catch {}
                        }}
                      >{s}</button>
                    ))}
                  </span>
                </span>
              ) : (
                <button
                  className="member-status status-btn"
                  title="Tap to set your status"
                  onClick={() => { setStatusDraft(me.status || ''); setEditingStatus(true) }}
                >
                  {me.status || (isOnline(me.last_seen) ? 'Online' : 'Away')}
                </button>
              )}
            </div>
          </div>
          <div className="member-card">
            <div className={`avatar ${partner && isOnline(partner.last_seen) ? 'online' : 'offline'}`}>
              {partner ? partner.name[0].toUpperCase() : '·'}
            </div>
            <div className="member-info">
              <span className="member-name">{partner ? partner.name : 'Waiting for them…'}</span>
              <span className="member-status">
                {partner?.status || (partner ? (isOnline(partner.last_seen) ? 'Online' : 'Away') : 'Share our PIN')}
              </span>
            </div>
          </div>
        </div>

        {/* Notification permission — impossible to miss when it's off */}
        {pushDebug && pushDebug.permission !== 'granted' && (
          <button className="notify-banner" onClick={resubscribePush} disabled={pushBusy}>
            🔔 {pushDebug.permission === 'denied' ? 'Notifications are blocked' : 'Turn on notifications'}
            {pushBusy ? ' — asking…' : ' — tap to enable'}
          </button>
        )}

        {/* Together counter + anniversary + date-night deck */}
        <div className="couple-card">
          {togetherText && (
            <p className="couple-line">
              💕 Together for <strong>{togetherText}</strong>
            </p>
          )}
          <div className="couple-actions">
            <button
              className="btn ghost couple-anniv"
              title={prefs?.anniversary ? 'Tap to change the date' : 'Set the day you got together'}
              onClick={() => {
                const el = annivRef.current
                if (!el) return
                try { el.showPicker ? el.showPicker() : el.click() } catch { el.click() }
              }}
            >
              {prefs?.anniversary ? `🎂 ${annivLabel || 'Set anniversary'}` : '🎂 Set anniversary'}
            </button>
            <input
              ref={annivRef}
              type="date"
              style={{ position: 'absolute', opacity: 0, width: 1, height: 1, overflow: 'hidden', pointerEvents: 'none' }}
              onChange={async (e) => {
                if (!e.target.value) return
                try { await saveRoomPrefs(roomId, { anniversary: e.target.value }) } catch (err) { console.error(err) }
              }}
            />
            <button className="btn ghost" onClick={() => setDateIdea(DATE_IDEAS[Math.floor(Math.random() * DATE_IDEAS.length)])}>
              🎲 Date idea
            </button>
          </div>
          {dateIdea && (
            <div className="date-card">
              <p className="date-text">{dateIdea}</p>
              <button className="date-x" onClick={() => setDateIdea(null)}>✕</button>
            </div>
          )}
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
              className={`theme-btn ${(style.theme || 'dark') === t ? 'on' : ''}`}
              onClick={() => setTheme(t)}
            >{label}</button>
          ))}
          {style.theme === 'custom' && (
            <button className="theme-btn ghost-label" onClick={() => bgRef.current?.click()}>
              🖼️ Change photo
            </button>
          )}
          <input ref={bgRef} type="file" accept="image/*" style={{ position: 'absolute', opacity: 0, width: 1, height: 1, overflow: 'hidden', pointerEvents: 'none' }} onChange={onBgImage} />
        </div>

        {/* Chat wallpaper + bubble color — personal, each of you picks your own */}
        <p className="style-label">💬 Chat wallpaper</p>
        <div className="swatch-row">
          {Object.entries(CHAT_WALLS).map(([k, label]) => (
            <button
              key={k || 'default'}
              className={`swatch ${(style.chat_wall || '') === k ? 'on' : ''}`}
              style={{ background: CHAT_WALLS[k] === 'Default' ? 'var(--card)' : CHAT_WALLS[k] }}
              title={label}
              onClick={() => saveStyle({ chat_wall: k || null })}
            />
          ))}
        </div>
        <p className="style-label">💗 Your bubble color</p>
        <div className="swatch-row">
          {BUBBLE_COLORS.map((c) => (
            <button
              key={c || 'default'}
              className={`swatch bubble-swatch ${(style.chat_bubble || '') === c ? 'on' : ''}`}
              style={{ background: c || 'var(--bubble-mine, var(--card))' }}
              title={c || 'Theme default'}
              onClick={() => saveStyle({ chat_bubble: c || null })}
            />
          ))}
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
              <div className="push-enable-row">
                <button className="btn primary push-enable" onClick={resubscribePush} disabled={pushBusy}>
                  {pushBusy ? 'Asking…' : '🔔 Enable notifications'}
                </button>
                {pushDebug.permission === 'denied' && pushDebug.native && (
                  <button className="btn ghost" onClick={openAppSettings}>
                    ⚙️ Open app settings
                  </button>
                )}
              </div>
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
          onToast={pushToast}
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
