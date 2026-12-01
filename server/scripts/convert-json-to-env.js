#!/usr/bin/env node

/**
 * Script to convert Firebase service account JSON file to .env format
 * Usage: node scripts/convert-json-to-env.js <path-to-json-file>
 */

import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const jsonFilePath = process.argv[2]
const envFilePath = join(__dirname, '../.env')
const clientEnvFilePath = join(__dirname, '../../client/.env')

const parseEnv = (content) => {
  const values = new Map()

  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/)
    if (!match) continue

    let value = match[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    values.set(match[1], value)
  }

  return values
}

const mergeEnv = (content, updates) => {
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const seen = new Set()
  const lines = content.split(/\r?\n/).map((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=/)
    if (!match || !updates.has(match[1])) return line

    seen.add(match[1])
    return `${match[1]}=${updates.get(match[1])}`
  })

  const missing = [...updates.entries()].filter(([key]) => !seen.has(key))
  if (missing.length > 0) {
    if (lines.at(-1) !== '') lines.push('')
    lines.push('# Firebase configuration')
    for (const [key, value] of missing) lines.push(`${key}=${value}`)
  }

  return `${lines.join(newline).replace(/(?:\r?\n)*$/, '')}${newline}`
}

// Validate that JSON file path is provided
if (!jsonFilePath) {
  console.error('❌ Error: JSON file path is required')
  console.error('Usage: node scripts/convert-json-to-env.js <path-to-json-file>')
  console.error('Example: node scripts/convert-json-to-env.js ../path/to/service-account.json')
  process.exit(1)
}

// Check if file exists
if (!existsSync(jsonFilePath)) {
  console.error(`❌ Error: File not found: ${jsonFilePath}`)
  process.exit(1)
}

try {
  // Read the JSON file
  const jsonContent = readFileSync(jsonFilePath, 'utf8')
  const serviceAccount = JSON.parse(jsonContent)

  if (
    serviceAccount.type !== 'service_account' ||
    !serviceAccount.project_id ||
    !serviceAccount.private_key ||
    !serviceAccount.client_email
  ) {
    throw new Error('The JSON file is not a valid Firebase service account key')
  }

  const updates = new Map([
    ['FIREBASE_TYPE', serviceAccount.type],
    ['FIREBASE_PROJECT_ID', serviceAccount.project_id],
    ['FIREBASE_PRIVATE_KEY_ID', serviceAccount.private_key_id],
    ['FIREBASE_PRIVATE_KEY', `"${serviceAccount.private_key.replace(/\n/g, '\\n')}"`],
    ['FIREBASE_CLIENT_EMAIL', serviceAccount.client_email],
    ['FIREBASE_CLIENT_ID', serviceAccount.client_id],
    ['FIREBASE_AUTH_URI', serviceAccount.auth_uri],
    ['FIREBASE_TOKEN_URI', serviceAccount.token_uri],
    ['FIREBASE_AUTH_PROVIDER_X509_CERT_URL', serviceAccount.auth_provider_x509_cert_url],
    ['FIREBASE_CLIENT_X509_CERT_URL', serviceAccount.client_x509_cert_url],
    ['FIREBASE_UNIVERSE_DOMAIN', serviceAccount.universe_domain || 'googleapis.com']
  ])

  // The web API key and bucket belong to the registered Firebase web app.
  // Copy them from the client configuration while ensuring both sides target
  // the same Firebase project.
  if (existsSync(clientEnvFilePath)) {
    const clientEnv = parseEnv(readFileSync(clientEnvFilePath, 'utf8'))
    const clientProjectId = clientEnv.get('VITE_FIREBASE_PROJECT_ID')

    if (clientProjectId && clientProjectId !== serviceAccount.project_id) {
      throw new Error('Client and service account Firebase project IDs do not match')
    }

    const webApiKey = clientEnv.get('VITE_FIREBASE_API_KEY')
    const storageBucket = clientEnv.get('VITE_FIREBASE_STORAGE_BUCKET')
    if (webApiKey) updates.set('FIREBASE_WEB_API_KEY', webApiKey)
    if (storageBucket) updates.set('FIREBASE_STORAGE_BUCKET', storageBucket)
  }

  const currentEnv = existsSync(envFilePath)
    ? readFileSync(envFilePath, 'utf8')
    : 'PORT=3000\nNODE_ENV=development\n'
  writeFileSync(envFilePath, mergeEnv(currentEnv, updates), 'utf8')
  
  console.log('✅ Firebase values were safely merged into server/.env')
  console.log('🔒 Existing non-Firebase settings were preserved')
  
} catch (error) {
  console.error('❌ Error converting JSON to .env:', error.message)
  process.exit(1)
}

