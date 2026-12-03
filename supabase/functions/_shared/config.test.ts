import { DEFAULT_LIMITS, parseIpSource, readConfig, sessionLimitProblem } from './config.ts'
import { addressDiagnostics, addressGroup, clientAddress, isIpLiteral } from './security.ts'
import { checkSpreadsheet } from './spreadsheet.ts'
import { assert, assertEquals } from './testing.ts'

const BASE: Record<string, string> = {
  SUPABASE_URL: 'http://db', TURNSTILE_SECRET_KEY: 'ts', SUBMISSION_TICKET_SECRET: 'a'.repeat(32), RATE_LIMIT_SALT: 'b'.repeat(32),
  ALLOWED_ORIGINS: 'https://site.example, https://www.site.example', CLIENT_IP_SOURCE: 'header:cf-connecting-ip',
}
const NEW_KEYS = { SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_new' }), SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_new' }) }
const LEGACY = { SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-jwt', SUPABASE_ANON_KEY: 'legacy-anon-jwt' }
const env = (o: Record<string, string>) => (n: string) => o[n]

Deno.test('config fails closed: every missing or weak setting is named (values never returned)', () => {
  const r = readConfig(() => undefined)
  assert(!r.ok)
  assertEquals(r.missing, [
    'SUPABASE_URL', 'SUPABASE_SECRET_KEYS (or SUPABASE_SERVICE_ROLE_KEY)', 'SUPABASE_PUBLISHABLE_KEYS (or SUPABASE_ANON_KEY)',
    'TURNSTILE_SECRET_KEY', 'SUBMISSION_TICKET_SECRET', 'RATE_LIMIT_SALT', 'ALLOWED_ORIGINS', 'CLIENT_IP_SOURCE',
  ])
  const weak = readConfig(env({ ...BASE, ...NEW_KEYS, SUBMISSION_TICKET_SECRET: 'short', ALLOWED_ORIGINS: '*' }))
  assert(!weak.ok)
  assertEquals(weak.missing, ['SUBMISSION_TICKET_SECRET', 'ALLOWED_ORIGINS'])
  assert(!JSON.stringify(weak).includes('sb_secret_new'), 'no key value in the result')
})

Deno.test('keys: the new secret / publishable keys are preferred; the legacy keys are the fallback; swapped keys are refused', () => {
  const both = readConfig(env({ ...BASE, ...NEW_KEYS, ...LEGACY }))
  assert(both.ok)
  assertEquals([both.config.serverKey, both.config.publicKey, both.config.keySource], ['sb_secret_new', 'sb_publishable_new', 'secret_keys'])
  const legacy = readConfig(env({ ...BASE, ...LEGACY }))
  assert(legacy.ok)
  assertEquals([legacy.config.serverKey, legacy.config.publicKey, legacy.config.keySource], ['legacy-service-role-jwt', 'legacy-anon-jwt', 'legacy_service_role'])
  const named = readConfig(env({ ...BASE, SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_a', gateway: 'sb_secret_b' }), SUPABASE_PUBLISHABLE_KEYS: NEW_KEYS.SUPABASE_PUBLISHABLE_KEYS, GATEWAY_SECRET_KEY_NAME: 'gateway' }))
  assert(named.ok && named.config.serverKey === 'sb_secret_b', 'a named key can be chosen')
  const swapped = readConfig(env({ ...BASE, SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_publishable_oops' }), SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_secret_oops' }) }))
  assert(!swapped.ok && swapped.missing.length === 2, 'a publishable key is never used as the server key (and vice versa)')
  const malformed = readConfig(env({ ...BASE, SUPABASE_SECRET_KEYS: '{not json', SUPABASE_PUBLISHABLE_KEYS: NEW_KEYS.SUPABASE_PUBLISHABLE_KEYS }))
  assert(!malformed.ok, 'malformed key JSON fails closed')
})

Deno.test('config: documented defaults, valid overrides apply, invalid overrides refuse to start', () => {
  const r = readConfig(env({ ...BASE, ...NEW_KEYS, RATE_LIMIT_FEEDBACK_IP: '3/600' }))
  assert(r.ok)
  assertEquals(r.config.limits.FEEDBACK_IP, { limit: 3, windowSeconds: 600 })
  assertEquals(r.config.limits.STUDENT_IP, DEFAULT_LIMITS.STUDENT_IP)
  assertEquals(r.config.allowedOrigins, ['https://site.example', 'https://www.site.example'])
  assertEquals(r.config.ipSource, { kind: 'header', name: 'cf-connecting-ip' })
  assertEquals(r.config.ipDiagnostics, false)
  const bad = readConfig(env({ ...BASE, ...NEW_KEYS, RATE_LIMIT_FEEDBACK_IP: 'lots' }))
  assert(!bad.ok && bad.missing.includes('RATE_LIMIT_FEEDBACK_IP'))
})

Deno.test('client address source: required and explicit; diagnostics may run without it; malformed values refuse to start', () => {
  const none = readConfig(env({ ...BASE, ...NEW_KEYS, CLIENT_IP_SOURCE: '' }))
  assert(!none.ok && none.missing.includes('CLIENT_IP_SOURCE'), 'no default source')
  const diag = readConfig(env({ ...BASE, ...NEW_KEYS, CLIENT_IP_SOURCE: '', GATEWAY_IP_DIAGNOSTICS: 'enabled' }))
  assert(diag.ok && diag.config.ipSource === null && diag.config.ipDiagnostics, 'staging diagnostics only')
  for (const bad of ['cf-connecting-ip', 'header:', 'header:x-forwarded-for', 'xff:0', 'xff:-1', 'leftmost']) {
    assertEquals(parseIpSource(bad), null, bad)
    const r = readConfig(env({ ...BASE, ...NEW_KEYS, CLIENT_IP_SOURCE: bad, GATEWAY_IP_DIAGNOSTICS: 'enabled' }))
    assert(!r.ok, `${bad} refused even with diagnostics on`)
  }
  assertEquals(parseIpSource('xff:2'), { kind: 'xff', fromRight: 2 })
  assertEquals(parseIpSource('HEADER:X-Real-IP'), { kind: 'header', name: 'x-real-ip' })
})

Deno.test('client address: only the configured source is read; no fallback; left-most forwarded entries are never trusted', () => {
  const req = (h: Record<string, string>) => new Request('http://x', { headers: h })
  const cf = { kind: 'header', name: 'cf-connecting-ip' } as const
  assertEquals(clientAddress(req({ 'cf-connecting-ip': '203.0.113.1', 'x-forwarded-for': '1.1.1.1' }), cf), '203.0.113.1')
  assertEquals(clientAddress(req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.2' }), cf), 'unknown', 'no fallback to another header')
  assertEquals(clientAddress(req({ 'cf-connecting-ip': 'not-an-ip' }), cf), 'unknown', 'garbage is not a key')
  assertEquals(clientAddress(req({ 'cf-connecting-ip': '203.0.113.1:443' }), cf), 'unknown')
  const xff1 = { kind: 'xff', fromRight: 1 } as const
  const xff2 = { kind: 'xff', fromRight: 2 } as const
  // A client-sent forwarded value ends up on the LEFT; the platform's proxies append on the right.
  assertEquals(clientAddress(req({ 'x-forwarded-for': '9.9.9.9, 198.51.100.7, 10.0.0.1' }), xff2), '198.51.100.7')
  assertEquals(clientAddress(req({ 'x-forwarded-for': '9.9.9.9, 198.51.100.7, 10.0.0.1' }), xff1), '10.0.0.1')
  assertEquals(clientAddress(req({ 'x-forwarded-for': '10.0.0.1' }), xff2), 'unknown', 'too few entries')
  assertEquals(clientAddress(req({}), null), 'unknown')
  assertEquals(addressGroup('2001:DB8:0:1:aaaa::1'), '2001:db8:0:1::/64')
  assertEquals(addressGroup('2001:db8::5'), '2001:db8:0:0::/64')
  assertEquals(addressGroup('203.0.113.9'), '203.0.113.9')
  for (const ok of ['203.0.113.9', '2001:db8::1', '::1', '2001:db8:0:0:0:0:0:1']) assert(isIpLiteral(ok), ok)
  for (const bad of ['256.1.1.1', '1.2.3', '01.2.3.4', 'example.com', '[::1]', '1.2.3.4, 5.6.7.8', '']) assert(!isIpLiteral(bad), bad)
  const d = addressDiagnostics(req({ 'cf-connecting-ip': '203.0.113.1', 'x-forwarded-for': 'a, b' }))
  assertEquals([d['cf-connecting-ip'], d['x-forwarded-for'], d['x-real-ip']], ['203.0.113.1', 'a, b', null])
})

Deno.test('spreadsheets: content must match the extension; macro workbooks and disguised files are refused', () => {
  const enc = (s: string) => new TextEncoder().encode(s)
  assert(checkSpreadsheet('a.csv', enc('a,b\n1,2\n')).ok)
  assert(!checkSpreadsheet('a.csv', enc('<!doctype html><script>')).ok)
  assert(!checkSpreadsheet('a.csv', new Uint8Array([0x61, 0, 0x62])).ok)
  assert(!checkSpreadsheet('a.exe', enc('MZ')).ok)
  assert(checkSpreadsheet('a.xlsx', enc('PK\x03\x04....[Content_Types].xml....xl/workbook.xml')).ok)
  assert(!checkSpreadsheet('a.xlsx', enc('PK\x03\x04....[Content_Types].xml....xl/workbook.xml..xl/vbaProject.bin')).ok)
  assert(!checkSpreadsheet('a.xlsx', enc('PK\x03\x04 word/document.xml [Content_Types].xml')).ok)
  assert(!checkSpreadsheet('a.xls', enc('PK\x03\x04')).ok)
  assert(checkSpreadsheet('a.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0])).ok)
  assert(!checkSpreadsheet('a.csv', new Uint8Array()).ok)
})

Deno.test('rate limits: the Turnstile session limit never silently caps a legitimate per-client submission limit', () => {
  // Defaults: one session per student form; 90 sessions/hour covers the 60 student forms/hour plus expired checks.
  assertEquals(DEFAULT_LIMITS.SESSION_IP, { limit: 90, windowSeconds: 3600 })
  assertEquals(sessionLimitProblem({ ...DEFAULT_LIMITS }), null)
  assert(DEFAULT_LIMITS.SESSION_IP.limit >= DEFAULT_LIMITS.STUDENT_IP.limit + DEFAULT_LIMITS.FEEDBACK_IP.limit, 'spare sessions for expired checks')
  // The old default (40/hour) would have blocked the 41st student of a school computer room although STUDENT_IP allows 60.
  assert(sessionLimitProblem({ ...DEFAULT_LIMITS, SESSION_IP: { limit: 40, windowSeconds: 3600 } })?.includes('RATE_LIMIT_STUDENT_IP'))
  // Compared per hour, whatever the windows.
  assertEquals(sessionLimitProblem({ ...DEFAULT_LIMITS, SESSION_IP: { limit: 3, windowSeconds: 60 } }), null) // 180/hour
  assert(sessionLimitProblem({ ...DEFAULT_LIMITS, SESSION_IP: { limit: 100, windowSeconds: 86400 } }) !== null) // 4/hour
  const bad = readConfig(env({ ...BASE, ...NEW_KEYS, RATE_LIMIT_SESSION_IP: '30/3600' }))
  assert(!bad.ok && bad.missing.some((m) => m.startsWith('RATE_LIMIT_SESSION_IP')), 'an inconsistent override refuses to start')
  const raisedStudents = readConfig(env({ ...BASE, ...NEW_KEYS, RATE_LIMIT_STUDENT_IP: '120/3600' }))
  assert(!raisedStudents.ok, 'raising a submission limit above the session limit also refuses to start')
  assert(readConfig(env({ ...BASE, ...NEW_KEYS, RATE_LIMIT_STUDENT_IP: '120/3600', RATE_LIMIT_SESSION_IP: '150/3600' })).ok)
})
