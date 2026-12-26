import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchMessages, sendMessage, deleteMessage, updateMessageText, markViewed, setExpiresAt,
  toggleReaction, setPinned, uploadMedia, getMediaUrl, deleteMedia, clearMediaPath,
  subscribeMessages, typingChannel, markDelivered, markRead, searchMessages, fetchMessage, votePoll,
} from '../lib/chat'

// Full emoji keyboard: entire heart family + favorites
const QUICK_EMOJI = [
  '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍',
  '💗', '💖', '💘', '💝', '💕', '💞', '💓', '❤️‍🔥',
  '🔥', '😍', '🥵', '😏', '🥺', '😈', '💋', '😘',
  '🤤', '😳', '🫦', '🥰', '😻', '💯', '✨', '🫶',
]

const QUICK_REACT = ['❤️', '💖', '🥰', '😏', '🙈', '💘']
const ALL_REACT = ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎',
  '💗', '💖', '💘', '💝', '💕', '💞', '💓', '❤️‍🔥', '💔',
  '🔥', '😍', '🥵', '🥺', '😈', '💋', '😘', '🤤', '😳', '🫦', '🥰', '😻', '💯', '✨', '🫶', '🙈', '😏']

const EMOJI_ONLY_RE = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\s]+$/u
const HIDDEN_KEY = 'iz_hidden_msgs'
const MEDIA_TTL_MS = 24 * 60 * 60 * 1000 // all media auto-deletes after 24h

function isOnlyEmoji(text) {
  const t = text.trim()
  return t.length > 0 && EMOJI_ONLY_RE.test(t) && /\p{Extended_Pictographic}/u.test(t)
}

