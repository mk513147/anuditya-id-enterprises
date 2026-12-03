/**
 * Turnstile verification, signed submission tickets and client keys for the submission gateway (audit finding SR-01).
 *
 * - Turnstile: the browser solves a Cloudflare Turnstile challenge and sends the one-time token. Only the server, with
 *   the secret key, asks Cloudflare whether it is valid (siteverify). Missing, invalid, expired and reused tokens fail
 *   (Cloudflare answers `timeout-or-duplicate` for a token seen before; the gateway also remembers each token for ten
 *   minutes and refuses it a second time). The expected `action` must match, so a token solved for feedback cannot be
 *   spent on another form.
 * - Ticket: after one successful verification the gateway issues a short-lived ticket, signed with a server secret
 *   (HMAC-SHA-256), for ONE form (scope), bound to the client key, with a small number of uses. A school-image batch of up
 *   to 20 images therefore needs one challenge, not twenty. Uses are counted in the database (rate-limit bucket per
 *   ticket), so copying a ticket gives nothing extra.
 * - Client key: an HMAC of the client IP address with a server secret. The raw address is never stored or logged.
 */

import type { IpSource } from './config.ts'

const te = new TextEncoder()

export function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
    return Uint8Array.from(bin, (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

const hmacKey = (secret: string) => crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])

export async function hmacHex(secret: string, value: string, bytes = 16): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), te.encode(value)))
  return [...sig.subarray(0, bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256Short(value: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(value)))
  return [...d.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ------------------------------------------------------------------------------------------------ client key
/**
 * The client address, read ONLY from the source configured in CLIENT_IP_SOURCE (config.ts), which must be verified on
 * the deployed runtime: the header the platform itself sets (and overwrites when a client sends it), or a fixed position
 * counted from the RIGHT of x-forwarded-for (entries on the left are whatever the client sent). There is no fallback to
 * another header. A missing or malformed value gives 'unknown', which is one shared, strict bucket: if the platform stops
 * delivering the address, the per-client limit tightens for everyone instead of disappearing. Turnstile, the per-ticket,
 * per-school and global limits do not depend on the address at all.
 */
export function clientAddress(req: Request, source: IpSource | null): string {
  if (!source) return 'unknown'
  let raw: string | undefined
  if (source.kind === 'header') raw = req.headers.get(source.name)?.trim()
  else {
    const entries = (req.headers.get('x-forwarded-for') ?? '').split(',').map((p) => p.trim()).filter(Boolean)
    raw = entries[entries.length - source.fromRight]
  }
  return raw && isIpLiteral(raw) ? raw.toLowerCase() : 'unknown'
}

/** A plain IPv4 or IPv6 address (no port, no brackets, no host names). */
export function isIpLiteral(v: string): boolean {
  if (v.length > 45) return false
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v)
  if (v4) return v4.slice(1).every((o) => Number(o) <= 255 && String(Number(o)) === o)
  if (!/^[0-9a-fA-F:.]+$/.test(v) || !v.includes(':')) return false
  try {
    return new URL(`http://[${v}]/`).hostname.length > 2
  } catch {
    return false
  }
}

/**
 * Staging aid (GATEWAY_IP_DIAGNOSTICS=enabled only): the address-like headers the platform delivered, so an operator
 * can see which one carries their real address and whether a value they send themselves survives. Returned only to
 * the caller, never logged.
 */
export const DIAGNOSTIC_HEADERS = ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for', 'true-client-ip', 'x-client-ip', 'x-envoy-external-address', 'forwarded', 'cf-ipcountry', 'via']
export function addressDiagnostics(req: Request): Record<string, string | null> {
  return Object.fromEntries(DIAGNOSTIC_HEADERS.map((h) => [h, req.headers.get(h)?.slice(0, 300) ?? null]))
}

/** IPv6 addresses are grouped by their /64 network (one household or phone), so rotating privacy addresses do not help. */
export function addressGroup(address: string): string {
  if (!address.includes(':')) return address
  const parts = address.split('%')[0].split('::')
  const head = parts[0].split(':').filter(Boolean)
  const tail = parts.length > 1 ? parts[1].split(':').filter(Boolean) : []
  const full = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail]
  return full.slice(0, 4).map((h) => h.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

export const clientKey = (salt: string, req: Request, source: IpSource | null) => hmacHex(salt, addressGroup(clientAddress(req, source)))

// ------------------------------------------------------------------------------------------------ Turnstile
export type TurnstileOutcome = { ok: true } | { ok: false; reason: 'missing' | 'invalid' | 'wrong_action' | 'wrong_hostname' | 'unavailable' }

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

export async function verifyTurnstile(
  token: string,
  opts: { secret: string; expectedAction: string; hostnames: string[]; remoteIp?: string; fetch?: typeof fetch },
): Promise<TurnstileOutcome> {
  if (!token || token.length > 2048) return { ok: false, reason: 'missing' }
  const body = new FormData()
  body.set('secret', opts.secret)
  body.set('response', token)
  if (opts.remoteIp && opts.remoteIp !== 'unknown') body.set('remoteip', opts.remoteIp)
  let data: { success?: boolean; action?: string; hostname?: string }
  try {
    const res = await (opts.fetch ?? fetch)(SITEVERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(8000) })
    if (!res.ok) return { ok: false, reason: 'unavailable' }
    data = await res.json()
  } catch {
    return { ok: false, reason: 'unavailable' } // fail closed: no answer means no submission
  }
  if (data.success !== true) return { ok: false, reason: 'invalid' }
  // Cloudflare's test keys answer without an action; a real widget always reports the action the page set.
  if (data.action !== undefined && data.action !== opts.expectedAction) return { ok: false, reason: 'wrong_action' }
  if (opts.hostnames.length > 0 && !opts.hostnames.includes(String(data.hostname ?? ''))) return { ok: false, reason: 'wrong_hostname' }
  return { ok: true }
}

// ------------------------------------------------------------------------------------------------ tickets
export interface TicketPayload {
  /** form the ticket is for */
  s: string
  /** client key it was issued to */
  k: string
  /** expiry, seconds since epoch */
  x: number
  /** random id (use counting) */
  n: string
  /** uses allowed */
  u: number
}

export async function signTicket(secret: string, p: TicketPayload): Promise<string> {
  const body = b64url(te.encode(JSON.stringify(p)))
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), te.encode(`ticket.v1.${body}`)))
  return `${body}.${b64url(sig)}`
}

