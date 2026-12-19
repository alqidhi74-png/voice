import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { stageEncryptedAudio, readEncryptedAudio, deleteEncryptedAudio } from '../src/services/firestoreAudioStorage.js'

function mockFirestore() {
  const records = new Map()
  const ref = path => ({
    path,
    collection: name => ({ doc: id => ref(path + '/' + name + '/' + id) }),
    get: async () => ({ exists: records.has(path), data: () => records.get(path) })
  })
  const batch = () => {
    const operations = []
    return {
      create: (r, data) => operations.push(() => {
        if (records.has(r.path)) throw new Error('already exists')
        records.set(r.path, data)
      }),
      delete: r => operations.push(() => records.delete(r.path)),
      commit: async () => { for (const op of operations) op() }
    }
  }
  return { records, collection: name => ({ doc: id => ref(name + '/' + id) }), batch }
}

test('ciphertext chunks round-trip, owner access, integrity checks and deletion', async () => {
  const db = mockFirestore()
  const voiceprintId = 'voice-test'
  const userId = 'owner-test'
  const payload = JSON.stringify({ data: randomBytes(700000).toString('base64') })
  const batch = db.batch()
  stageEncryptedAudio(db, batch, { voiceprintId, userId, payload })
  assert.equal(db.records.size, 0)
  await batch.commit()
  assert.ok(db.records.size > 2)
  assert.equal((await readEncryptedAudio(db, { voiceprintId, userId })).toString(), payload)
  await assert.rejects(readEncryptedAudio(db, { voiceprintId, userId: 'other' }), { code: 'LOCAL_AUDIO_ACCESS_DENIED' })
  await assert.rejects(deleteEncryptedAudio(db, { voiceprintId, userId: 'other' }), { code: 'LOCAL_AUDIO_ACCESS_DENIED' })
  const chunk = db.records.get('encryptedAudio/voice-test/chunks/0')
  chunk.data = Buffer.from('damaged')
  await assert.rejects(readEncryptedAudio(db, { voiceprintId, userId }), /integrity mismatch/)
  assert.equal((await deleteEncryptedAudio(db, { voiceprintId, userId })).deleted, true)
  assert.equal(db.records.size, 0)
  await assert.rejects(readEncryptedAudio(db, { voiceprintId, userId }), { code: 'ENOENT' })
})
test('rejects oversized ciphertext before writing', () => {
  const db = mockFirestore()
  assert.throws(() => stageEncryptedAudio(db, db.batch(), {
    voiceprintId: 'large', userId: 'owner', payload: 'X'.repeat(3 * 1024 * 1024 + 1)
  }), /storage limit/)
})