function timeOf(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function isExpired(msg) {
  return msg.expires_at && new Date(msg.expires_at).getTime() <= Date.now()
}

function previewOf(m) {
  if (m.kind === 'image') return '📷 Photo'
  if (m.kind === 'video') return '🎬 Video'
  if (m.kind === 'voice') return '🎤 Voice note'
  if (m.kind === 'file') return `📄 ${m.body || 'File'}`
  if (m.kind === 'location') return '📍 Location'
  if (m.kind === 'poll') return `📊 ${m.body || 'Poll'}`
  return m.body || ''
}

// Static OpenStreetMap embed — no API key needed
function LocationMsg({ msg }) {
  const lat = Number(msg.lat), lng = Number(msg.lng)
  if (!isFinite(lat) || !isFinite(lng)) return <div className="media-expired">📍 Location unavailable</div>
  const d = 0.01
  const bbox = `${lng - d},${lat - d},${lng + d},${lat + d}`
  const src = `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lng}`
  const mapsUrl = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`
  return (
    <div className="loc-msg">
      <iframe src={src} loading="lazy" title="location" />
      <a className="loc-open" href={mapsUrl} target="_blank" rel="noreferrer">🗺️ Open map</a>
      {msg.body && <span className="msg-caption">{msg.body}</span>}
    </div>
  )
}

function fmtLeft(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h`
}

// ---- Single media message (image / video / voice / file) ----
function MediaMessage({ msg, me, onExpire }) {
  const [url, setUrl] = useState(null)
  const [revealed, setRevealed] = useState(false)
  const [left, setLeft] = useState(null)
  const [err, setErr] = useState(false)

  const needsBlur = msg.blur && !revealed && msg.sender_id !== me.id
  // countdown only worth showing in the last 2 minutes (covers burn-after-view)
  const counting = !!msg.expires_at && !isExpired(msg) &&
    new Date(msg.expires_at).getTime() - Date.now() < 120_000

  useEffect(() => {
    if (!msg.media_path) return
    let dead = false
    getMediaUrl(msg.media_path)
      .then((u) => !dead && setUrl(u))
      .catch(() => !dead && setErr(true))
    return () => { dead = true }
  }, [msg.media_path])

  useEffect(() => {
    if (!msg.expires_at) return
    const t = setInterval(() => {
      const remain = new Date(msg.expires_at).getTime() - Date.now()
      if (remain <= 0) { onExpire(msg); return }
      if (remain < 120_000) setLeft(fmtLeft(remain))
    }, 1000)
    return () => clearInterval(t)
  }, [msg.expires_at, msg, onExpire])

  const reveal = async () => {
    if (!needsBlur) return
    setRevealed(true)
    if (!msg.viewed_at) {
      await markViewed(msg.id)
      if (msg.expires_seconds) await setExpiresAt(msg.id, msg.expires_seconds)
    }
  }

  // media was auto-deleted after 24h — keep a graceful placeholder
  if (!msg.media_path) {
    return <div className="media-expired">⏳ {previewOf(msg)} — expired</div>
  }
  if (err) return <div className="media-msg error-mini">Media unavailable</div>
  if (!url) return <div className="media-msg loading-mini">…</div>

  if (msg.kind === 'voice') {
    return (
      <div className="voice-msg" onClick={reveal}>
        {needsBlur && <span className="blur-tag">🔒 tap to reveal</span>}
        <audio controls src={url} style={{ width: '100%', height: 36 }} />
        {counting && <span className="timer-tag">⏳ {left}</span>}
      </div>
    )
  }

  if (msg.kind === 'video') {
    return (
      <div className={`media-msg ${needsBlur ? 'blurred' : ''}`} onClick={reveal}>
        <video src={url} controls playsInline style={{ width: '100%', maxWidth: 260, borderRadius: 12 }} />
        {needsBlur && <div className="blur-overlay"><span>🔒 tap to reveal</span></div>}
        {counting && <span className="timer-tag">⏳ {left}</span>}
      </div>
    )
  }

  if (msg.kind === 'file') {
    return (
      <a
        className="file-msg"
        href={url}
        target="_blank"
        rel="noreferrer"
        onClick={reveal}
        style={{ textDecoration: 'none' }}
      >
        <span className="file-icon">📄</span>
        <span className="file-name">{msg.body || 'File'}</span>
        {counting && <span className="timer-tag">⏳ {left}</span>}
      </a>
    )
  }

  return (
    <div className={`media-msg ${needsBlur ? 'blurred' : ''}`} onClick={reveal}>
      <img src={url} alt="" className={needsBlur ? 'blur-img' : ''} />
      {needsBlur && <div className="blur-overlay"><span>🔒 tap to reveal</span></div>}
      {counting && <span className="timer-tag">⏳ {left}</span>}
    </div>
  )
}

// Poll message — tap an option to vote (single choice, tap again to unvote)
function PollMsg({ msg, me }) {
  const poll = msg.poll
  const [busy, setBusy] = useState(false)
  if (!poll?.options?.length) return <div className="media-expired">📊 Poll unavailable</div>
  const total = poll.options.reduce((s, o) => s + (o.votes?.length || 0), 0)
  const vote = async (i) => {
    if (busy) return
    setBusy(true)
    try { await votePoll(msg.id, i, me.auth_id) } catch (e) { console.error(e) } finally { setBusy(false) }
  }
  return (
    <div className="poll-msg">
      <p className="poll-q">{poll.question || msg.body}</p>
      {poll.options.map((o, i) => {
        const n = o.votes?.length || 0
        const pct = total ? Math.round((n / total) * 100) : 0
        const mine = o.votes?.includes(me.auth_id)
        return (
          <button key={i} className={`poll-opt ${mine ? 'voted' : ''}`} onClick={() => vote(i)} disabled={busy}>
            <span className="poll-fill" style={{ width: `${pct}%` }} />
            <span className="poll-label">{o.text}{mine ? ' ✓' : ''}</span>
            <span className="poll-count">{n || ''}</span>
          </button>
        )
      })}
      <span className="poll-total">{total} vote{total === 1 ? '' : 's'}</span>
    </div>
  )
}

// ---- Chat panel ----
export default function ChatPanel({ roomId, me, partner, onIncomingMessage, isActive = true, draftReply = null, onToast }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [showEmoji, setShowEmoji] = useState(false)
  const [partnerTyping, setPartnerTyping] = useState(false)
  const [menuMsg, setMenuMsg] = useState(null)
  const [menuExpanded, setMenuExpanded] = useState(false)
  const [editing, setEditing] = useState(null)
  const [recState, setRecState] = useState('idle')
  const [recSeconds, setRecSeconds] = useState(0)
  const [previewUrl, setPreviewUrl] = useState(null)
  const [pendingMedia, setPendingMedia] = useState(null) // {url, blob, name, kind}
  const [imgOpts, setImgOpts] = useState({ blur: false, burn: false })
  const [replyingTo, setReplyingTo] = useState(null)
  const [gameQuote, setGameQuote] = useState(null) // { who, text } — quote from a game answer (no message id)
  const [showSearch, setShowSearch] = useState(false)
  const [searchQ, setSearchQ] = useState('')
  const [searchResults, setSearchResults] = useState(null)
  const [flashId, setFlashId] = useState(null)
  const [schedOpen, setSchedOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [pollOpen, setPollOpen] = useState(false)
  const [pollQ, setPollQ] = useState('')
  const [pollOpts, setPollOpts] = useState(['', ''])
  const [scheduled, setScheduled] = useState(() => {
    try { return JSON.parse(localStorage.getItem('iz_scheduled') || '[]') } catch { return [] }
  })
  const [swipeId, setSwipeId] = useState(null)
  const [hiddenIds, setHiddenIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]')) } catch { return new Set() }
  })

  const listRef = useRef(null)
  const inputRef = useRef(null)
  const fileRef = useRef(null)
  const recorderRef = useRef(null)
  const recChunks = useRef([])
  const recTimer = useRef(null)
  const typingChannelRef = useRef(null)
  const typingSentAt = useRef(0)
  const pressTimer = useRef(null)
  const swipeRef = useRef(null)
  const stickToBottom = useRef(true)
  const [showScrollDown, setShowScrollDown] = useState(false)
  const knownIds = useRef(new Set())
  const loadedOnce = useRef(false)
  const didInitialScroll = useRef(false)
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive
  // Offline outbox: messages show instantly, send when possible, retry when back online
  const outboxRef = useRef([])
  const [outboxTick, setOutboxTick] = useState(0)

  const persistHidden = (set) => localStorage.setItem(HIDDEN_KEY, JSON.stringify([...set]))

  const load = useCallback(async () => {
    try {
      const rows = await fetchMessages(roomId)
      if (loadedOnce.current) {
        const fresh = rows.filter((r) => !knownIds.current.has(r.id) && r.sender_id !== me.id)
        if (fresh.length) onIncomingMessage?.(fresh[fresh.length - 1])
      }
      rows.forEach((r) => knownIds.current.add(r.id))
      loadedOnce.current = true
      setMessages(rows)
      // WhatsApp-style receipts: delivered when our app has the message,
      // read when the chat tab is actually on screen
      const incoming = rows.filter((r) => r.sender_id !== me.id)
      const undelivered = incoming.filter((r) => !r.delivered_at).map((r) => r.id)
      if (undelivered.length) markDelivered(undelivered)
      if (isActiveRef.current && document.visibilityState === 'visible') {
        const unreadIds = incoming.filter((r) => !r.read_at).map((r) => r.id)
        if (unreadIds.length) markRead(unreadIds)
      }
      requestAnimationFrame(() => {
        const el = listRef.current
        if (!el) return
        if (!didInitialScroll.current || stickToBottom.current) {
          el.scrollTop = el.scrollHeight
          didInitialScroll.current = true
        }
        setShowScrollDown(el.scrollHeight - el.scrollTop - el.clientHeight > 120)
      })
    } catch (e) { console.error(e) }
  }, [roomId, me.id, onIncomingMessage])

  useEffect(() => {
    load()
    const unsub = subscribeMessages(roomId, load)
    const ch = typingChannel(roomId)
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        ch.on('broadcast', { event: 'typing' }, () => {
          setPartnerTyping(true)
          clearTimeout(ch._t)
          ch._t = setTimeout(() => setPartnerTyping(false), 2000)
        })
      }
    })
    typingChannelRef.current = ch
    // safety-net poll: realtime can silently drop on mobile networks
    const poll = setInterval(load, 30_000)
    return () => { unsub(); ch.unsubscribe(); clearTimeout(ch._t); clearInterval(poll) }
  }, [roomId, load])

  // A game answer was sent here to reply to — show it as the quote and open the keyboard
  useEffect(() => {
    if (!draftReply) return
    setGameQuote({ who: draftReply.who, text: draftReply.text })
    setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 80)
  }, [draftReply])

  // mark incoming messages as read whenever the chat tab is on screen
  useEffect(() => {
    if (!isActive || document.visibilityState !== 'visible') return
    const ids = messages.filter((m) => m.sender_id !== me.id && !m.read_at).map((m) => m.id)
    if (ids.length) markRead(ids)
  }, [isActive, messages, me.id])

  // close menu on outside tap — pointerdown, not click: a long-press's release
  // fires a synthetic click that would slam the menu shut the instant it opens
  useEffect(() => {
    if (!menuMsg) return
    const close = () => { setMenuMsg(null); setMenuExpanded(false) }
    const t = setTimeout(() => document.addEventListener('pointerdown', close), 50)
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', close) }
  }, [menuMsg])

  // ⋮ chat menu: tap anywhere outside dismisses it (same pattern as the msg menu)
  useEffect(() => {
    if (!moreOpen) return
    const close = (e) => {
      if (e.target.closest?.('.chat-more')) return
      setMoreOpen(false)
    }
    const t = setTimeout(() => document.addEventListener('pointerdown', close), 50)
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', close) }
  }, [moreOpen])

  // attach / poll / schedule panels: tap anywhere outside dismisses them
  const popOpen = attachOpen || pollOpen || schedOpen
  useEffect(() => {
    if (!popOpen) return
    const close = (e) => {
      const t = e.target
      // toolbar buttons manage panel toggles themselves — don't fight them
      if (t.closest?.('.chat-pop') || t.closest?.('.icon-btn')) return
      setAttachOpen(false); setPollOpen(false); setSchedOpen(false)
    }
    const t = setTimeout(() => document.addEventListener('pointerdown', close), 50)
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', close) }
  }, [popOpen])

  // expiry sweeper: media auto-deletes after 24h (or burn timer) — message stays as placeholder
  useEffect(() => {
    const t = setInterval(async () => {
      for (const m of messages) {
        if (m.media_path && isExpired(m)) {
          await deleteMedia(m.media_path).catch(() => {})
          await clearMediaPath(m.id).catch(() => {})
          setMessages((prev) => prev.map((x) => x.id === m.id ? { ...x, media_path: null, expires_at: null } : x))
        }
      }
    }, 1000)
    return () => clearInterval(t)
  }, [messages])

  // guarantee we land on the newest message once history first loads
  useEffect(() => {
    if (didInitialScroll.current || messages.length === 0) return
    const el = listRef.current
    if (el) { el.scrollTop = el.scrollHeight; didInitialScroll.current = true }
  }, [messages])

  // When the list itself resizes (keyboard opens, input grows, rotation) and you
  // were at the bottom, stay pinned — otherwise newest messages slip out of view
  useEffect(() => {
    const el = listRef.current
    if (!el || !('ResizeObserver' in window)) return
    const ro = new ResizeObserver(() => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const onListScroll = () => {
    const el = listRef.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    stickToBottom.current = nearBottom
    setShowScrollDown(!nearBottom)
  }

  const scrollToBottom = () => {
    const el = listRef.current
    if (!el) return
    stickToBottom.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setShowScrollDown(false)
  }

  // ---- Chat search ----
  const onSearchChange = (e) => {
    const q = e.target.value
    setSearchQ(q)
    if (!q.trim()) { setSearchResults(null); return }
    clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(async () => {
      try { setSearchResults(await searchMessages(roomId, q.trim())) } catch { setSearchResults([]) }
    }, 300)
  }
  const searchTimer = useRef(null)

  const jumpToMessage = async (m) => {
    // older than the loaded page? fetch it and merge so we can scroll to it
    if (!messages.some((x) => x.id === m.id)) {
      const full = await fetchMessage(m.id).catch(() => null)
      if (full) setMessages((prev) => [...prev, full].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))))
    }
    setShowSearch(false); setSearchQ(''); setSearchResults(null)
    setFlashId(m.id)
    setTimeout(() => {
      const el = document.getElementById(`msg-${m.id}`)
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      setTimeout(() => setFlashId(null), 2000)
    }, 120)
  }

  // ---- Instant send with offline queue (WhatsApp-style) ----
  const bumpOutbox = () => setOutboxTick((t) => t + 1)

  const trySendOutbox = useCallback(async (item) => {
    try {
      await sendMessage({ roomId, senderId: me.id, ...item.payload })
      outboxRef.current = outboxRef.current.filter((x) => x.tmpId !== item.tmpId)
      bumpOutbox()
      load()
    } catch (e) {
      console.error('send failed, queued', e)
      item.status = 'queued'
      bumpOutbox()
    }
  }, [roomId, me.id, load])

  const queueSend = useCallback((payload) => {
    const item = {
      tmpId: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      payload,
      status: 'sending',
      created_at: new Date().toISOString(),
    }
    outboxRef.current.push(item)
    bumpOutbox()
    trySendOutbox(item)
  }, [trySendOutbox])

  // retry queued messages when connectivity returns + periodic safety net
  useEffect(() => {
    const flush = () => {
      outboxRef.current.filter((i) => i.status === 'queued').forEach(trySendOutbox)
    }
    window.addEventListener('online', flush)
    const t = setInterval(flush, 8000)
    return () => { window.removeEventListener('online', flush); clearInterval(t) }
  }, [trySendOutbox])

  const sendText = async () => {
    const body = text.trim()
    if (!body) return
    setText('')
    setShowEmoji(false)
    if (inputRef.current) inputRef.current.style.height = 'auto'
    // replying to a game answer: quote rides in dedicated columns (WhatsApp-style),
    // so the message body stays clean — just your reply text
    queueSend({
      kind: 'text',
      body,
      replyTo: replyingTo?.id || null,
      quoteWho: gameQuote?.who || null,
      quoteText: gameQuote ? shortQuote(gameQuote.text) : null,
    })
    setReplyingTo(null)
    setGameQuote(null)
    stickToBottom.current = true
  }

  const onTyping = () => {
    const now = Date.now()
    if (now - typingSentAt.current > 1500 && typingChannelRef.current) {
      typingSentAt.current = now
      typingChannelRef.current.send({ type: 'broadcast', event: 'typing', payload: {} })
    }
  }

  const insertEmoji = (e) => setText((t) => t + e)

  // ---- Media (photo / video / file) ----
  const kindOf = (file) =>
    file.type.startsWith('image/') ? 'image'
    : file.type.startsWith('video/') ? 'video'
    : 'file'

  const extOf = (file, kind) => {
    if (kind === 'image') return 'jpg'
    if (kind === 'video') return 'mp4'
    const m = file.name.match(/\.([a-z0-9]+)$/i)
    return m ? m[1].toLowerCase().slice(0, 5) : 'bin'
  }

  const onPickMedia = (e, forcedKind = null) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const kind = forcedKind || kindOf(file)
    setPendingMedia({ url: URL.createObjectURL(file), blob: file, name: file.name || 'file', kind })
    setImgOpts({ blur: kind === 'image', burn: false })
  }

  const sendMedia = async () => {
    if (!pendingMedia) return
    const { blob: original, name, kind } = pendingMedia
    try {
      let uploadBlob = original
      if (kind === 'image') uploadBlob = await compressImage(original)
      const ext = extOf(original, kind)
      const path = await uploadMedia(roomId, me.id, uploadBlob, ext)
      const expiresAt = kind === 'file' || kind === 'image' || kind === 'video'
        ? new Date(Date.now() + MEDIA_TTL_MS).toISOString()
        : null
      queueSend({
        kind,
        body: kind === 'file' ? name : null,
        mediaPath: path,
        blur: imgOpts.blur && kind === 'image',
        expiresSeconds: imgOpts.burn && kind === 'image' ? 10 : null,
        expiresAt,
        replyTo: replyingTo?.id || null,
        quoteWho: gameQuote?.who || null,
        quoteText: gameQuote ? shortQuote(gameQuote.text) : null,
      })
      setReplyingTo(null)
      setGameQuote(null)
      URL.revokeObjectURL(pendingMedia.url)
      setPendingMedia(null)
    } catch (err) { console.error(err); alert('Could not send: ' + (err.message || err)) }
  }

  // ---- Voice recording ----
  const cleanupRecorder = () => {
    clearInterval(recTimer.current)
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') {
      try { rec.pause() } catch {}
      try { rec.stream?.getTracks?.().forEach((t) => t.stop()) } catch {}
    }
    recorderRef.current = null
  }

  const startRecording = async () => {
    if (recState !== 'idle') return
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      recChunks.current = []
      rec.ondataavailable = (e) => e.data.size && recChunks.current.push(e.data)
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        clearInterval(recTimer.current)
        const blob = new Blob(recChunks.current, { type: rec.mimeType || 'audio/webm' })
        recChunks.current = []
        if (blob.size < 500) { setRecState('idle'); setPreviewUrl(null); return }
        setPreviewUrl(URL.createObjectURL(blob))
        rec._blob = blob
        setRecState('preview')
      }
      recorderRef.current = rec
      rec.start()
      setRecSeconds(0)
      recTimer.current = setInterval(() => setRecSeconds((s) => s + 1), 1000)
      setRecState('recording')
    } catch (err) {
      console.error('mic denied', err)
      const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError' || err?.name === 'SecurityError'
      alert(denied
        ? 'Microphone is blocked. Tap the mic again to allow it — or enable it in Android Settings → Apps → Izzyanna → Permissions → Microphone.'
        : 'Could not access the microphone. Please try again.')
    }
  }

  const togglePause = () => {
    const rec = recorderRef.current
    if (!rec) return
    if (recState === 'recording') {
      try { rec.pause() } catch {}
      clearInterval(recTimer.current) // freeze the counter while paused
      setRecState('paused')
    } else if (recState === 'paused') {
      try { rec.resume() } catch {}
      recTimer.current = setInterval(() => setRecSeconds((s) => s + 1), 1000)
      setRecState('recording')
    }
  }

  const stopToPreview = () => {
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') rec.stop()
  }

  const sendVoice = async () => {
    const blob = recorderRef.current?._blob
    cleanupRecorder()
    setRecState('idle')
    if (previewUrl) { URL.revokeObjectURL(previewUrl); setPreviewUrl(null) }
    if (!blob) return
    try {
      const path = await uploadMedia(roomId, me.id, blob, 'webm')
      queueSend({
        kind: 'voice', mediaPath: path, replyTo: replyingTo?.id || null,
        quoteWho: gameQuote?.who || null,
        quoteText: gameQuote ? shortQuote(gameQuote.text) : null,
      })
      setReplyingTo(null)
      setGameQuote(null)
    } catch (err) { console.error(err); alert('Could not send voice note: ' + (err.message || err)) }
  }

  // ---- Scheduled messages (client-side: sends when due & app is open) ----
  const persistScheduled = (list) => {
    setScheduled(list)
    try { localStorage.setItem('iz_scheduled', JSON.stringify(list)) } catch {}
  }

  const SCHED_PRESETS = [
    ['In 1 hour', () => Date.now() + 3600_000],
    ['Tonight 9 PM', () => { const d = new Date(); d.setHours(21, 0, 0, 0); if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1); return d.getTime() }],
    ['Tomorrow 9 AM', () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime() }],
  ]

  const scheduleText = (when) => {
    const body = text.trim()
    if (!body) return
    persistScheduled([...scheduled, {
      id: `sch-${Date.now()}`,
      body,
      sendAt: when,
      replyTo: replyingTo?.id || null,
      quoteWho: gameQuote?.who || null,
      quoteText: gameQuote ? shortQuote(gameQuote.text) : null,
    }])
    setText(''); setReplyingTo(null); setGameQuote(null); setSchedOpen(false)
    if (inputRef.current) inputRef.current.style.height = 'auto'
  }

  const cancelScheduled = (id) => persistScheduled(scheduled.filter((s) => s.id !== id))
  const sendScheduledNow = (s) => {
    queueSend({ kind: 'text', body: s.body, replyTo: s.replyTo, quoteWho: s.quoteWho, quoteText: s.quoteText })
    cancelScheduled(s.id)
  }

  // fire due scheduled messages
  useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now()
      const due = scheduled.filter((s) => s.sendAt <= now)
      if (!due.length) return
      persistScheduled(scheduled.filter((s) => s.sendAt > now))
      due.forEach((s) => queueSend({ kind: 'text', body: s.body, replyTo: s.replyTo, quoteWho: s.quoteWho, quoteText: s.quoteText }))
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, 15000)
    return () => clearInterval(t)
  }, [scheduled])

  const sendLocation = async () => {
    const done = (lat, lng) => {
      queueSend({
        kind: 'location',
        lat, lng,
        replyTo: replyingTo?.id || null,
        quoteWho: gameQuote?.who || null,
        quoteText: gameQuote ? shortQuote(gameQuote.text) : null,
      })
      setReplyingTo(null); setGameQuote(null)
    }
    // Works in the app too — Capacitor's WebView handles the native location prompt
    if (!navigator.geolocation) { alert('Location is not supported on this device'); return }
    navigator.geolocation.getCurrentPosition(
      (pos) => done(pos.coords.latitude, pos.coords.longitude),
      () => alert('Could not get your location — allow location access and try again.'),
      { enableHighAccuracy: true, timeout: 15000 }
    )
  }

  const sendPoll = () => {
    const q = pollQ.trim()
    const opts = pollOpts.map((o) => o.trim()).filter(Boolean)
    if (!q || opts.length < 2) { alert('Add a question and at least 2 options'); return }
    queueSend({
      kind: 'poll',
      body: q,
      poll: { question: q, options: opts.map((t) => ({ text: t, votes: [] })) },
      replyTo: replyingTo?.id || null,
      quoteWho: gameQuote?.who || null,
      quoteText: gameQuote ? shortQuote(gameQuote.text) : null,
    })
    setPollOpen(false); setPollQ(''); setPollOpts(['', ''])
    setReplyingTo(null); setGameQuote(null)
  }

  const discardVoice = () => {
    cleanupRecorder()
    setRecState('idle')
    if (previewUrl) { URL.revokeObjectURL(previewUrl); setPreviewUrl(null) }
  }

  // ---- Message actions ----
  // Optimistic: flip the reaction locally instantly, sync with DB in background
  const react = (msgId, emoji) => {
    setMenuMsg(null); setMenuExpanded(false)
    setMessages((prev) => prev.map((x) => {
      if (x.id !== msgId) return x
      const reactions = { ...(x.reactions || {}) }
      const list = reactions[emoji] || []
      reactions[emoji] = list.includes(me.auth_id)
        ? list.filter((a) => a !== me.auth_id)
        : [...list, me.auth_id]
      if (!reactions[emoji].length) delete reactions[emoji]
      return { ...x, reactions }
    }))
    toggleReaction(msgId, emoji, me.auth_id)
      .then(() => load())
      .catch((e) => { console.error(e); load() })
  }

  const quickHeart = (msg) => react(msg.id, '❤️')

  const onMsgHold = (msg) => {
    clearTimeout(pressTimer.current)
    pressTimer.current = setTimeout(() => { setMenuMsg(msg.id); setMenuExpanded(false) }, 450)
  }
  const onMsgRelease = () => clearTimeout(pressTimer.current)

  // ---- Swipe to reply (WhatsApp-style right swipe on a bubble) ----
  const KIND_PREVIEW = { image: '📷 Photo', video: '🎬 Video', voice: '🎤 Voice note', file: '📄 File', location: '📍 Location', poll: '📊 Poll' }
  const quoteText = (m) => {
    if (!m) return ''
    if (m.kind === 'text') return (m.body || '').split('\n')[0].slice(0, 80)
    if (m.kind === 'file') return `📄 ${m.body || 'File'}`
    return KIND_PREVIEW[m.kind] || 'Message'
  }
  // game-answer quotes: first line only, capped — like WhatsApp's reply preview
  const shortQuote = (t) => {
    const s = String(t || '').split('\n')[0].trim()
    return s.length > 90 ? s.slice(0, 90) + '…' : s
  }

  const onRowTouchStart = (m) => (e) => {
    const t = e.touches?.[0]
    if (!t) return
    swipeRef.current = { id: m.id, x: t.clientX, y: t.clientY, dx: 0, dy: 0, active: false }
  }
  const onRowTouchMove = (e) => {
    const s = swipeRef.current
    if (!s) return
    const t = e.touches?.[0]
    if (!t) return
    s.dx = t.clientX - s.x
    s.dy = t.clientY - s.y
    if (!s.active && s.dx > 30 && Math.abs(s.dx) > Math.abs(s.dy) * 1.5) {
      s.active = true
      setSwipeId(s.id)
      onMsgRelease() // cancel the long-press menu if a swipe starts
    }
  }
  const onRowTouchEnd = () => {
    const s = swipeRef.current
    swipeRef.current = null
    setSwipeId(null)
    if (s?.active) {
      const msg = messages.find((x) => x.id === s.id)
      if (msg) {
        setReplyingTo(msg)
        setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 60)
      }
    }
  }
  const onRowTouchCancel = () => { swipeRef.current = null; setSwipeId(null) }

  const copyText = async (m) => {
    setMenuMsg(null)
    try {
      await navigator.clipboard.writeText(m.body || '')
    } catch {
      const ta = document.createElement('textarea')
      ta.value = m.body || ''
      document.body.appendChild(ta); ta.select()
      document.execCommand('copy'); ta.remove()
    }
  }

  const togglePin = async (m) => {
    setMenuMsg(null)
    try { await setPinned(m.id, !m.pinned); load() } catch (e) { console.error(e) }
  }

  const deleteForMe = (m) => {
    setMenuMsg(null)
    const next = new Set(hiddenIds); next.add(m.id)
    setHiddenIds(next); persistHidden(next)
  }

  const deleteForEveryone = async (m) => {
    setMenuMsg(null)
    try {
      if (m.media_path) await deleteMedia(m.media_path)
      await deleteMessage(m.id)
      setMessages((prev) => prev.filter((x) => x.id !== m.id))
      load()
    } catch (e) {
      console.error(e)
      alert('Delete failed: ' + (e.message || e))
    }
  }

  const saveEdit = async () => {
    const body = editing.text.trim()
    const orig = messages.find((m) => m.id === editing.id)?.body
    if (!body || body === orig) { setEditing(null); return }
    try {
      await updateMessageText(editing.id, body)
      setEditing(null)
      load()
    } catch (e) { console.error(e); alert('Edit failed: ' + (e.message || e)) }
  }

  // burn timer reached: remove media but keep the message as an expired placeholder
  const expireMedia = async (msg) => {
    if (msg.media_path) await deleteMedia(msg.media_path).catch(() => {})
    await clearMediaPath(msg.id).catch(() => {})
    setMessages((prev) => prev.map((x) => x.id === msg.id ? { ...x, media_path: null, expires_at: null } : x))
  }

  // pending (not-yet-sent) messages render at the bottom like WhatsApp's clock icon
  const pendingMsgs = useMemo(
    () => outboxRef.current.map((i) => ({
      id: i.tmpId,
      sender_id: me.id,
      kind: i.payload.kind || 'text',
      body: i.payload.body || null,
      media_path: i.payload.mediaPath || null,
      reply_to: i.payload.replyTo || null,
      quote_who: i.payload.quoteWho || null,
      quote_text: i.payload.quoteText || null,
      created_at: i.created_at,
      pending: true,
      failed: i.status === 'queued',
    })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [outboxTick, me.id]
  )

  const visible = useMemo(() => {
    const real = messages.filter((m) => !isExpired(m) && !hiddenIds.has(m.id))
    return [...real, ...pendingMsgs].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  }, [messages, hiddenIds, pendingMsgs])
  const pinnedMsgs = useMemo(() => visible.filter((m) => m.pinned), [visible])
  const menuMsgObj = menuMsg ? messages.find((m) => m.id === menuMsg) : null

  // Export the whole visible chat as a .txt (my-chat style) — also copies to clipboard as backup
  const exportChat = async () => {
    const lines = visible.map((m) => {
      const who = m.sender_id === me.id ? 'You' : partner?.name || 'Partner'
      const when = m.created_at ? new Date(m.created_at).toLocaleString() : ''
      return `[${when}] ${who}: ${previewOf(m)}`
    })
    const text = `Izzyanna chat export — ${new Date().toLocaleString()}\n\n${lines.join('\n')}`
    try { await navigator.clipboard.writeText(text) } catch {}
    try {
      const blob = new Blob([text], { type: 'text/plain' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = 'izzyanna-chat.txt'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    } catch {}
    onToast?.('📤', `Chat exported — ${visible.length} messages`)
  }

  const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

  return (
    <div className="chat-panel">
      {pinnedMsgs.length > 0 && (
        <div className="pin-banner">
          {pinnedMsgs.map((m) => (
            <div key={m.id} className="pin-item">
              <span className="pin-icon">📌</span>
              <span className="pin-text">
                <strong>{m.sender_id === me.id ? 'You' : (partner?.name || 'Partner')}:</strong>{' '}
                {previewOf(m)}
              </span>
              <button className="pin-x" onClick={() => togglePin(m)}>✕</button>
            </div>
          ))}
        </div>
      )}

      {showSearch && (
        <div className="chat-search">
          <input
            autoFocus
            placeholder="Search messages…"
            value={searchQ}
            onChange={onSearchChange}
          />
          <button className="icon-btn" onClick={() => { setShowSearch(false); setSearchQ(''); setSearchResults(null) }}>✕</button>
        </div>
      )}
      {showSearch && searchResults !== null && (
        <div className="search-results">
          {searchResults.length === 0 && <p className="search-empty">No messages found</p>}
          {searchResults.map((r) => (
            <button key={r.id} className="search-hit" onClick={() => jumpToMessage(r)}>
              <span className="search-hit-text">
                <strong>{r.sender_id === me.id ? 'You' : partner?.name || 'Partner'}:</strong> {previewOf(r)}
              </span>
              <span className="search-hit-time">{timeOf(r.created_at)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="chat-list" ref={listRef} onScroll={onListScroll}>
        {visible.length === 0 && <p className="chat-empty">No messages yet — say something sweet 💌</p>}
        {visible.map((m) => {
          const mine = m.sender_id === me.id
          const expired = isExpired(m)
          const sticker = m.kind === 'text' && isOnlyEmoji(m.body || '')
          const isEditing = editing?.id === m.id
          const menuOpen = menuMsg === m.id
          if (m.pending) {
            const preview = m.kind === 'text' ? m.body : KIND_PREVIEW[m.kind] || 'Message'
            return (
              <div key={m.id} className="msg-row mine">
                <div className="bubble pending">
                  {m.quote_who && (
                    <div className="reply-quote">
                      <span className="reply-quote-who">{m.quote_who}</span>
                      <span className="reply-quote-text">{m.quote_text}</span>
                    </div>
                  )}
                  {m.reply_to && <span className="reply-quote-tag">↩ replying</span>}
                  <span className="msg-text">{preview}</span>
                  <span className="msg-time pending-tag">{m.failed ? '⚠ waiting for internet' : '🕓'}</span>
                </div>
              </div>
            )
          }
          return (
            <div
              key={m.id}
              className={`msg-row ${mine ? 'mine' : 'theirs'} ${swipeId === m.id ? 'swiping' : ''} ${flashId === m.id ? 'flash' : ''}`}
              id={`msg-${m.id}`}
              onTouchStart={onRowTouchStart(m)}
              onTouchMove={onRowTouchMove}
              onTouchEnd={onRowTouchEnd}
              onTouchCancel={onRowTouchCancel}
            >
              {!mine && <span className="msg-sender">{partner?.name || 'Partner'}</span>}
              <div
                className={`bubble ${m.kind !== 'text' ? 'media-bubble' : ''} ${expired ? 'expired' : ''} ${sticker ? 'sticker' : ''}`}
                onDoubleClick={() => !expired && !m.pending && quickHeart(m)}
                onContextMenu={(e) => { e.preventDefault(); setMenuMsg(m.id); setMenuExpanded(false) }}
                onTouchStart={() => onMsgHold(m)}
                onTouchEnd={onMsgRelease}
                onTouchMove={onMsgRelease}
                onTouchCancel={onMsgRelease}
                onMouseDown={() => onMsgHold(m)}
                onMouseUp={onMsgRelease}
                onMouseLeave={onMsgRelease}
              >
                {m.pinned && <span className="pin-dot">📌</span>}
                {m.quote_who && (
                  <div className="reply-quote">
                    <span className="reply-quote-who">🎲 {m.quote_who}</span>
                    <span className="reply-quote-text">{m.quote_text}</span>
                  </div>
                )}
                {m.reply_to && (() => {
                  const orig = messages.find((x) => x.id === m.reply_to)
                  const origMine = orig ? orig.sender_id === me.id : null
                  return (
                    <div className="reply-quote">
                      <span className="reply-quote-who">
                        {orig ? (origMine ? 'You' : partner?.name || 'Partner') : 'Original message'}
                      </span>
                      <span className="reply-quote-text">
                        {orig ? (isExpired(orig) ? '⏳ expired' : quoteText(orig)) : 'Message unavailable'}
                      </span>
                    </div>
                  )
                })()}
                {expired ? (
                  <span className="expired-tag">⏳ expired</span>
                ) : isEditing ? (
                  <div className="edit-box">
                    <textarea
                      value={editing.text}
                      onChange={(e) => setEditing({ id: editing.id, text: e.target.value })}
                      rows={Math.min(4, editing.text.split('\n').length + 1)}
                      autoFocus
                    />
                    <div className="edit-actions">
                      <button className="edit-ok" onClick={saveEdit}>✓</button>
                      <button className="edit-x" onClick={() => setEditing(null)}>✕</button>
                    </div>
                  </div>
                ) : m.kind === 'text' ? (
                  <span className="msg-text">{m.body}</span>
                ) : m.kind === 'location' ? (
                  <LocationMsg msg={m} />
                ) : m.kind === 'poll' ? (
                  <PollMsg msg={m} me={me} />
                ) : (
                  <MediaMessage msg={m} me={me} onExpire={expireMedia} />
                )}
                {m.body && m.kind === 'file' && <span className="msg-caption">{m.body}</span>}
                <span className="msg-time">
                  {timeOf(m.created_at)}
                  {m.edited ? ' · edited' : ''}
                  {mine && (
                    <span className={`ticks ${m.read_at ? 'read' : m.delivered_at ? 'delivered' : ''}`}>
                      {' '}{m.read_at || m.delivered_at ? '✓✓' : '✓'}
                    </span>
                  )}
                </span>
                {Object.keys(m.reactions || {}).length > 0 && (
                  <div className="reactions">
                    {Object.entries(m.reactions).map(([e, ids]) => (
                      <button
                        key={e}
                        className={`reaction ${ids.includes(me.auth_id) ? 'mine' : ''}`}
                        onClick={(ev) => { ev.stopPropagation(); react(m.id, e) }}
                      >
                        {e} {ids.length > 1 ? ids.length : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {menuOpen && menuMsgObj && (() => {
                // position:fixed escapes the chat-list's overflow clipping —
                // compute placement from the row's on-screen rect
                const rowEl = document.getElementById(`msg-${m.id}`)
                const r = rowEl?.getBoundingClientRect()
                const MENU_H = 300
                const style = r ? {
                  top: r.top > MENU_H + 12 ? r.top - MENU_H - 6 : Math.min(r.bottom + 6, window.innerHeight - MENU_H - 8),
                  left: mine ? Math.max(8, r.right - 230) : Math.max(8, r.left),
                } : {}
                return (
                <div className="msg-menu" style={style} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                  <div className="menu-emoji-row">
                    {(menuExpanded ? ALL_REACT : QUICK_REACT).map((e) => (
                      <button key={e} onClick={() => react(m.id, e)}>{e}</button>
                    ))}
                    {!menuExpanded && (
                      <button className="menu-plus" onClick={() => setMenuExpanded(true)}>➕</button>
                    )}
                  </div>
                  <div className="menu-actions">
                    {!expired && (
                      <button onClick={() => { setMenuMsg(null); setReplyingTo(m); setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 60) }}>↩️ Reply</button>
                    )}
                    {m.kind === 'text' && !expired && (
                      <button onClick={() => copyText(m)}>📋 Copy</button>
                    )}
                    {!expired && (
                      <button onClick={() => togglePin(m)}>{m.pinned ? '📌 Unpin' : '📌 Pin'}</button>
                    )}
                    {mine && m.kind === 'text' && !expired && (
                      <button onClick={() => { setMenuMsg(null); setEditing({ id: m.id, text: m.body }) }}>✏️ Edit</button>
                    )}
                    <button onClick={() => deleteForMe(m)}>🗑 Delete for me</button>
                    {mine && !expired && (
                      <button className="danger" onClick={() => deleteForEveryone(m)}>🗑🗑 Delete for everyone</button>
                    )}
                  </div>
                </div>
                )
              })()}
            </div>
          )
        })}
        {partnerTyping && <div className="typing-line">{partner?.name || 'Partner'} is typing…</div>}
      </div>

      {showScrollDown && (
        <button className="scroll-down-btn" onClick={scrollToBottom}>↓</button>
      )}

      {showEmoji && (
        <div className="emoji-row">
          {QUICK_EMOJI.map((e) => (
            <button key={e} onMouseDown={(ev) => ev.preventDefault()} onClick={() => insertEmoji(e)}>{e}</button>
          ))}
        </div>
      )}

      {recState === 'preview' && (
        <div className="rec-bar preview">
          <span>🎤 Preview:</span>
          <audio controls src={previewUrl} style={{ height: 32, flex: 1 }} />
          <button className="rec-cancel" onClick={discardVoice}>🗑</button>
          <button className="rec-send" onClick={sendVoice}>Send</button>
        </div>
      )}
      {(recState === 'recording' || recState === 'paused') && (
        <div className="rec-bar">
          <span className="rec-dot" /> {recState === 'paused' ? 'Paused' : 'Recording'} {fmtTime(recSeconds)}
          <button className="rec-cancel" onClick={togglePause}>{recState === 'paused' ? '▶ Resume' : '⏸ Pause'}</button>
          <button className="rec-send" onClick={stopToPreview}>Done</button>
        </div>
      )}

      {(replyingTo || gameQuote) && (
        <div className="reply-bar">
          <div className="reply-bar-quote">
            <span className="reply-bar-who">
              {replyingTo
                ? (replyingTo.sender_id === me.id ? 'You' : partner?.name || 'Partner')
                : gameQuote.who}
            </span>
            <span className="reply-bar-text">
              {replyingTo ? quoteText(replyingTo) : shortQuote(gameQuote.text)}
            </span>
          </div>
          <button
            className="reply-bar-x"
            onClick={() => { setReplyingTo(null); setGameQuote(null) }}
          >✕</button>
        </div>
      )}

      {attachOpen && (
        <div className="attach-panel chat-pop">
          <button className="attach-chip" onClick={() => { setAttachOpen(false); fileRef.current?.click() }}>🖼️ Photo / video</button>
          <button className="attach-chip" onClick={() => { setAttachOpen(false); fileRef.current?.click() }}>📄 File</button>
          <button className="attach-chip" onClick={() => { setAttachOpen(false); sendLocation() }}>📍 Location</button>
          <button className="attach-chip" onClick={() => { setAttachOpen(false); setSchedOpen(false); setPollOpen(true) }}>📊 Poll</button>
        </div>
      )}

      {pollOpen && (
        <div className="sched-panel chat-pop">
          <p className="sched-title">Create a poll</p>
          <input
            className="poll-q-input"
            placeholder="Ask a question…"
            value={pollQ}
            onChange={(e) => setPollQ(e.target.value)}
            maxLength={120}
          />
          {pollOpts.map((o, i) => (
            <div key={i} className="poll-opt-row">
              <input
                placeholder={`Option ${i + 1}`}
                value={o}
                maxLength={60}
                onChange={(e) => setPollOpts((p) => p.map((x, j) => (j === i ? e.target.value : x)))}
              />
              {pollOpts.length > 2 && (
                <button className="sched-act" onClick={() => setPollOpts((p) => p.filter((_, j) => j !== i))}>✕</button>
              )}
            </div>
          ))}
          {pollOpts.length < 6 && (
            <button className="sched-chip" onClick={() => setPollOpts((p) => [...p, ''])}>+ Add option</button>
          )}
          <button className="btn primary poll-send" onClick={sendPoll}>Send poll</button>
        </div>
      )}

      {schedOpen && (
        <div className="sched-panel chat-pop">
          <p className="sched-title">Send later</p>
          <div className="sched-presets">
            {SCHED_PRESETS.map(([label, fn]) => (
              <button key={label} className="sched-chip" onClick={() => scheduleText(fn())}>{label}</button>
            ))}
          </div>
          {scheduled.length > 0 && (
            <div className="sched-list">
              {scheduled.map((s) => (
                <div key={s.id} className="sched-item">
                  <span className="sched-item-text">{s.body}</span>
                  <span className="sched-item-time">{new Date(s.sendAt).toLocaleString()}</span>
                  <button className="sched-act" title="Send now" onClick={() => sendScheduledNow(s)}>➤</button>
                  <button className="sched-act" title="Cancel" onClick={() => cancelScheduled(s.id)}>✕</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="chat-input-wrap">
        <div className="chat-input">
          <button className={`icon-btn ${attachOpen ? 'active' : ''}`} title="Attach" onClick={() => { setAttachOpen((s) => !s); setSchedOpen(false); setPollOpen(false); setMoreOpen(false) }}>📎</button>
          <input
            ref={fileRef}
            type="file"
            accept="*/*"
            hidden
            onChange={onPickMedia}
          />
          <textarea
            ref={inputRef}
            className="chat-text"
            placeholder="Say something…"
            enterKeyHint="send"
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              onTyping()
              const el = e.target
              el.style.height = 'auto'
              el.style.height = Math.min(el.scrollHeight, 132) + 'px'
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendText()
              }
            }}
          />
          <button className={`icon-btn ${showEmoji ? 'active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { setShowEmoji((s) => !s); setMoreOpen(false) }}>😊</button>
          {text.trim() ? (
            <button className="send-btn" onMouseDown={(e) => e.preventDefault()} onClick={sendText}>➤</button>
          ) : (
            <button
              className={`icon-btn mic ${recState === 'recording' ? 'recording' : ''} ${recState === 'paused' ? 'paused' : ''}`}
              onClick={startRecording}
              disabled={recState !== 'idle'}
            >🎤</button>
          )}
          <button
            className={`icon-btn chat-more ${moreOpen ? 'active' : ''}`}
            title="Chat options"
            onClick={() => {
              setMoreOpen((s) => !s)
              setAttachOpen(false); setPollOpen(false); setSchedOpen(false); setShowEmoji(false)
            }}
          >⋮</button>
        </div>
        {moreOpen && (
          <div className="chat-more-menu chat-more">
            <button onClick={() => { setShowSearch((s) => !s); setSearchQ(''); setSearchResults(null); setAttachOpen(false); setPollOpen(false); setSchedOpen(false); setMoreOpen(false) }}>🔍 Search chat</button>
            <button onClick={() => { setSchedOpen((s) => !s); setAttachOpen(false); setPollOpen(false); setMoreOpen(false) }}>⏰ Schedule message</button>
            <button onClick={() => { setMoreOpen(false); exportChat() }}>📤 Export chat (.txt)</button>
          </div>
        )}
      </div>

      {pendingMedia && (
        <div className="img-preview-overlay" onClick={() => { URL.revokeObjectURL(pendingMedia.url); setPendingMedia(null) }}>
          <div className="img-preview-card" onClick={(e) => e.stopPropagation()}>
            {pendingMedia.kind === 'image' ? (
              <img src={pendingMedia.url} alt="preview" />
            ) : pendingMedia.kind === 'video' ? (
              <video src={pendingMedia.url} controls playsInline style={{ width: '100%', borderRadius: 12 }} />
            ) : (
              <div className="file-preview">
                <span className="file-icon big">📄</span>
                <span className="file-name">{pendingMedia.name}</span>
              </div>
            )}
            <p className="hint center-hint" style={{ marginTop: 0 }}>
              {pendingMedia.kind === 'file' ? 'Files auto-delete after 24 hours' :
               pendingMedia.kind === 'video' ? 'Videos auto-delete after 24 hours' :
               'Photos auto-delete after 24 hours'}
            </p>
            {pendingMedia.kind === 'image' && (
              <div className="img-opts">
                <button className={imgOpts.blur ? 'opt on' : 'opt'} onClick={() => setImgOpts((o) => ({ ...o, blur: !o.blur }))}>
                  🔒 Blur until tapped
                </button>
                <button className={imgOpts.burn ? 'opt on' : 'opt'} onClick={() => setImgOpts((o) => ({ ...o, burn: !o.burn }))}>
                  ⏳ Burn 10s after view
                </button>
              </div>
            )}
            <div className="img-preview-actions">
              <button className="btn ghost" onClick={() => { URL.revokeObjectURL(pendingMedia.url); setPendingMedia(null) }}>Cancel</button>
              <button className="btn primary" onClick={sendMedia}>Send</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

async function compressImage(file) {
  try {
    const bmp = await createImageBitmap(file)
    const max = 1600
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
    const w = Math.round(bmp.width * scale)
    const h = Math.round(bmp.height * scale)
    const canvas = document.createElement('canvas')
    canvas.width = w; canvas.height = h
    canvas.getContext('2d').drawImage(bmp, 0, 0, w, h)
    bmp.close?.()
    return await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85))
  } catch {
    return file
  }
}
