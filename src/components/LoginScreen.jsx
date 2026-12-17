import { useState } from 'react'

export default function LoginScreen({ onCreate, onJoin, busy }) {
  const [mode, setMode] = useState(null) // 'create' | 'join'
  const [name, setName] = useState('')
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (name.trim().length < 2) return setError('Enter your name (2+ characters)')
    if (pin.length !== 6) return setError('PIN must be 6 digits')
    try {
      if (mode === 'create') await onCreate(pin.trim(), name.trim())
      else await onJoin(pin.trim(), name.trim())
    } catch (err) {
      setError(err.message || 'Something went wrong')
    }
  }

  if (!mode) {
    return (
      <div className="screen center">
        <h1 className="app-title">Izzyanna</h1>
        <p className="tagline">Our private space, together</p>
        <div className="mode-buttons">
          <button className="btn primary" onClick={() => setMode('create')} disabled={busy}>
            Create Room
          </button>
          <button className="btn" onClick={() => setMode('join')} disabled={busy}>
            Join Room
          </button>
        </div>
        <p className="credit">Created by Israel Olayinka 💕</p>
      </div>
    )
  }

  return (
    <div className="screen center">
      <h1 className="app-title small">Izzyanna</h1>
      <p className="tagline">
        {mode === 'create'
          ? 'Create a room for us, then share the 6-digit PIN.'
          : 'Enter the 6-digit PIN they shared with you.'}
      </p>
      <form onSubmit={submit} className="form">
        <input
          className="input"
          placeholder="Your name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={24}
          autoFocus
        />
        <input
          className="input pin"
          placeholder="6-digit PIN"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="off"
        />
        {error && <p className="error">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy || pin.length !== 6}>
          {busy ? 'Please wait…' : mode === 'create' ? 'Create Room' : 'Join Room'}
        </button>
        <button type="button" className="btn ghost" onClick={() => { setMode(null); setError('') }}>
          Back
        </button>
      </form>
      {mode === 'create' && (
        <p className="hint">The PIN you type becomes our room PIN — share it only with them.</p>
      )}
      <p className="credit">Created by Israel Olayinka 💕</p>
    </div>
  )
}
