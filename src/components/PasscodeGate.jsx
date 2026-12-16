import { useState } from 'react'
import { hashPasscode } from '../lib/passcode'

// mode: 'setup' (first time — create a 4-digit lock) or 'unlock' (enter it)
export default function PasscodeGate({ mode, storedHash, onSet, onUnlock }) {
  const [digits, setDigits] = useState('')
  const [error, setError] = useState('')

  const press = async (d) => {
    const next = (digits + d).slice(0, 4)
    setDigits(next)
    setError('')
    if (next.length === 4) {
      const hash = await hashPasscode(next)
      if (mode === 'setup') {
        await onSet(hash)
      } else if (hash === storedHash) {
        await onUnlock()
      } else {
        setDigits('')
        setError('Wrong passcode — try again')
      }
    }
  }

  const backspace = () => setDigits((d) => d.slice(0, -1))

  return (
    <div className="screen center">
      <h1 className="app-title small">Izzyanna</h1>
      <p className="tagline">
        {mode === 'setup' ? 'Create a 4-digit passcode to lock the app' : 'Enter your 4-digit passcode'}
      </p>
      <div className="dots">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={`dot ${i < digits.length ? 'filled' : ''}`} />
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="numpad">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, '', 0, '⌫'].map((k, i) =>
          k === '' ? <span key={i} /> : (
            <button
              key={i}
              className="numpad-key"
              onClick={() => (k === '⌫' ? backspace() : press(String(k)))}
            >
              {k}
            </button>
          )
        )}
      </div>
    </div>
  )
}
