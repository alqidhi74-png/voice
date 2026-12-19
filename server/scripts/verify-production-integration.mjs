// Temporary commissioning task. Uses credentials already stored as Vercel Production secrets.
import { randomUUID, randomBytes } from 'crypto'
import { initializeFirebase, getFirestore } from '../src/config/firebase.js'
import { stageEncryptedAudio, readEncryptedAudio, deleteEncryptedAudio } from '../src/services/firestoreAudioStorage.js'
import { encryptData, decryptData } from '../src/services/encryption.js'

if (process.env.VERCEL_ENV !== 'production') process.exit(0)
if (process.env.FIREBASE_PROJECT_ID !== 'vsheild-180bc') {
  console.warn('[commissioning] Firebase project credential unavailable at build')
  process.exit(0)
}
const domain = 'voice-shc-team.vercel.app'
const app = initializeFirebase()
const db = getFirestore()
const id = 'diagnostic-' + randomUUID()
const options = { voiceprintId: id, userId: 'diagnostic-no-user' }
let wrote = false
try {
  const original = randomBytes(500000)
  const key = randomBytes(32)
  const payload = JSON.stringify(encryptData(original, key))
  const batch = db.batch()
  stageEncryptedAudio(db, batch, { ...options, payload })
  await batch.commit()
  wrote = true
  const restored = await readEncryptedAudio(db, options)
  const decrypted = decryptData(JSON.parse(restored.toString('utf8')), key)
  if (!Buffer.isBuffer(decrypted) || !decrypted.equals(original)) throw new Error('Ciphertext round-trip failed')
  console.log('[commissioning] Firestore live encrypted storage round-trip passed')
} catch (error) {
  console.warn('[commissioning] Firestore storage test failed:', error.code || error.name)
} finally {
  if (wrote) {
    try {
      const result = await deleteEncryptedAudio(db, options)
      if (!result.deleted) throw new Error('Cleanup failed')
      console.log('[commissioning] Diagnostic ciphertext deleted')
    } catch (error) {
      console.warn('[commissioning] Diagnostic cleanup failed:', error.code || error.name)
    }
  }
}

try {
  const credential = app.options.credential
  const token = await credential.getAccessToken()
  const baseUrl = 'https://identitytoolkit.googleapis.com/admin/v2/projects/vsheild-180bc/config'
  const headers = { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' }
  const current = await fetch(baseUrl, { headers, signal: AbortSignal.timeout(15000) })
  if (!current.ok) throw Object.assign(new Error('Config read failed'), { code: current.status })
  const data = await current.json()
  if (!Array.isArray(data.authorizedDomains) || data.authorizedDomains.some(value => typeof value !== 'string')) {
    throw new Error('Existing authorized domain list unavailable; no changes made')
  }
  if (!data.authorizedDomains.includes(domain)) {
    const updated = await fetch(baseUrl + '?updateMask=authorizedDomains', {
      method: 'PATCH', headers, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ authorizedDomains: [...new Set([...data.authorizedDomains, domain])] })
    })
    if (!updated.ok) throw Object.assign(new Error('Config update failed'), { code: updated.status })
  }
  const verified = await fetch(baseUrl, { headers, signal: AbortSignal.timeout(15000) })
  if (!verified.ok || !(await verified.json()).authorizedDomains?.includes(domain)) {
    throw new Error('Could not verify authorized domain')
  }
  console.log('[commissioning] Firebase OAuth domain verified: ' + domain)
} catch (error) {
  console.warn('[commissioning] Firebase OAuth domain configuration failed:', error.code || error.name)
}
