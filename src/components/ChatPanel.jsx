import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchMessages, sendMessage, deleteMessage, markViewed, setExpiresAt,
  toggleReaction, uploadMedia, getMediaUrl, deleteMedia,
  subscribeMessages, typingChannel,
} from '../lib/chat'

const QUICK_EMOJI = ['❤️', '😘', '🔥', '😂', '🥵', '😍', '😏', '🥺', '😈', '💋', '🤭', '😳', '💕', '😮‍💨', '🫦', '✨']
const REACTION_EMOJI = ['❤️', '🔥', '😂', '🥵', '😍', '😏', '🥺', '😈']

function timeOf(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function isExpired(msg) {
  return msg.expires_at && new Date(msg.expires_at).getTime() <= Date.now()
}

// ---- Single media message (image or voice) ----
function MediaMessage({ msg, me, partnerName, onExpire }) {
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

  // countdown once expires_at is set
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
    if (needsBlur) {
      setRevealed(true)
      if (!msg.viewed_at && msg.expires_seconds) {
        await markViewed(msg.id)
        await setExpiresAt(msg.id, msg.expires_seconds)
      } else if (!msg.viewed_at) {
        await markViewed(msg.id)
      }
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
      {needsBlur && <div className="blur-overlay"><span>🔒 tap and hold to reveal</span></div>}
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
  const [reactBar, setReactBar] = useState(null) // message id
  const [recording, setRecording] = useState(false)
  const [recSeconds, setRecSeconds] = useState(0)
  const [pendingImage, setPendingImage] = useState(null) // {url, blob, name}
  const [imgOpts, setImgOpts] = useState({ blur: false, expires: null })

  const listRef = useRef(null)
  const fileRef = useRef(null)
  const recorderRef = useRef(null)
  const recChunks = useRef([])
  const recTimer = useRef(null)
  const typingChannelRef = useRef(null)
  const typingSentAt = useRef(0)
  const pressTimer = useRef(null)

  const load = useCallback(async () => {
    try {
      const rows = await fetchMessages(roomId)
      setMessages(rows)
    } catch (e) { console.error(e) }
  }, [roomId])

  useEffect(() => {
    load()
    const unsub = subscribeMessages(roomId, load)

    // typing broadcast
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

  // expiry sweeper: delete messages + media whose expires_at passed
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

  // autoscroll
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages.length, partnerTyping])

  const notifyIncoming = useCallback(() => {
    onIncomingMessage?.()
  }, [onIncomingMessage])

  const sendText = async () => {
    const body = text.trim()
    if (!body) return
    setText('')
    setShowEmoji(false)
    try {
      await sendMessage({ roomId, senderId: me.id, kind: 'text', body })
      load()
    } catch (e) { console.error(e); alert('Send failed: ' + (e.message || e)); setText(body) }
  }

  const onTyping = () => {
    const now = Date.now()
    if (now - typingSentAt.current > 1500 && typingChannelRef.current) {
      typingSentAt.current = now
      typingChannelRef.current.send({ type: 'broadcast', event: 'typing', payload: {} })
    }
  }

  const insertEmoji = (e) => {
    setText((t) => t + e)
  }

  // ---- Photo ----
  const onPickImage = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const url = URL.createObjectURL(file)
    setPendingImage({ url, blob: file, name: file.name })
    setImgOpts({ blur: false, expires: null })
  }

  const sendImage = async () => {
    if (!pendingImage) return
    try {
      // compress: max 1600px, jpeg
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

  // ---- Voice ----
  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      recChunks.current = []
      rec.ondataavailable = (e) => e.data.size && recChunks.current.push(e.data)
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        clearInterval(recTimer.current)
        setRecording(false)
        const blob = new Blob(recChunks.current, { type: rec.mimeType || 'audio/webm' })
        if (blob.size < 500) return
        try {
          const path = await uploadMedia(roomId, me.id, blob, 'webm')
          await sendMessage({ roomId, senderId: me.id, kind: 'voice', mediaPath: path })
          load()
        } catch (err) { console.error(err) }
      }
      recorderRef.current = rec
      rec.start()
      setRecording(true)
      setRecSeconds(0)
      recTimer.current = setInterval(() => setRecSeconds((s) => s + 1), 1000)
    } catch (err) {
      console.error('mic denied', err)
      alert('Microphone permission needed for voice notes')
    }
  }

  const stopRecording = () => recorderRef.current?.state !== 'inactive' && recorderRef.current?.stop()

  // ---- Reactions (long-press / right-click) ----
  const onMsgHold = (msg) => {
    clearTimeout(pressTimer.current)
    pressTimer.current = setTimeout(() => setReactBar(msg.id), 450)
  }
  const onMsgRelease = () => clearTimeout(pressTimer.current)

  const react = async (msgId, emoji) => {
    setReactBar(null)
    try { await toggleReaction(msgId, emoji, me.auth_id); load() } catch (e) { console.error(e) }
  }

  const expireNow = async (msg) => {
    if (msg.media_path) await deleteMedia(msg.media_path).catch(() => {})
    await deleteMessage(msg.id).catch(() => {})
    setMessages((prev) => prev.filter((x) => x.id !== msg.id))
  }

  const visible = useMemo(() => messages.filter((m) => !isExpired(m)), [messages])

  return (
    <div className="chat-panel">
      <div className="chat-list" ref={listRef}>
        {visible.length === 0 && <p className="chat-empty">No messages yet — say something sweet 💌</p>}
        {visible.map((m) => {
          const mine = m.sender_id === me.id
          const expired = isExpired(m)
          return (
            <div
              key={m.id}
              className={`msg-row ${mine ? 'mine' : 'theirs'}`}
              onContextMenu={(e) => { e.preventDefault(); setReactBar(m.id) }}
              onTouchStart={() => onMsgHold(m)}
              onTouchEnd={onMsgRelease}
              onTouchMove={onMsgRelease}
              onMouseDown={() => onMsgHold(m)}
              onMouseUp={onMsgRelease}
              onMouseLeave={onMsgRelease}
            >
              {!mine && <span className="msg-sender">{partner?.name || 'Partner'}</span>}
              <div className={`bubble ${m.kind !== 'text' ? 'media-bubble' : ''} ${expired ? 'expired' : ''}`}>
                {expired ? (
                  <span className="expired-tag">⏳ expired</span>
                ) : m.kind === 'text' ? (
                  <span className="msg-text">{m.body}</span>
                ) : (
                  <MediaMessage msg={m} me={me} partnerName={partner?.name} onExpire={expireNow} />
                )}
                {m.body && m.kind !== 'text' && <span className="msg-caption">{m.body}</span>}
                <span className="msg-time">{timeOf(m.created_at)}</span>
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
              {reactBar === m.id && (
                <div className="react-bar" onClick={(e) => e.stopPropagation()}>
                  {REACTION_EMOJI.map((e) => (
                    <button key={e} onClick={() => react(m.id, e)}>{e}</button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
        {partnerTyping && <div className="typing-line">{partner?.name || 'Partner'} is typing…</div>}
      </div>

      {showEmoji && (
        <div className="emoji-row">
          {QUICK_EMOJI.map((e) => (
            <button key={e} onClick={() => insertEmoji(e)}>{e}</button>
          ))}
        </div>
      )}

      {recording && (
        <div className="rec-bar">
          <span className="rec-dot" /> Recording… {recSeconds}s
          <button className="rec-cancel" onClick={stopRecording}>Send</button>
        </div>
      )}

      <div className="chat-input">
        <button className="icon-btn" onClick={() => fileRef.current?.click()}>📷</button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={onPickImage}
        />
        <button className={`icon-btn ${showEmoji ? 'active' : ''}`} onClick={() => setShowEmoji((s) => !s)}>😊</button>
        <input
          className="chat-text"
          placeholder="Message…"
          value={text}
          onChange={(e) => { setText(e.target.value); onTyping() }}
          onKeyDown={(e) => e.key === 'Enter' && sendText()}
        />
        {text.trim() ? (
          <button className="send-btn" onClick={sendText}>➤</button>
        ) : (
          <button
            className={`icon-btn mic ${recording ? 'recording' : ''}`}
            onPointerDown={startRecording}
            onPointerUp={stopRecording}
            onPointerLeave={stopRecording}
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

// compress images to max 1600px jpeg-ish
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
