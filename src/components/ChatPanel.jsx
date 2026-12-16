import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchMessages, sendMessage, deleteMessage, updateMessageText, markViewed, setExpiresAt,
  toggleReaction, setPinned, uploadMedia, getMediaUrl, deleteMedia,
  subscribeMessages, typingChannel,
} from '../lib/chat'

const QUICK_EMOJI = ['❤️', '😘', '🔥', '😂', '🥵', '😍', '😏', '🥺', '😈', '💋', '🤭', '😳', '💕', '😮‍💨', '🫦', '✨']

// WhatsApp-style quick reactions + full picker behind the + button
const QUICK_REACT = ['❤️', '💖', '🥰', '😏', '🙈', '💘']
const ALL_REACT = ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎',
  '💗', '💖', '💘', '💝', '💕', '💞', '💓', '❤️‍🔥', '💔',
  '🔥', '😍', '🥵', '🥺', '😈', '💋', '😘', '🤤', '😳', '🫦', '🥰', '😻', '💯', '✨', '🫶', '🙈', '😏']

const EMOJI_ONLY_RE = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\s]+$/u
const HIDDEN_KEY = 'iz_hidden_msgs'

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
  if (m.kind === 'voice') return '🎤 Voice note'
  return m.body || ''
}

// ---- Single media message (image or voice) ----
function MediaMessage({ msg, me, onExpire }) {
  const [url, setUrl] = useState(null)
  const [revealed, setRevealed] = useState(false)
  const [left, setLeft] = useState(null)
  const [err, setErr] = useState(false)

  const needsBlur = msg.blur && !revealed && msg.sender_id !== me.id
  const counting = !!msg.expires_at && !isExpired(msg)

  useEffect(() => {
    let dead = false
    getMediaUrl(msg.media_path)
      .then((u) => !dead && setUrl(u))
      .catch(() => !dead && setErr(true))
    return () => { dead = true }
  }, [msg.media_path])

  useEffect(() => {
    if (!counting) return
    const t = setInterval(() => {
      const s = Math.max(0, Math.ceil((new Date(msg.expires_at) - Date.now()) / 1000))
      setLeft(s)
      if (s === 0) onExpire(msg)
    }, 500)
    return () => clearInterval(t)
  }, [counting, msg, onExpire])

  const reveal = async () => {
    if (!needsBlur) return
    setRevealed(true)
    if (!msg.viewed_at) {
      await markViewed(msg.id)
      if (msg.expires_seconds) await setExpiresAt(msg.id, msg.expires_seconds)
    }
  }

  if (err) return <div className="media-msg error-mini">Media unavailable</div>
  if (!url) return <div className="media-msg loading-mini">…</div>

  if (msg.kind === 'voice') {
    return (
      <div className="voice-msg" onClick={reveal}>
        {needsBlur && <span className="blur-tag">🔒 tap to reveal</span>}
        <audio controls src={url} style={{ width: '100%', height: 36 }} />
        {counting && <span className="timer-tag">⏳ {left}s</span>}
      </div>
    )
  }

  return (
    <div className={`media-msg ${needsBlur ? 'blurred' : ''}`} onClick={reveal}>
      <img src={url} alt="" className={needsBlur ? 'blur-img' : ''} />
      {needsBlur && <div className="blur-overlay"><span>🔒 tap to reveal</span></div>}
      {counting && <span className="timer-tag">⏳ {left}s</span>}
    </div>
  )
}

