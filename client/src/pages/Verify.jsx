import { useState, useEffect, useRef } from 'react'
import { motion } from 'framer-motion'
import { Navigate } from 'react-router-dom'
import Recorder from '../components/Recorder'
import ResultCard from '../components/ResultCard'
import { extractAudioFeatures, flattenFeatureVector } from '../utils/audioUtils'
import { calculateSimilarity } from '../utils/audioUtils'
import { decryptData } from '../services/encryption'
import { getVoiceprint as getVoiceprintLocal, addVerificationHistory, getEncryptionKey as getEncryptionKeyLocal } from '../services/storage'
import { getVoiceprint } from '../services/userApi'
import { verifyVoice } from '../services/api'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../contexts/ToastContext'

const MAX_UPLOAD_SIZE = 50 * 1024 * 1024
const AUDIO_EXTENSIONS = new Set(['wav', 'mp3', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'webm'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'mkv', 'webm', 'ogv', 'avi', 'mpeg', 'mpg', '3gp'])
const SUPPORTED_MEDIA_TYPES = new Set([
  'audio/webm', 'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3',
  'audio/ogg', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac',
  'audio/flac', 'audio/x-flac', 'video/mp4', 'video/webm',
  'video/quicktime', 'video/x-matroska', 'video/ogg', 'video/x-msvideo',
  'video/mpeg', 'video/3gpp'
])
const MEDIA_ACCEPT = 'audio/*,video/*,.wav,.mp3,.ogg,.oga,.m4a,.aac,.flac,.webm,.mp4,.mov,.mkv,.ogv,.avi,.mpeg,.mpg,.3gp'

const getFileExtension = file => file?.name?.split('.').pop()?.toLowerCase() || ''
const isVideoMedia = file => file?.type?.startsWith('video/') || VIDEO_EXTENSIONS.has(getFileExtension(file))
const isSupportedMedia = file => SUPPORTED_MEDIA_TYPES.has(file?.type) ||
  AUDIO_EXTENSIONS.has(getFileExtension(file)) || VIDEO_EXTENSIONS.has(getFileExtension(file))
