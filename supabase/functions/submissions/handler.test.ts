import { DEFAULT_LIMITS, type GatewayConfig } from '../_shared/config.ts'
import { processImage } from '../_shared/image.ts'
import { assert, assertEquals, bytesInclude, makeImage, makeJpeg } from '../_shared/testing.ts'
import { createHandler, safeName, type Backend, type RpcError } from './handler.ts'

const ORIGIN = 'https://site.example'
const SCHOOL = '11111111-1111-4111-8111-111111111111'
const INACTIVE = '22222222-2222-4222-8222-222222222222'
const SERVICE = '33333333-3333-4333-8333-333333333333'
const TURNSTILE_SECRET = 'turnstile-secret-value-never-shown'

const config: GatewayConfig = {
  supabaseUrl: 'http://db.local', serverKey: 'sb_secret_test', publicKey: 'sb_publishable_test', keySource: 'secret_keys', turnstileSecret: TURNSTILE_SECRET,
  ticketSecret: 'x'.repeat(40), rateLimitSalt: 'y'.repeat(40), allowedOrigins: [ORIGIN], turnstileHostnames: [],
  ipSource: { kind: 'header', name: 'cf-connecting-ip' }, ipDiagnostics: false,
  limits: { ...DEFAULT_LIMITS },
}

type Rpc = (name: string, args: Record<string, unknown>) => { data: unknown; error: RpcError | null }

function setup(opts: { rpc?: Rpc; userRpc?: Rpc; turnstile?: (form: FormData) => unknown; now?: () => number; config?: Partial<GatewayConfig> } = {}) {
  const counters = new Map<string, number>()
  const uploads = new Map<string, { data: Uint8Array; contentType: string }>()
  const removed: string[] = []
  const rpcCalls: { name: string; args: Record<string, unknown>; asUser?: boolean }[] = []
  const logs: string[] = []
  const siteverifyBodies: FormData[] = []
  const backend: Backend = {
    rateLimitHit(bucket, limit) {
      const n = (counters.get(bucket) ?? 0) + 1
      counters.set(bucket, n)
      return Promise.resolve(n <= limit)
    },
    schoolIsActive: (id) => Promise.resolve(id === SCHOOL),
    upload(bucket, path, data, contentType) {
      const k = `${bucket}/${path}`
      if (uploads.has(k)) return Promise.resolve('exists')
      uploads.set(k, { data, contentType })
      return Promise.resolve('stored')
    },
    remove(bucket, path) { removed.push(`${bucket}/${path}`); return Promise.resolve() },
    rpc(name, args) {
      rpcCalls.push({ name, args })
      if (opts.rpc) return Promise.resolve(opts.rpc(name, args))
      if (name === 'school_image_already_present') return Promise.resolve({ data: false, error: null })
      if (name === 'submit_feedback') return Promise.resolve({ data: [{ id: 'f1', status: 'pending' }], error: null })
      if (name === 'submit_student') return Promise.resolve({ data: [{ reference_no: 'STU-1', submitted_at: 'now', school_name: 'S' }], error: null })
      if (name === 'submit_school_file') return Promise.resolve({ data: [{ reference_no: 'FIL-1', original_name: args.p_original_name, file_type: 'csv', size_bytes: 3, uploaded_at: 'now', school_name: 'S' }], error: null })
      if (name === 'submit_school_image') return Promise.resolve({ data: [{ status: 'submitted' }], error: null })
      return Promise.resolve({ data: null, error: { message: 'unexpected' } })
    },
    adminUserId: (jwt) => Promise.resolve(jwt === 'admin-jwt' ? 'admin-uid' : null),
    userRpc(_jwt, name, args) {
      rpcCalls.push({ name, args, asUser: true })
      if (opts.userRpc) return Promise.resolve(opts.userRpc(name, args))
      if (name === 'admin_set_service_image') return Promise.resolve({ data: [{ previous_path: 'services/old.jpg' }], error: null })
      return Promise.resolve({ data: [{ image_id: 'img-1' }], error: null })
    },
    userRemove(_jwt, bucket, path) { removed.push(`user:${bucket}/${path}`); return Promise.resolve() },
  }
  const fakeFetch = ((_url: string, init: RequestInit) => {
    const form = init.body as FormData
    siteverifyBodies.push(form)
    const answer = opts.turnstile ? opts.turnstile(form) : form.get('response') === 'good-token' || String(form.get('response')).startsWith('good')
      ? { success: true, action: 'feedback', hostname: 'site.example' } : { success: false, 'error-codes': ['invalid-input-response'] }
    if (answer instanceof Error) return Promise.reject(answer)
    return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }))
  }) as unknown as typeof fetch
  const handle = createHandler({ config: { ...config, ...opts.config }, backend, processImage, fetch: fakeFetch, now: opts.now, log: (e) => logs.push(JSON.stringify(e)) })
  return { handle, counters, uploads, removed, rpcCalls, logs, siteverifyBodies }
}

