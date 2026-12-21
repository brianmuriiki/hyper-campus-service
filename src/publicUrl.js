const isLoopback = (hostname) => ['localhost', '127.0.0.1', '::1'].includes(hostname.toLowerCase())

export function publicApiBaseUrl(req) {
  const configured = process.env.API_PUBLIC_URL?.trim()
  if (configured) {
    try {
      const url = new URL(configured)
      if (!isLoopback(url.hostname)) {
        const path = url.pathname.replace(/\/?api\/v1\/?$/, '').replace(/\/$/, '')
        return `${url.origin}${path}`
      }
    } catch {}
  }

  const host = req.get('host')
  if (host && /^[a-z\d.-]+(?::\d+)?$/i.test(host)) {
    const protocol = process.env.NODE_ENV === 'production' ? 'https' : req.protocol
    return `${protocol}://${host}`
  }

  throw new Error('Could not determine the public API URL. Set API_PUBLIC_URL to the deployed API origin.')
}
