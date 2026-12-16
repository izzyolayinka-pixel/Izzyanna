// FNV-1a 64-bit hash, synchronous so it works on http:// LAN testing
// (crypto.subtle is blocked on non-HTTPS pages). Fine for a 4-digit lock.
function fnv1a(str) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 // two 32-bit lanes for better mixing
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

export const hashPasscode = async (text) => fnv1a('iz:' + text)