function post(fields: Record<string, string | File>, opts: { ip?: string; origin?: string | null; auth?: string; headers?: Record<string, string> } = {}) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  const headers: Record<string, string> = { 'cf-connecting-ip': opts.ip ?? '203.0.113.7' }
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN
  if (opts.auth) headers.authorization = `Bearer ${opts.auth}`
  Object.assign(headers, opts.headers ?? {})
  return new Request('https://fn.local/submissions', { method: 'POST', body: form, headers })
}
const body = async (r: Response) => await r.json()
const rid = () => crypto.randomUUID()

async function ticket(h: ReturnType<typeof setup>, scope: string, ip?: string, token = `good-${rid()}`) {
  const r = await h.handle(post({ action: 'session', scope, token }, { ip }))
  assertEquals(r.status, 200, `session for ${scope}`)
  return (await body(r)).ticket as string
}
const scopeAware = (form: FormData) => ({ success: String(form.get('response')).startsWith('good'), action: undefined })

// ------------------------------------------------------------------------------------------------ Turnstile / tickets
Deno.test('session: a missing token, an invalid token and a reused token are refused; the secret stays server-side', async () => {
  const h = setup({ turnstile: scopeAware })
  assertEquals((await h.handle(post({ action: 'session', scope: 'feedback', token: '' }))).status, 403)
  assertEquals((await h.handle(post({ action: 'session', scope: 'feedback', token: 'bad-token' }))).status, 403)
  const ok = await h.handle(post({ action: 'session', scope: 'feedback', token: 'good-once' }))
  const okBody = await body(ok)
  assertEquals(ok.status, 200)
  assert(typeof okBody.ticket === 'string' && !JSON.stringify(okBody).includes(TURNSTILE_SECRET), 'ticket returned, no secret')
  const again = await h.handle(post({ action: 'session', scope: 'feedback', token: 'good-once' }))
  assertEquals([again.status, (await body(again)).error], [403, 'verification_failed'], 'the same token cannot be used twice')
  assertEquals(h.siteverifyBodies[0].get('secret'), TURNSTILE_SECRET, 'the secret is sent to Cloudflare only')
  assert(!h.logs.some((l) => l.includes(TURNSTILE_SECRET) || l.includes('good-once') || l.includes('203.0.113.7')), 'no secret, token or address is logged')
})

Deno.test('session: Cloudflare unreachable fails closed (503); a token solved for another form is refused', async () => {
  const down = setup({ turnstile: () => new Error('network down') })
  const r = await down.handle(post({ action: 'session', scope: 'feedback', token: 'good-x' }))
  assertEquals([r.status, (await body(r)).error], [503, 'verification_failed'])
  const wrong = setup({ turnstile: () => ({ success: true, action: 'student' }) })
  assertEquals((await wrong.handle(post({ action: 'session', scope: 'feedback', token: 'good-y' }))).status, 403)
})

Deno.test('a submission without a ticket, with a forged / expired / other-form / other-client ticket is refused', async () => {
  let t = Date.now()
  const h = setup({ turnstile: scopeAware, now: () => t })
  const base = { action: 'feedback', name: 'Asha', rating: '5', message: 'Great service, thank you!', requestId: rid() }
  for (const tk of ['', 'abc.def', 'x'.repeat(2000)]) {
    const r = await h.handle(post({ ...base, ticket: tk }))
    assertEquals([r.status, (await body(r)).error], [403, 'verification_failed'])
  }
  const good = await ticket(h, 'feedback')
  const [payload, sig] = good.split('.')
  const forged = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
  forged.u = 1000
  const forgedTicket = `${btoa(JSON.stringify(forged)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.${sig}`
  assertEquals((await h.handle(post({ ...base, ticket: forgedTicket }))).status, 403, 'tampered ticket')
  assertEquals((await h.handle(post({ ...base, ticket: await ticket(h, 'student') }))).status, 403, 'ticket for another form')
  assertEquals((await h.handle(post({ ...base, ticket: good }, { ip: '198.51.100.9' }))).status, 403, 'ticket used from another address')
  t += 11 * 60 * 1000
  assertEquals((await h.handle(post({ ...base, ticket: good }))).status, 403, 'expired after ten minutes')
  assertEquals(h.rpcCalls.length, 0, 'nothing reached the database')
})

Deno.test('a ticket allows a few uses only (retries), then a new check is needed', async () => {
  const h = setup({ turnstile: scopeAware })
  const tk = await ticket(h, 'feedback')
  const send = () => h.handle(post({ action: 'feedback', ticket: tk, name: 'A', rating: '4', message: 'Very good work overall.', requestId: rid() }))
  for (let i = 0; i < 3; i++) assertEquals((await send()).status, 200)
  assertEquals((await send()).status, 403)
})

