import { useCallback, useEffect, useState } from 'react'
import {
  ensureSession, getMyMembership, createRoom, joinRoom,
  fetchRoomMembers, heartbeat, savePasscodeHash, subscribeRoom, lastPulseSentAt, leaveRoom,
} from './lib/db'
import { registerServiceWorker, subscribeToPush } from './lib/push'
import LoginScreen from './components/LoginScreen'
import PasscodeGate from './components/PasscodeGate'
import RoomScreen from './components/RoomScreen'

const UNLOCK_KEY = 'iz_anna_unlocked'

export default function App() {
  const [stage, setStage] = useState('loading') // loading | login | passcode | room
  const [passcodeMode, setPasscodeMode] = useState('setup')
  const [me, setMe] = useState(null)
  const [members, setMembers] = useState([])
  const [busy, setBusy] = useState(false)
  const [incomingPulse, setIncomingPulse] = useState(null)

  const refreshMembers = useCallback(async (roomId) => {
    try {
      const rows = await fetchRoomMembers(roomId)
      setMembers(rows)
      // Merge only volatile fields so me keeps room_id/passcode_hash/auth_id
      setMe((prev) => {
        const row = rows.find((r) => r.id === prev?.id)
        return row ? { ...prev, name: row.name, last_seen: row.last_seen } : prev
      })
    } catch (e) {
      console.error('fetchRoomMembers', e)
    }
  }, [])

  // Boot: session → membership → passcode gate → room
  useEffect(() => {
    (async () => {
      try {
        await ensureSession()
        const m = await getMyMembership()
        if (!m) return setStage('login')
        setMe(m)
        await refreshMembers(m.room_id)
        if (!m.passcode_hash) {
          setPasscodeMode('setup')
          setStage('passcode')
        } else if (sessionStorage.getItem(UNLOCK_KEY) === '1') {
          setStage('room')
        } else {
          setStage('passcode')
        }
      } catch (e) {
        console.error(e)
        setStage('login')
      }
    })()
  }, [refreshMembers])

  // Room: realtime subscription + heartbeat
  useEffect(() => {
    if (stage !== 'room' || !me) return
    const roomId = me.room_id

    const unsub = subscribeRoom(roomId, {
      onMembers: () => refreshMembers(roomId),
      onPulse: (payload) => {
        // Ignore the echo of our own pulse (realtime echoes back to sender)
        if (Date.now() - lastPulseSentAt < 3000) return
        setIncomingPulse(payload.new)
      },
    })

    heartbeat()
    const hb = setInterval(heartbeat, 20_000)

    // PWA + push: register service worker once, then subscribe this device
    registerServiceWorker().then(() => subscribeToPush(me.id, me.room_id))
    const onVisible = () => { if (document.visibilityState === 'visible') heartbeat() }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      unsub()
      clearInterval(hb)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [stage, me?.id, me?.room_id, refreshMembers])

  const handleCreate = async (pin, name) => {
    setBusy(true)
    try {
      await createRoom(pin, name)
      const m = await getMyMembership()
      setMe(m)
      await refreshMembers(m.room_id)
      setPasscodeMode('setup')
      setStage('passcode')
    } finally {
      setBusy(false)
    }
  }

  const handleJoin = async (pin, name) => {
    setBusy(true)
    try {
      await joinRoom(pin, name)
      const m = await getMyMembership()
      setMe(m)
      await refreshMembers(m.room_id)
      setPasscodeMode('setup')
      setStage('passcode')
    } finally {
      setBusy(false)
    }
  }

  const handleSetPasscode = async (hash) => {
    await savePasscodeHash(hash)
    setMe((prev) => ({ ...prev, passcode_hash: hash }))
    sessionStorage.setItem(UNLOCK_KEY, '1')
    setStage('room')
  }

  const handleLeave = async () => {
    if (!window.confirm('Leave this room? You can rejoin later with the room PIN.')) return
    try { await leaveRoom() } catch (e) { console.error(e) }
    sessionStorage.removeItem(UNLOCK_KEY)
    setMe(null)
    setMembers([])
    setStage('login')
  }

  const handleUnlock = async () => {
    sessionStorage.setItem(UNLOCK_KEY, '1')
    setStage('room')
  }

  if (stage === 'loading') {
    return <div className="screen center"><p className="tagline">Loading…</p></div>
  }

  if (stage === 'login') {
    return <LoginScreen onCreate={handleCreate} onJoin={handleJoin} busy={busy} />
  }

  if (stage === 'passcode') {
    return (
      <PasscodeGate
        mode={passcodeMode}
        storedHash={me?.passcode_hash}
        onSet={handleSetPasscode}
        onUnlock={handleUnlock}
      />
    )
  }

  return (
    <RoomScreen
      roomId={me.room_id}
      me={members.find((m) => m.id === me.id) || me}
      members={members}
      incomingPulse={incomingPulse}
      onLeave={handleLeave}
    />
  )
}
