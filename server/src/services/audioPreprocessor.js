/**
 * Audio Preprocessing Service
 * Handles: denoise, VAD, normalize, resample to 16kHz
 */

// Import fluent-ffmpeg (CommonJS module)
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const ffmpeg = require('fluent-ffmpeg')
import { promises as fs } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { execFileSync } from 'child_process'
import { logger } from '../utils/logger.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const mediaRoot = join(__dirname, '..', '..', 'vendor', 'media')
const ffmpegPath = process.env.FFMPEG_PATH || (process.env.VERCEL ? join(mediaRoot, 'ffmpeg') : 'ffmpeg')
const ffprobePath = process.env.FFPROBE_PATH || (process.env.VERCEL ? join(mediaRoot, 'ffprobe') : 'ffprobe')

let ffmpegAvailable = false
try {
  execFileSync(ffmpegPath, ['-version'], { stdio: 'ignore', timeout: 5000 })
  execFileSync(ffprobePath, ['-version'], { stdio: 'ignore', timeout: 5000 })
  // fluent-ffmpeg needs actual paths only for bundled binaries, otherwise use PATH.
  if (process.env.VERCEL || process.env.FFMPEG_PATH) ffmpeg.setFfmpegPath(ffmpegPath)
  if (process.env.VERCEL || process.env.FFPROBE_PATH) ffmpeg.setFfprobePath(ffprobePath)
  if (process.env.VERCEL) {
    const wav = execFileSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=440:duration=0.2', '-ar', '16000', '-ac', '1',
      '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'], { timeout: 5000, maxBuffer: 100000 })
    const probe = JSON.parse(execFileSync(ffprobePath, ['-v', 'error', '-show_streams',
      '-of', 'json', '-i', 'pipe:0'], { input: wav, timeout: 5000, encoding: 'utf8' }))
    if (!probe.streams?.some(stream => stream.codec_name === 'pcm_s16le' && stream.sample_rate === '16000')) {
      throw new Error('Bundled FFmpeg encode/probe smoke test failed')
    }
  }
  ffmpegAvailable = true
  logger.info('FFmpeg and FFprobe are available')
} catch (error) {
  logger.error('FFmpeg or FFprobe unavailable:', error.message)
}
export const mediaToolsReady = () => ffmpegAvailable

// Target sample rate (16kHz as per Technical Plan)
const TARGET_SAMPLE_RATE = 16000
const TARGET_CHANNELS = 1 // Mono
const TARGET_BIT_DEPTH = 16

/**
 * Preprocess audio file
 * @param {string} inputPath - Path to input audio file
 * @param {string} outputPath - Path to save processed audio
 * @param {Object} options - Processing options
 * @returns {Promise<Object>} - Processing result with metadata
 */
export const preprocessAudio = async (inputPath, outputPath, options = {}) => {
  if (!ffmpegAvailable) {
    throw new Error('FFmpeg is not installed. Please install FFmpeg to enable audio processing. See docs/FFMPEG_WINDOWS_MANUAL.md')
  }

  const {
    enableDenoise = true,
    enableVAD = true,
    enableNormalize = true,
    targetSampleRate = TARGET_SAMPLE_RATE
  } = options

  return new Promise((resolve, reject) => {
    try {
      let command = ffmpeg(inputPath)
        .inputOptions(['-protocol_whitelist file,pipe'])
        .noVideo()
        .duration(61)
        .audioCodec('pcm_s16le') // 16-bit PCM
        .audioChannels(TARGET_CHANNELS) // Mono
        .audioFrequency(targetSampleRate) // Resample to target rate
        .format('wav') // Output as WAV

      // Normalize audio (peak normalization)
      if (enableNormalize) {
        command = command.audioFilters('loudnorm=I=-16:TP=-1.5:LRA=11')
      }

      // Basic noise reduction (simple high-pass filter to remove low-frequency noise)
      if (enableDenoise) {
        command = command.audioFilters('highpass=f=80') // High-pass filter at 80Hz
      }

      // VAD will be done after processing by analyzing the audio
      command
        .on('start', (commandLine) => {
          logger.debug('FFmpeg command:', commandLine)
        })
        .on('progress', (progress) => {
          logger.debug('Processing progress:', progress.percent)
        })
        .on('end', async () => {
          try {
            // After FFmpeg processing, apply VAD if enabled
            let finalOutputPath = outputPath
            if (enableVAD) {
              finalOutputPath = await applyVAD(outputPath, outputPath.replace('.wav', '_vad.wav'))
            }

            // Get audio metadata
            const metadata = await getAudioMetadata(finalOutputPath)

            resolve({
              success: true,
              outputPath: finalOutputPath,
              metadata
            })
          } catch (error) {
            reject(new Error(`Post-processing failed: ${error.message}`))
          }
        })
        .on('error', (error) => {
          logger.error('FFmpeg error:', error.message)
          reject(new Error(`Audio processing failed: ${error.message}`))
        })
        .save(outputPath)
    } catch (error) {
      reject(new Error(`Failed to start audio processing: ${error.message}`))
    }
  })
}

