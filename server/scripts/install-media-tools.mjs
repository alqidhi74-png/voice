// Download a pinned LGPL FFmpeg build from the project's official linked Linux build provider.
import { createHash } from 'crypto'
import { mkdir, writeFile, mkdtemp, rm, chmod } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { execFileSync } from 'child_process'

if (!process.env.VERCEL) process.exit(0)
if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Unsupported media build platform')
const url = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-19-13-21/ffmpeg-n8.1.4-43-gfc652537fd-linux64-lgpl-8.1.tar.xz'
const expected = '1ffe1afc182908682c9ae5cfc3333afd856868ec03f9d9d75914a3a5cac3895a'
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'media')
const temp = await mkdtemp(join(tmpdir(), 'voice-media-'))
try {
  const r = await fetch(url, { signal: AbortSignal.timeout(120000) })
  if (!r.ok) throw new Error('Media download failed: ' + r.status)
  const bytes = Buffer.from(await r.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Media archive integrity check failed')
  const archive = join(temp, 'media.tar.xz')
  await writeFile(archive, bytes)
  await mkdir(root, { recursive: true })
  // Extract only the two trusted executable files; no tar member path is user controlled.
  const listing = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' }).split('\n')
  for (const executable of ['ffmpeg', 'ffprobe']) {
    const member = listing.find(s => new RegExp('^[^/]+/bin/' + executable + '$').test(s))
    if (!member) throw new Error('Missing ' + executable)
    execFileSync('tar', ['-xJf', archive, '-C', root, '--strip-components=2', member])
    await chmod(join(root, executable), 0o755)
    execFileSync(join(root, executable), ['-version'], { stdio: 'ignore' })
  }
  console.log('Bundled pinned FFmpeg and FFprobe for Vercel')
} finally {
  await rm(temp, { recursive: true, force: true })
}
