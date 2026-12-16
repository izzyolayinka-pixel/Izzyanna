// Izzyanna push notifier — called by Supabase Database Webhooks on INSERT.
// Sends Web Push to every subscribed device in the room (except the sender's).
import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const VAPID_PUBLIC = Deno.env.get('VAPID_PUBLIC_KEY')!
const VAPID_PRIVATE = Deno.env.get('VAPID_PRIVATE_KEY')!

webpush.setVapidDetails('mailto:izzyanna@localhost', VAPID_PUBLIC, VAPID_PRIVATE)

const KIND_LABEL = {
  image: '📷 Photo',
  video: '🎬 Video',
  voice: '🎤 Voice note',
  file: '📄 File',
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('ok')

  let payload: any
  try { payload = await req.json() } catch { return new Response('bad json', { status: 400 }) }

  const record = payload.record || payload.new || {}
  const roomId = record.room_id
  const table = payload.table || payload.type
  if (!roomId) return new Response('ok')

  const sb = createClient(SUPABASE_URL, SERVICE_KEY)
  const { data: subs } = await sb
    .from('push_subscriptions')
    .select('endpoint, keys, member_id')
    .eq('room_id', roomId)

  if (!subs?.length) return new Response('ok')

  let title = 'Izzyanna'
  let body = 'New activity'
  let excludeMember: string | null = null
  let tag = `iz-${roomId}`

  if (table === 'messages') {
    excludeMember = record.sender_id || null
    if (record.kind === 'text') {
      body = (record.body || '').slice(0, 100) || 'New message'
    } else if (record.kind === 'file') {
      body = `📄 ${record.body || 'File'}`
    } else {
      body = KIND_LABEL[record.kind as keyof typeof KIND_LABEL] || 'New message'
    }
    tag = `msg-${roomId}`
  } else if (table === 'pulses') {
    excludeMember = record.member_id || null
    body = 'sent you a pulse 💗'
    tag = `pulse-${roomId}`
  }

  const targets = subs.filter((s: any) => s.member_id !== excludeMember)
  await Promise.allSettled(
    targets.map((s: any) =>
      webpush.sendNotification(
        { endpoint: s.endpoint, keys: s.keys },
        JSON.stringify({ title, body, tag, url: '/' })
      ).catch((e: any) => {
        // prune dead subscriptions (410/404 = unsubscribed)
        if (e.statusCode === 404 || e.statusCode === 410) {
          sb.from('push_subscriptions').delete().eq('endpoint', s.endpoint).then(() => {})
        }
      })
    )
  )

  return new Response('ok')
})