// ------------------------------------------------------------------------------------------------ rate limits
Deno.test('rate limits: the sixth feedback from one address in an hour gets 429 with Retry-After; another address is unaffected', async () => {
  const h = setup({ turnstile: scopeAware })
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) {
    const r = await h.handle(post({ action: 'feedback', ticket: await ticket(h, 'feedback'), name: 'A', rating: '4', message: 'Very good work overall.', requestId: rid(), clientId: rid() }))
    statuses.push(r.status)
    if (r.status === 429) {
      assert(Number(r.headers.get('retry-after')) > 0, 'Retry-After set')
      const b = await body(r)
      assertEquals(b.error, 'rate_limited')
      assert(!JSON.stringify(b).includes('feedback:ip'), 'no internals in the answer')
    }
  }
  assertEquals(statuses, [200, 200, 200, 200, 200, 429], 'a changing client-chosen id does not reset the count')
  const other = await h.handle(post({ action: 'feedback', ticket: await ticket(h, 'feedback', '198.51.100.20'), name: 'B', rating: '4', message: 'Very good work overall.', requestId: rid() }, { ip: '198.51.100.20' }))
  assertEquals(other.status, 200)
  assert([...h.counters.keys()].every((k) => !k.includes('203.0.113.7')), 'buckets hold hashed addresses only')
})

Deno.test('rate limits: IPv6 addresses in the same /64 share one count', async () => {
  const h = setup({ turnstile: scopeAware })
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) {
    const ip = `2001:db8:1:2::${(i + 1).toString(16)}`
    statuses.push((await h.handle(post({ action: 'feedback', ticket: await ticket(h, 'feedback', ip), name: 'A', rating: '4', message: 'Very good work overall.', requestId: rid() }, { ip }))).status)
  }
  assertEquals(statuses.at(-1), 429)
})

// ------------------------------------------------------------------------------------------------ feedback (SR-04)
Deno.test('feedback: an image link is never forwarded; an uploaded photo is validated, cleaned and stored by the gateway', async () => {
  const h = setup({ turnstile: scopeAware })
  const requestId = rid()
  const photo = new File([await makeJpeg(60, 40, { exif: 6, comment: 'secret' }) as BlobPart], 'holiday.png', { type: 'image/png' })
  const r = await h.handle(post({ action: 'feedback', ticket: await ticket(h, 'feedback'), name: 'Asha', rating: '5', message: 'Lovely ID cards, thanks!', requestId, imageUrl: 'https://evil.example/x.svg', photo }))
  assertEquals(r.status, 200)
  const call = h.rpcCalls.find((c) => c.name === 'submit_feedback')!
  assert(!('p_image_url' in call.args) && !JSON.stringify(call.args).includes('evil.example'), 'no link reaches the database')
  assertEquals(call.args.p_image_path, `feedback/${requestId}/${requestId}.jpg`, 'path chosen by the gateway; type from the content, not the name')
  assertEquals(call.args.p_image_name, 'holiday.png', 'the original name is kept exactly (display only); the type and the stored key come from the content')
  const stored = h.uploads.get(`content-images/feedback/${requestId}/${requestId}.jpg`)!
  assertEquals(stored.contentType, 'image/jpeg')
  assert(!bytesInclude(stored.data, 'II*\0') && !bytesInclude(stored.data, 'secret'), 'stored without the original EXIF (GPS) block or the comment')
})

Deno.test('feedback: a disguised SVG / HTML "photo" is refused before anything is stored', async () => {
  const h = setup({ turnstile: scopeAware })
  const svg = new File(['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'], 'nice.jpg', { type: 'image/jpeg' })
  const r = await h.handle(post({ action: 'feedback', ticket: await ticket(h, 'feedback'), name: 'A', rating: '5', message: 'Lovely ID cards, thanks!', requestId: rid(), photo: svg }))
  const b = await body(r)
  assertEquals([r.status, b.error, b.field], [400, 'invalid_input', 'image'])
  assertEquals(h.uploads.size, 0)
  assertEquals(h.rpcCalls.length, 0)
})

// ------------------------------------------------------------------------------------------------ student / school file / school image
Deno.test('student: inactive school refused before upload; WebP refused for ID photos; a PNG is stored under the request id', async () => {
  const h = setup({ turnstile: scopeAware })
  const fields = { action: 'student', name: 'Ravi', fatherName: 'F', motherName: 'M', dob: '2015-01-01', className: '5', section: 'A', rollNo: '1', admissionNo: 'A1', address: 'Road', mobile: '9999999999' }
  const png = new File([await makeImage('png', 30, 40) as BlobPart], 'me.png')
  let r = await h.handle(post({ ...fields, schoolId: INACTIVE, requestId: rid(), ticket: await ticket(h, 'student'), photo: png }))
  assertEquals([r.status, (await body(r)).error, h.uploads.size], [422, 'school_unavailable', 0])
  r = await h.handle(post({ ...fields, schoolId: SCHOOL, requestId: rid(), ticket: await ticket(h, 'student'), photo: new File([await makeImage('webp', 30, 40) as BlobPart], 'me.jpg') }))
  assertEquals([r.status, (await body(r)).field], [400, 'photo'])
  const requestId = rid()
  r = await h.handle(post({ ...fields, schoolId: SCHOOL, requestId, ticket: await ticket(h, 'student'), photo: png }))
  assertEquals([r.status, (await body(r)).referenceNo], [200, 'STU-1'])
  assert(h.uploads.has(`student-photos/submissions/${requestId}.png`))
})

