import { DEFAULT_LIMITS, type GatewayConfig } from '../_shared/config.ts'
import { assert, assertEquals } from '../_shared/testing.ts'
import { createSupabaseBackend } from './backend.ts'

const base: GatewayConfig = {
  supabaseUrl: 'https://proj.supabase.example/', serverKey: 'sb_secret_SERVER', publicKey: 'sb_publishable_PUBLIC', keySource: 'secret_keys',
  turnstileSecret: 't', ticketSecret: 'x'.repeat(32), rateLimitSalt: 'y'.repeat(32), allowedOrigins: ['https://site.example'], turnstileHostnames: [],
  ipSource: { kind: 'header', name: 'cf-connecting-ip' }, ipDiagnostics: false, limits: { ...DEFAULT_LIMITS },
}
type Seen = { url: string; method: string; headers: Record<string, string>; body: unknown }
function fake(answer: (s: Seen) => Response) {
  const seen: Seen[] = []
  const f = ((url: string, init: RequestInit) => {
    const s = { url, method: init.method ?? 'GET', headers: { ...(init.headers as Record<string, string>) }, body: init.body }
    seen.push(s)
    return Promise.resolve(answer(s))
  }) as unknown as typeof fetch
  return { f, seen }
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

Deno.test('new API keys: sent only on the apikey header (never as Bearer); a user token is the Bearer for admin calls', async () => {
  const { f, seen } = fake(() => json(200, true))
  const b = createSupabaseBackend(base, f)
  assertEquals(await b.rateLimitHit('feedback:ip:k', 5, 3600), true)
  await b.userRpc('USER.JWT', 'admin_set_service_image', { p_service_id: 'x' })
  assertEquals(seen[0].url, 'https://proj.supabase.example/rest/v1/rpc/gateway_rate_limit_hit')
  assertEquals([seen[0].headers.apikey, seen[0].headers.authorization], ['sb_secret_SERVER', undefined])
  assertEquals([seen[1].headers.apikey, seen[1].headers.authorization], ['sb_publishable_PUBLIC', 'Bearer USER.JWT'])
})

Deno.test('legacy JWT keys: also sent as Bearer (as supabase-js does)', async () => {
  const { f, seen } = fake(() => json(200, [{ is_active: true }]))
  const b = createSupabaseBackend({ ...base, serverKey: 'eyJlegacy.service.role', publicKey: 'eyJlegacy.anon', keySource: 'legacy_service_role' }, f)
  assertEquals(await b.schoolIsActive('11111111-1111-4111-8111-111111111111'), true)
  assertEquals([seen[0].headers.apikey, seen[0].headers.authorization], ['eyJlegacy.service.role', 'Bearer eyJlegacy.service.role'])
  assertEquals(seen[0].url, 'https://proj.supabase.example/rest/v1/schools?select=is_active&id=eq.11111111-1111-4111-8111-111111111111')
})

Deno.test('the rate limiter fails closed; database errors keep only the fixed code word', async () => {
  const down = createSupabaseBackend(base, fake(() => json(500, { message: 'boom' })).f)
  let threw = false
  try { await down.rateLimitHit('b', 1, 60) } catch { threw = true }
  assert(threw, 'no answer from the limiter = refuse')
  const refused = createSupabaseBackend(base, fake(() => json(400, { code: 'P0001', message: 'school_unavailable', details: 'echo of input' })).f)
  assertEquals(await refused.rpc('submit_student', {}), { data: null, error: { message: 'school_unavailable', code: 'P0001' } })
})

Deno.test('storage: never overwrites; an existing object is reported as such; paths are encoded; removal uses prefixes', async () => {
  const { f, seen } = fake((s) => (s.method === 'POST' && s.url.includes('exists') ? json(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }) : json(200, {})))
  const b = createSupabaseBackend(base, f)
  assertEquals(await b.upload('school-images', 'submissions/a b/new.jpg', new Uint8Array([1]), 'image/jpeg', '3600'), 'stored')
  assertEquals(await b.upload('school-images', 'submissions/x/exists.jpg', new Uint8Array([1]), 'image/jpeg', '3600'), 'exists')
  assertEquals(seen[0].url, 'https://proj.supabase.example/storage/v1/object/school-images/submissions/a%20b/new.jpg')
  assertEquals([seen[0].headers['x-upsert'], seen[0].headers['content-type'], seen[0].headers['cache-control']], ['false', 'image/jpeg', 'max-age=3600'])
  await b.remove('content-images', 'services/x/y.jpg')
  assertEquals([seen[2].method, seen[2].url, seen[2].body], ['DELETE', 'https://proj.supabase.example/storage/v1/object/content-images', JSON.stringify({ prefixes: ['services/x/y.jpg'] })])
  const failing = createSupabaseBackend(base, fake(() => json(500, {})).f)
  let threw = false
  try { await failing.upload('b', 'p', new Uint8Array([1]), 'image/png', '0') } catch { threw = true }
  assert(threw, 'any other storage failure is an error')
})

Deno.test('administrator check: Auth must accept the token AND the profile must say admin', async () => {
  const UID = 'a0000000-0000-4000-8000-000000000001'
  const answers = (auth: Response, profile: Response) => fake((s) => (s.url.endsWith('/auth/v1/user') ? auth : profile))
  let t = answers(json(200, { id: UID }), json(200, [{ role: 'admin' }]))
  assertEquals(await createSupabaseBackend(base, t.f).adminUserId('JWT'), UID)
  assertEquals(t.seen[0].headers.authorization, 'Bearer JWT')
  assertEquals(t.seen[1].url, `https://proj.supabase.example/rest/v1/profiles?select=role&id=eq.${UID}`)
  t = answers(json(401, { message: 'invalid JWT' }), json(200, [{ role: 'admin' }]))
  assertEquals(await createSupabaseBackend(base, t.f).adminUserId('JWT'), null)
  t = answers(json(200, { id: UID }), json(200, []))
  assertEquals(await createSupabaseBackend(base, t.f).adminUserId('JWT'), null, 'a signed-in user without an admin profile is refused')
})
