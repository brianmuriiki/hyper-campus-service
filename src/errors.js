export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export function errorHandler(error, _req, res, _next) {
  if (res.headersSent) return
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'invalid_json', message: 'Request body must contain valid JSON.' } })
  }
  if (error.code === '23505') {
    return res.status(409).json({ error: { code: 'already_exists', message: 'A record with these details already exists.' } })
  }
  if (error.code === '23503' || error.code === '23514' || error.code === '22P02') {
    return res.status(400).json({ error: { code: 'invalid_reference', message: 'The request refers to invalid data.' } })
  }
  if (error instanceof ApiError) {
    return res.status(error.status).json({
      error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) },
    })
  }
  console.error(error)
  return res.status(500).json({ error: { code: 'internal_error', message: 'An unexpected error occurred.' } })
}
