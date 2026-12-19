const withTrailingSlash = value => value.endsWith('/') ? value : `${value}/`

const boundMlUrl = path => {
  if (!process.env.ML_SERVICE_URL) return null
  return new URL(path.replace(/^\/+/, ''), withTrailingSlash(process.env.ML_SERVICE_URL)).toString()
}

const healthUrl = (endpointUrl, path = 'health') => {
  const url = new URL(endpointUrl)
  url.pathname = `/${path.replace(/^\/+/, '')}`
  url.search = ''
  url.hash = ''
  return url.toString()
}

export const getEmbeddingServiceUrl = () => (
  boundMlUrl('embed')
  || process.env.EMBED_SERVICE_URL
  || 'http://localhost:8000/embed'
)

export const getAntiSpoofServiceUrl = () => (
  boundMlUrl('antispoof')
  || process.env.ANTISPOOF_SERVICE_URL
  || 'http://localhost:8001/antispoof'
)

export const getEmbeddingHealthUrl = () => (
  boundMlUrl('health/embedding')
  || healthUrl(getEmbeddingServiceUrl())
)

export const getAntiSpoofHealthUrl = () => (
  boundMlUrl('health/antispoof')
  || healthUrl(getAntiSpoofServiceUrl())
)

export default {
  getEmbeddingServiceUrl,
  getAntiSpoofServiceUrl,
  getEmbeddingHealthUrl,
  getAntiSpoofHealthUrl
}