const formatFileSize = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`

const isMissingVoiceprintResponse = (responseOrError) => {
  const status = responseOrError?.status
  const message = responseOrError?.data?.error
    || responseOrError?.error
    || responseOrError?.message
    || ''

  return (
    (status === undefined || status === 404) &&
    (message === 'No voiceprint found for this user' || message === 'Voiceprint document not found')
  )
}

const Verify = () => {
  const { currentUser } = useAuth()
  const { showToast } = useToast()
  const [audioBlob, setAudioBlob] = useState(null)
  const [inputMode, setInputMode] = useState('record')
  const [selectedFile, setSelectedFile] = useState(null)
  const [previewUrl, setPreviewUrl] = useState(null)
  const [isDragging, setIsDragging] = useState(false)
  const [recorderKey, setRecorderKey] = useState(0)
  const [isProcessing, setIsProcessing] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  // null means that the API check has not produced a definitive answer yet.
  const [hasVoiceprint, setHasVoiceprint] = useState(null)
  const [isCheckingVoiceprint, setIsCheckingVoiceprint] = useState(true)
  const fileInputRef = useRef(null)

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null)
      return undefined
    }

    const nextPreviewUrl = URL.createObjectURL(selectedFile)
    setPreviewUrl(nextPreviewUrl)
    return () => URL.revokeObjectURL(nextPreviewUrl)
  }, [selectedFile])

  useEffect(() => {
    if (error) {
      showToast(error, { type: 'error' })
    }
  }, [error, showToast])

  useEffect(() => {
    if (result) {
      let type = 'info'
      if (result.verdict === 'Authentic') {
        type = 'success'
      } else if (result.verdict === 'Possible Deepfake' || result.status === 'failure') {
        type = 'error'
      } else if (result.verdict === 'Uncertain') {
        type = 'warning'
      }
      const verdictLabel = result.verdict || 'Verification complete'
      showToast(`Verification verdict: ${verdictLabel}`, { type })
    }
  }, [result, showToast])

  // Check if voiceprint exists on mount
  useEffect(() => {
    let isMounted = true

    const checkVoiceprint = async () => {
      if (!isMounted) {
        return
      }

      setIsCheckingVoiceprint(true)
      setHasVoiceprint(null)

      try {
        if (currentUser) {
          // The backend is authoritative. Only an explicit "not found" response
          // may send the user back to enrollment.
          const apiResult = await getVoiceprint()
          const apiVoiceprint = apiResult?.data?.voiceprint
            || apiResult?.voiceprint
            || apiResult?.data

          if (apiResult?.success === true && apiVoiceprint) {
            if (isMounted) {
              setHasVoiceprint(true)
            }
            return
          }

          if (apiResult?.success === false && isMissingVoiceprintResponse(apiResult)) {
            if (isMounted) {
              setHasVoiceprint(false)
            }
            return
          }
        }

        // A local voiceprint can keep verification available when the API response
        // is inconclusive, but its absence is not proof that enrollment is missing.
        const localVoiceprint = getVoiceprintLocal(currentUser?.uid)
        if (isMounted && localVoiceprint) {
          setHasVoiceprint(true)
        }
      } catch (error) {
        if (isMissingVoiceprintResponse(error)) {
          if (isMounted) {
            setHasVoiceprint(false)
          }
          return
        }

        console.warn('Unable to confirm voiceprint with API:', error)
        const localVoiceprint = getVoiceprintLocal(currentUser?.uid)
        if (isMounted && localVoiceprint) {
          setHasVoiceprint(true)
        }
      } finally {
        if (isMounted) {
          setIsCheckingVoiceprint(false)
        }
      }
    }

    checkVoiceprint()

    return () => {
      isMounted = false
    }
  }, [currentUser])

  const mapDecisionToVerdict = (decision, status) => {
    if (status && status !== 'success') {
      if (status === 'failure') return 'Failed'
      if (status === 'processing') return 'Processing'
    }

    switch (decision) {
      case 'ACCEPT':
        return 'Authentic'
      case 'CHALLENGE':
        return 'Uncertain'
      case 'REJECT':
        return 'Possible Deepfake'
      default:
        return decision || 'Uncertain'
    }
  }

  const handleRecordingComplete = (blob) => {
    setSelectedFile(null)
    setAudioBlob(blob)
    setError(null)
    setResult(null)
    setIsProcessing(false)
  }

  const handleRecorderReset = () => {
    setSelectedFile(null)
    setAudioBlob(null)
    setError(null)
    setResult(null)
    setIsProcessing(false)
  }

  const resetMediaSelection = () => {
    setSelectedFile(null)
    setAudioBlob(null)
    setResult(null)
    setError(null)
    setIsProcessing(false)
    setIsDragging(false)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const handleModeChange = mode => {
    if (mode === inputMode || isProcessing) return
    resetMediaSelection()
    setInputMode(mode)
    setRecorderKey(key => key + 1)
  }

  const selectMediaFile = file => {
    resetMediaSelection()
    if (!file) return

    if (!isSupportedMedia(file)) {
      setError('Unsupported file. Please choose a common audio or video format.')
      return
    }
    if (file.size > MAX_UPLOAD_SIZE) {
      setError('File is too large. Maximum upload size is 50 MB.')
      return
    }

    setSelectedFile(file)
    setAudioBlob(file)
  }

  const handleFileChange = event => {
    selectMediaFile(event.target.files?.[0])
  }

  const handleDrop = event => {
    event.preventDefault()
    setIsDragging(false)
    selectMediaFile(event.dataTransfer.files?.[0])
  }

  const runVerification = async (blob) => {
    if (!blob) {
      setError('No recording found. Please record your voice first.')
      return
    }

    setIsProcessing(true)
    setError(null)
    setResult(null)

    const buildComparisonFromVectors = (probeVector, referenceVector) => {
      if (
        !Array.isArray(probeVector) ||
        !Array.isArray(referenceVector) ||
        probeVector.length === 0 ||
        probeVector.length !== referenceVector.length
      ) {
        return null
      }

      const dimension = probeVector.length
      const previewCount = Math.min(96, dimension)
      const probePreview = probeVector.slice(0, previewCount)
      const referencePreview = referenceVector.slice(0, previewCount)
      const differencePreview = probePreview.map((value, idx) => value - referencePreview[idx])

      let sumDiff = 0
      let sumAbsDiff = 0
      let sumSquares = 0
      let maxAbsDiff = Number.NEGATIVE_INFINITY
      let minAbsDiff = Number.POSITIVE_INFINITY

      for (let i = 0; i < dimension; i++) {
        const diff = probeVector[i] - referenceVector[i]
        const absDiff = Math.abs(diff)
        sumDiff += diff
        sumAbsDiff += absDiff
        sumSquares += diff * diff
        if (absDiff > maxAbsDiff) maxAbsDiff = absDiff
        if (absDiff < minAbsDiff) minAbsDiff = absDiff
      }

      return {
        dimension,
        previewCount,
        probePreview,
        referencePreview,
        differencePreview,
        stats: {
          meanDiff: sumDiff / dimension,
          meanAbsDiff: sumAbsDiff / dimension,
          maxAbsDiff,
          minAbsDiff: Number.isFinite(minAbsDiff) ? minAbsDiff : 0,
          l2Distance: Math.sqrt(sumSquares)
        },
        topDeltas: probePreview
          .map((value, idx) => ({
            index: idx,
            probe: value,
            reference: referencePreview[idx],
            delta: differencePreview[idx],
            magnitude: Math.abs(differencePreview[idx])
          }))
          .sort((a, b) => b.magnitude - a.magnitude)
          .slice(0, 6)
      }
    }

    try {
      // Try API verification first
      const apiResult = await verifyVoice(blob)

      if (apiResult.success && apiResult.data?.success && apiResult.data?.data) {
        // API verification successful - use backend result
        const apiData = apiResult.data.data

        const decision = apiData.verdict || apiData.decision
        const status = apiData.status || 'success'

        const matchScore = typeof apiData.matchScore === 'number'
          ? apiData.matchScore
          : typeof apiData.scoreDetails?.matchScore === 'number'
          ? apiData.scoreDetails.matchScore
          : null

        const finalScore = typeof apiData.finalScore === 'number'
          ? apiData.finalScore
          : typeof apiData.scoreDetails?.finalScore === 'number'
          ? apiData.scoreDetails.finalScore
          : matchScore

        const syntheticScore = typeof apiData.syntheticScore === 'number'
          ? apiData.syntheticScore
          : typeof apiData.scoreDetails?.syntheticScore === 'number'
          ? apiData.scoreDetails.syntheticScore
          : null

        const riskScore = typeof apiData.riskScore === 'number'
          ? apiData.riskScore
          : typeof apiData.scoreDetails?.riskScore === 'number'
          ? apiData.scoreDetails.riskScore
          : null

        const similarity = typeof matchScore === 'number'
          ? matchScore
          : typeof finalScore === 'number'
          ? finalScore
          : typeof apiData.similarity === 'number'
          ? apiData.similarity
          : 0

        const biometricComparison = apiData.biometricComparison || null
        const featureComparison = apiData.featureComparison || null
        const featureNames = apiData.features?.names || apiData.featureSummary?.names || []
        const featureVector = apiData.features?.vector || null
        const featureSummary = apiData.featureSummary?.probe || apiData.features?.summary || null
        const referenceFeatureSummary = apiData.featureSummary?.reference || apiData.storedFeatureSummary || null

        const featurePenalty = typeof apiData.featurePenalty === 'number' ? apiData.featurePenalty : null
        const featureDrift = apiData.featureDrift || null

        const verificationResult = {
          similarity,
          verdict: mapDecisionToVerdict(decision, status),
          decision: decision || null,
          status,
          timestamp: apiData.timestamp || new Date().toISOString(),
          syntheticScore,
          finalScore,
          matchScore,
          riskScore,
          verificationId: apiData.verificationId,
          metadata: apiData.metadata || {},
          biometricComparison,
          featureComparison,
          featurePenalty,
          featureDrift,
          features: {
            names: featureNames,
            vector: featureVector,
            summary: featureSummary,
            referenceSummary: referenceFeatureSummary
          },
          details: apiData
        }

        const historyEntry = {
          ...verificationResult,
          biometricComparison: biometricComparison
            ? {
                stats: biometricComparison.stats,
                previewCount: biometricComparison.previewCount,
                dimension: biometricComparison.dimension
              }
            : null,
          featureComparison: featureComparison
            ? {
                stats: featureComparison.stats,
                previewCount: featureComparison.previewCount,
                topDeltas: featureComparison.topDeltas
              }
            : null,
          featurePenalty,
          featureDrift
        }

        addVerificationHistory(historyEntry, currentUser?.uid)

        setResult(verificationResult)
        return
      }

      // Fallback to client-side verification if API fails
      console.warn('API verification failed, falling back to client-side:', apiResult.error)

      // Uploaded files (especially video containers) must be decoded and
      // validated by the backend. Preserve its useful error instead of trying
      // browser-only audio decoding and replacing it with a generic failure.
      if (blob instanceof File) {
        throw new Error(apiResult.error || 'The uploaded media could not be verified.')
      }

      let storedVoiceprint = null
      let encryptionKey = null

      // Try to get voiceprint from API first
      if (currentUser) {
        try {
          const voiceprintApi = await getVoiceprint()
          if (voiceprintApi.success && voiceprintApi.data) {
            storedVoiceprint = voiceprintApi.data
            encryptionKey = voiceprintApi.encryptionKey
          }
        } catch (error) {
          console.warn('Failed to get voiceprint from API:', error)
        }
      }

      // Fallback to localStorage if API didn't work
      if (!storedVoiceprint) {
        storedVoiceprint = getVoiceprintLocal(currentUser?.uid)
        encryptionKey = getEncryptionKeyLocal(currentUser?.uid)
      }

      if (!storedVoiceprint) {
        setError('No voiceprint found. Please enroll your voice first.')
        return
      }

      if (!encryptionKey) {
        setError('Encryption key not found. Please enroll again.')
        return
      }

      // Extract features from new recording
      const newFeatures = await extractAudioFeatures(blob)

      // Decrypt stored features
      const storedFeatures = decryptData(storedVoiceprint.encryptedFeatures, encryptionKey)

      // Calculate similarity
      const similarity = calculateSimilarity(storedFeatures, newFeatures)

      const probeVector = flattenFeatureVector(newFeatures)
      const referenceVector = flattenFeatureVector(storedFeatures)
      const biometricComparison = buildComparisonFromVectors(probeVector, referenceVector)

      // Determine verdict
      let verdict = 'Uncertain'
      if (similarity >= 0.75) {
        verdict = 'Authentic'
      } else if (similarity < 0.5) {
        verdict = 'Possible Deepfake'
      }

      const verificationResult = {
        similarity,
        verdict,
        status: 'success',
        timestamp: new Date().toISOString(),
        features: null,
        biometricComparison
      }

      const historyEntry = {
        ...verificationResult,
        biometricComparison: biometricComparison
          ? {
              stats: biometricComparison.stats,
              previewCount: biometricComparison.previewCount,
              dimension: biometricComparison.dimension
            }
          : null
      }

      addVerificationHistory(historyEntry, currentUser?.uid)

      setResult(verificationResult)
    } catch (err) {
      console.error('Verification error:', err)
      setError(err.message || 'Failed to verify voice. Please try again.')
    } finally {
      setIsProcessing(false)
    }
  }

  const handleConfirmVerification = async () => {
    if (isProcessing) {
      return
    }

    if (!audioBlob) {
      showToast(
        inputMode === 'upload'
          ? 'Please upload a voice, audio, or video file before verifying.'
          : 'Please record your voice before verifying.',
        { type: 'info' }
      )
      return
    }

    await runVerification(audioBlob)
  }

  const handleReset = () => {
    resetMediaSelection()
    setRecorderKey(key => key + 1)
  }

  const renderSkeleton = () => (
    <div className="min-h-screen py-8 px-3 md:px-6">
      <div className="mx-auto max-w-6xl w-full space-y-10">
        <div className="card-soft rounded-3xl p-8 shadow-soft-lg">
          <div className="space-y-4">
            <div className="h-8 w-2/5 bg-dark/40 rounded-xl animate-pulse" />
            <div className="h-4 w-3/4 bg-dark/40 rounded-xl animate-pulse" />
            <div className="h-4 w-1/2 bg-dark/40 rounded-xl animate-pulse" />
          </div>
        </div>
        <div className="card-soft rounded-3xl p-8 shadow-soft-lg">
          <div className="space-y-4">
            <div className="h-40 bg-dark/40 rounded-2xl animate-pulse" />
            <div className="h-4 w-2/3 bg-dark/40 rounded-xl animate-pulse" />
            <div className="h-11 w-48 bg-dark/40 rounded-2xl animate-pulse" />
          </div>
        </div>
        <div className="card-soft rounded-2xl p-6 shadow-soft">
          <div className="h-5 w-1/4 bg-dark/40 rounded-xl animate-pulse mb-4" />
          <div className="space-y-3">
            <div className="h-4 w-full bg-dark/40 rounded-xl animate-pulse" />
            <div className="h-4 w-5/6 bg-dark/40 rounded-xl animate-pulse" />
            <div className="h-4 w-1/2 bg-dark/40 rounded-xl animate-pulse" />
          </div>
        </div>
      </div>
    </div>
  )

  if (isCheckingVoiceprint) {
    return renderSkeleton()
  }

  if (hasVoiceprint === false) {
    return <Navigate to="/enroll" replace />
  }

  return (
    <div className="min-h-screen py-8 px-3 md:px-6">
      <div className="mx-auto max-w-6xl w-full">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="text-center mb-10"
        >
          <h1 className="text-4xl md:text-5xl font-heading font-bold text-text-primary mb-4">
            Verify Your Voice
          </h1>
          <p className="text-lg text-text-secondary max-w-2xl mx-auto">
            Record your voice or upload a voice, audio, or video file to compare
            against your enrolled voiceprint and detect potential impersonation attempts.
          </p>
        </motion.div>

        {!result && (
          <>
            <div className="max-w-2xl mx-auto mb-6 grid grid-cols-2 gap-2 p-2 card-soft rounded-2xl border border-border/40">
              <button
                type="button"
                onClick={() => handleModeChange('record')}
                disabled={isProcessing}
                className={`px-4 py-3 rounded-xl font-semibold transition-all ${
                  inputMode === 'record'
                    ? 'gradient-primary text-dark shadow-soft'
                    : 'text-text-secondary hover:text-text-primary hover:bg-card/70'
                }`}
              >
                Record Voice
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('upload')}
                disabled={isProcessing}
                className={`px-4 py-3 rounded-xl font-semibold transition-all ${
                  inputMode === 'upload'
                    ? 'gradient-primary text-dark shadow-soft'
                    : 'text-text-secondary hover:text-text-primary hover:bg-card/70'
                }`}
              >
                Upload Voice / Audio / Video
              </button>
            </div>

            {inputMode === 'record' ? (
              <Recorder
                key={recorderKey}
                onRecordingComplete={handleRecordingComplete}
                onReset={handleRecorderReset}
                minDuration={10}
                maxDuration={60}
              />
            ) : (
              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                className="max-w-3xl mx-auto card-soft rounded-3xl p-6 md:p-8 border border-border/40 shadow-soft-lg"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={MEDIA_ACCEPT}
                  onChange={handleFileChange}
                  className="hidden"
                />

                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      fileInputRef.current?.click()
                    }
                  }}
                  onDragEnter={event => {
                    event.preventDefault()
                    setIsDragging(true)
                  }}
                  onDragOver={event => event.preventDefault()}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  className={`cursor-pointer rounded-2xl border-2 border-dashed px-5 py-10 text-center transition-all ${
                    isDragging
                      ? 'border-primary bg-primary/10 scale-[1.01]'
                      : 'border-border hover:border-primary/70 hover:bg-primary/5'
                  }`}
                >
                  <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/15 text-3xl">
                    ↑
                  </div>
                  <h2 className="text-xl font-semibold text-text-primary mb-2">
                    Upload Voice, Audio, or Video
                  </h2>
                  <p className="text-text-secondary text-sm">
                    Drag and drop a file here, or click to browse
                  </p>
                  <p className="mt-3 text-xs text-text-secondary/70">
                    10–60 seconds · MP3, WAV, M4A, AAC, FLAC, OGG, WebM, MP4, MOV, MKV, AVI · Max 50 MB
                  </p>
                </div>

                {selectedFile && previewUrl && (
                  <div className="mt-6 rounded-2xl border border-border/40 bg-dark/50 p-4">
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 text-left">
                        <p className="truncate font-semibold text-text-primary">{selectedFile.name}</p>
                        <p className="text-xs text-text-secondary">
                          {isVideoMedia(selectedFile) ? 'Video file' : 'Audio file'} · {formatFileSize(selectedFile.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={event => {
                          event.stopPropagation()
                          resetMediaSelection()
                        }}
                        className="rounded-xl border border-error/50 px-3 py-2 text-sm font-semibold text-error hover:bg-error/10"
                      >
                        Remove
                      </button>
                    </div>

                    {isVideoMedia(selectedFile) ? (
                      <video
                        key={previewUrl}
                        controls
                        preload="metadata"
                        src={previewUrl}
                        className="max-h-80 w-full rounded-xl bg-black"
                      >
                        Your browser cannot preview this video.
                      </video>
                    ) : (
                      <audio
                        key={previewUrl}
                        controls
                        preload="metadata"
                        src={previewUrl}
                        className="w-full"
                      >
                        Your browser cannot preview this audio.
                      </audio>
                    )}
                  </div>
                )}
              </motion.div>
            )}

            {audioBlob && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="mt-6 text-center space-y-4"
              >
                <p className="text-text-secondary text-sm">
                  {inputMode === 'upload'
                    ? 'Preview the selected file, then confirm to extract and verify its voice track.'
                    : 'Playback your recording to make sure it sounds clear. When you\'re ready, confirm to start verification.'}
                </p>
                <button
                  onClick={handleConfirmVerification}
                  disabled={isProcessing}
                  className={`px-6 py-3 rounded-2xl font-semibold transition-all shadow-soft-lg ${
                    isProcessing
                      ? 'bg-gray-600/60 text-text-secondary cursor-not-allowed'
                      : 'gradient-primary text-dark glow-hover'
                  }`}
                >
                  {isProcessing
                    ? 'Verifying...'
                    : inputMode === 'upload'
                    ? 'Upload & Verify'
                    : 'Confirm & Verify'}
                </button>
              </motion.div>
            )}

            {isProcessing && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="mt-8 text-center"
              >
                <div className="inline-flex items-center space-x-3 text-primary">
                  <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin"></div>
                  <span>Analyzing biometric signature and building comparison islands...</span>
                </div>
              </motion.div>
            )}

            {error && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="mt-6 p-4 bg-error/20 border border-error/50 rounded-2xl text-error text-center backdrop-blur-sm"
              >
                {error}
              </motion.div>
            )}
          </>
        )}

        {result && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="mt-8"
          >
            <ResultCard result={result} audioBlob={audioBlob} />
            <div className="mt-6 text-center">
              <button
                onClick={handleReset}
                className="px-6 py-3 bg-card/80 border border-border rounded-2xl font-semibold text-text-primary hover:border-primary hover:bg-card transition-all backdrop-blur-sm"
              >
                Verify Another Recording
              </button>
            </div>
          </motion.div>
        )}

        {/* Info Section */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3 }}
          className="mt-12 card-soft rounded-2xl p-6 shadow-soft"
        >
          <h3 className="text-lg font-semibold text-text-primary mb-4">🔍 How Verification Works</h3>
          <ul className="space-y-3 text-text-secondary text-sm">
            <li className="flex items-start">
              <span className="text-primary mr-2">•</span>
              <span>Your new recording is analyzed to extract biometric features</span>
            </li>
            <li className="flex items-start">
              <span className="text-primary mr-2">•</span>
              <span>Features are compared against your enrolled voiceprint using cosine similarity</span>
            </li>
            <li className="flex items-start">
              <span className="text-primary mr-2">•</span>
              <span>Similarity score ≥85% = Authentic | &lt;60% = Possible Deepfake</span>
            </li>
            <li className="flex items-start">
              <span className="text-primary mr-2">•</span>
              <span>All verification results are logged in your dashboard</span>
            </li>
          </ul>
        </motion.div>
      </div>
    </div>
  )
}

export default Verify
