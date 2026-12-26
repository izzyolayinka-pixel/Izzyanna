// Izzyanna push notifier — called by Supabase Database Webhooks on INSERT,
// or directly by the app's "test notification" button.
// Sends Web Push (browser/PWA) and/or FCM (Capacitor Android app).
// Zero exotic deps: supabase-js + native WebCrypto only, so it can't crash on boot.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const VAPID_PUBLIC = Deno.env.get('VAPID_PUBLIC_KEY')
const VAPID_PRIVATE = Deno.env.get('VAPID_PRIVATE_KEY')
// Firebase service-account JSON (one line) — enables FCM for the Android app.
const FCM_SA_RAW = Deno.env.get('FCM_SERVICE_ACCOUNT')

let fcmSa: any = null
try { fcmSa = FCM_SA_RAW ? JSON.parse(FCM_SA_RAW) : null } catch { fcmSa = null }

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const ok = (body = 'ok', init?: ResponseInit) =>
  new Response(body, { ...init, headers: { ...CORS, ...(init?.headers || {}) } })

// ---------- Web Push (lazy import — if it fails, FCM still works) ----------
let webpush: any = null
async function getWebpush() {
  if (webpush !== null) return webpush
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) { webpush = false; return null }
  try {
    const mod: any = await import('npm:web-push@3.6.7')
    const wp = mod.default || mod
    wp.setVapidDetails('mailto:izzyanna@localhost', VAPID_PUBLIC, VAPID_PRIVATE)
    webpush = wp
  } catch (e) {
    console.error('web-push import failed', e)
    webpush = false
  }
  return webpush || null
}

// ---------- FCM HTTP v1 auth via native WebCrypto (no jose needed) ----------
const b64url = (data: Uint8Array | string) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const pemToDer = (pem: string) => {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

let cachedToken: { token: string; exp: number } | null = null
async function fcmAccessToken(): Promise<string | null> {
  if (!fcmSa?.client_email || !fcmSa?.private_key) return null
  if (cachedToken && cachedToken.exp > Date.now() + 60_000) return cachedToken.token
  try {
    const now = Math.floor(Date.now() / 1000)
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
      iss: fcmSa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }))}`
    const key = await crypto.subtle.importKey(
      'pkcs8',
      pemToDer(fcmSa.private_key),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    )
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned))
    const jwt = `${unsigned}.${b64url(new Uint8Array(sig))}`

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
  } catch (e) {
    console.error('fcm auth error', e)
    return null
  }
}

// Returns a diagnostic result so the app's test button can show exactly what happened
async function sendFcm(token: string, title: string, body: string, tag: string, sb: any) {
  try {
    const access = await fcmAccessToken()
    if (!access) return { ok: false, error: 'fcm-auth-failed (check FCM_SERVICE_ACCOUNT secret)' }
    if (!fcmSa?.project_id) return { ok: false, error: 'fcm-no-project-id' }
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${fcmSa.project_id}/messages:send`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token,
            notification: { title, body },
            data: { url: '/', tag },
            android: { priority: 'HIGH' },
          },
        }),
      }
    )
    if (!res.ok) {
      const err = await res.text()
      let reason = err.slice(0, 160)
      try { reason = JSON.parse(err)?.error?.message || reason } catch {}
      if (err.includes('UNREGISTERED') || err.includes('INVALID_ARGUMENT')) {
        sb.from('push_subscriptions').delete().eq('endpoint', `fcm:${token}`).then(() => {})
      }
      console.error('fcm send failed', res.status, err.slice(0, 200))
      return { ok: false, status: res.status, error: reason }
    }
    return { ok: true, status: res.status }
  } catch (e: any) {
    console.error('fcm send error', e)
    return { ok: false, error: String(e?.message || e) }
  }
}

const KIND_LABEL = {
  image: '📷 Photo',
  video: '🎬 Video',
  voice: '🎤 Voice note',
  file: '📄 File',
  location: '📍 Location',
  poll: '📊 Poll',
}

Deno.serve(async (req) => {
  try {
    if (req.method === 'OPTIONS') return ok('ok')
    if (req.method !== 'POST') return ok('ok')

    let payload: any
    try { payload = await req.json() } catch { return ok('bad json', { status: 400 }) }

    const record = payload.record || payload.new || {}
    const roomId = record.room_id
    const table = payload.table || payload.type
    if (!roomId) return ok('ok')

    const sb = createClient(SUPABASE_URL, SERVICE_KEY)
    const { data: subs } = await sb
      .from('push_subscriptions')
      .select('endpoint, keys, member_id')
      .eq('room_id', roomId)

    if (!subs?.length) return ok('ok')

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

    const wp = await getWebpush()
    const webResults: { ok: boolean; error?: string }[] = []
    if (wp) {
      jobs.push(...webTargets.map((s: any) =>
        wp.sendNotification(
          { endpoint: s.endpoint, keys: s.keys },
          JSON.stringify({ title, body, tag, url: '/' })
        ).then(() => webResults.push({ ok: true }))
          .catch((e: any) => {
            webResults.push({ ok: false, error: `webpush-${e.statusCode || 'err'}` })
            if (e.statusCode === 404 || e.statusCode === 410) {
              sb.from('push_subscriptions').delete().eq('endpoint', s.endpoint).then(() => {})
            }
          })
      ))
    }

    // FCM sends are awaited individually so we can report per-device results
    const fcmResults: { token: string; ok: boolean; status?: number; error?: string }[] = []
    for (const s of fcmTargets) {
      const r: any = await sendFcm(s.endpoint.slice(4), title, body, tag, sb)
      fcmResults.push({ token: s.endpoint.slice(4, 14) + '…', ...r })
    }

    await Promise.allSettled(jobs)

    // Diagnostic report — webhooks ignore the body, the app's test button shows it
    const report = {
      subs: subs.length,
      targets: targets.length,
      fcmAuth: fcmSa?.project_id ? 'configured' : 'MISSING FCM_SERVICE_ACCOUNT',
      fcm: fcmResults,
      web: webResults,
      vapid: VAPID_PUBLIC ? 'configured' : 'missing',
    }
    return ok(JSON.stringify(report), { headers: { 'Content-Type': 'application/json' } })
  } catch (e) {
    console.error('notify fatal', e)
    return ok('error', { status: 200 }) // never crash the worker — webhooks must not retry-loop
  }
})
