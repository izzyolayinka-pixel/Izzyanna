import { useState } from 'react'
import { addQuestions } from '../lib/game'

const LEVELS = [
  [1, 'Playful'], [2, 'Deep'], [3, 'Flirty'], [4, 'After Hours'],
  [7, "Who's More Likely"], [8, 'Never Have I Ever'], [9, 'Would You Rather'],
  [10, 'Truth'], [11, 'Dare'],
]
const CATS = {
  1: 'playful', 2: 'deep', 3: 'flirty', 4: 'explicit',
  7: 'likelier', 8: 'confession', 9: 'dilemma', 10: 'truth', 11: 'dare',
}
const ACTIONS = { 7: 'compare', 8: 'text', 9: 'text', 10: 'text', 11: 'text' }

// Parse pasted text into question rows.
// Supports full CSV lines (level,category,subcategory,prompt,action_type)
// and plain one-per-line prompts (uses the selected level/category).
function parsePaste(text, defLevel) {
  const rows = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('level,')) continue
    // CSV row? needs 5 comma-separated fields with numeric level first
    const csv = line.match(/^(\d{1,2})\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*"?([^"]+)"?\s*,\s*(\w+)\s*$/)
    if (csv) {
      const prompt = csv[4].trim()
      if (prompt.length >= 10) {
        rows.push({
          level: +csv[1], category: csv[2].trim(), subcategory: csv[3].trim(),
          prompt, action_type: csv[5].trim(),
        })
      }
      continue
    }
    // "L7| prompt" or "7| prompt" shorthand
    const short = line.match(/^[Ll](\d{1,2})\s*\|\s*(.+)$/)
    if (short) {
      const lv = +short[1]
      if (prompt_ok(short[2])) rows.push(makeRow(lv, short[2].trim()))
      continue
    }
    // plain line → default level
    if (line.length >= 10) rows.push(makeRow(defLevel, line))
  }
  return rows
}
function prompt_ok(s) { return s && s.trim().length >= 10 }
function makeRow(lv, prompt) {
  return {
    level: lv,
    category: CATS[lv] || 'custom',
    subcategory: 'custom',
    prompt,
    action_type: ACTIONS[lv] || 'text',
  }
}

export default function QuestionManager({ onClose }) {
  const [level, setLevel] = useState(1)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)

  const preview = parsePaste(text, level)

  const submit = async () => {
    if (!preview.length) { setResult('Nothing to add — check the format'); return }
    setBusy(true); setResult(null)
    try {
      // insert in chunks to stay under payload limits
      for (let i = 0; i < preview.length; i += 200) {
        await addQuestions(preview.slice(i, i + 200))
      }
      setResult(`✓ Added ${preview.length} question${preview.length === 1 ? '' : 's'}`)
      setText('')
    } catch (e) {
      setResult('Failed: ' + (e.message || e))
    } finally { setBusy(false) }
  }

  return (
    <div className="qm-panel">
      <div className="qm-head">
        <h3>📝 Add Questions</h3>
        <button className="qm-close" onClick={onClose}>✕</button>
      </div>
      <p className="hint">
        Paste one question per line — or full CSV rows (<code>level,category,subcategory,prompt,action_type</code>),
        or <code>L7| prompt</code> shorthand. Plain lines go to the level picked below.
      </p>
      <div className="qm-row">
        <label>Default level</label>
        <select className="input" value={level} onChange={(e) => setLevel(+e.target.value)}>
          {LEVELS.map(([lv, name]) => <option key={lv} value={lv}>{lv} · {name}</option>)}
        </select>
      </div>
      <textarea
        className="input qm-textarea"
        rows={8}
        placeholder={'What\'s a tiny habit of mine that annoys you?\nL9| Would you rather I whisper or moan?\n9,dilemma,unhinged,"Would you rather X or Y?",text'}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <p className="hint">{preview.length} question{preview.length === 1 ? '' : 's'} ready to add</p>
      {result && <p className={`qm-result ${result.startsWith('✓') ? 'ok' : 'err'}`}>{result}</p>}
      <button className="btn primary" onClick={submit} disabled={busy || !preview.length}>
        {busy ? 'Adding…' : `Add ${preview.length || ''} questions`}
      </button>
    </div>
  )
}
