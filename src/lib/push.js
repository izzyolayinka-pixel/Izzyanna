import { Capacitor } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { supabase } from './supabase'

const VAPID_PUBLIC = import.meta.env.VITE_VAPID_PUBLIC_KEY || ''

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
    return true
  } catch (e) {
    console.error('push subscribe failed', e)
    return false
  }
}