Deno.test('school file: content must match the extension; a valid CSV is stored with the type the gateway chose', async () => {
  const h = setup({ turnstile: scopeAware })
  const fields = { action: 'school-file', schoolId: SCHOOL, contactPerson: 'Mrs Rao', contactDetails: '9999999999', category: 'student_data', description: 'Class 5 student list for ID cards' }
  let r = await h.handle(post({ ...fields, requestId: rid(), ticket: await ticket(h, 'school-file'), file: new File(['<html><script>x</script>'], 'list.csv') }))
  assertEquals([r.status, (await body(r)).field], [400, 'file'])
  r = await h.handle(post({ ...fields, requestId: rid(), ticket: await ticket(h, 'school-file'), file: new File(['PK\x03\x04 not a workbook'], 'list.xlsx') }))
  assertEquals(r.status, 400)
  const requestId = rid()
  r = await h.handle(post({ ...fields, requestId, ticket: await ticket(h, 'school-file'), file: new File(['name,class\nRavi,5\n'], '../../evil<b>.csv', { type: 'image/png' }) }))
  assertEquals(r.status, 200)
  assertEquals(h.uploads.get(`school-uploads/incoming/${requestId}.csv`)?.contentType, 'text/csv')
  assertEquals(h.rpcCalls.find((c) => c.name === 'submit_school_file')?.args.p_original_name, 'evilb.csv')
})

Deno.test('school image: the duplicate check uses the server checksum; one ticket covers a batch', async () => {
  const seen: string[] = []
  const h = setup({
    turnstile: scopeAware,
    rpc: (name, args) => {
      if (name === 'school_image_already_present') { seen.push(String(args.p_sha256)); return { data: seen.length === 2, error: null } }
      return { data: [{ status: 'submitted' }], error: null }
    },
  })
  const tk = await ticket(h, 'school-image')
  const fields = { action: 'school-image', ticket: tk, schoolId: SCHOOL, contactPerson: 'Mrs Rao', contactDetails: '9999999999', sha256: 'f'.repeat(64) }
  const first = await h.handle(post({ ...fields, file: new File([await makeImage('jpeg', 50, 50) as BlobPart], 'a.jpg') }))
  assertEquals([first.status, (await body(first)).status], [200, 'submitted'])
  const second = await h.handle(post({ ...fields, file: new File([await makeImage('png', 50, 50) as BlobPart], 'b.png') }))
  assertEquals([second.status, (await body(second)).status], [200, 'already_present'])
  assert(seen.every((s) => /^[0-9a-f]{64}$/.test(s) && s !== 'f'.repeat(64)), 'the client checksum is ignored')
  assertEquals(h.uploads.size, 1, 'nothing stored for the duplicate')
  const call = h.rpcCalls.find((c) => c.name === 'submit_school_image')!
  assertEquals(call.args.p_storage_path, `submissions/${SCHOOL}/${seen[0]}.jpg`)
})

// ------------------------------------------------------------------------------------------------ administrator uploads
Deno.test('admin image: requires the administrator session; validated; registered with the admin token; failure removes the object', async () => {
  const h = setup()
  const img = () => new File([new Uint8Array(0) as BlobPart], 'x.jpg')
  assertEquals((await h.handle(post({ action: 'admin-image', target: 'service', id: SERVICE, file: img() }))).status, 403)
  assertEquals((await h.handle(post({ action: 'admin-image', target: 'service', id: SERVICE, file: img() }, { auth: 'someone-else' }))).status, 403)
  const jpeg = new File([await makeJpeg(80, 60, { exif: 6 }) as BlobPart], 'banner.jpeg')
  const r = await h.handle(post({ action: 'admin-image', target: 'service', id: SERVICE, file: jpeg }, { auth: 'admin-jwt' }))
  assertEquals(r.status, 200)
  const call = h.rpcCalls.find((c) => c.name === 'admin_set_service_image')!
  assert(call.asUser === true, 'called with the administrator token (is_admin() is checked by the database)')
  assert(String(call.args.p_storage_path).startsWith(`services/${SERVICE}/`) && String(call.args.p_storage_path).endsWith('.jpg'))
  assertEquals(h.removed, ['user:content-images/services/old.jpg'], 'the replaced image is removed with the administrator token')

  const failing = setup({ userRpc: () => ({ data: null, error: { message: 'invalid_image', code: '22023' } }) })
  const f = await failing.handle(post({ action: 'admin-image', target: 'school', id: SCHOOL, file: jpeg }, { auth: 'admin-jwt' }))
  assertEquals(f.status, 400)
  assertEquals(failing.removed.length, 1, 'the unregistered object is removed again')
  const sha = failing.rpcCalls.find((c) => c.name === 'admin_register_school_image')!.args.p_sha256
  assert(/^[0-9a-f]{64}$/.test(String(sha)), 'server-computed checksum')
})

// ------------------------------------------------------------------------------------------------ transport
Deno.test('CORS: another site is refused; the allowed site gets a preflight answer; oversized bodies get 413', async () => {
  const h = setup()
  assertEquals((await h.handle(post({ action: 'session', scope: 'feedback', token: 'good' }, { origin: 'https://evil.example' }))).status, 403)
  const pre = await h.handle(new Request('https://fn.local/submissions', { method: 'OPTIONS', headers: { origin: ORIGIN } }))
  assertEquals([pre.status, pre.headers.get('access-control-allow-origin')], [204, ORIGIN])
  const big = new Request('https://fn.local/submissions', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(20 * 1024 * 1024) }, body: 'x' })
  assertEquals((await h.handle(big)).status, 413)
  const streamed = new Request('https://fn.local/submissions', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x' },
    body: new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } }),
  })
  assertEquals((await h.handle(streamed)).status, 413, 'a body without a length is cut off at the limit')
  assertEquals((await h.handle(new Request('https://fn.local/submissions', { method: 'GET', headers: { origin: ORIGIN } }))).status, 405)
})

