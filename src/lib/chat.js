import { supabase } from './supabase'

const BUCKET = 'room-media'
const PAGE = 60

export async function fetchMessages(roomId) {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .limit(PAGE)
  if (error) throw error
  return (data || []).reverse()
}

export async function sendMessage({ roomId, senderId, kind = 'text', body = null, mediaPath = null, blur = false, expiresSeconds = null, expiresAt = null, replyTo = null, quoteWho = null, quoteText = null, lat = null, lng = null, poll = null }) {
  const { data, error } = await supabase
    .from('messages')
    .insert({ room_id: roomId, sender_id: senderId, kind, body, media_path: mediaPath, blur, expires_seconds: expiresSeconds, expires_at: expiresAt, reply_to: replyTo, quote_who: quoteWho, quote_text: quoteText, lat, lng, poll })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function setPinned(id, pinned) {
  const { error } = await supabase.from('messages').update({ pinned }).eq('id', id)
  if (error) throw error
}

export async function updateMessageText(id, body) {
  const { error } = await supabase
    .from('messages')
    .update({ body, edited: true })
    .eq('id', id)
  if (error) throw error
}

// ---- Polls: single jsonb column {question, options:[{text, votes:[authId]}]} ----
export async function votePoll(messageId, optionIdx, authId) {
  const { data: msg, error } = await supabase.from('messages').select('poll').eq('id', messageId).single()
  if (error) throw error
  const poll = JSON.parse(JSON.stringify(msg.poll || { question: '', options: [] }))
  const opts = poll.options || []
  if (!opts[optionIdx]) return
  // single-choice: remove my vote everywhere, then add to tapped option (or just remove if same)
  const already = opts[optionIdx].votes?.includes(authId)
  opts.forEach((o) => { o.votes = (o.votes || []).filter((v) => v !== authId) })
  if (!already) opts[optionIdx].votes = [...(opts[optionIdx].votes || []), authId]
  const { error: upErr } = await supabase.from('messages').update({ poll: { ...poll, options: opts } }).eq('id', messageId)
  if (upErr) throw upErr
}

export async function clearMediaPath(id) {
  const { error } = await supabase.from('messages').update({ media_path: null, expires_at: null }).eq('id', id)
  if (error) throw error
}

export async function deleteMessage(id) {
  const { error } = await supabase.from('messages').delete().eq('id', id)
  if (error) throw error
}

export async function markViewed(id) {
  await supabase.from('messages').update({ viewed_at: new Date().toISOString() }).eq('id', id)
}

// WhatsApp-style receipts: delivered = partner's app received it, read = partner saw it
export async function markDelivered(ids) {
  if (!ids?.length) return
  await supabase.from('messages').update({ delivered_at: new Date().toISOString() }).in('id', ids)
}

export async function markRead(ids) {
  if (!ids?.length) return
  await supabase.from('messages').update({ read_at: new Date().toISOString() }).in('id', ids)
}

export async function setExpiresAt(id, seconds) {
  const expiresAt = new Date(Date.now() + seconds * 1000).toISOString()
  await supabase.from('messages').update({ expires_at: expiresAt }).eq('id', id)
}

export async function toggleReaction(messageId, emoji, authId) {
  const { data: msg, error } = await supabase.from('messages').select('reactions').eq('id', messageId).single()
  if (error) throw error
  const reactions = { ...(msg.reactions || {}) }
  const list = reactions[emoji] || []
  reactions[emoji] = list.includes(authId) ? list.filter((x) => x !== authId) : [...list, authId]
  if (reactions[emoji].length === 0) delete reactions[emoji]
  const { error: upErr } = await supabase.from('messages').update({ reactions }).eq('id', messageId)
  if (upErr) throw upErr
}

// ---- Media storage ----

export async function uploadMedia(roomId, memberId, blob, ext) {
  const path = `${roomId}/${memberId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: blob.type || undefined })
  if (error) throw error
  return path
}

export async function getMediaUrl(path, expiresIn = 3600) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, expiresIn)
  if (error) throw error
  return data.signedUrl
}

export async function deleteMedia(path) {
  await supabase.storage.from(BUCKET).remove([path])
}

// ---- Realtime ----

export async function searchMessages(roomId, q, limit = 30) {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('room_id', roomId)
    .ilike('body', `%${q.replace(/[%_]/g, '')}%`)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return data || []
}

export async function fetchMessage(id) {
  const { data, error } = await supabase.from('messages').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return data
}

export function subscribeMessages(roomId, onChange) {
  const channel = supabase
    .channel(`msgs-${roomId}`)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'messages', filter: `room_id=eq.${roomId}` },
      () => onChange && onChange())
    .subscribe()
  return () => supabase.removeChannel(channel)
}

// ---- Typing indicator (broadcast, no DB writes) ----

export function typingChannel(roomId) {
  return supabase.channel(`typing-${roomId}`, { config: { broadcast: { self: false } } })
}