/**
 * Apply Voice Activity Detection (VAD) - trim silence
 * @param {string} inputPath - Input audio file
 * @param {string} outputPath - Output audio file
 * @returns {Promise<string>} - Path to processed file
 */
const applyVAD = async (inputPath, outputPath) => {
  return new Promise((resolve, reject) => {
    // Use FFmpeg's silencedetect filter to find silence
    // Then trim silence from start and end
    ffmpeg(inputPath)
      .audioFilters([
        'silenceremove=start_periods=1:start_silence=0.3:start_threshold=-50dB',
        'areverse',
        'silenceremove=start_periods=1:start_silence=0.3:start_threshold=-50dB',
        'areverse'
      ])
      .on('end', () => {
        resolve(outputPath)
      })
      .on('error', (error) => {
        logger.warn('VAD processing failed, using original:', error.message)
        // If VAD fails, return original file
        resolve(inputPath)
      })
      .save(outputPath)
  })
}

/**
 * Get audio metadata
 * @param {string} filePath - Audio file path
 * @returns {Promise<Object>} - Audio metadata
 */
const getAudioMetadata = (filePath) => {
  if (!ffmpegAvailable) {
    return Promise.reject(new Error('FFmpeg is not installed. Please install FFmpeg to enable audio processing.'))
  }

  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, ['-protocol_whitelist', 'file,pipe'], (error, metadata) => {
      if (error) {
        reject(new Error(`Failed to get metadata: ${error.message}`))
        return
      }

      const audioStream = metadata.streams.find(stream => stream.codec_type === 'audio')
      
      if (!audioStream) {
        reject(new Error('No audio stream found'))
        return
      }

      const parsedDuration = Number(metadata.format.duration)

      resolve({
        // Chrome MediaRecorder WebM files commonly report "N/A" here. FFmpeg
        // can still decode them, so preserve an unknown duration as null and
        // validate the normalized WAV duration after preprocessing.
        duration: Number.isFinite(parsedDuration) ? parsedDuration : null,
        sampleRate: audioStream.sample_rate || TARGET_SAMPLE_RATE,
        channels: audioStream.channels || TARGET_CHANNELS,
        bitrate: metadata.format.bit_rate || 0,
        format: metadata.format.format_name || 'wav',
        size: metadata.format.size || 0,
        codec: audioStream.codec_name || 'pcm_s16le'
      })
    })
  })
}

/**
 * Validate audio file
 * @param {string} filePath - Audio file path
 * @returns {Promise<Object>} - Validation result
 */
export const validateAudioFile = async (filePath) => {
  try {
    const metadata = await getAudioMetadata(filePath)
    
    // Check minimum duration (10 seconds as per client requirement)
    const minDuration = 10
    const maxDuration = 60
    
    if (Number.isFinite(metadata.duration) && metadata.duration < minDuration) {
      return {
        valid: false,
        error: `Audio too short. Minimum duration is ${minDuration} seconds.`,
        metadata
      }
    }

    if (Number.isFinite(metadata.duration) && metadata.duration > maxDuration) {
      return {
        valid: false,
        error: `Audio too long. Maximum duration is ${maxDuration} seconds.`,
        metadata
      }
    }

    return {
      valid: true,
      metadata
    }
  } catch (error) {
    return {
      valid: false,
      error: `Invalid audio file: ${error.message}`,
      metadata: null
    }
  }
}

/**
 * Clean up temporary files
 * @param {string[]} filePaths - Array of file paths to delete
 */
export const cleanupFiles = async (filePaths) => {
  for (const filePath of filePaths) {
    try {
      await fs.unlink(filePath)
      logger.debug('Cleaned up file:', filePath)
    } catch (error) {
      logger.warn('Failed to cleanup file:', filePath, error.message)
    }
  }
}

export default {
  preprocessAudio,
  validateAudioFile,
  cleanupFiles,
  TARGET_SAMPLE_RATE,
  TARGET_CHANNELS
}