// ------------------------------------------------------------------------------------------------ client address (B3)
Deno.test('client address: forwarded headers a client adds do not change its rate-limit key', async () => {
  const h = setup({ turnstile: scopeAware })
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) {
    const spoof = { 'x-forwarded-for': `10.0.0.${i}`, 'x-real-ip': `10.1.0.${i}`, 'true-client-ip': `10.2.0.${i}` }
    const tk = (await body(await h.handle(post({ action: 'session', scope: 'feedback', token: `good-${rid()}` }, { headers: spoof })))).ticket
    statuses.push((await h.handle(post({ action: 'feedback', ticket: tk, name: 'A', rating: '4', message: 'Very good work overall.', requestId: rid() }, { headers: spoof }))).status)
  }
  assertEquals(statuses, [200, 200, 200, 200, 200, 429])
})

Deno.test('client address unavailable: one shared strict bucket (fails safe), logged without any value', async () => {
  const h = setup({ turnstile: scopeAware })
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) {
    const tk = (await body(await h.handle(post({ action: 'session', scope: 'feedback', token: `good-${rid()}` }, { ip: 'garbage' })))).ticket
    statuses.push((await h.handle(post({ action: 'feedback', ticket: tk, name: 'A', rating: '4', message: 'Very good work overall.', requestId: rid() }, { ip: 'garbage' }))).status)
  }
  assertEquals(statuses.at(-1), 429)
  assert(h.logs.some((l) => l.includes('client_address_unavailable')) && !h.logs.some((l) => l.includes('garbage')))
})

Deno.test('ip-diagnostics: off by default; on staging it shows the caller its own address headers; without a source nothing is accepted', async () => {
  const off = setup()
  assertEquals((await off.handle(post({ action: 'ip-diagnostics' }))).status, 400)
  const diag = setup({ config: { ipDiagnostics: true, ipSource: null } })
  const r = await diag.handle(post({ action: 'ip-diagnostics' }, { headers: { 'x-forwarded-for': '9.9.9.9, 198.51.100.7' } }))
  const b = await body(r)
  assertEquals([r.status, b.headers['cf-connecting-ip'], b.headers['x-forwarded-for'], b.resolvedAddress, b.serverKeySource], [200, '203.0.113.7', '9.9.9.9, 198.51.100.7', 'unknown', 'secret_keys'])
  assert(!JSON.stringify(b).includes('sb_secret'), 'no key value')
  const blocked = await diag.handle(post({ action: 'session', scope: 'feedback', token: 'good-x' }))
  assertEquals([blocked.status, (await body(blocked)).error], [503, 'not_configured'])
})

// ------------------------------------------------------------------------------------------------ limit consistency
Deno.test('a school computer room can submit the full 60 student forms per hour, one Turnstile check each; the 61st is stopped by the student limit', async () => {
  const h = setup({ turnstile: scopeAware })
  const fields = { action: 'student', schoolId: SCHOOL, name: 'Ravi', fatherName: 'F', motherName: 'M', dob: '2015-01-01', className: '5', section: 'A', rollNo: '1', admissionNo: 'A1', address: 'Road', mobile: '9999999999' }
  const png = new File([await makeImage('png', 8, 8) as BlobPart], 'me.png')
  const results: string[] = []
  for (let i = 0; i < 61; i++) {
    const s = await h.handle(post({ action: 'session', scope: 'student', token: `good-${rid()}` }))
    if (s.status !== 200) { results.push(`session ${s.status}`); continue }
    const r = await h.handle(post({ ...fields, requestId: rid(), ticket: (await body(s)).ticket, photo: png }))
    results.push(r.status === 200 ? 'ok' : `student ${r.status}`)
  }
  assertEquals(results.filter((r) => r === 'ok').length, 60, 'all 60 allowed submissions went through')
  assertEquals(results[60], 'student 429', 'the 61st is refused by the student limit, not by the session limit')
  assertEquals(h.counters.get([...h.counters.keys()].find((k) => k.startsWith('session:ip:'))!), 61)
})

