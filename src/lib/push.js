import { Capacitor, registerPlugin } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { supabase } from './supabase'

const VAPID_PUBLIC = import.meta.env.VITE_VAPID_PUBLIC_KEY || ''
const AppSettings = registerPlugin('AppSettings')

// Opens Android system settings for this app (grant notifications/mic when denied)
export async function openAppSettings() {
  try { await AppSettings.openSettings() } catch (e) { console.error('open settings failed', e) }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)))
}

// Register the service worker (needed for install + push). Safe to call often.
export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null
  try {
    return await navigator.serviceWorker.register('/sw.js')
  } catch (e) {
    console.error('SW registration failed', e)
    return null
  }
}

// Native (Capacitor) push via Firebase Cloud Messaging.
// Token is stored in push_subscriptions with an "fcm:" endpoint prefix.
async function subscribeNativePush(memberId, roomId) {
  try {
    let fcmToken = null
    PushNotifications.addListener('registration', (t) => { fcmToken = t.value })
    PushNotifications.addListener('registrationError', (e) => {
      console.error('FCM registration error', e)
    })
    const perm = await PushNotifications.requestPermissions()
    if (perm.receive !== 'granted') return false
    await PushNotifications.register()
    // The 'registration' event fires async — wait for the token.
    for (let i = 0; i < 40 && !fcmToken; i++) {
      await new Promise((r) => setTimeout(r, 250))
    }
    if (!fcmToken) return false
    localStorage.setItem('iz_fcm_token', fcmToken)
    const { error } = await supabase.from('push_subscriptions').upsert(
      {
        endpoint: `fcm:${fcmToken}`,
        keys: {},
        member_id: memberId,
        room_id: roomId,
      },
      { onConflict: 'endpoint' }
    )
    if (error) { console.error('fcm sub save failed', error); return false }
    return true
  } catch (e) {
    console.error('native push subscribe failed', e)
    return false
  }
}

// Ask permission (if needed), subscribe, and store the subscription in Supabase.
// Idempotent — calling again returns the existing subscription.
export async function subscribeToPush(memberId, roomId) {
  if (Capacitor.isNativePlatform()) return subscribeNativePush(memberId, roomId)
  if (!VAPID_PUBLIC || !('serviceWorker' in navigator) || !('PushManager' in window)) return false
  try {
    const reg = await navigator.serviceWorker.ready
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') return false
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC),
    })
    const json = sub.toJSON()
    const { error } = await supabase.from('push_subscriptions').upsert(
      {
        endpoint: json.endpoint,
        keys: json.keys,
        member_id: memberId,
        room_id: roomId,
      },
      { onConflict: 'endpoint' }
    )
    if (error) { console.error('push sub save failed', error); return false }
    localStorage.setItem('iz_push_sub', 'web')
    return true
  } catch (e) {
    console.error('push subscribe failed', e)
    return false
  }
}

// Calls the notify edge function DIRECTLY with a fake pulse — bypasses DB
// triggers entirely. Returns { ok, status, body } so the UI can show the result.
export async function sendTestNotification(memberId, roomId) {
  const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/notify`
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key },
      body: JSON.stringify({
        table: 'pulses',
        record: { room_id: roomId, member_id: memberId, kind: 'game' },
      }),
    })
    const text = await res.text()
    return { ok: res.ok, status: res.status, body: text.slice(0, 800) }
  } catch (e) {
    return { ok: false, status: 0, body: String(e?.message || e) }
  }
}

// ---- Diagnostics (shown on the Us tab) ----
export async function getPushDebug(memberId, roomId) {
  const native = Capacitor.isNativePlatform()
  const info = {
    platform: native ? '📱 Android app' : '🌐 Browser',
    native,
    permission: 'unknown',
    token: null,
    subscriptions: 0,
  }
  try {
    if (native) {
      const perm = await PushNotifications.checkPermissions()
      info.permission = perm.receive
      info.token = localStorage.getItem('iz_fcm_token')
    } else if ('Notification' in window) {
      info.permission = Notification.permission
      info.token = localStorage.getItem('iz_push_sub')
    }
    if (memberId && roomId) {
      const { count } = await supabase
        .from('push_subscriptions')
        .select('id', { count: 'exact', head: true })
        .eq('member_id', memberId)
        .eq('room_id', roomId)
      info.subscriptions = count || 0
    }
  } catch (e) {
    console.error('push debug failed', e)
  }
  return info
}
