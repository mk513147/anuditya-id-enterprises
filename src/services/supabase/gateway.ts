import { RepositoryError, type RepositoryErrorCode } from '../errors'
import type { SubmissionScope, SubmissionTicket, VerificationRepository } from '../types'
import { repositoryError, requireClient, type Client } from './shared'

/**
 * Calls to the submission gateway (Edge Function `submissions`). Every public submission and every image upload goes
 * through it: the browser can no longer write to Storage or call the submit functions itself (migration
 * 20261022090001). The gateway answers errors as `{ error, message, field? }` with our own wording, so the message can
 * be shown; anything else becomes a generic error.
 */
export const GATEWAY = 'submissions'

const KNOWN: RepositoryErrorCode[] = ['invalid_input', 'school_unavailable', 'duplicate_image', 'permission_denied', 'not_found', 'rate_limited', 'verification_failed', 'not_configured', 'no_change', 'invalid_status', 'unknown']

interface GatewayErrorBody {
  error?: string
  message?: string
  field?: string
}

async function readErrorBody(error: unknown): Promise<GatewayErrorBody | null> {
  const ctx = (error as { context?: unknown } | null)?.context
  if (ctx instanceof Response) {
    try {
      return (await ctx.clone().json()) as GatewayErrorBody
    } catch {
      return null
    }
  }
  return null
}

/** Maps a failed gateway call to a RepositoryError (never the raw server text unless it is the gateway's own message). */
export async function toGatewayError(error: unknown): Promise<RepositoryError> {
  const name = (error as { name?: string } | null)?.name ?? ''
  if (name === 'FunctionsFetchError') return repositoryError('network')
  const body = await readErrorBody(error)
  const code = KNOWN.find((c) => c === body?.error)
  if (!code) return repositoryError(name === 'FunctionsRelayError' ? 'network' : 'unknown')
  const message = typeof body?.message === 'string' && body.message.length <= 300 ? body.message : undefined
  const err = message ? new RepositoryError(code, message) : repositoryError(code)
  if (code === 'invalid_input' && body?.field && /^[a-zA-Z]{1,20}$/.test(body.field)) err.fieldErrors = { [body.field]: err.message }
  return err
}

export type GatewayFields = Record<string, string | File | Blob | null | undefined>

/** Posts one multipart request to the gateway and returns its JSON answer. */
export async function callGateway<T>(client: Client | null, fields: GatewayFields): Promise<T> {
  const c = requireClient(client)
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) {
    if (v === null || v === undefined) continue
    if (v instanceof File) body.set(k, v, v.name)
    else if (v instanceof Blob) body.set(k, v)
    else body.set(k, v)
  }
  let res: { data: unknown; error: unknown }
  try {
    res = await c.functions.invoke(GATEWAY, { body })
  } catch {
    throw repositoryError('network')
  }
  if (res.error) throw await toGatewayError(res.error)
  return res.data as T
}

export function requireTicket(ticket: string | undefined): string {
  if (!ticket) throw repositoryError('verification_failed', 'Please complete the security check first.')
  return ticket
}

export function createSupabaseVerificationRepository(client: Client | null): VerificationRepository {
  return {
    required: true,
    async openSession(scope: SubmissionScope, token: string): Promise<SubmissionTicket> {
      if (!token) throw repositoryError('verification_failed', 'Please complete the security check first.')
      const r = await callGateway<{ ticket?: string; expiresAt?: string; uses?: number }>(client, { action: 'session', scope, token })
      if (!r?.ticket || !r.expiresAt) throw repositoryError('unknown')
      return { ticket: r.ticket, expiresAt: r.expiresAt, uses: Number(r.uses) || 1 }
    },
  }
}

/**
 * Submission attempts in this page session, keyed by the File chosen and the other details. A retry of the SAME attempt
 * (e.g. after a network error) reuses its request id, so the gateway finds the object it already stored and the database
 * answers with the original result instead of creating a duplicate. Changed details or another file start a new attempt.
 * Memory only, never browser storage.
 */
const attempts = new WeakMap<object, { key: string; requestId: string }>()

export function attemptId(file: object, details: unknown): string {
  const key = JSON.stringify(details)
  const known = attempts.get(file)
  if (known && known.key === key) return known.requestId
  const requestId = crypto.randomUUID()
  attempts.set(file, { key, requestId })
  return requestId
}

/** After success, or when the server refused the details (a corrected retry must be a new attempt). */
export function endAttempt(file: object, error?: unknown): void {
  const code = (error as { code?: string } | undefined)?.code
  if (error === undefined || code === 'invalid_input' || code === 'school_unavailable') attempts.delete(file)
}
