export const normalizeSimilarityScore = value => {
  if (!Number.isFinite(value)) return null

  const ratio = value > 1 ? value / 100 : value
  return Math.max(0, Math.min(1, ratio))
}

/**
 * Keep every client screen tied to the same similarity thresholds.
 * Scores below 60% are Deepfake; Authentic starts at exactly 85%.
 */
export const getVerificationVerdict = similarity => {
  const score = normalizeSimilarityScore(similarity)

  if (score === null) return 'Unknown'
  if (score >= 0.85) return 'Authentic'
  if (score < 0.60) return 'Deepfake'
  return 'Possible Deepfake'
}

export const isDeepfakeVerdict = verdict =>
  verdict === 'Deepfake' || verdict === 'Possible Deepfake'
