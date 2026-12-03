/**
 * The real Backend, talking to Supabase's HTTP APIs directly (PostgREST, Storage, Auth) with `fetch`, so the function has
 * no npm dependencies and its bundle stays far below the 5 MB server-side bundling limit.
 *
 * Keys (config.ts): the SERVER key (a secret key sb_secret_…, or the legacy service_role key) bypasses RLS and is used
 * only for the gateway's own work; administrator calls use the PUBLIC key plus the administrator's OWN token, so the
 * database still checks is_admin() and the Storage delete policy still applies.
 * Per Supabase's API-key docs, new-format keys go on the `apikey` header only (they are not JWTs); legacy JWT keys are
 * also sent as `Authorization: Bearer`. A user token is always sent as `Authorization: Bearer`.
 */
import type { GatewayConfig } from '../_shared/config.ts'
import type { Backend, RpcError } from './handler.ts'

const TIMEOUT_MS = 15_000
const isNewKey = (k: string) => k.startsWith('sb_secret_') || k.startsWith('sb_publishable_')

export function createSupabaseBackend(config: GatewayConfig, fetchImpl: typeof fetch = fetch): Backend {
  const base = config.supabaseUrl.replace(/\/+$/, '')
  const keyHeaders = (key: string, userJwt?: string): Record<string, string> => {
    const h: Record<string, string> = { apikey: key }
    if (userJwt) h.authorization = `Bearer ${userJwt}`
    else if (!isNewKey(key)) h.authorization = `Bearer ${key}`
    return h
  }
  const server = () => keyHeaders(config.serverKey)
  const asUser = (jwt: string) => keyHeaders(config.publicKey, jwt)
  const objectPath = (bucket: string, path: string) => `${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`

  async function call(path: string, init: RequestInit & { headers: Record<string, string> }) {
    return await fetchImpl(`${base}${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  }
  const readJson = async (res: Response): Promise<unknown> => {
    const text = await res.text()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }
  async function rpcWith(headers: Record<string, string>, name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }> {
    const res = await call(`/rest/v1/rpc/${encodeURIComponent(name)}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(args) })
    const body = await readJson(res)
    if (res.ok) return { data: body, error: null }
    const e = (body ?? {}) as { message?: unknown; code?: unknown }
    return { data: null, error: { message: typeof e.message === 'string' ? e.message : undefined, code: typeof e.code === 'string' ? e.code : String(res.status) } }
  }
  async function removeWith(headers: Record<string, string>, bucket: string, path: string): Promise<void> {
    await call(`/storage/v1/object/${encodeURIComponent(bucket)}`, { method: 'DELETE', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: [path] }) })
  }

  return {
    async rateLimitHit(bucket, limit, windowSeconds) {
      const { data, error } = await rpcWith(server(), 'gateway_rate_limit_hit', { p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds })
      if (error) throw new Error('rate limiter unavailable') // fail closed
      return data === true
    },

    async schoolIsActive(schoolId) {
      const res = await call(`/rest/v1/schools?select=is_active&id=eq.${encodeURIComponent(schoolId)}`, { method: 'GET', headers: server() })
      if (!res.ok) throw new Error('school lookup failed')
      const rows = (await readJson(res)) as { is_active?: boolean }[] | null
      return Array.isArray(rows) && rows[0]?.is_active === true
    },

    async upload(bucket, path, data, contentType, cacheControl) {
      const res = await call(`/storage/v1/object/${objectPath(bucket, path)}`, {
        method: 'POST',
        headers: { ...server(), 'content-type': contentType, 'cache-control': `max-age=${cacheControl}`, 'x-upsert': 'false' },
        body: data as unknown as BodyInit,
      })
      if (res.ok) return 'stored'
      const e = ((await readJson(res)) ?? {}) as { statusCode?: unknown; error?: unknown; message?: unknown }
      if (res.status === 409 || String(e.statusCode) === '409' || /already exists|duplicate/i.test(`${e.error ?? ''} ${e.message ?? ''}`)) return 'exists'
      throw new Error('storage upload failed')
    },

    async remove(bucket, path) {
      await removeWith(server(), bucket, path)
    },

    rpc: (name, args) => rpcWith(server(), name, args),

    async adminUserId(jwt) {
      // The token is checked by Supabase Auth itself (signature, expiry, a live session), then the profiles table decides.
      const res = await call('/auth/v1/user', { method: 'GET', headers: { ...keyHeaders(config.serverKey), authorization: `Bearer ${jwt}` } })
      if (!res.ok) return null
      const id = ((await readJson(res)) as { id?: unknown } | null)?.id
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null
      const p = await call(`/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(id)}`, { method: 'GET', headers: server() })
      if (!p.ok) return null
      const rows = (await readJson(p)) as { role?: unknown }[] | null
      return Array.isArray(rows) && rows[0]?.role === 'admin' ? id : null
    },

    userRpc: (jwt, name, args) => rpcWith(asUser(jwt), name, args),

    async userRemove(jwt, bucket, path) {
      await removeWith(asUser(jwt), bucket, path)
    },
  }
}
