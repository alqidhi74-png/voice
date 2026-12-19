import { createHash } from 'crypto'

const CHUNK_BYTES = 384 * 1024
const MAX_BYTES = 3 * 1024 * 1024
const MAX_CHUNKS = Math.ceil(MAX_BYTES / CHUNK_BYTES)
const hash = buffer => createHash('sha256').update(buffer).digest('hex')
const refFor = (db, id) => db.collection('encryptedAudio').doc(id)
const missing = () => Object.assign(new Error('Encrypted audio not found'), { code: 'ENOENT' })
const denied = () => Object.assign(new Error('Access denied'), { code: 'LOCAL_AUDIO_ACCESS_DENIED' })

// The caller has already checked that the voiceprint belongs to the authenticated user.
// This stages only ciphertext, inside the SAME atomic batch as the voiceprint metadata.
export function stageEncryptedAudio(db, batch, { voiceprintId, userId, payload }) {
  const buffer = Buffer.from(payload, 'utf8')
  if (!buffer.length || buffer.length > MAX_BYTES) throw new Error('Encrypted audio exceeds storage limit')
  const manifest = refFor(db, voiceprintId)
  const count = Math.ceil(buffer.length / CHUNK_BYTES)
  batch.create(manifest, { userId, voiceprintId, count, bytes: buffer.length, sha256: hash(buffer) })
  for (let i = 0; i < count; i++) {
    const data = buffer.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)
    batch.create(manifest.collection('chunks').doc(String(i)), { index: i, data })
  }
}

async function ownedManifest(db, voiceprintId, userId) {
  const ref = refFor(db, voiceprintId)
  const doc = await ref.get()
  if (!doc.exists) throw missing()
  const meta = doc.data()
  if (meta.userId !== userId || meta.voiceprintId !== voiceprintId) throw denied()
  if (!Number.isInteger(meta.count) || meta.count < 1 || meta.count > MAX_CHUNKS ||
      !Number.isInteger(meta.bytes) || meta.bytes < 1 || meta.bytes > MAX_BYTES) {
    throw new Error('Invalid encrypted audio manifest')
  }
  return { ref, meta }
}

export async function readEncryptedAudio(db, { voiceprintId, userId }) {
  const { ref, meta } = await ownedManifest(db, voiceprintId, userId)
  const chunks = await Promise.all(Array.from({ length: meta.count }, (_, i) =>
    ref.collection('chunks').doc(String(i)).get()))
  const parts = chunks.map((doc, i) => {
    if (!doc.exists || doc.data().index !== i) throw new Error('Missing encrypted audio chunk')
    const part = Buffer.from(doc.data().data)
    if (part.length < 1 || part.length > CHUNK_BYTES) throw new Error('Invalid encrypted audio chunk')
    return part
  })
  const buffer = Buffer.concat(parts)
  if (buffer.length !== meta.bytes || hash(buffer) !== meta.sha256) throw new Error('Encrypted audio integrity mismatch')
  return buffer
}

export async function deleteEncryptedAudio(db, { voiceprintId, userId }) {
  try {
    const { ref, meta } = await ownedManifest(db, voiceprintId, userId)
    const batch = db.batch()
    for (let i = 0; i < meta.count; i++) batch.delete(ref.collection('chunks').doc(String(i)))
    batch.delete(ref)
    await batch.commit()
    return { deleted: true }
  } catch (error) {
    if (error.code === 'ENOENT') return { deleted: false, missing: true }
    throw error
  }
}
