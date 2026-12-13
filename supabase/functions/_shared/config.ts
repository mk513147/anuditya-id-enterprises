/**
 * Gateway configuration, read from the Edge Function's environment (Supabase secrets). It fails closed: when a required
 * secret is missing, every request is refused with 503 and nothing is stored. Secrets are never logged or returned.
 *
 * Required (set with `supabase secrets set`, never in the repository or the frontend):
 *   TURNSTILE_SECRET_KEY       Cloudflare Turnstile secret key
 *   SUBMISSION_TICKET_SECRET   random string (>= 32 characters) that signs submission tickets
 *   RATE_LIMIT_SALT            random string (>= 32 characters) that hashes client addresses
 *   ALLOWED_ORIGINS            comma-separated site origins, e.g. https://example.com,https://www.example.com
 *   CLIENT_IP_SOURCE           where the platform puts the client address; NO default, because it must be verified on
 *                              the deployed runtime first (docs/submission-gateway.md, "Client address"):
 *                                header:<name>   the whole value of one header set by the platform, e.g. header:cf-connecting-ip
 *                                xff:<n>         the n-th x-forwarded-for entry counted from the RIGHT (1 = right-most)
 * Provided by Supabase automatically (never set these yourself; the SUPABASE_ prefix is reserved):
 *   SUPABASE_URL
 *   SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS   JSON dictionaries of the new API keys (preferred), or the
 *   SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY       legacy keys (used only when the new ones are absent)
 * Optional:
 *   GATEWAY_SECRET_KEY_NAME / GATEWAY_PUBLISHABLE_KEY_NAME   which key of those dictionaries to use (default "default")
 *   TURNSTILE_HOSTNAMES        comma-separated hostnames the Turnstile widget must have been solved on
 *   RATE_LIMIT_<NAME>          "<limit>/<window seconds>", overriding a default below (e.g. RATE_LIMIT_FEEDBACK_IP=3/3600)
 *   GATEWAY_IP_DIAGNOSTICS     "enabled" ONLY on staging, to find CLIENT_IP_SOURCE: adds the `ip-diagnostics` action,
 *                              which shows the caller the address headers the platform delivered. Never in production.
 */
export interface Limit {
  limit: number
  windowSeconds: number
}

/**
 * Documented defaults. Per client = per hashed address (IPv6 per /64).
 *
 * Every student form, feedback and school-file submission needs its own Turnstile check (one session); a school-image
 * batch needs one for the whole batch. The session limit must therefore never be the binding limit for a legitimate
 * client: it must at least allow the busiest per-client submission limit (STUDENT_IP: a school computer room entering a
 * class), plus room for checks that expire before use. 90/hour = 60 student forms + 30 spare. Each session still costs
 * a fresh, single-use Cloudflare token, and every submission is still limited per client, per school, per ticket and
 * globally. readConfig refuses a configuration that breaks this rule (see sessionLimitProblem).
 */
export const DEFAULT_LIMITS = {
  SESSION_IP: { limit: 90, windowSeconds: 3600 }, // Turnstile verifications per client per hour
  STUDENT_IP: { limit: 60, windowSeconds: 3600 }, // a school computer room may submit for a whole class
  STUDENT_SCHOOL: { limit: 600, windowSeconds: 3600 },
  STUDENT_GLOBAL: { limit: 5000, windowSeconds: 86400 },
  FEEDBACK_IP: { limit: 5, windowSeconds: 3600 },
  FEEDBACK_GLOBAL: { limit: 300, windowSeconds: 86400 },
  SCHOOL_FILE_IP: { limit: 10, windowSeconds: 3600 },
  SCHOOL_FILE_SCHOOL: { limit: 60, windowSeconds: 86400 },
  SCHOOL_FILE_GLOBAL: { limit: 500, windowSeconds: 86400 },
  SCHOOL_IMAGE_IP: { limit: 60, windowSeconds: 3600 },
  SCHOOL_IMAGE_SCHOOL: { limit: 300, windowSeconds: 86400 },
  SCHOOL_IMAGE_GLOBAL: { limit: 2000, windowSeconds: 86400 },
  // A school sending a ZIP of up to 500 student photos (one request each), with room for retries and a second ZIP.
  STUDENT_PHOTO_IP: { limit: 1200, windowSeconds: 3600 },
  STUDENT_PHOTO_SCHOOL: { limit: 3000, windowSeconds: 86400 },
  STUDENT_PHOTO_GLOBAL: { limit: 20000, windowSeconds: 86400 },
  ADMIN_IMAGE_USER: { limit: 600, windowSeconds: 3600 },
} satisfies Record<string, Limit>
export type LimitName = keyof typeof DEFAULT_LIMITS

/** Per-client submission limits that need one Turnstile session per submission. */
const ONE_SESSION_EACH: LimitName[] = ['STUDENT_IP', 'FEEDBACK_IP', 'SCHOOL_FILE_IP']
const perHour = (l: Limit) => (l.limit * 3600) / l.windowSeconds

/** Names the limit that the session limit would silently cap (legitimate clients blocked), or null when consistent. */
export function sessionLimitProblem(limits: Record<LimitName, Limit>): string | null {
  const session = perHour(limits.SESSION_IP)
  const capped = ONE_SESSION_EACH.find((n) => perHour(limits[n]) > session)
  return capped ? `RATE_LIMIT_SESSION_IP (below RATE_LIMIT_${capped}: legitimate submissions would be blocked)` : null
}

