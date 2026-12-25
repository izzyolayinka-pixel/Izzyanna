import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchGame, saveGameConfig, startGame, pickNumber, drawAndAnswer,
  submitAnswer, revealGame, nextTurn, endGame, resetDeck, subscribeGame, skipPrompt,
  repickQuestion, fetchRecentQuestions,
} from '../lib/game'
import { uploadMedia, getMediaUrl } from '../lib/chat'
import { sendPulse } from '../lib/db'
import CanvasPanel from './CanvasPanel'
import QuestionManager from './QuestionManager'
import VaultPanel from './VaultPanel'

const MODES = [
  { id: 'questions', label: '❓ Questions', desc: 'Pick a number, answer secretly' },
  { id: 'likelier', label: '⚖️ Who\u2019s More Likely', desc: 'Pick who — then compare', level: 7 },
  { id: 'confession', label: '🙊 Never Have I Ever', desc: 'Confess yes or no', level: 8 },
  { id: 'dilemma', label: '🤔 Would You Rather', desc: 'Choose — then reveal', level: 9 },
  { id: 'truthdare', label: '🎡 Truth or Dare', desc: 'Spin — answer or do it', levels: [10, 11] },
  { id: 'canvas', label: '🎨 Draw Together', desc: 'Shared canvas — draw live' },
]

const LEVEL_LABELS = { 1: 'Playful', 2: 'Deep', 3: 'Flirty', 4: 'After Hours' }
const ACTION_HINT = { text: '💬 Type your answer', voice: '🎤 Record your answer', photo: '📷 Send a photo answer' }

const YES_NO = { yes: '✅ Yes', maybe: '🤔 Maybe', no: '❌ No' }

function parseDilemma(prompt) {
  const m = (prompt || '').match(/would you rather\s+(.+)\s+or\s+(.+?)\??\s*$/i)
  if (!m) return null
  return [m[1].trim(), m[2].trim()]
}

function fmtTime(s) {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

async function compressImage(file) {
  try {
    const bmp = await createImageBitmap(file)
    const max = 1600
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bmp.width * scale)
    canvas.height = Math.round(bmp.height * scale)
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close?.()
    return await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85))
  } catch {
    return file
  }
}

// Short text preview of an answer for the reply-to-chat popup
function answerPreview(answer) {
  if (!answer) return ''
  if (answer.kind === 'text') return (answer.body || '').slice(0, 120)
  const label = { voice: '🎤 Voice note', photo: '📷 Photo', yes: '✅ Yes', maybe: '🤔 Maybe', no: '❌ No', me: '🙋 Themselves', partner: '💁 The other one', a: 'Option A', b: 'Option B' }[answer.kind] || answer.kind
  return answer.body ? `${label} — ${answer.body.slice(0, 80)}` : label
}