// ------------------------------------------------------------------------------------------------ original file names
Deno.test('safeName: keeps spaces, Unicode, capitals and the extension; removes folders, controls, direction overrides and angle brackets', () => {
  assertEquals(safeName('Mohit Kumar.jpg', 'x'), 'Mohit Kumar.jpg')
  assertEquals(safeName('Rahul Sharma.PNG', 'x'), 'Rahul Sharma.PNG')
  assertEquals(safeName('प्रिया सिंह.jpeg', 'x'), 'प्रिया सिंह.jpeg')
  assertEquals(safeName('C:\\Users\\me\\Pictures\\Priya Singh.jpeg', 'x'), 'Priya Singh.jpeg', 'a Windows folder part is dropped')
  assertEquals(safeName('../../etc/passwd', 'x'), 'passwd')
  assertEquals(safeName('a\u0000b\u202Ecod.jpg', 'x'), 'abcod.jpg')
  assertEquals(safeName('<img>.png', 'x'), 'img.png')
  for (const bad of ['', '   ', '.', '..', '/', null, undefined]) assertEquals(safeName(bad, 'photo.jpg'), 'photo.jpg')
  const long = '😀'.repeat(300) + '.jpg'
  const cut = safeName(long, 'x')
  assertEquals([...cut].length, 255, 'at most 255 characters')
  assertEquals([...cut].every((c) => c === '😀'), true, 'cut between whole characters, never inside one')
})

const studentFields = { action: 'student', schoolId: SCHOOL, name: 'Mohit Kumar', fatherName: 'F', motherName: 'M', dob: '2015-01-01', className: '5', section: 'A', rollNo: '1', admissionNo: 'A1', address: 'Road', mobile: '9999999999' }

Deno.test('student photo: the original name is recorded for the stored photo, exactly; the storage key stays the gateway\'s', async () => {
  const names: Record<string, unknown>[] = []
  const h = setup({
    turnstile: scopeAware,
    rpc: (name, args) => {
      if (name === 'submit_student') return { data: [{ reference_no: 'STU-1', submitted_at: 'now', school_name: 'S' }], error: null }
      if (name === 'gateway_record_student_photo_name') { names.push(args); return { data: true, error: null } }
      return { data: null, error: { message: 'unexpected' } }
    },
  })
  const requestId = rid()
  const photo = new File([await makeJpeg(30, 40) as BlobPart], 'Mohit Kumar.jpg', { type: 'image/jpeg' })
  const r = await h.handle(post({ ...studentFields, requestId, ticket: await ticket(h, 'student'), photo }))
  assertEquals(r.status, 200)
  assertEquals(names, [{ p_photo_path: `submissions/${requestId}.jpg`, p_original_name: 'Mohit Kumar.jpg' }])
  assert(h.uploads.has(`student-photos/submissions/${requestId}.jpg`), 'stored under the request id, never under the file name')
  assert(![...h.uploads.keys()].some((k) => k.includes('Mohit')), 'the name is never part of a storage key')
  const order = h.rpcCalls.map((c) => c.name)
  assert(order.indexOf('submit_student') < order.indexOf('gateway_record_student_photo_name'), 'recorded only after the submission succeeded')
})

Deno.test('student photo: if the name cannot be recorded (e.g. migration not applied yet) the submission still succeeds; the name is not logged', async () => {
  const h = setup({
    turnstile: scopeAware,
    rpc: (name) => {
      if (name === 'submit_student') return { data: [{ reference_no: 'STU-9', submitted_at: 'now', school_name: 'S' }], error: null }
      if (name === 'gateway_record_student_photo_name') return { data: null, error: { message: 'function not found', code: 'PGRST202' } }
      return { data: null, error: { message: 'unexpected' } }
    },
  })
  const photo = new File([await makeJpeg(30, 40) as BlobPart], 'Secret Child Name.jpg', { type: 'image/jpeg' })
  const r = await h.handle(post({ ...studentFields, requestId: rid(), ticket: await ticket(h, 'student'), photo }))
  assertEquals([r.status, (await body(r)).referenceNo], [200, 'STU-9'])
  assert(h.logs.some((l) => l.includes('photo_name_not_recorded')), 'the failure is logged')
  assert(!h.logs.some((l) => l.includes('Secret Child Name')), 'without the name itself')
  assertEquals(h.removed.length, 0, 'the stored photo is kept (the record is valid)')
})

Deno.test('school images: a batch keeps each original name exactly, including the same name twice (different pictures, different keys)', async () => {
  const h = setup({ turnstile: scopeAware })
  const tk = await ticket(h, 'school-image')
  const fields = { action: 'school-image', ticket: tk, schoolId: SCHOOL, contactPerson: 'Mrs Rao', contactDetails: '9999999999' }
  const batch: [string, 'jpeg' | 'png', number][] = [
    ['Priya Singh.jpeg', 'jpeg', 41], ['Rahul Sharma.PNG', 'png', 42], ['प्रिया सिंह.jpg', 'jpeg', 43],
    ['student_01.jpg', 'jpeg', 44], ['student_01.jpg', 'jpeg', 45], ['IMG 0001 (1).JPG', 'jpeg', 46],
  ]
  for (const [name, kind, size] of batch) {
    const r = await h.handle(post({ ...fields, file: new File([await makeImage(kind, size, size) as BlobPart], name) }))
    assertEquals([r.status, (await body(r)).status], [200, 'submitted'], name)
  }
  const calls = h.rpcCalls.filter((c) => c.name === 'submit_school_image')
  assertEquals(calls.map((c) => c.args.p_original_name), batch.map(([n]) => n), 'every name exactly as uploaded, in order')
  const paths = calls.map((c) => String(c.args.p_storage_path))
  assertEquals(new Set(paths).size, batch.length, 'each image has its own storage key, so the two student_01.jpg never collide')
  assert(paths.every((p) => /^submissions\/[0-9a-f-]{36}\/[0-9a-f]{64}\.(jpg|png)$/.test(p)), 'keys are chosen by the gateway, never from the name')
})