/** Where the client address is read from. */
export type IpSource = { kind: 'header'; name: string } | { kind: 'xff'; fromRight: number }

export interface GatewayConfig {
  supabaseUrl: string
  /** Server key: a secret key (sb_secret_…) or the legacy service_role key. Bypasses RLS; never leaves the function. */
  serverKey: string
  /** Public key: a publishable key (sb_publishable_…) or the legacy anon key; used with an administrator's own token. */
  publicKey: string
  /** Which kind of server key is in use (names only, for logs and diagnostics). */
  keySource: 'secret_keys' | 'legacy_service_role'
  turnstileSecret: string
  ticketSecret: string
  rateLimitSalt: string
  allowedOrigins: string[]
  turnstileHostnames: string[]
  /** null only while GATEWAY_IP_DIAGNOSTICS is enabled and no source is configured yet: submissions are then refused. */
  ipSource: IpSource | null
  ipDiagnostics: boolean
  limits: Record<LimitName, Limit>
}

export type ConfigResult = { ok: true; config: GatewayConfig } | { ok: false; missing: string[] }

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)

/** One key from a SUPABASE_*_KEYS JSON dictionary, or '' when absent or malformed. */
function keyFromDictionary(raw: string | undefined, name: string): string {
  if (!raw?.trim()) return ''
  try {
    const v = (JSON.parse(raw) as Record<string, unknown>)[name]
    return typeof v === 'string' ? v.trim() : ''
  } catch {
    return ''
  }
}

export function parseIpSource(raw: string | undefined): IpSource | null {
  const v = (raw ?? '').trim().toLowerCase()
  const h = /^header:([a-z0-9-]{1,64})$/.exec(v)
  if (h && h[1] !== 'x-forwarded-for') return { kind: 'header', name: h[1] }
  const x = /^xff:([1-9])$/.exec(v)
  if (x) return { kind: 'xff', fromRight: Number(x[1]) }
  return null
}

export function readConfig(env: (name: string) => string | undefined): ConfigResult {
  const missing: string[] = []
  const need = (name: string, minLength = 1) => {
    const v = env(name)?.trim() ?? ''
    if (v.length < minLength) missing.push(name)
    return v
  }
  const supabaseUrl = need('SUPABASE_URL')
  // Prefer the new API keys; fall back to the legacy JWT keys (deprecated by Supabase) only when the new ones are absent.
  const secretName = env('GATEWAY_SECRET_KEY_NAME')?.trim() || 'default'
  const publishableName = env('GATEWAY_PUBLISHABLE_KEY_NAME')?.trim() || 'default'
  const newSecret = keyFromDictionary(env('SUPABASE_SECRET_KEYS'), secretName)
  const serverKey = newSecret || (env('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '')
  const keySource = newSecret ? 'secret_keys' : 'legacy_service_role'
  const publicKey = keyFromDictionary(env('SUPABASE_PUBLISHABLE_KEYS'), publishableName) || (env('SUPABASE_ANON_KEY')?.trim() ?? '')
  // A publishable key in the server slot would silently turn every privileged call into an anonymous one.
  if (!serverKey || serverKey.startsWith('sb_publishable_')) missing.push('SUPABASE_SECRET_KEYS (or SUPABASE_SERVICE_ROLE_KEY)')
  if (!publicKey || publicKey.startsWith('sb_secret_')) missing.push('SUPABASE_PUBLISHABLE_KEYS (or SUPABASE_ANON_KEY)')
  const turnstileSecret = need('TURNSTILE_SECRET_KEY')
  const ticketSecret = need('SUBMISSION_TICKET_SECRET', 32)
  const rateLimitSalt = need('RATE_LIMIT_SALT', 32)
  const allowedOrigins = list(env('ALLOWED_ORIGINS'))
  if (allowedOrigins.length === 0 || allowedOrigins.some((o) => !/^https?:\/\/[^/\s]+$/.test(o))) missing.push('ALLOWED_ORIGINS')
  const ipDiagnostics = env('GATEWAY_IP_DIAGNOSTICS')?.trim() === 'enabled'
  const ipSource = parseIpSource(env('CLIENT_IP_SOURCE'))
  // Fail closed: without a verified source, per-client limits cannot work. Only the staging diagnostics may run without it.
  if (!ipSource && (env('CLIENT_IP_SOURCE')?.trim() || !ipDiagnostics)) missing.push('CLIENT_IP_SOURCE')

  const limits = { ...DEFAULT_LIMITS } as Record<LimitName, Limit>
  for (const name of Object.keys(DEFAULT_LIMITS) as LimitName[]) {
    const raw = env(`RATE_LIMIT_${name}`)?.trim()
    if (!raw) continue
    const m = /^(\d{1,7})\/(\d{1,6})$/.exec(raw)
    const limit = m ? Number(m[1]) : 0
    const windowSeconds = m ? Number(m[2]) : 0
    if (limit < 1 || windowSeconds < 1 || windowSeconds > 604800) missing.push(`RATE_LIMIT_${name}`) // invalid = refuse to run
    else limits[name] = { limit, windowSeconds }
  }
  const inconsistent = sessionLimitProblem(limits)
  if (inconsistent) missing.push(inconsistent)
  if (missing.length) return { ok: false, missing }
  return {
    ok: true,
    config: {
      supabaseUrl, serverKey, publicKey, keySource, turnstileSecret, ticketSecret, rateLimitSalt, allowedOrigins,
      turnstileHostnames: list(env('TURNSTILE_HOSTNAMES')),
      ipSource, ipDiagnostics,
      limits,
    },
  }
}
