import { join } from 'path'
import { tmpdir } from 'os'

export const AUDIO_UPLOAD_DIR = process.env.UPLOAD_DIR ||
  (process.env.VERCEL ? join(tmpdir(), 'voice-identity-shield', 'uploads') : './uploads')

export const uploadLimit = (value, fallback) => {
  const parsed = Number(value)
  const requested = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
  // Reserve room for multipart headers and metadata under the 4.5 MB Hobby limit.
  return process.env.VERCEL ? Math.min(requested, 4 * 1024 * 1024) : requested
}