Deno.test('admin school image: the original name is registered exactly', async () => {
  const h = setup()
  const file = new File([await makeJpeg(40, 40) as BlobPart], 'Annual Day – Stage 2.JPEG')
  const r = await h.handle(post({ action: 'admin-image', target: 'school', id: SCHOOL, file }, { auth: 'admin-jwt' }))
  assertEquals(r.status, 200)
  const call = h.rpcCalls.find((c) => c.name === 'admin_register_school_image')!
  assertEquals(call.args.p_original_name, 'Annual Day – Stage 2.JPEG')
  assert(String(call.args.p_storage_path).endsWith('.jpg'), 'the key carries the real type')
})

// ------------------------------------------------------------------------------------------------ student photos (ZIP)
const STUDENT = '44444444-4444-4444-8444-444444444444'
function photoRpc(name: string, args: Record<string, unknown>): { data: unknown; error: RpcError | null } {
  if (name === 'gateway_match_student') {
    const a = String(args.p_admission_no)
    if (a === 'ADM/1') return { data: [{ status: 'matched', student_id: STUDENT }], error: null }
    if (a === 'TWICE') return { data: [{ status: 'ambiguous', student_id: null }], error: null }
    return { data: [{ status: 'not_matched', student_id: null }], error: null }
  }
  if (name === 'gateway_submit_student_photo') return { data: [{ status: 'submitted', registered_path: args.p_storage_path }], error: null }
  return { data: null, error: { message: 'unexpected' } }
}

Deno.test('student photos: one ticket covers a whole ZIP and lives for an hour', async () => {
  const h = setup({ turnstile: scopeAware, rpc: photoRpc })
  const r = await h.handle(post({ action: 'session', scope: 'student-photos', token: `good-${rid()}` }))
  const b = await body(r)
  assertEquals([r.status, b.uses], [200, 550])
  const minutes = (Date.parse(b.expiresAt) - Date.now()) / 60000
  assert(minutes > 55 && minutes <= 60, 'about one hour')
})

Deno.test('student photos: a matched photo is validated, stored under the batch and registered; nothing else is trusted', async () => {
  const h = setup({ turnstile: scopeAware, rpc: photoRpc })
  const tk = await ticket(h, 'student-photos')
  const batchId = rid()
  const fields = { action: 'student-photo', ticket: tk, schoolId: SCHOOL, batchId, contactPerson: 'Mrs Rao', contactDetails: '9999999999', admissionNo: 'ADM/1' }
  const r = await h.handle(post({ ...fields, file: new File([await makeJpeg(60, 80, { exif: 1 }) as BlobPart], 'ADM_1.JPEG') }))
  assertEquals([r.status, (await body(r)).status], [200, 'submitted'])
  const call = h.rpcCalls.find((c) => c.name === 'gateway_submit_student_photo')!
  assertEquals(call.args.p_storage_path, `batches/${batchId}/${STUDENT}.jpg`)
  assertEquals(call.args.p_student_id, STUDENT)
  assertEquals(call.args.p_original_name, 'ADM_1.jpg')
  const stored = h.uploads.get(`student-photos/batches/${batchId}/${STUDENT}.jpg`)!
  assert(!bytesInclude(stored.data, 'Exif'), 'metadata removed on the server')
})

Deno.test('student photos: an unknown or ambiguous admission number stores nothing and costs no image processing', async () => {
  const h = setup({ turnstile: scopeAware, rpc: photoRpc })
  const tk = await ticket(h, 'student-photos')
  const fields = { action: 'student-photo', ticket: tk, schoolId: SCHOOL, batchId: rid(), contactPerson: 'Mrs Rao', contactDetails: '9999999999' }
  const junk = new File([new Uint8Array([1, 2, 3])], 'x.jpg') // never decoded: refused before processing would fail it
  for (const [admissionNo, status] of [['NOPE-9', 'not_matched'], ['TWICE', 'ambiguous']]) {
    const r = await h.handle(post({ ...fields, admissionNo, file: junk }))
    assertEquals([r.status, (await body(r)).status], [200, status], admissionNo)
  }
  assertEquals(h.uploads.size, 0)
  assertEquals(h.rpcCalls.filter((c) => c.name === 'gateway_submit_student_photo').length, 0)
})

Deno.test('student photos: bad admission numbers, batch ids and inactive schools are refused', async () => {
  const h = setup({ turnstile: scopeAware, rpc: photoRpc })
  const tk = await ticket(h, 'student-photos')
  const file = new File([await makeJpeg(20, 20) as BlobPart], 'a.jpg')
  const base = { action: 'student-photo', ticket: tk, schoolId: SCHOOL, batchId: rid(), contactPerson: 'Mrs Rao', contactDetails: '9999999999', file }
  for (const admissionNo of ['', 'has space', 'x'.repeat(21), '../etc']) {
    const r = await h.handle(post({ ...base, admissionNo }))
    assertEquals([r.status, (await body(r)).error], [400, 'invalid_input'], admissionNo)
  }
  assertEquals((await h.handle(post({ ...base, admissionNo: 'ADM/1', batchId: 'not-a-uuid' }))).status, 400)
  assertEquals((await h.handle(post({ ...base, admissionNo: 'ADM/1', schoolId: INACTIVE }))).status, 422)
  assertEquals(h.uploads.size, 0)
})