// Renders one revealed answer (text / voice / photo / choice buttons)
// perspective: 'self' for your card, 'other' for partner's (flips me/partner labels)
function AnswerView({ answer, label, perspective = 'self', dilemmaOpts = null, onReply = null }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if (!answer?.media_path) return
    let dead = false
    getMediaUrl(answer.media_path).then((u) => !dead && setUrl(u)).catch(() => {})
    return () => { dead = true }
  }, [answer?.media_path])

  if (!answer) {
    return (
      <div className="answer-card">
        <span className="answer-who">{label}</span>
        <p className="answer-pending">still thinking… 🤫</p>
      </div>
    )
  }

  let body
  if (answer.kind === 'voice') {
    body = url ? <audio controls src={url} style={{ width: '100%', height: 34 }} /> : <p className="answer-pending">loading…</p>
  } else if (answer.kind === 'photo') {
    body = url ? <img src={url} alt="answer" className="answer-photo" /> : <p className="answer-pending">loading…</p>
  } else if (answer.kind === 'yes' || answer.kind === 'maybe' || answer.kind === 'no') {
    body = <span className="answer-badge">{YES_NO[answer.kind]}</span>
  } else if (answer.kind === 'me' || answer.kind === 'partner') {
    const pickedSelf = perspective === 'self' ? answer.kind === 'me' : answer.kind === 'partner'
    body = <span className="answer-badge">{pickedSelf ? '🙋 Themselves' : '💁 The other one'}</span>
  } else if (answer.kind === 'a' || answer.kind === 'b') {
    const opt = dilemmaOpts ? dilemmaOpts[answer.kind === 'a' ? 0 : 1] : null
    body = <span className="answer-badge">{opt ? `${answer.kind.toUpperCase()} · ${opt}` : `Option ${answer.kind.toUpperCase()}`}</span>
  } else {
    body = <p className="answer-text">{answer.body}</p>
  }

  return (
    <div className="answer-card">
      <span className="answer-who">{label}</span>
      {body}
      {answer.body && (answer.kind === 'voice' || answer.kind === 'photo') && (
        <p className="answer-caption">{answer.body}</p>
      )}
      {answer.edited && <span className="edited-tag">edited</span>}
      {onReply && (
        <button
          className="answer-reply-btn"
          onClick={() => onReply({ who: label, text: answerPreview(answer) })}
        >
          💬 Reply in chat
        </button>
      )}
    </div>
  )
}

