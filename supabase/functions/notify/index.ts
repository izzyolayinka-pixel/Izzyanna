// Izzyanna push notifier — called by Supabase Database Webhooks on INSERT.
// Sends Web Push (browser) and/or FCM (Capacitor app) to room subscribers.
import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'
import * as jose from 'npm:jose@5.9.6'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const VAPID_PUBLIC = Deno.env.get('VAPID_PUBLIC_KEY')
const VAPID_PRIVATE = Deno.env.get('VAPID_PRIVATE_KEY')
// Firebase service-account JSON (one line) — enables FCM for the Android app.
const FCM_SA_RAW = Deno.env.get('FCM_SERVICE_ACCOUNT')

if (VAPID_PUBLIC && VAPID_PRIVATE) {
  webpush.setVapidDetails('mailto:izzyanna@localhost', VAPID_PUBLIC, VAPID_PRIVATE)
}

let fcmSa: any = null
try { fcmSa = FCM_SA_RAW ? JSON.parse(FCM_SA_RAW) : null } catch { fcmSa = null }

// --- FCM HTTP v1 auth: sign a JWT with the service account, swap for an access token ---
let cachedToken: { token: string; exp: number } | null = null
async function fcmAccessToken(): Promise<string | null> {
  if (!fcmSa) return null
  if (cachedToken && cachedToken.exp > Date.now() + 60_000) return cachedToken.token
  const now = Math.floor(Date.now() / 1000)
  const key = await jose.importPKCS8(fcmSa.private_key, 'RS256')
  const jwt = await new jose.SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(fcmSa.client_email)
    .setSubject(fcmSa.client_email)
    .setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key)
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  })
  const data = await res.json()
  if (!data.access_token) { console.error('fcm token exchange failed', data); return null }
  cachedToken = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 }
  return cachedToken.token
}

async function sendFcm(token: string, title: string, body: string, tag: string, sb: any) {
  const sub = token // full endpoint minus prefix handled by caller
  const access = await fcmAccessToken()
  if (!access || !fcmSa) return
  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${fcmSa.project_id}/messages:send`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: sub,
          notification: { title, body },
          data: { url: '/', tag },
          android: { priority: 'HIGH' },
        },
      }),
    }
  )
  if (!res.ok) {
    const err = await res.text()
    // UNREGISTERED / invalid token → prune the dead subscription
    if (err.includes('UNREGISTERED') || err.includes('INVALID_ARGUMENT')) {
      sb.from('push_subscriptions').delete().eq('endpoint', `fcm:${sub}`).then(() => {})
    }
    console.error('fcm send failed', res.status, err.slice(0, 200))
  }
}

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
    body = record.kind === 'game' ? 'is calling you to play 🎲' : 'sent you a pulse 💗'
    tag = `pulse-${roomId}`
  }

  // Put the sender's name on the notification ("Tania" / "is calling you to play")
  if (excludeMember) {
    const { data: sender } = await sb
      .from('members')
      .select('name')
      .eq('id', excludeMember)
      .maybeSingle()
    if (sender?.name) title = sender.name
  }

  const targets = subs.filter((s: any) => s.member_id !== excludeMember)
  const fcmTargets = targets.filter((s: any) => s.endpoint?.startsWith('fcm:'))
  const webTargets = targets.filter((s: any) => !s.endpoint?.startsWith('fcm:'))

  const jobs: Promise<unknown>[] = []

  jobs.push(...webTargets.map((s: any) =>
    webpush.sendNotification(
      { endpoint: s.endpoint, keys: s.keys },
      JSON.stringify({ title, body, tag, url: '/' })
    ).catch((e: any) => {
      if (e.statusCode === 404 || e.statusCode === 410) {
        sb.from('push_subscriptions').delete().eq('endpoint', s.endpoint).then(() => {})
      }
    })
  ))

  jobs.push(...fcmTargets.map((s: any) => sendFcm(s.endpoint.slice(4), title, body, tag, sb)))

  await Promise.allSettled(jobs)

  return new Response('ok')
})
