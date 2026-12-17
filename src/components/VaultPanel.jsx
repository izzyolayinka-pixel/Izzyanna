import { useCallback, useEffect, useState } from 'react'
import { fetchVault } from '../lib/game'
import { getMediaUrl } from '../lib/chat'

const KIND_BADGE = {
  yes: '✅ Yes', maybe: '🤔 Maybe', no: '❌ No',
  me: '🙋 Me', partner: '💁 Partner',
  a: 'A', b: 'B', text: null, voice: '🎤 Voice', photo: '📷 Photo',
}

function VaultAnswer({ entry }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    if ((entry.kind === 'voice' || entry.kind === 'photo') && entry.media_path) {
      getMediaUrl(entry.media_path).then(setUrl).catch(() => {})
    }
  }, [entry.kind, entry.media_path])

  if (entry.kind === 'voice') {
    return url ? <audio controls src={url} style={{ width: '100%', height: 30 }} /> : <span className="vault-kind">🎤 Voice note</span>
  }
  if (entry.kind === 'photo') {
    return url ? <img src={url} alt="" className="vault-photo" /> : <span className="vault-kind">📷 Photo</span>
  }
  if (entry.body) return <p className="vault-body">{entry.body}</p>
  const badge = KIND_BADGE[entry.kind]
  return badge ? <span className="answer-badge">{badge}</span> : <span className="vault-kind">{entry.kind}</span>
}

const MODE_LABEL = {
  questions: '❓ Questions', likelier: "⚖️ Who's More Likely",
  confession: '🙊 Never Have I Ever', dilemma: '🤔 Would You Rather',
  truthdare: '🎡 Truth or Dare',
}

export default function VaultPanel({ roomId, onClose }) {
  const [entries, setEntries] = useState([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try { setEntries(await fetchVault(roomId)) } catch (e) { console.error(e) }
    finally { setLoading(false) }
  }, [roomId])

  useEffect(() => { load() }, [load])

  // group consecutive entries that share a question+round (a "round" of answers)
  const groups = []
  for (const e of entries) {
    const key = `${e.question_prompt}|${e.mode}|${e.round}`
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(e)
    else groups.push({ key, items: [e] })
  }

  return (
    <div className="qm-panel vault-panel">
      <div className="qm-head">
        <h3>🗄 Memory Vault</h3>
        <button className="qm-close" onClick={onClose}>✕</button>
      </div>
      {loading && <p className="hint">Loading…</p>}
      {!loading && groups.length === 0 && (
        <p className="hint center-hint">Nothing saved yet — answers get archived here automatically each time a new game starts. 💕</p>
      )}
      <div className="vault-list">
        {groups.map((g, i) => (
          <div className="vault-card" key={i}>
            <div className="vault-meta">
              <span className="q-badge">{MODE_LABEL[g.items[0].mode] || g.items[0].mode || 'Game'}</span>
              {g.items[0].round != null && <span className="q-badge sub">Round {g.items[0].round}</span>}
              <span className="vault-date">
                {g.items[0].created_at ? new Date(g.items[0].created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}
              </span>
            </div>
            {g.items[0].question_prompt && <p className="vault-question">{g.items[0].question_prompt}</p>}
            {g.items.map((e, j) => (
              <div className="vault-answer" key={j}>
                <span className="vault-who">{e.member_name || 'Someone'}</span>
                <VaultAnswer entry={e} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
