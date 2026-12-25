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
// Archives current answers into the Memory Vault, then wipes them —
// round numbers restart at 1, so leftover answers would resurrect.
export async function startGame(roomId, starterMemberId) {
  await archiveAnswers(roomId)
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
export async function submitAnswer(roomId, round, memberId, { kind, body = null, mediaPath = null, questionId = null }) {
  // resubmitting over an existing answer counts as an edit
  const { data: existing } = await supabase
    .from('game_answers')
    .select('id')
    .eq('room_id', roomId)
    .eq('round', round)
    .eq('member_id', memberId)
    .maybeSingle()
  const payload = {
    room_id: roomId,
    round,
    member_id: memberId,
    kind,
    body,
    media_path: mediaPath,
    question_id: questionId,
    edited: !!existing,
  }
  let { error } = await supabase
    .from('game_answers')
    .upsert(payload, { onConflict: 'room_id,round,member_id' })
  // question_id / edited columns arrive with later migrations — degrade gracefully
  if (error && /question_id|edited/i.test(error.message || '')) {
    delete payload.question_id
    delete payload.edited
    ;({ error } = await supabase
      .from('game_answers')
      .upsert(payload, { onConflict: 'room_id,round,member_id' }))
  }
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

// Re-draw a SPECIFIC past question instead of a random one.
// Same guard as pickNumber: only the picker, only during 'picking'.
export async function repickQuestion(roomId, questionId, memberId) {
  const { data: updated, error } = await supabase
    .from('game_state')
    .update({
      phase: 'answering',
      question_id: questionId,
      updated_at: new Date().toISOString(),
    })
    .eq('room_id', roomId)
    .eq('phase', 'picking')
    .eq('picker_id', memberId)
    .select('id')
  if (error) throw error
  if (!updated || updated.length === 0) throw new Error('not-your-turn')
}

// Questions this room has already answered — newest first, deduped.
// Powers the "recently played" preview + pick-again list.
export async function fetchRecentQuestions(roomId, limit = 12) {
  const { data: ans, error } = await supabase
    .from('game_answers')
    .select('question_id, created_at')
    .eq('room_id', roomId)
    .not('question_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(80)
  if (error) throw error
  const seen = new Set()
  const ids = []
  for (const a of ans || []) {
    if (!seen.has(a.question_id)) { seen.add(a.question_id); ids.push(a.question_id) }
    if (ids.length >= limit) break
  }
  if (!ids.length) return []
  const { data: qs, error: qErr } = await supabase
    .from('questions')
    .select('id, level, category, subcategory, prompt, action_type')
    .in('id', ids)
  if (qErr) throw qErr
  const byId = Object.fromEntries((qs || []).map((q) => [q.id, q]))
  return ids.map((id) => byId[id]).filter(Boolean)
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

// ---- Memory Vault: archive the current round's answers before wipe ----
async function archiveAnswers(roomId) {
  const { data: state } = await supabase
    .from('game_state')
    .select('mode, round')
    .eq('room_id', roomId)
    .maybeSingle()
  const { data: answers } = await supabase
    .from('game_answers')
    .select('*')
    .eq('room_id', roomId)
  if (!answers?.length) return

  // Resolve each answer's question prompt (answers store question_id)
  const qIds = [...new Set(answers.map((a) => a.question_id).filter(Boolean))]
  const promptOf = {}
  if (qIds.length) {
    const { data: qs } = await supabase.from('questions').select('id, prompt').in('id', qIds)
    for (const q of qs || []) promptOf[q.id] = q.prompt
  }

  const memberIds = [...new Set(answers.map((a) => a.member_id))]
  const { data: members } = await supabase
    .from('members')
    .select('id, name')
    .in('id', memberIds)
  const nameOf = Object.fromEntries((members || []).map((m) => [m.id, m.name]))

  const rows = answers.map((a) => ({
    room_id: roomId,
    mode: state?.mode || null,
    round: a.round,
    member_id: a.member_id,
    member_name: nameOf[a.member_id] || null,
    question_prompt: a.question_id ? promptOf[a.question_id] || null : null,
    kind: a.kind,
    body: a.body,
    media_path: a.media_path,
    created_at: a.created_at,
  }))
  const { error } = await supabase.from('game_vault').insert(rows)
  if (error) console.error('vault archive failed', error)
}

export async function fetchVault(roomId, limit = 200) {
  const { data, error } = await supabase
    .from('game_vault')
    .select('*')
    .eq('room_id', roomId)
    .order('id', { ascending: false })
    .limit(limit)
  if (error) throw error
  return data || []
}

// ---- Room prefs (theme + custom background) ----
export async function fetchRoomPrefs(roomId) {
  const { data, error } = await supabase
    .from('room_prefs')
    .select('*')
    .eq('room_id', roomId)
    .maybeSingle()
  if (error) throw error
  return data
}

export async function saveRoomPrefs(roomId, prefs) {
  const { error } = await supabase
    .from('room_prefs')
    .upsert({ room_id: roomId, ...prefs, updated_at: new Date().toISOString() }, { onConflict: 'room_id' })
  if (error) throw error
}

export function subscribeRoomPrefs(roomId, onChange) {
  const channel = supabase
    .channel(`prefs-${roomId}`)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'room_prefs', filter: `room_id=eq.${roomId}` },
      () => onChange && onChange())
    .subscribe()
  return () => supabase.removeChannel(channel)
}

// ---- Shared drawing canvas ----
export async function fetchStrokes(roomId) {
  const { data, error } = await supabase
    .from('canvas_strokes')
    .select('*')
    .eq('room_id', roomId)
    .order('id')
    .limit(2000)
  if (error) throw error
  return data || []
}

export async function addStroke(roomId, memberId, points, color, width) {
  const { error } = await supabase
    .from('canvas_strokes')
    .insert({ room_id: roomId, member_id: memberId, points, color, width })
  if (error) throw error
}

export async function clearCanvas(roomId) {
  const { error } = await supabase.from('canvas_strokes').delete().eq('room_id', roomId)
  if (error) throw error
}

export function subscribeCanvas(roomId, onChange) {
  const channel = supabase
    .channel(`canvas-${roomId}`)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'canvas_strokes', filter: `room_id=eq.${roomId}` },
      () => onChange && onChange())
    .subscribe()
  return () => supabase.removeChannel(channel)
}

// ---- Question manager: bulk-add questions ----
// rows: [{level, category, subcategory, prompt, action_type}]
export async function addQuestions(rows) {
  const { error } = await supabase.from('questions').insert(rows)
  if (error) throw error
  return rows.length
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

// Lightweight activity feed for the Play-tab attention pulse.
// onEvent(type, payload): type is 'answer' (game_answers row) or 'state' (game_state row).
export function subscribeGameActivity(roomId, onEvent) {
  const channel = supabase
    .channel(`game-activity-${roomId}`)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'game_answers', filter: `room_id=eq.${roomId}` },
      (p) => onEvent && onEvent('answer', p))
    .on('postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'game_state', filter: `room_id=eq.${roomId}` },
      (p) => onEvent && onEvent('state', p))
    .subscribe()
  return () => supabase.removeChannel(channel)
}
