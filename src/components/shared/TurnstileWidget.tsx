import { ShieldAlert } from 'lucide-react'
import { useEffect, useRef } from 'react'

/**
 * Cloudflare Turnstile, the anti-abuse check in front of the public forms (audit finding SR-01). It only produces a
 * one-time token; the token is worth nothing until the server verifies it with the secret key, which never reaches the
 * browser. Rendered only for live data (demo data needs no check).
 */
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface TurnstileApi {
  render(el: HTMLElement, options: Record<string, unknown>): string
  reset(id: string): void
  remove(id: string): void
}
declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let loading: Promise<TurnstileApi> | null = null
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = SCRIPT_SRC
    s.async = true
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile missing')))
    s.onerror = () => {
      loading = null
      reject(new Error('turnstile failed to load'))
    }
    document.head.appendChild(s)
  })
  return loading
}

export interface TurnstileHandle {
  reset(): void
}

export function TurnstileWidget({
  siteKey, action, onToken, onError, handleRef, error,
}: {
  siteKey: string | undefined
  /** The form this check is for; the server refuses a token solved for another form. */
  action: string
  onToken: (token: string | null) => void
  onError: (message: string | null) => void
  handleRef: { current: TurnstileHandle | null }
  error?: string | null
}) {
  const box = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onToken, onError })
  useEffect(() => {
    callbacks.current = { onToken, onError }
  }, [onToken, onError])

  useEffect(() => {
    if (!siteKey || !box.current) return
    let id: string | null = null
    let api: TurnstileApi | null = null
    let cancelled = false
    loadTurnstile()
      .then((t) => {
        if (cancelled || !box.current) return
        api = t
        id = t.render(box.current, {
          sitekey: siteKey,
          action,
          theme: 'auto',
          size: 'flexible',
          callback: (token: string) => { callbacks.current.onError(null); callbacks.current.onToken(token) },
          'expired-callback': () => callbacks.current.onToken(null),
          'timeout-callback': () => callbacks.current.onToken(null),
          'error-callback': () => {
            callbacks.current.onToken(null)
            callbacks.current.onError('The security check could not run. Please reload the page and try again.')
          },
        })
        handleRef.current = { reset: () => { if (api && id) api.reset(id) } }
      })
      .catch(() => callbacks.current.onError('The security check could not be loaded. Check your connection, then reload the page.'))
    return () => {
      cancelled = true
      handleRef.current = null
      if (api && id) api.remove(id)
    }
  }, [siteKey, action, handleRef])

  if (!siteKey) {
    return (
      <p role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-destructive/30 bg-red-50 p-3 text-sm text-destructive" data-testid="turnstile-not-configured">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        Online submissions are temporarily unavailable (the security check is not set up). Please contact us on WhatsApp.
      </p>
    )
  }
  return (
    <div className="mb-3" data-testid="turnstile">
      <div ref={box} />
      {error && <p role="alert" className="mt-1 text-sm text-destructive">{error}</p>}
    </div>
  )
}
