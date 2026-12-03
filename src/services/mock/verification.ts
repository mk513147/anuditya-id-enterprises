import type { VerificationRepository } from '../types'

/** Demo data needs no anti-abuse check: nothing is sent anywhere, and the forms show no Turnstile widget. */
export const mockVerificationRepository: VerificationRepository = {
  required: false,
  async openSession() {
    return { ticket: 'demo', expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(), uses: 1000 }
  },
}
