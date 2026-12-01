import 'dotenv/config'
import { getAuth, getFirestore } from '../src/config/firebase.js'

const email = String(process.argv[2] || '').trim().toLowerCase()
const role = String(process.argv[3] || 'admin').trim().toLowerCase()

if (!email || !email.includes('@') || !['admin', 'user'].includes(role)) {
  console.error('Usage: npm run admin:set-role -- user@example.com [admin|user]')
  process.exit(1)
}

try {
  const auth = getAuth()
  const user = await auth.getUserByEmail(email)
  const customClaims = { ...(user.customClaims || {}), role }

  await auth.setCustomUserClaims(user.uid, customClaims)
  await auth.revokeRefreshTokens(user.uid)
  await getFirestore().collection('users').doc(user.uid).set({
    role,
    updatedAt: new Date()
  }, { merge: true })

  console.log(`Role updated: ${email} -> ${role}`)
  console.log('The user must sign in again to receive the updated role.')
  process.exit(0)
} catch (error) {
  if (error.code === 'auth/user-not-found') {
    console.error(`No Firebase Authentication account exists for ${email}.`)
  } else {
    console.error(`Failed to update role: ${error.message}`)
  }
  process.exit(1)
}
