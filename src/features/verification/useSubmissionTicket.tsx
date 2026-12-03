import { useCallback, useRef, useState } from 'react'
import { TurnstileWidget, type TurnstileHandle } from '@/components/shared/TurnstileWidget'
import { verificationRepository } from '@/services'
import { RepositoryError, isRepositoryError } from '@/services/errors'
import type { SubmissionScope } from '@/services/types'

/**
 * The anti-abuse check for one public form. The visitor completes Turnstile once; on submit the one-time token is
 * exchanged (server-side check) for a short-lived ticket that also covers retries and, for school images, a whole batch.
 *
 * Demo data: no widget, no ticket. Live data without a site key: the form says submissions are unavailable (fail closed).
 */
export function useSubmissionTicket(scope: SubmissionScope, siteKey: string | undefined = import.meta.env.VITE_TURNSTILE_SITE_KEY) {
  const required = verificationRepository.required
  const [token, setToken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const handle = useRef<TurnstileHandle | null>(null)
  const ticket = useRef<{ value: string; expiresAt: number; usesLeft: number } | null>(null)
  const configured = !required || !!siteKey?.trim()

  /** A ticket for the next request (undefined for demo data). Rejects 'verification_failed' when the check is not done. */
  const getTicket = useCallback(async (): Promise<string | undefined> => {
    if (!required) return undefined
    if (!configured) throw new RepositoryError('not_configured', 'Online submissions are temporarily unavailable. Please contact us on WhatsApp.')
    const t = ticket.current
    if (t && t.usesLeft > 0 && t.expiresAt - Date.now() > 30_000) {
      t.usesLeft--
      return t.value
    }
    if (!token) {
      const message = 'Please complete the security check above the button.'
      setError(message)
      throw new RepositoryError('verification_failed', message)
    }
    // The token is single-use: whatever happens, the widget is reset so a later attempt gets a fresh one.
    setToken(null)
    try {
      const s = await verificationRepository.openSession(scope, token)
      ticket.current = { value: s.ticket, expiresAt: Date.parse(s.expiresAt), usesLeft: s.uses - 1 }
      return s.ticket
    } finally {
      handle.current?.reset()
    }
  }, [required, configured, token, scope])

  /** Call with a failed submission's error: a refused ticket is dropped so the next attempt asks for a new check. */
  const onFailure = useCallback((e: unknown) => {
    if (isRepositoryError(e, 'verification_failed')) {
      ticket.current = null
      handle.current?.reset()
    }
  }, [])

  /** After a successful submission (a new submission needs a new check). */
  const done = useCallback(() => {
    ticket.current = null
  }, [])

  const widget = required ? (
    <TurnstileWidget siteKey={siteKey?.trim() || undefined} action={scope} onToken={setToken} onError={setError} handleRef={handle} error={error} />
  ) : null

  return { required, configured, getTicket, onFailure, done, widget }
}
