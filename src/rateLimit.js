import { ApiError } from './errors.js'

export function rateLimit({ limit, windowMs, key = (req) => req.ip }) {
  const buckets = new Map()
  const cleanup = setInterval(() => {
    const now = Date.now()
    for (const [id, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(id)
  }, windowMs)
  cleanup.unref()

  return (req, _res, next) => {
    const id = key(req)
    const now = Date.now()
    let bucket = buckets.get(id)
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs }
      buckets.set(id, bucket)
    }
    bucket.count += 1
    if (bucket.count > limit) return next(new ApiError(429, 'rate_limited', 'Too many requests. Try again shortly.'))
    next()
  }
}