// ---- Chat panel ----
export default function ChatPanel({ roomId, me, partner, onIncomingMessage }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [showEmoji, setShowEmoji] = useState(false)
  const [partnerTyping, setPartnerTyping] = useState(false)
  const [menuMsg, setMenuMsg] = useState(null) // message id with action menu open
  const [menuExpanded, setMenuExpanded] = useState(false)
  const [editing, setEditing] = useState(null)
  const [recState, setRecState] = useState('idle')
  const [recSeconds, setRecSeconds] = useState(0)
  const [previewUrl, setPreviewUrl] = useState(null)
  const [pendingImage, setPendingImage] = useState(null)
  const [imgOpts, setImgOpts] = useState({ blur: false, expires: null })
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
  const stickToBottom = useRef(true)
  const [showScrollDown, setShowScrollDown] = useState(false)
  const knownIds = useRef(new Set())
  const loadedOnce = useRef(false)
  const didInitialScroll = useRef(false)

  const persistHidden = (set) => {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...set]))
  }

  const load = useCallback(async () => {
    try {
      const rows = await fetchMessages(roomId)
      if (loadedOnce.current) {
        const fresh = rows.filter((r) => !knownIds.current.has(r.id) && r.sender_id !== me.id)
        if (fresh.length) onIncomingMessage?.()
      }
      rows.forEach((r) => knownIds.current.add(r.id))
      loadedOnce.current = true
      setMessages(rows)
      // scroll: always on first load, afterwards only if already near bottom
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
    return () => { unsub(); ch.unsubscribe(); clearTimeout(ch._t) }
  }, [roomId, load])

  // close menu on outside tap
  useEffect(() => {
    if (!menuMsg) return
    const close = () => { setMenuMsg(null); setMenuExpanded(false) }
    // slight delay so the opening tap doesn't instantly close it
    const t = setTimeout(() => document.addEventListener('click', close), 50)
    return () => { clearTimeout(t); document.removeEventListener('click', close) }
  }, [menuMsg])

  // expiry sweeper
  useEffect(() => {
    const t = setInterval(async () => {
      for (const m of messages) {
        if (m.media_path && isExpired(m)) {
          await deleteMedia(m.media_path).catch(() => {})
          await deleteMessage(m.id).catch(() => {})
          setMessages((prev) => prev.filter((x) => x.id !== m.id))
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

  const sendText = async () => {
    const body = text.trim()
    if (!body) return
    setText('')
    setShowEmoji(false)
    try {
      await sendMessage({ roomId, senderId: me.id, kind: 'text', body })
      load()
      inputRef.current?.focus({ preventScroll: true })
    } catch (e) { console.error(e); alert('Send failed: ' + (e.message || e)); setText(body) }
  }

  const onTyping = () => {
    const now = Date.now()
    if (now - typingSentAt.current > 1500 && typingChannelRef.current) {
      typingSentAt.current = now
      typingChannelRef.current.send({ type: 'broadcast', event: 'typing', payload: {} })
    }
  }

  const insertEmoji = (e) => setText((t) => t + e)

  // ---- Photo ----
  const onPickImage = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setPendingImage({ url: URL.createObjectURL(file), blob: file, name: file.name })
    setImgOpts({ blur: false, expires: null })
  }

  const sendImage = async () => {
    if (!pendingImage) return
    try {
      const blob = await compressImage(pendingImage.blob)
      const ext = blob.type.includes('png') ? 'png' : 'jpg'
      const path = await uploadMedia(roomId, me.id, blob, ext)
      await sendMessage({
        roomId, senderId: me.id, kind: 'image', mediaPath: path,
        blur: imgOpts.blur, expiresSeconds: imgOpts.expires,
      })
      setPendingImage(null)
      load()
    } catch (err) { console.error(err); alert('Could not send photo: ' + (err.message || err)) }
  }

  // ---- Voice recording ----
  const cleanupRecorder = () => {
    clearInterval(recTimer.current)
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try { recorderRef.current.stream?.getTracks?.().forEach((t) => t.stop()) } catch {}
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
      alert('Microphone permission needed for voice notes')
    }
  }

  const togglePause = () => {
    const rec = recorderRef.current
    if (!rec) return
    if (recState === 'recording') { rec.pause(); setRecState('paused') }
    else if (recState === 'paused') { rec.resume(); setRecState('recording') }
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
      await sendMessage({ roomId, senderId: me.id, kind: 'voice', mediaPath: path })
      load()
    } catch (err) { console.error(err); alert('Could not send voice note: ' + (err.message || err)) }
  }

  const discardVoice = () => {
    cleanupRecorder()
    setRecState('idle')
    if (previewUrl) { URL.revokeObjectURL(previewUrl); setPreviewUrl(null) }
  }

  // ---- Message actions ----
  const react = async (msgId, emoji) => {
    setMenuMsg(null); setMenuExpanded(false)
    try { await toggleReaction(msgId, emoji, me.auth_id); load() } catch (e) { console.error(e) }
  }

  const quickHeart = (msg) => react(msg.id, '❤️')

  const onMsgHold = (msg) => {
    clearTimeout(pressTimer.current)
    pressTimer.current = setTimeout(() => { setMenuMsg(msg.id); setMenuExpanded(false) }, 450)
  }
  const onMsgRelease = () => clearTimeout(pressTimer.current)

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
    if (m.media_path) await deleteMedia(m.media_path).catch(() => {})
    await deleteMessage(m.id).catch((e) => console.error(e))
    setMessages((prev) => prev.filter((x) => x.id !== m.id))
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

  const expireNow = async (msg) => {
    if (msg.media_path) await deleteMedia(msg.media_path).catch(() => {})
    await deleteMessage(msg.id).catch(() => {})
    setMessages((prev) => prev.filter((x) => x.id !== msg.id))
  }

  const visible = useMemo(
    () => messages.filter((m) => !isExpired(m) && !hiddenIds.has(m.id)),
    [messages, hiddenIds]
  )
  const pinnedMsgs = useMemo(() => visible.filter((m) => m.pinned), [visible])
  const menuMsgObj = menuMsg ? messages.find((m) => m.id === menuMsg) : null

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

      <div className="chat-list" ref={listRef} onScroll={onListScroll}>
        {visible.length === 0 && <p className="chat-empty">No messages yet — say something sweet 💌</p>}
        {visible.map((m) => {
          const mine = m.sender_id === me.id
          const expired = isExpired(m)
          const sticker = m.kind === 'text' && isOnlyEmoji(m.body || '')
          const isEditing = editing?.id === m.id
          const menuOpen = menuMsg === m.id
          return (
            <div
              key={m.id}
              className={`msg-row ${mine ? 'mine' : 'theirs'}`}
            >
              {!mine && <span className="msg-sender">{partner?.name || 'Partner'}</span>}
              <div
                className={`bubble ${m.kind !== 'text' ? 'media-bubble' : ''} ${expired ? 'expired' : ''} ${sticker ? 'sticker' : ''}`}
                onDoubleClick={() => !expired && quickHeart(m)}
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
                ) : (
                  <MediaMessage msg={m} me={me} onExpire={expireNow} />
                )}
                {m.body && m.kind !== 'text' && <span className="msg-caption">{m.body}</span>}
                <span className="msg-time">
                  {timeOf(m.created_at)}{m.edited ? ' · edited' : ''}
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
              {menuOpen && menuMsgObj && (
                <div className="msg-menu" onClick={(e) => e.stopPropagation()}>
                  <div className="menu-emoji-row">
                    {(menuExpanded ? ALL_REACT : QUICK_REACT).map((e) => (
                      <button key={e} onClick={() => react(m.id, e)}>{e}</button>
                    ))}
                    {!menuExpanded && (
                      <button className="menu-plus" onClick={() => setMenuExpanded(true)}>➕</button>
                    )}
                  </div>
                  <div className="menu-actions">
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
              )}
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

      <div className="chat-input">
        <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => fileRef.current?.click()}>📷</button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={onPickImage}
        />
        <button className={`icon-btn ${showEmoji ? 'active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setShowEmoji((s) => !s)}>😊</button>
        <input
          ref={inputRef}
          className="chat-text"
          placeholder="Message…"
          value={text}
          onChange={(e) => { setText(e.target.value); onTyping() }}
          onKeyDown={(e) => e.key === 'Enter' && sendText()}
        />
        {text.trim() ? (
          <button className="send-btn" onMouseDown={(e) => e.preventDefault()} onClick={sendText}>➤</button>
        ) : (
          <button
            className={`icon-btn mic ${recState === 'recording' ? 'recording' : ''} ${recState === 'paused' ? 'paused' : ''}`}
            onClick={startRecording}
            disabled={recState !== 'idle'}
          >🎤</button>
        )}
      </div>

      {pendingImage && (
        <div className="img-preview-overlay" onClick={() => setPendingImage(null)}>
          <div className="img-preview-card" onClick={(e) => e.stopPropagation()}>
            <img src={pendingImage.url} alt="preview" />
            <div className="img-opts">
              <button className={imgOpts.blur ? 'opt on' : 'opt'} onClick={() => setImgOpts((o) => ({ ...o, blur: !o.blur }))}>
                🔒 Blur until tapped
              </button>
              <button className={imgOpts.expires ? 'opt on' : 'opt'} onClick={() => setImgOpts((o) => ({ ...o, expires: o.expires ? null : 10 }))}>
                ⏳ Burn after 10s view
              </button>
            </div>
            <div className="img-preview-actions">
              <button className="btn ghost" onClick={() => setPendingImage(null)}>Cancel</button>
              <button className="btn primary" onClick={sendImage}>Send</button>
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
