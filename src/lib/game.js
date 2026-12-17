import { supabase } from './supabase'

// ---- Fetch everything the game UI needs in one shot ----
export async function fetchGame(roomId) {
  const { data: state, error } = await supabase
    .from('game_state')
    .select('*')
    .eq('room_id', roomId)
    .maybeSingle()
  if (error) throw error
  if (!state) return { state: null, question: null, answers: [] }

  let question = null
  if (state.question_id) {
    const { data: q } = await supabase
      .from('questions')
      .select('id, level, category, subcategory, prompt, action_type')
      .eq('id', state.question_id)
      .maybeSingle()
    question = q
  }

  const { data: answers } = await supabase
    .from('game_answers')
    .select('*')
    .eq('room_id', roomId)
    .eq('round', state.round)

  return { state, question, answers: answers || [] }
}

// ---- Lobby: create or reconfigure the game row ----
export async function saveGameConfig(roomId, { mode, levels }) {
  const { data, error } = await supabase
    .from('game_state')
    .upsert({
      room_id: roomId,
      mode,
      levels,
      phase: 'lobby',
      picker_id: null,
      question_id: null,
      round: 0,
      used_numbers: [],
      updated_at: new Date().toISOString(),
    }, { onConflict: 'room_id' })
    .select()
    .single()
  if (error) throw error
  return data
}

// ---- Start a new game: round 1, first picker = starter ----
// Wipes old answers first — round numbers restart at 1, so leftover
// answers from a previous session would resurrect as "old answers".
export async function startGame(roomId, starterMemberId) {
  const { error: delErr } = await supabase
    .from('game_answers')
    .delete()
    .eq('room_id', roomId)
  if (delErr) throw delErr
  const { data, error } = await supabase
    .from('game_state')
    .update({
      phase: 'picking',
      picker_id: starterMemberId,
      question_id: null,
      round: 1,
      used_numbers: [],
      updated_at: new Date().toISOString(),
    })
    .eq('room_id', roomId)
    .select()
    .single()
  if (error) throw error
  return data
}

// ---- Picker draws a prompt (RPC picks a random unplayed question) ----
export async function drawPrompt(roomId, levels) {
  const { data: q, error } = await supabase.rpc('draw_question', {
    p_room_id: roomId,
    p_levels: levels,
  })
  if (error) throw error
  return q
}

// Questions mode: pick a number on the board, then draw the question.
// Guarded: only works while it's still this player's picking turn.
export async function pickNumber(roomId, number, levels, memberId) {
  const { data: q, error } = await supabase.rpc('draw_question', {
    p_room_id: roomId,
    p_levels: levels,
  })
  if (error) throw error
  const { data: cur, error: fErr } = await supabase
    .from('game_state')
    .select('used_numbers')
    .eq('room_id', roomId)
    .single()
  if (fErr) throw fErr
  const used = [...new Set([...(cur?.used_numbers || []), number])]
  const { data: updated, error: upErr } = await supabase
    .from('game_state')
    .update({
      phase: 'answering',
      question_id: q.id,
      used_numbers: used,
      updated_at: new Date().toISOString(),
    })
    .eq('room_id', roomId)
    .eq('phase', 'picking')
    .eq('picker_id', memberId)
    .select('id')
  if (upErr) throw upErr
  if (!updated || updated.length === 0) throw new Error('not-your-turn')
  return q
}

// Mini-game modes: picker taps draw — no number grid. Same turn guard.
export async function drawAndAnswer(roomId, levels, memberId) {
  const q = await drawPrompt(roomId, levels)
  const { data: updated, error } = await supabase
    .from('game_state')
    .update({
      phase: 'answering',
      question_id: q.id,
      updated_at: new Date().toISOString(),
    })
    .eq('room_id', roomId)
    .eq('phase', 'picking')
    .eq('picker_id', memberId)
    .select('id')
  if (error) throw error
  if (!updated || updated.length === 0) throw new Error('not-your-turn')
  return q
}

// ---- Submit / update a secret answer (upsert: can change mind before reveal) ----
export async function submitAnswer(roomId, round, memberId, { kind, body = null, mediaPath = null }) {
  const { error } = await supabase
    .from('game_answers')
    .upsert({
      room_id: roomId,
      round,
      member_id: memberId,
      kind,
      body,
      media_path: mediaPath,
    }, { onConflict: 'room_id,round,member_id' })
  if (error) throw error
}

export async function deleteAnswer(roomId, round, memberId) {
  const { error } = await supabase
    .from('game_answers')
    .delete()
    .eq('room_id', roomId)
    .eq('round', round)
    .eq('member_id', memberId)
  if (error) throw error
}

// Skip a drawn prompt: refund it to the deck (un-mark played), restore the
// number, and hand the turn back to picking — same player, same round.
// Guarded: only the picker, only while answering.
export async function skipPrompt(roomId, memberId) {
  const { data: cur, error } = await supabase
    .from('game_state')
    .select('question_id, used_numbers')
    .eq('room_id', roomId)
    .single()
  if (error) throw error

  const { data: updated, error: upErr } = await supabase
    .from('game_state')
    .update({
      phase: 'picking',
      question_id: null,
      used_numbers: (cur.used_numbers || []).slice(0, -1),
      updated_at: new Date().toISOString(),
    })
    .eq('room_id', roomId)
    .eq('phase', 'answering')
    .eq('picker_id', memberId)
    .select('id')
  if (upErr) throw upErr
  if (!updated || updated.length === 0) throw new Error('not-your-turn')

  // Only refund the question after the skip actually went through
  if (cur.question_id) {
    await supabase
      .from('played_questions')
      .delete()
      .eq('room_id', roomId)
      .eq('question_id', cur.question_id)
  }
}

// ---- Phase transitions (all guarded — return [] if someone else moved first) ----
export async function revealGame(roomId) {
  const { data, error } = await supabase
    .from('game_state')
    .update({ phase: 'revealed', updated_at: new Date().toISOString() })
    .eq('room_id', roomId)
    .eq('phase', 'answering')
    .select('id')
  if (error) throw error
  return data
}

// Next turn: other player becomes picker, answers stay in DB for history.
// Guarded: only advances from 'revealed' — a second tap is a no-op.
export async function nextTurn(roomId, nextPickerId) {
  const { data: cur, error: fErr } = await supabase
    .from('game_state')
    .select('round')
    .eq('room_id', roomId)
    .single()
  if (fErr) throw fErr
  const { data, error } = await supabase
    .from('game_state')
    .update({
      phase: 'picking',
      picker_id: nextPickerId,
      question_id: null,
      round: cur.round + 1,
      updated_at: new Date().toISOString(),
    })
    .eq('room_id', roomId)
    .eq('phase', 'revealed')
    .select('id')
  if (error) throw error
  return data
}

export async function endGame(roomId) {
  const { error } = await supabase
    .from('game_state')
    .update({
      phase: 'lobby',
      picker_id: null,
      question_id: null,
      updated_at: new Date().toISOString(),
    })
    .eq('room_id', roomId)
  if (error) throw error
}

// Wipe the room's played-question history so the deck reshuffles
export async function resetDeck(roomId) {
  const { error } = await supabase.from('played_questions').delete().eq('room_id', roomId)
  if (error) throw error
}

// ---- Realtime ----
export function subscribeGame(roomId, onChange) {
  const channel = supabase
    .channel(`game-${roomId}`)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'game_state', filter: `room_id=eq.${roomId}` },
      () => onChange && onChange())
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'game_answers', filter: `room_id=eq.${roomId}` },
      () => onChange && onChange())
    .subscribe()
  return () => supabase.removeChannel(channel)
}