Deno.test('student photos: a refused registration removes the object this request stored; a closed batch says so', async () => {
  const closed = setup({ turnstile: scopeAware, rpc: (n, a) => n === 'gateway_submit_student_photo' ? { data: null, error: { message: 'batch_closed', code: 'P0001' } } : photoRpc(n, a) })
  const tk = await ticket(closed, 'student-photos')
  const batchId = rid()
  const r = await closed.handle(post({ action: 'student-photo', ticket: tk, schoolId: SCHOOL, batchId, contactPerson: 'Mrs Rao', contactDetails: '9999999999', admissionNo: 'ADM/1', file: new File([await makeJpeg(20, 20) as BlobPart], 'a.jpg') }))
  const b = await body(r)
  assertEquals([r.status, b.error], [409, 'invalid_input'])
  assert(String(b.message).includes('already been reviewed'))
  assertEquals(closed.removed, [`student-photos/batches/${batchId}/${STUDENT}.jpg`])
})

Deno.test('student photos: when the batch already holds this student under another type, the new object is removed', async () => {
  const h = setup({ turnstile: scopeAware, rpc: (n, a) => n === 'gateway_submit_student_photo' ? { data: [{ status: 'already_in_batch', registered_path: String(a.p_storage_path).replace(/\.png$/, '.jpg') }], error: null } : photoRpc(n, a) })
  const tk = await ticket(h, 'student-photos')
  const batchId = rid()
  const r = await h.handle(post({ action: 'student-photo', ticket: tk, schoolId: SCHOOL, batchId, contactPerson: 'Mrs Rao', contactDetails: '9999999999', admissionNo: 'ADM/1', file: new File([await makeImage('png', 20, 20) as BlobPart], 'a.png') }))
  assertEquals([r.status, (await body(r)).status], [200, 'already_in_batch'])
  assertEquals(h.removed, [`student-photos/batches/${batchId}/${STUDENT}.png`])
})

Deno.test('admin photo batch: only the administrator; the gateway deletes exactly the photos the database released', async () => {
  const BATCH = '55555555-5555-4555-8555-555555555555'
  const released = ['submissions/66666666-6666-4666-8666-666666666666.jpg', '../../etc/passwd', `batches/${BATCH}/${STUDENT}.png`]
  const h = setup({
    userRpc: (name) => name === 'admin_review_student_photo_batch'
      ? { data: [{ applied: 2, skipped: 1, removable_paths: released }], error: null }
      : name === 'admin_remove_student_photo_upload' ? { data: `batches/${BATCH}/${STUDENT}.jpg`, error: null } : { data: null, error: { message: 'unexpected' } },
  })
  const denied = await h.handle(post({ action: 'admin-photo-batch', op: 'review', id: BATCH, decision: 'approved' }))
  assertEquals(denied.status, 403, 'no administrator session')
  const r = await h.handle(post({ action: 'admin-photo-batch', op: 'review', id: BATCH, decision: 'approved' }, { auth: 'admin-jwt' }))
  assertEquals([r.status, await body(r)], [200, { applied: 2, skipped: 1 }])
  assertEquals(h.rpcCalls.find((c) => c.name === 'admin_review_student_photo_batch')?.asUser, true, 'runs with the administrator\'s own token')
  assertEquals(h.removed, [`student-photos/${released[0]}`, `student-photos/${released[2]}`], 'only well-formed student-photo paths are deleted')
  const rm = await h.handle(post({ action: 'admin-photo-batch', op: 'remove', id: rid() }, { auth: 'admin-jwt' }))
  assertEquals(rm.status, 200)
  assertEquals(h.removed.at(-1), `student-photos/batches/${BATCH}/${STUDENT}.jpg`)
  const bad = await h.handle(post({ action: 'admin-photo-batch', op: 'review', id: BATCH, decision: 'maybe' }, { auth: 'admin-jwt' }))
  assertEquals(bad.status, 400)
})

Deno.test('admin photo batch: a reviewed batch answers no_change / invalid_status and deletes nothing', async () => {
  const h = setup({ userRpc: (name) => ({ data: null, error: { message: name === 'admin_review_student_photo_batch' ? 'no_change' : 'invalid_status', code: 'P0001' } }) })
  const r = await h.handle(post({ action: 'admin-photo-batch', op: 'review', id: rid(), decision: 'rejected' }, { auth: 'admin-jwt' }))
  assertEquals([r.status, (await body(r)).error], [409, 'no_change'])
  const rm = await h.handle(post({ action: 'admin-photo-batch', op: 'remove', id: rid() }, { auth: 'admin-jwt' }))
  assertEquals([rm.status, (await body(rm)).error], [409, 'invalid_status'])
  assertEquals(h.removed, [])
})
