// Direct FCM test — bypasses Supabase entirely.
// Usage:  node scripts/test-fcm.mjs "C:\path\to\service-account.json" "FCM_TOKEN"
// Get the token from Supabase: select endpoint from push_subscriptions;  (strip the "fcm:" prefix)
import { readFileSync } from 'node:fs'
import { createSign } from 'node:crypto'

const saPath = process.argv[2]
const fcmToken = process.argv[3]

if (!saPath || !fcmToken) {
  console.log('Usage: node scripts/test-fcm.mjs <service-account.json> <fcm-token>')
  process.exit(1)
}

const sa = JSON.parse(readFileSync(saPath, 'utf8'))
console.log('Project:', sa.project_id)
console.log('Client email:', sa.client_email)
console.log('Token:', fcmToken.slice(0, 20) + '…')

// 1) Mint a JWT and swap it for an OAuth access token (same as the edge function)
const now = Math.floor(Date.now() / 1000)
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
  iss: sa.client_email,
  scope: 'https://www.googleapis.com/auth/firebase.messaging',
  aud: 'https://oauth2.googleapis.com/token',
  iat: now,
  exp: now + 3600,
})}`
const signer = createSign('RSA-SHA256')
signer.update(unsigned)
const jwt = `${unsigned}.${signer.sign(sa.private_key, 'base64url')}`

const tokRes = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwt,
  }),
})
const tok = await tokRes.json()
if (!tok.access_token) {
  console.log('\n❌ TOKEN EXCHANGE FAILED — service account problem:')
  console.log(JSON.stringify(tok, null, 2))
  process.exit(1)
}
console.log('\n✅ Access token OK — service account works')

// 2) Send the actual push
const res = await fetch(
  `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
  {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tok.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        token: fcmToken,
        notification: { title: 'Izzyanna', body: '🧪 Direct FCM test — if you see this, Firebase works!' },
        android: { priority: 'HIGH' },
      },
    }),
  }
)
const out = await res.text()
console.log('\nFCM response:', res.status)
console.log(out)
if (res.ok) console.log('\n✅ SENT — check the phone now (works even with app closed)')
else console.log('\n❌ FCM rejected it — see error above')