/** Checks signature (constant time), expiry, form and client. Returns the payload or why it was refused. */
export async function readTicket(
  secret: string,
  ticket: string,
  expect: { scope: string; key: string; now?: number },
): Promise<{ ok: true; payload: TicketPayload } | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'wrong_scope' | 'wrong_client' }> {
  if (typeof ticket !== 'string' || ticket.length > 1024) return { ok: false, reason: 'malformed' }
  const [body, sigText, extra] = ticket.split('.')
  const sig = fromB64url(sigText ?? '')
  if (!body || !sig || extra !== undefined) return { ok: false, reason: 'malformed' }
  const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), sig as unknown as ArrayBuffer, te.encode(`ticket.v1.${body}`))
  if (!valid) return { ok: false, reason: 'bad_signature' }
  let p: TicketPayload
  try {
    p = JSON.parse(new TextDecoder().decode(fromB64url(body) ?? new Uint8Array()))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!p || typeof p.x !== 'number' || typeof p.n !== 'string' || typeof p.u !== 'number') return { ok: false, reason: 'malformed' }
  if (p.x <= Math.floor((expect.now ?? Date.now()) / 1000)) return { ok: false, reason: 'expired' }
  if (p.s !== expect.scope) return { ok: false, reason: 'wrong_scope' }
  if (p.k !== expect.key) return { ok: false, reason: 'wrong_client' }
  return { ok: true, payload: p }
}