export default function GamePanel({ roomId, me, partner, onReplyToChat = null }) {
  const [game, setGame] = useState({ state: null, question: null, answers: [] })
  const [mode, setMode] = useState('questions')
  const [levels, setLevels] = useState([1, 2, 3, 4])
  const [busy, setBusy] = useState(false)
  const [inputMode, setInputMode] = useState('auto') // auto | text | voice | photo
  const [text, setText] = useState('')
  const [miniText, setMiniText] = useState('')
  const [note, setNote] = useState('')
  const [recState, setRecState] = useState('idle') // idle | recording | sending
  const [recSecs, setRecSecs] = useState(0)
  const [justAnswered, setJustAnswered] = useState(false)
  const [showManager, setShowManager] = useState(false)
  const [showVault, setShowVault] = useState(false)
  const [calling, setCalling] = useState(false)
  const [editAnswer, setEditAnswer] = useState(false)
  const [editText, setEditText] = useState('')
  const [tdFilter, setTdFilter] = useState('mix') // 'mix' | 'truth' | 'dare' — Truth or Dare only
  const [showRecent, setShowRecent] = useState(false)
  const [recentQs, setRecentQs] = useState([])
  const [previewQ, setPreviewQ] = useState(null)

  const recRef = useRef(null)
  const chunksRef = useRef([])
  const recTimer = useRef(null)
  const fileRef = useRef(null)

  const { state, question, answers } = game
  // Once a game is running, the mode comes from the DB — not local state —
  // so both phones always show the same game.
  const gmode = state?.mode || mode
  const phase = state?.phase || 'lobby'
  const myAnswer = answers.find((a) => a.member_id === me.id)
  const theirAnswer = answers.find((a) => a.member_id !== me.id)
  const isPicker = state?.picker_id === me.id
  const partnerName = partner?.name || 'Partner'

  const load = useCallback(async () => {
    try { setGame(await fetchGame(roomId)) } catch (e) { console.error(e) }
  }, [roomId])

  useEffect(() => {
    load()
    const unsub = subscribeGame(roomId, load)
    const poll = setInterval(load, 30_000) // realtime safety net
    // resync whenever the app/tab regains focus (mobile realtime can drop silently)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      unsub(); clearInterval(poll)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [roomId, load])

  // Clear answer drafts whenever a new round/question begins
  useEffect(() => {
    setText(''); setMiniText(''); setNote(''); setJustAnswered(false)
  }, [state?.round, state?.question_id])

  // Question manager / vault panels: tap anywhere outside dismisses them
  const panelOpen = showManager || showVault
  useEffect(() => {
    if (!panelOpen) return
    const close = (e) => {
      const t = e.target
      if (t.closest?.('.qm-panel') || t.closest?.('.lobby-extra')) return
      setShowManager(false); setShowVault(false)
    }
    const t = setTimeout(() => document.addEventListener('pointerdown', close), 50)
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', close) }
  }, [panelOpen])

  // Auto-reveal for mini-games once both players have answered.
  // Questions mode reveals manually — the asker controls the moment.
  useEffect(() => {
    if (phase === 'answering' && gmode !== 'questions' && state && answers.length >= 2) {
      revealGame(roomId).catch((e) => console.error(e))
    }
  }, [phase, gmode, answers.length, state, roomId])

  // ---- Config ----
  const pickMode = (m) => {
    setMode(m.id)
    if (m.level) {
      setLevels([m.level])
    } else if (m.levels) {
      setLevels(m.levels)
    } else if (m.id === 'questions') {
      // Questions mode only draws levels 1–4 — drop any mini-game level left over
      setLevels((prev) => {
        const kept = prev.filter((l) => l >= 1 && l <= 4)
        return kept.length ? kept : [1, 2, 3, 4]
      })
    }
  }
  const toggleLevel = (l) => {
    setLevels((prev) => (prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l]))
  }

  // "Call your lover" — pings partner's Games tab (and their phone via push)
  const callLover = async () => {
    setCalling(true)
    try {
      await sendPulse(roomId, me.id, 'game')
      navigator.vibrate?.(80)
    } catch (e) { console.error(e) } finally {
      setTimeout(() => setCalling(false), 800)
    }
  }

  // Reply-to-chat from a revealed answer: jumps to chat with the answer as quote
  const replyToChat = (target) => {
    if (onReplyToChat) onReplyToChat(target) // { who, text }
  }

  const effectiveLevels = () => {
    const m = MODES.find((x) => x.id === mode)
    if (m?.level) return [m.level]
    if (mode === 'truthdare') {
      // level 10 = truths, level 11 = dares
      if (tdFilter === 'truth') return [10]
      if (tdFilter === 'dare') return [11]
      return [10, 11]
    }
    if (m?.levels) return m.levels
    // Questions mode: never let mini-game levels (6+) leak into the draw
    const lv = levels.filter((l) => l >= 1 && l <= 4)
    return lv.length ? lv : [1, 2, 3, 4]
  }

  const handleStart = async () => {
    if (mode === 'canvas') return // canvas needs no game state — it's always live
    setBusy(true)
    try {
      const lv = effectiveLevels()
      if (mode === 'questions' && lv.length === 0) { alert('Pick at least one level'); return }
      await saveGameConfig(roomId, { mode, levels: lv })
      await startGame(roomId, me.id)
      await load()
    } catch (e) { alert('Could not start: ' + (e.message || e)) } finally { setBusy(false) }
  }

  const handleEnd = async () => {
    if (!window.confirm('End this game? You can start a new one anytime.')) return
    try { await endGame(roomId); await load() } catch (e) { console.error(e) }
  }

  const handleResetDeck = async () => {
    if (!window.confirm('Reset the played-question history? Every question becomes drawable again.')) return
    try { await resetDeck(roomId); alert('Deck reset ✓') } catch (e) { alert(e.message || e) }
  }

  // Levels actually used for drawing — sanitized against the running mode so a
  // stale config can never pull mini-game questions into Questions mode.
  const drawLevels = () => {
    const m = MODES.find((x) => x.id === gmode)
    if (m?.level) return [m.level]
    if (m?.levels) {
      // respect the saved config (e.g. truths-only) but never leave the mode's levels
      const saved = (state?.levels || []).filter((l) => m.levels.includes(l))
      return saved.length ? saved : m.levels
    }
    const lv = (state?.levels || []).filter((l) => l >= 1 && l <= 4)
    return lv.length ? lv : [1, 2, 3, 4]
  }

  // ---- Drawing ----
  const handlePickNumber = async (n) => {
    if (busy) return
    setBusy(true)
    try { await pickNumber(roomId, n, drawLevels(), me.id); await load() }
    catch (e) {
      if (e.message !== 'not-your-turn') alert('Draw failed: ' + (e.message || e))
      await load() // someone else moved first — resync silently
    } finally { setBusy(false) }
  }

  const handleDraw = async () => {
    if (busy) return
    setBusy(true)
    try { await drawAndAnswer(roomId, drawLevels(), me.id); await load() }
    catch (e) {
      if (e.message !== 'not-your-turn') alert('Draw failed: ' + (e.message || e))
      await load()
    } finally { setBusy(false) }
  }

  // ---- Answering ----
  const effInput = inputMode === 'auto'
    ? (question?.action_type === 'voice' ? 'voice' : question?.action_type === 'photo' ? 'photo' : 'text')
    : inputMode

  const doSubmit = async ({ kind, body = null, mediaPath = null }) => {
    await submitAnswer(roomId, state.round, me.id, { kind, body, mediaPath, questionId: state.question_id })
    setJustAnswered(true)
    setTimeout(() => setJustAnswered(false), 2500)
    await load()
  }

  const sendText = async () => {
    const body = text.trim()
    if (!body) return
    setText('')
    try { await doSubmit({ kind: 'text', body }) } catch (e) { alert('Answer failed: ' + (e.message || e)); setText(body) }
  }

  const sendChoice = async (kind) => {
    try { await doSubmit({ kind }) } catch (e) { alert('Answer failed: ' + (e.message || e)) }
  }

  const sendNote = async (kind) => {
    try { await doSubmit({ kind, body: note.trim() || null }) } catch (e) { alert('Answer failed: ' + (e.message || e)) }
  }

  // Mini-games: free-text answer — tap a button for quick, or type your own
  const sendMiniText = async () => {
    const body = miniText.trim()
    if (!body) return
    setMiniText('')
    try { await doSubmit({ kind: 'text', body }) } catch (e) { alert('Answer failed: ' + (e.message || e)); setMiniText(body) }
  }

  // Edit a previously submitted text answer (marks it "edited")
  const saveEditAnswer = async () => {
    const body = editText.trim()
    setEditAnswer(false)
    if (!body || body === (myAnswer?.body || '')) return
    try { await doSubmit({ kind: 'text', body }) } catch (e) { alert('Edit failed: ' + (e.message || e)) }
  }

  // voice recording — tap to start, tap again to stop & send
  const toggleRec = async () => {
    if (recState === 'recording') {
      try { recRef.current?.stop() } catch {}
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      chunksRef.current = []
      rec.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data)
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        clearInterval(recTimer.current)
        setRecState('sending')
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
        chunksRef.current = []
        try {
          const path = await uploadMedia(roomId, me.id, blob, 'webm')
          await doSubmit({ kind: 'voice', mediaPath: path })
        } catch (e) {
          alert('Voice answer failed: ' + (e.message || e))
        } finally {
          setRecState('idle')
        }
      }
      recRef.current = rec
      rec.start()
      setRecSecs(0)
      recTimer.current = setInterval(() => setRecSecs((s) => s + 1), 1000)
      setRecState('recording')
    } catch {
      alert('Microphone permission needed for voice answers')
    }
  }

  useEffect(() => () => {
    clearInterval(recTimer.current)
    try { recRef.current?.stream?.getTracks?.().forEach((t) => t.stop()) } catch {}
  }, [])

  // photo answer — camera capture
  const onPickPhoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const blob = await compressImage(file)
      const path = await uploadMedia(roomId, me.id, blob, 'jpg')
      await doSubmit({ kind: 'photo', mediaPath: path })
    } catch (err) {
      alert('Photo answer failed: ' + (err.message || err))
    }
  }

  // Skip the drawn prompt — free: returns to deck, same turn continues
  const handleSkip = async () => {
    try { await skipPrompt(roomId, me.id); await load() }
    catch (e) {
      if (e.message !== 'not-your-turn') alert('Skip failed: ' + (e.message || e))
      await load()
    }
  }

  const handleReveal = async () => {
    // questions mode: only the answerer's (non-picker's) answer is required;
    // the asker's answer is optional and never blocks the reveal.
    // mini-games still need both answers.
    const answererId = partner ? (isPicker ? partner.id : me.id) : me.id
    const answererHas = answers.some((a) => a.member_id === answererId)
    const pending = gmode === 'questions' ? !answererHas : (!myAnswer || !theirAnswer)
    if (pending && !window.confirm('Reveal now? The required answer is not in yet.')) return
    try { await revealGame(roomId); await load() } catch (e) { await load() }
  }

  const handleNext = async () => {
    // Guard against accidental taps wiping the revealed answers from view
    if (!window.confirm('Move to the next turn? The revealed answers will be cleared from view.')) return
    const nextPicker = partner?.id || me.id
    try { await nextTurn(roomId, nextPicker); await load() } catch (e) { await load() }
  }

  // ---- Recently played questions: preview + pick-again ----
  useEffect(() => {
    if (phase !== 'picking' || !showRecent || recentQs.length) return
    fetchRecentQuestions(roomId).then(setRecentQs).catch(() => setRecentQs([]))
  }, [phase, showRecent, recentQs.length, roomId])

  const handleRepick = async (q) => {
    setPreviewQ(null)
    try { await repickQuestion(roomId, q.id, me.id); await load() }
    catch (e) {
      if (e.message !== 'not-your-turn') alert('Could not pick that question: ' + (e.message || e))
      await load()
    }
  }

  // ================= RENDER =================

  // ---- LOBBY ----
  if (phase === 'lobby' || !state) {
    return (
      <div className="game-panel">
        <h2 className="game-title">🎲 Games</h2>
        <p className="hint">Pick a game — we both answer secretly, then reveal together.</p>

        <div className="mode-grid">
          {MODES.map((m) => (
            <button
              key={m.id}
              className={`mode-card ${mode === m.id ? 'on' : ''}`}
              onClick={() => pickMode(m)}
            >
              <span className="mode-label">{m.label}</span>
              <span className="mode-desc">{m.desc}</span>
            </button>
          ))}
        </div>

        {mode === 'truthdare' && (
          <div className="level-chips">
            {[
              ['mix', '🎲 Mix'],
              ['truth', '💬 Truths only'],
              ['dare', '😈 Dares only'],
            ].map(([f, label]) => (
              <button
                key={f}
                className={`level-chip ${tdFilter === f ? 'on' : ''}`}
                onClick={() => setTdFilter(f)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {mode === 'questions' && (
          <div className="level-chips">
            {[1, 2, 3, 4].map((l) => (
              <button
                key={l}
                className={`level-chip ${levels.includes(l) ? 'on' : ''}`}
                onClick={() => toggleLevel(l)}
              >
                {l} · {LEVEL_LABELS[l]}
              </button>
            ))}
          </div>
        )}

        {mode === 'canvas' ? (
          <CanvasPanel roomId={roomId} me={me} partner={partner} />
        ) : (
          <>
            <button className="btn primary game-start" onClick={handleStart} disabled={busy}>
              {busy ? 'Starting…' : '▶ Start Game'}
            </button>
            <button className="btn ghost game-reset" onClick={handleResetDeck}>🔀 Reset question deck</button>
          </>
        )}

        <div className="lobby-extra">
          <button className="btn ghost" onClick={callLover} disabled={calling}>
            {calling ? '📳 Calling…' : '📳 Call them to play'}
          </button>
          <button className="btn ghost" onClick={() => setShowManager((v) => !v)}>📝 Add questions</button>
          <button className="btn ghost" onClick={() => setShowVault((v) => !v)}>🗄 Memory Vault</button>
        </div>

        {showManager && <QuestionManager onClose={() => setShowManager(false)} />}
        {showVault && <VaultPanel roomId={roomId} onClose={() => setShowVault(false)} />}
      </div>
    )
  }

  const dilemmaOpts = gmode === 'dilemma' && question ? parseDilemma(question.prompt) : null

  // ---- PICKING ----
  if (phase === 'picking') {
    return (
      <div className="game-panel">
        <div className="game-status">
          <span className="round-tag">Round {state.round}</span>
          <span className="turn-tag">{isPicker ? 'Your turn to draw' : `${partnerName} is drawing…`}</span>
        </div>

        {isPicker ? (
          gmode === 'questions' ? (
            <>
              <p className="hint center-hint">Pick a number — it holds our question 💫</p>
              <div className="number-grid">
                {Array.from({ length: 50 }, (_, i) => i + 1).map((n) => {
                  const used = (state.used_numbers || []).includes(n)
                  return (
                    <button
                      key={n}
                      className={`num-key ${used ? 'used' : ''}`}
                      disabled={used || busy}
                      onClick={() => handlePickNumber(n)}
                    >{n}</button>
                  )
                })}
              </div>
            </>
          ) : (
            <button className="btn primary game-draw" onClick={handleDraw} disabled={busy}>
              {busy ? 'Drawing…' : '🎲 Draw a prompt'}
            </button>
          )
        ) : (
          <div className="waiting-card">
            <div className="pulse-dot" />
            <p>{partnerName} is choosing…</p>
          </div>
        )}

        {/* Questions already played — tap to preview, pick-again for the drawer */}
        <div className="recent-wrap">
          <button className="btn ghost" onClick={() => setShowRecent((s) => !s)}>
            {showRecent ? '▾ Hide played questions' : '🗂 Questions already played'}
          </button>
          {showRecent && (
            <div className="recent-list">
              {recentQs.length === 0 && <p className="hint center-hint">Nothing played yet this game</p>}
              {recentQs.map((q) => (
                <button key={q.id} className="recent-item" onClick={() => setPreviewQ(q)}>
                  <span className="recent-cat">{q.category}{q.level ? ` · Lv${q.level}` : ''}</span>
                  <span className="recent-prompt">{q.prompt}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <button className="btn ghost game-end" onClick={handleEnd}>End game</button>

        {/* Question preview popup — tap outside to close */}
        {previewQ && (
          <div className="q-preview-overlay" onClick={() => setPreviewQ(null)}>
            <div className="q-preview-card" onClick={(e) => e.stopPropagation()}>
              <div className="q-meta">
                <span className="q-badge">{previewQ.category}</span>
                <span className="q-badge sub">{previewQ.subcategory?.replace(/_/g, ' ')}</span>
              </div>
              <p className="q-prompt">{previewQ.prompt}</p>
              {isPicker ? (
                <button className="btn primary" onClick={() => handleRepick(previewQ)}>🔁 Pick it again</button>
              ) : (
                <p className="hint center-hint">{partnerName} is drawing — only they can pick it again</p>
              )}
              <button className="btn ghost" onClick={() => setPreviewQ(null)}>Close</button>
            </div>
          </div>
        )}
      </div>
    )
  }

  // ---- ANSWERING ----
  if (phase === 'answering') {
    // Questions mode: BOTH may answer, but only the answerer's (non-picker's)
    // answer is required to reveal — the asker's is optional commentary.
    const answererId = partner ? (isPicker ? partner.id : me.id) : me.id
    const answererHas = answers.some((a) => a.member_id === answererId)

    return (
      <div className="game-panel">
        <div className="game-status">
          <span className="round-tag">Round {state.round}</span>
          <span className="turn-tag">
            {gmode === 'questions'
              ? (isPicker ? 'You asked — answer too if you like (optional)' : 'Answer secretly 🤫')
              : 'Answer secretly 🤫'}
          </span>
        </div>

        {question && (
          <div className="question-card">
            <div className="q-meta">
              <span className="q-badge">{question.category}</span>
              <span className="q-badge sub">{question.subcategory?.replace(/_/g, ' ')}</span>
            </div>
            <p className="q-prompt">{question.prompt}</p>
            {gmode === 'questions' && <p className="q-hint">{ACTION_HINT[question.action_type] || ACTION_HINT.text}</p>}
            {gmode === 'dilemma' && dilemmaOpts && (
              <div className="dilemma-opts">
                <span className="dilemma-opt">A · {dilemmaOpts[0]}</span>
                <span className="dilemma-opt">B · {dilemmaOpts[1]}</span>
              </div>
            )}
          </div>
        )}

        {/* secret answer status — both players, questions mode included */}
        <div className="secret-row">
          <span className={myAnswer ? 'secret on' : 'secret'}>You {myAnswer ? '✓ locked in' : '— unanswered'}</span>
          <span className={theirAnswer ? 'secret on' : 'secret'}>{partnerName} {theirAnswer ? '✓ locked in' : '— unanswered'}</span>
        </div>
        {gmode === 'questions' && (
          <p className="hint center-hint">
            {isPicker
              ? `Only ${partnerName}'s answer is needed to reveal — yours is optional`
              : 'Only YOUR answer is needed to reveal — theirs is optional'}
          </p>
        )}

        {/* answer inputs per mode */}
        {gmode === 'questions' ? (
          <div className="answer-inputs">
            <div className="input-mode-row">
              {[['text', '💬'], ['voice', '🎤'], ['photo', '📷']].map(([k, icon]) => (
                <button
                  key={k}
                  className={`mode-btn ${effInput === k ? 'on' : ''}`}
                  onClick={() => { setInputMode(k); if (k === 'photo') fileRef.current?.click() }}
                >{icon}</button>
              ))}
            </div>

            {effInput === 'text' && (
              <div className="text-answer">
                <textarea
                  className="input answer-textarea"
                  placeholder="Your secret answer…"
                  rows={3}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <button className="btn primary" onClick={sendText} disabled={!text.trim()}>Lock it in 🔒</button>
              </div>
            )}

            {effInput === 'voice' && (
              <button
                className={`btn ${recState === 'recording' ? 'danger-rec' : 'primary'} game-mic`}
                onClick={toggleRec}
                disabled={recState === 'sending'}
              >
                {recState === 'recording' ? `⏺ ${fmtTime(recSecs)} — tap to send` :
                 recState === 'sending' ? 'Sending…' : '🎤 Tap to record your answer'}
              </button>
            )}

            {effInput === 'photo' && (
              <button className="btn primary" onClick={() => fileRef.current?.click()}>
                📷 Take / pick a photo answer
              </button>
            )}
            <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={onPickPhoto} />
          </div>
        ) : gmode === 'likelier' ? (
          <div className="choice-row two">
            <button className={`choice-btn ${myAnswer?.kind === 'me' ? 'on' : ''}`} onClick={() => sendChoice('me')}>
              🙋 {me.name || 'Me'}
            </button>
            <button className={`choice-btn ${myAnswer?.kind === 'partner' ? 'on' : ''}`} onClick={() => sendChoice('partner')}>
              💁 {partnerName}
            </button>
          </div>
        ) : gmode === 'confession' ? (
          <div className="confess-box">
            <div className="choice-row two">
              <button className={`choice-btn ${myAnswer?.kind === 'yes' ? 'on' : ''}`} onClick={() => sendNote('yes')}>🙋 I've done it</button>
              <button className={`choice-btn ${myAnswer?.kind === 'no' ? 'on' : ''}`} onClick={() => sendNote('no')}>🙅 Never</button>
            </div>
            <input
              className="input"
              placeholder="Optional: add a short note…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            {myAnswer && note.trim() && (
              <button className="btn ghost" onClick={() => sendNote(myAnswer.kind)}>Update note</button>
            )}
          </div>
        ) : gmode === 'dilemma' && dilemmaOpts ? (
          <div className="choice-col">
            <button className={`choice-btn wide ${myAnswer?.kind === 'a' ? 'on' : ''}`} onClick={() => sendChoice('a')}>
              A · {dilemmaOpts[0]}
            </button>
            <button className={`choice-btn wide ${myAnswer?.kind === 'b' ? 'on' : ''}`} onClick={() => sendChoice('b')}>
              B · {dilemmaOpts[1]}
            </button>
          </div>
        ) : null}

        {/* free-text answer for mini-games — buttons for quick, typing for more */}
        {gmode !== 'questions' && (
          <div className="text-answer mini-text-answer">
            <input
              className="input"
              placeholder="…or type your own answer"
              value={miniText}
              onChange={(e) => setMiniText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') sendMiniText() }}
            />
            <button className="btn ghost" onClick={sendMiniText} disabled={!miniText.trim()}>
              Lock it in 🔒
            </button>
          </div>
        )}

        {/* edit your own text answer before reveal */}
        {myAnswer?.kind === 'text' && !editAnswer && (
          <button
            className="btn ghost edit-answer-btn"
            onClick={() => { setEditText(myAnswer.body || ''); setEditAnswer(true) }}
          >✏️ Edit answer{myAnswer.edited ? ' (edited)' : ''}</button>
        )}
        {editAnswer && (
          <div className="text-answer">
            <textarea
              className="input answer-textarea"
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              rows={3}
              autoFocus
            />
            <div className="edit-actions-row">
              <button className="btn primary" onClick={saveEditAnswer} disabled={!editText.trim()}>Save</button>
              <button className="btn ghost" onClick={() => setEditAnswer(false)}>Cancel</button>
            </div>
          </div>
        )}

        {justAnswered && gmode !== 'questions' && (
          <p className="answer-saved">✓ Answer locked in — waiting for {partnerName}…</p>
        )}

        <div className="game-actions">
          <button className="btn primary" onClick={handleReveal} disabled={gmode !== 'questions' && (!myAnswer || !theirAnswer)}>
            👀 Reveal{gmode === 'questions' && !answererHas ? ' (waiting…)' : ''}
          </button>
          {isPicker && (
            <button className="btn ghost" onClick={handleSkip}>⏭ Skip</button>
          )}
          <button className="btn ghost game-end" onClick={handleEnd}>End</button>
        </div>
      </div>
    )
  }

  // ---- REVEALED ----
  // Questions mode: only the non-picker answered — show their single answer
  const answererMemberId = partner ? (isPicker ? partner.id : me.id) : me.id
  const answererAnswer = gmode === 'questions'
    ? answers.find((a) => a.member_id === answererMemberId) || null
    : null
  const askerAnswered = gmode === 'questions'
    ? answers.some((a) => a.member_id !== answererMemberId)
    : false
  const answererName = partner ? (isPicker ? partnerName : (me.name || 'You')) : 'You'

  return (
    <div className="game-panel">
      <div className="game-status">
        <span className="round-tag">Round {state.round}</span>
        <span className="turn-tag">Revealed 💥</span>
      </div>

      {question && (
        <div className="question-card revealed">
          <p className="q-prompt">{question.prompt}</p>
          {gmode === 'questions' && (
            <p className="q-hint">Asked by {isPicker ? (me.name || 'you') : partnerName} → answered by {answererName}</p>
          )}
        </div>
      )}

      {gmode === 'questions' && !askerAnswered ? (
        <div className="answers-grid single">
          <AnswerView answer={answererAnswer} label={answererName} perspective="self" dilemmaOpts={dilemmaOpts} onReply={onReplyToChat ? replyToChat : null} />
        </div>
      ) : (
        <>
          <div className="answers-grid">
            <AnswerView answer={myAnswer} label="You" perspective="self" dilemmaOpts={dilemmaOpts} onReply={onReplyToChat ? replyToChat : null} />
            <AnswerView answer={theirAnswer} label={partnerName} perspective="other" dilemmaOpts={dilemmaOpts} onReply={onReplyToChat ? replyToChat : null} />
          </div>
        </>
      )}

      <div className="game-actions">
        <button className="btn primary" onClick={handleNext}>Next turn ➜</button>
        <button className="btn ghost game-end" onClick={handleEnd}>End game</button>
      </div>
    </div>
  )
}
