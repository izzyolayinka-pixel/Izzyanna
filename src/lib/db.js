import { supabase } from './supabase'

// Ensure the device has an anonymous Supabase session
export async function ensureSession() {
  const { data } = await supabase.auth.getSession()
  if (data.session) return data.session
  const { data: anon, error } = await supabase.auth.signInAnonymously()
  if (error) throw error
  return anon.session
}

// Fetch this device's membership row (null if not in a room yet)
export async function getMyMembership() {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data, error } = await supabase
    .from('members')
    .select('id, room_id, auth_id, name, passcode_hash, last_seen')
    .eq('auth_id', user.id)
    .maybeSingle()
  if (error) throw error
  return data
}

export async function createRoom(pin, name) {
  const { data, error } = await supabase.rpc('create_room', { p_pin: pin, p_name: name })
  if (error) throw error
  return data
}

export async function joinRoom(pin, name) {
  const { data, error } = await supabase.rpc('join_room', { p_pin: pin, p_name: name })
  if (error) throw error
  return data
}

export async function fetchRoomMembers(roomId) {
  const base = 'id, auth_id, name, last_seen, created_at'
  let { data, error } = await supabase
    .from('members')
    .select(`${base}, status`)
    .eq('room_id', roomId)
    .order('created_at')
  // status column arrives with features-migration.sql — degrade gracefully until then
  if (error && /status/i.test(error.message || '')) {
    ;({ data, error } = await supabase
      .from('members')
      .select(base)
      .eq('room_id', roomId)
      .order('created_at'))
  }
  if (error) throw error
  return (data || []).map((m) => ({ ...m, status: m.status ?? null }))
}

export async function heartbeat() {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return
  await supabase
    .from('members')
    .update({ last_seen: new Date().toISOString() })
    .eq('auth_id', user.id)
}

export async function savePasscodeHash(hash) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return
  const { error } = await supabase
    .from('members')
    .update({ passcode_hash: hash })
    .eq('auth_id', user.id)
  if (error) throw error
}

export async function saveMemberStatus(status) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return
  const { error } = await supabase
    .from('members')
    .update({ status: status || null })
    .eq('auth_id', user.id)
  if (error) throw error
}

export async function leaveRoom() {
  const { error } = await supabase.rpc('leave_room')
  if (error) throw error
}

export let lastPulseSentAt = 0

export async function sendPulse(roomId, memberId, kind = 'pulse') {
  lastPulseSentAt = Date.now()
  const { error } = await supabase.from('pulses').insert({ room_id: roomId, member_id: memberId || null, kind })
  if (error) throw error
}

// Live subscription: member changes (presence) + pulses
export function subscribeRoom(roomId, { onMembers, onPulse }) {
  const channel = supabase
    .channel(`room-${roomId}`)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'members', filter: `room_id=eq.${roomId}` },
      (payload) => onMembers && onMembers(payload))
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'pulses', filter: `room_id=eq.${roomId}` },
      (payload) => onPulse && onPulse(payload))
    .subscribe()
  return () => supabase.removeChannel(channel)
}
