/**
 * The answer while the gateway is not configured (a required setting is missing or invalid): every request is refused
 * with 503 and nothing is processed. For the site's own origins (ALLOWED_ORIGINS, read on its own so it works even when
 * other settings are broken) the answer carries CORS headers, so the browser shows "Submissions are temporarily
 * unavailable" instead of an opaque CORS error. Other origins get no CORS headers.
 */
export function unavailableHandler(allowedOriginsRaw: string | undefined): (req: Request) => Response {
  const allowed = (allowedOriginsRaw ?? '').split(',').map((o) => o.trim()).filter((o) => /^https?:\/\/[^/\s]+$/.test(o))
  return (req) => {
    const origin = req.headers.get('origin')
    const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    if (origin && allowed.includes(origin)) {
      headers.set('access-control-allow-origin', origin)
      headers.set('vary', 'Origin')
      if (req.method === 'OPTIONS') {
        headers.set('access-control-allow-methods', 'POST, OPTIONS')
        headers.set('access-control-allow-headers', 'authorization, apikey, x-client-info, content-type')
        return new Response(null, { status: 204, headers })
      }
    }
    return new Response(JSON.stringify({ error: 'not_configured', message: 'Submissions are temporarily unavailable. Please try again later.' }), { status: 503, headers })
  }
}
