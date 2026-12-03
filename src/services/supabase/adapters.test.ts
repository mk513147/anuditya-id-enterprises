import { describe, expect, it } from 'vitest'
import { jpegFile, pngFile } from '@/test/imageFixtures'
import { isRepositoryError, RepositoryError } from '../errors'
import { createFakeClient, type RecordedCall, type Responder } from './fakeClient'
import { createSupabaseRepositories } from './index'
import { fetchPage, ilikeAny, localDayBounds, searchTerm, toRepositoryError } from './shared'

const UUID = '11111111-1111-4111-8111-111111111111'
const UUID2 = '22222222-2222-4222-8222-222222222222'
const CODE = 'ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2'
const rejection = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e)
const ops = (c: RecordedCall) => c.ops.map((o) => o.op)
const opArgs = (c: RecordedCall, op: string) => c.ops.filter((o) => o.op === op).map((o) => o.args)

const SUMMARY = {
  schools: { total: 5, active: 4 },
  students: { total: 20, notArchived: 18, archived: 2, pending: 3, approved: 14, rejected: 1 },
  studentSections: ['A', 'B'],
  orders: { total: 9, byStatus: { 'Order Received': 2, 'Data Verification': 1, Designing: 1, Printing: 1, 'Quality Check': 1, Ready: 1, Dispatched: 1, Delivered: 1 } },
  files: { total: 4, totalBytes: 1000, stored: 1, byType: { xlsx: 2, xls: 1, csv: 1 }, pendingReview: 2, byReview: { pending: 2, approved: 1, rejected: 0, corrections_required: 1 } },
  storage: { unregisteredUploads: 0 },
  services: { total: 3, enabled: 2, disabled: 1, byCategory: { 'id-cards': 1, 'school-materials': 1, 'design-printing': 1 } },
  advertisements: { total: 0, live: 0, scheduled: 0, ended: 0, hidden: 0, drafts: 0, disabled: 0 },
  feedback: { total: 6, pending: 2, approved: 3, rejected: 1 },
  recentSchools: [],
}

const STUDENT_ROW = {
  id: UUID, reference_no: 'ANU-2026-00001', school_id: UUID2, name: 'Test Student', father_name: 'F', mother_name: 'M', dob: '2012-01-01',
  class_name: 'Class 6', section: 'A', roll_no: '1', admission_no: 'ADM-1', address: '1 Sample Road, Demo Town', mobile: '9000000001',
  blood_group: null, house_name: null, house_colour: null, bus_route: null, bus_stoppage: null, submitted_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z', archived_at: null, approval_status: 'pending', reviewed_at: null, school: { name: 'S', code: 'S-1', is_active: true },
}

const fields = (c: RecordedCall) => (c.args as { fields: Record<string, unknown> }).fields
/** A refusal as the gateway sends it (HTTP error with a JSON body), as supabase-js reports it. */
const gatewayError = (error: string, status: number, extra: Record<string, unknown> = {}) =>
  ({ error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error, message: `${error}: gateway wording`, ...extra }), { status }) } })
const offline = { error: { name: 'FunctionsFetchError', context: new Error('Failed to fetch') } }

function setup(responder?: Responder) {
  const fake = createFakeClient(responder)
  return { ...fake, repos: createSupabaseRepositories(fake.client) }
}

describe('runtime safety: no client means a clear error, never demo data', () => {
  const repos = createSupabaseRepositories(null)
  const calls: [string, () => Promise<unknown>][] = [
    ['services.listPublic', () => repos.serviceRepository.listPublic()],
    ['ads.listPublic', () => repos.advertisementRepository.listPublic()],
    ['feedback.listApproved', () => repos.feedbackRepository.listApproved()],
    ['schools.listActive', () => repos.schoolRepository.listActive()],
    ['schools.resolveBySlug', () => repos.schoolRepository.resolveBySlug('x')],
    ['orders.track', () => repos.orderRepository.track('JOB-2026-0001', CODE)],
    ['students.list', () => repos.studentRepository.list()],
    ['files.list', () => repos.fileRepository.list()],
    ['dashboard.getCounts', () => repos.dashboardRepository.getCounts()],
  ]
  it.each(calls)('%s rejects with not_configured', async (_name, run) => {
    expect(isRepositoryError(await rejection(run()), 'not_configured')).toBe(true)
  })
})

describe('error mapping', () => {
  it.each([
    [{ code: '42501', message: 'permission denied for table students' }, 'permission_denied'],
    [{ code: 'PGRST301', message: 'JWT expired' }, 'permission_denied'],
    [{ message: 'not_authorized', code: '42501' }, 'permission_denied'],
    [{ code: 'P0002', message: 'not_found' }, 'not_found'],
    [{ code: 'PGRST116', message: 'no rows' }, 'not_found'],
    [{ code: '23514', message: 'new row violates check constraint "students_name_check"' }, 'invalid_input'],
    [{ code: 'P0001', message: 'school_unavailable' }, 'school_unavailable'],
    [{ code: 'P0001', message: 'no_change' }, 'no_change'],
    [{ code: '', message: 'TypeError: Failed to fetch' }, 'network'],
    [new TypeError('Failed to fetch'), 'network'],
    [{ code: 'XX000', message: 'internal' }, 'unknown'],
  ])('%j → %s', (raw, code) => {
    expect(toRepositoryError(raw).code).toBe(code)
  })

  it('never copies server text (which can echo submitted values) into the message', () => {
    const e = toRepositoryError({ code: '23505', message: 'duplicate key', details: 'Key (admission_no)=(SECRET-123) already exists.' })
    expect(e.message).not.toContain('SECRET-123')
    expect(e.message).not.toContain('duplicate key')
  })

  it('maps a unique violation to the caller-specific code', () => {
    expect(toRepositoryError({ code: '23505' }, { unique: 'duplicate_admission_no' }).code).toBe('duplicate_admission_no')
  })
})

describe('safe search and paging helpers', () => {
  it('strips PostgREST syntax and LIKE wildcards from search text', () => {
    expect(searchTerm('a,b(c)"d\\e:f%g_h*i')).toBe('a b c d e f g h i')
    expect(searchTerm("St. Mary's  JOB-2026/1 x@y")).toBe("St. Mary's JOB-2026/1 x@y")
    expect(searchTerm('%%%')).toBe('')
    expect(ilikeAny(['name', 'code'], 'st')).toBe('name.ilike."%st%",code.ilike."%st%"')
  })

  it('turns inclusive local days into [start, next day) bounds and rejects bad ranges', () => {
    const b = localDayBounds('2026-10-01', '2026-10-02')
    expect(new Date(b.lt!).getTime() - new Date(b.gte!).getTime()).toBe(2 * 86_400_000)
    expect(isRepositoryError(toRepositoryError((() => { try { localDayBounds('2026-10-05', '2026-10-01') } catch (e) { return e } })()), 'invalid_filter')).toBe(true)
    expect(() => localDayBounds('2026-02-30')).toThrow(RepositoryError)
  })

  it('clamps an out-of-range page to the last page', async () => {
    const seen: [number, number][] = []
    const page = await fetchPage<number>((from, to) => {
      seen.push([from, to])
      if (from >= 25) return Promise.resolve({ data: null, error: { code: 'PGRST103' }, count: null })
      return Promise.resolve({ data: [from], error: null, count: 25 })
    }, 9, 10)
    expect(page).toMatchObject({ page: 3, totalPages: 3, total: 25, items: [20] })
    expect(seen).toEqual([[80, 89], [0, 9], [20, 29]])
  })
})

describe('public operations use only the intended database functions', () => {
  it('order tracking needs both values, sends both, and returns only whitelisted fields', async () => {
    const { repos, calls } = setup((c) =>
      c.kind === 'rpc' ? { data: [{ order_no: 'JOB-2026-0001', customer_name: 'S', service: 'ID', quantity: 5, status: 'Printing', order_date: '2026-10-01', expected_delivery: '2026-10-09', internal_notes: 'leak?' }] } : undefined,
    )
    const r = await repos.orderRepository.track(' job 2026 0001 ', CODE)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ kind: 'rpc', target: 'track_order', args: { p_order_no: 'JOB-2026-0001', p_tracking_code: CODE } })
    expect(Object.keys(r!).sort()).toEqual(['customer', 'expectedDelivery', 'orderDate', 'orderNo', 'quantity', 'service', 'status'])
  })

  it('malformed input never reaches the server, and an empty answer is "not found"', async () => {
    const { repos, calls } = setup(() => ({ data: [] }))
    expect(await repos.orderRepository.track('JOB-2026-0001', '')).toBeNull()
    expect(await repos.orderRepository.track('', CODE)).toBeNull()
    expect(await repos.orderRepository.track("' OR 1=1", CODE)).toBeNull()
    expect(calls).toHaveLength(0)
    expect(await repos.orderRepository.track('JOB-2026-0001', CODE)).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('the public school dropdown gets id and name only, via list_active_schools', async () => {
    const { repos, calls } = setup(() => ({ data: [{ id: UUID, name: 'A School', phone: '9000000000' }] }))
    expect(await repos.schoolRepository.listActive()).toEqual([{ id: UUID, name: 'A School' }])
    expect(calls.map((c) => [c.kind, c.target])).toEqual([['rpc', 'list_active_schools']])
  })

  it('school links resolve through resolve_school; an inactive school carries no details', async () => {
    const { repos } = setup(() => ({ data: [{ status: 'inactive', school_id: null, name: null, slug: null }] }))
    expect(await repos.schoolRepository.resolveBySlug('x')).toEqual({ status: 'inactive' })
    const active = setup(() => ({ data: [{ status: 'active', school_id: UUID, name: 'A', slug: 'a-school' }] }))
    expect(await active.repos.schoolRepository.resolveBySlug('a-school')).toEqual({ status: 'active', school: { id: UUID, name: 'A', slug: 'a-school' } })
  })

  it('public content reads use only the public functions (never a table)', async () => {
    const { repos, calls } = setup(() => ({ data: [] }))
    await repos.serviceRepository.listPublic()
    await repos.advertisementRepository.listPublic()
    await repos.feedbackRepository.listApproved()
    expect(calls.map((c) => [c.kind, c.target])).toEqual([
      ['rpc', 'list_enabled_services'],
      ['rpc', 'list_published_advertisements'],
      ['rpc', 'list_approved_feedback'],
    ])
  })

  it('feedback is submitted through the gateway (never a database function from the browser) and is always pending', async () => {
    const { repos, calls } = setup(() => ({ data: { id: UUID, status: 'pending' } }))
    expect(await repos.feedbackRepository.submit({ name: ' A ', rating: 5, message: ' Very good work ', organization: '', ticket: 'T' })).toEqual({ id: UUID, status: 'pending' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ kind: 'invoke', target: 'submissions' })
    expect(fields(calls[0])).toMatchObject({ action: 'feedback', ticket: 'T', name: 'A', organization: '', rating: '5', message: 'Very good work' })
    expect(Object.keys(fields(calls[0])).some((k) => /status/i.test(k))).toBe(false)
    expect(isRepositoryError(await rejection(repos.feedbackRepository.submit({ name: 'A', rating: 9 as never, message: 'x', ticket: 'T' })), 'invalid_input')).toBe(true)
  })

  it('feedback: the attempt id is sent so a retry is answered with the original row (F-24); a malformed id is replaced', async () => {
    const { repos, calls } = setup(() => ({ data: { id: UUID, status: 'pending' } }))
    await repos.feedbackRepository.submit({ name: 'A', rating: 5, message: 'Very good work', requestId: UUID2, ticket: 'T' })
    await repos.feedbackRepository.submit({ name: 'A', rating: 5, message: 'Very good work', requestId: 'not-a-uuid', ticket: 'T' })
    const ids = calls.map((c) => fields(c).requestId)
    expect(ids[0]).toBe(UUID2)
    expect(ids[1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('school link names (F-14)', () => {
  it('a link name reserved for another school gives a clear duplicate_slug error, without guessing from other schools', async () => {
    const { repos, calls } = setup(() => ({ error: { code: '23505', message: 'slug_reserved' } }))
    const input = { name: 'Some School', slug: 'old-link', code: 'SOM-001', contactPerson: 'Asha', phone: '9000000001', email: '', address: '' }
    const e = await rejection(repos.schoolRepository.update(UUID, input))
    expect(isRepositoryError(e, 'duplicate_slug')).toBe(true)
    expect(String((e as Error).message)).toMatch(/used by another school before/)
    expect(calls).toHaveLength(1) // no extra lookup of other schools for this case
  })
})

describe('admin lists keep their rows when the totals fail (F-21)', () => {
  // Rows are not inspected here; an empty, successful page is enough to show the list itself survived.
  const lists = [
    ['students', (r: ReturnType<typeof createSupabaseRepositories>) => r.studentRepository.list({})],
    ['orders', (r: ReturnType<typeof createSupabaseRepositories>) => r.orderRepository.list({})],
    ['files', (r: ReturnType<typeof createSupabaseRepositories>) => r.fileRepository.list({})],
    ['feedback', (r: ReturnType<typeof createSupabaseRepositories>) => r.feedbackRepository.list({})],
  ] as const

  it.each(lists)('%s: list succeeds, summary fails → the list is returned and the totals are null (not invented)', async (_n, run) => {
    const { repos } = setup((c) => (c.kind === 'rpc' ? { error: { code: '', message: 'TypeError: Failed to fetch' } } : { data: [], count: 0 }))
    const r = await run(repos)
    expect(r.items).toEqual([])
    expect(r.total).toBe(0)
    expect(r.counts).toBeNull()
  })

  it.each(lists)('%s: list fails, summary succeeds → the request fails (no empty list shown as if it were real)', async (_n, run) => {
    const { repos } = setup((c) => (c.kind === 'rpc' ? { data: SUMMARY } : { error: { code: '42501', message: 'permission denied' } }))
    expect(isRepositoryError(await rejection(run(repos)), 'permission_denied')).toBe(true)
  })

  it.each(lists)('%s: both succeed → totals come from the summary', async (_n, run) => {
    const { repos } = setup((c) => (c.kind === 'rpc' ? { data: SUMMARY } : { data: [], count: 0 }))
    expect((await run(repos)).counts).not.toBeNull()
  })
})

describe('student submission and photo storage', () => {
  const photo = new File([jpegFile([1, 2, 3]) as BlobPart], 'my child.JPG', { type: 'image/jpeg' })
  const submission = {
    schoolId: UUID2, name: 'Test Student', fatherName: 'F', motherName: 'M', dob: '2012-01-01', className: 'Class 6', section: 'A', rollNo: '1',
    admissionNo: 'ADM-1', address: '1 Sample Road, Demo Town', mobile: '9000000001', photo,
  }

  const OK = { data: { referenceNo: 'ANU-2026-00009', submittedAt: 'now', schoolName: 'S' } }

  it('sends the cleaned photo and the details to the gateway with the ticket; the browser never uploads or calls submit_student', async () => {
    const { repos, calls } = setup(() => OK)
    expect(await repos.studentRepository.submit({ ...submission, ticket: 'T' })).toEqual({ referenceNo: 'ANU-2026-00009', submittedAt: 'now', schoolName: 'S' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ kind: 'invoke', target: 'submissions' })
    const f = fields(calls[0])
    expect(f).toMatchObject({ action: 'student', ticket: 'T', schoolId: UUID2, name: 'Test Student', admissionNo: 'ADM-1', mobile: '9000000001' })
    expect(f.requestId).toMatch(/^[0-9a-f-]{36}$/)
    expect((f.photo as File).name).toBe('my child.JPG') // the ORIGINAL name goes with the photo, for the administrator (display only)
    expect(Object.keys(f).some((k) => /status|path|approval/i.test(k))).toBe(false) // the browser cannot choose the review state or a path
  })

  it('refuses a photo whose bytes are not a JPEG/PNG before anything is sent; the type comes from the bytes (regression)', async () => {
    const { repos, calls } = setup(() => OK)
    for (const fake of [new File(['<svg onload=alert(1)>'], 'cat.jpg', { type: 'image/jpeg' }), new File([new Uint8Array([1, 2, 3])], 'p.png', { type: 'image/png' })]) {
      const e = await rejection(repos.studentRepository.submit({ ...submission, photo: fake, ticket: 'T' }))
      expect(isRepositoryError(e, 'invalid_input') && !!e.fieldErrors?.photo, fake.name).toBe(true)
    }
    expect(calls).toHaveLength(0)
    const png = new File([pngFile([1]) as BlobPart], 'photo.jpg', { type: 'image/jpeg' })
    await repos.studentRepository.submit({ ...submission, photo: png, ticket: 'T' })
    const sent = fields(calls[0]).photo as File
    expect([sent.name, sent.type]).toEqual(['photo.jpg', 'image/png']) // the name is kept as chosen; the type comes from the bytes
  })

  it('a retry after a lost response reuses the request id, so the gateway and database answer with the original record (F-24)', async () => {
    let n = 0
    const { repos, calls } = setup(() => (++n === 1 ? offline : OK))
    const file = new File([jpegFile([9]) as BlobPart], 'p.jpg', { type: 'image/jpeg' })
    expect(isRepositoryError(await rejection(repos.studentRepository.submit({ ...submission, photo: file, ticket: 'T' })), 'network')).toBe(true)
    expect((await repos.studentRepository.submit({ ...submission, photo: file, ticket: 'T' })).referenceNo).toBe('ANU-2026-00009')
    const ids = calls.map((c) => fields(c).requestId)
    expect(ids[0]).toBe(ids[1])
    // After success, or with changed details, a new attempt starts.
    await repos.studentRepository.submit({ ...submission, photo: file, ticket: 'T' })
    expect(fields(calls[2]).requestId).not.toBe(ids[0])
  })

  it('details the server refused start a new attempt on the next try', async () => {
    let n = 0
    const { repos, calls } = setup(() => (++n === 1 ? gatewayError('invalid_input', 400, { field: 'photo' }) : OK))
    const file = new File([jpegFile([7]) as BlobPart], 'p.jpg', { type: 'image/jpeg' })
    const e = await rejection(repos.studentRepository.submit({ ...submission, photo: file, ticket: 'T' }))
    expect(isRepositoryError(e, 'invalid_input') && e.fieldErrors?.photo).toBe('invalid_input: gateway wording')
    await repos.studentRepository.submit({ ...submission, photo: file, ticket: 'T' })
    expect(fields(calls[0]).requestId).not.toBe(fields(calls[1]).requestId)
  })

  it('without a ticket nothing is sent', async () => {
    const { repos, calls } = setup(() => OK)
    expect(isRepositoryError(await rejection(repos.studentRepository.submit(submission)), 'verification_failed')).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('maps the gateway refusals: closed school, refused check, rate limit, permission', async () => {
    for (const [answer, code] of [
      [gatewayError('school_unavailable', 422), 'school_unavailable'],
      [gatewayError('verification_failed', 403), 'verification_failed'],
      [gatewayError('rate_limited', 429), 'rate_limited'],
      [gatewayError('not_configured', 503), 'not_configured'],
      [gatewayError('something_new', 500), 'unknown'],
    ] as const) {
      const { repos } = setup(() => answer)
      expect(isRepositoryError(await rejection(repos.studentRepository.submit({ ...submission, ticket: 'T' })), code), code).toBe(true)
    }
  })

  it('the detail page gets the photo as a short-lived signed link, created on demand', async () => {
    const { repos, calls } = setup((c) => {
      if (c.kind === 'from' && c.target === 'students') return { data: { ...STUDENT_ROW, photo_path: 'submissions/x.jpg' } }
      if (c.kind === 'from' && c.target === 'orders') return { data: [] }
      if (c.kind === 'signedUrl') return { data: { signedUrl: 'https://example.invalid/signed' } }
      return undefined
    })
    const { student } = await repos.studentRepository.getDetail(UUID)
    expect(student.photoUrl).toBe('https://example.invalid/signed')
    const signed = calls.find((c) => c.kind === 'signedUrl')!
    expect(signed.target).toBe('student-photos')
    expect((signed.args as { expiresIn: number }).expiresIn).toBeLessThanOrEqual(300)
    expect(JSON.stringify(student)).not.toContain('submissions/x.jpg') // the storage path itself is not exposed
  })

  it('the detail page gets the original file name of the photo (display only), with the storage key still hidden', async () => {
    const { repos, calls } = setup((c) => {
      if (c.kind === 'from' && c.target === 'students') return { data: { ...STUDENT_ROW, photo_path: 'submissions/x.jpg', photo_original_name: 'Mohit Kumar.jpg' } }
      if (c.kind === 'from' && c.target === 'orders') return { data: [] }
      if (c.kind === 'signedUrl') return { data: { signedUrl: 'https://example.invalid/signed' } }
      return undefined
    })
    const { student } = await repos.studentRepository.getDetail(UUID)
    expect(student.photoOriginalName).toBe('Mohit Kumar.jpg')
    expect(opArgs(calls.find((c) => c.kind === 'from' && c.target === 'students')!, 'select')[0][0]).toContain('photo_original_name')
    expect(JSON.stringify(student)).not.toContain('submissions/x.jpg')
  })

  it('before migration 20261023090001 (no photo_original_name column) the detail page still loads, without a name', async () => {
    const { repos, calls } = setup((c) => {
      if (c.kind === 'from' && c.target === 'students') {
        const cols = String(opArgs(c, 'select')[0][0])
        return cols.includes('photo_original_name')
          ? { data: null, error: { code: '42703', message: 'column students.photo_original_name does not exist' } }
          : { data: { ...STUDENT_ROW, photo_path: 'submissions/x.jpg' } }
      }
      if (c.kind === 'from' && c.target === 'orders') return { data: [] }
      if (c.kind === 'signedUrl') return { data: { signedUrl: 'https://example.invalid/signed' } }
      return undefined
    })
    const { student } = await repos.studentRepository.getDetail(UUID)
    expect(student.photoUrl).toBe('https://example.invalid/signed')
    expect(student.photoOriginalName).toBeUndefined()
    expect(calls.filter((c) => c.kind === 'from' && c.target === 'students')).toHaveLength(2)
  })
})

describe('admin lists: explicit columns, filters and pagination', () => {
  it('students: filters, safe search, range paging and counts from admin_summary', async () => {
    const { repos, calls } = setup((c) => (c.kind === 'rpc' ? { data: SUMMARY } : { data: [STUDENT_ROW], count: 31 }))
    const r = await repos.studentRepository.list({ search: 'ab,c(', approval: 'pending', schoolId: UUID2, section: 'a', page: 2, pageSize: 10 })
    const q = calls.find((c) => c.kind === 'from')!
    expect(q.target).toBe('students')
    const select = opArgs(q, 'select')[0]
    expect(select[0]).not.toContain('*')
    expect(select[0]).not.toContain('photo_path')
    expect(select[1]).toEqual({ count: 'exact' })
    expect(opArgs(q, 'is')).toContainEqual(['archived_at', null])
    expect(opArgs(q, 'eq')).toEqual(expect.arrayContaining([['approval_status', 'pending'], ['school_id', UUID2], ['section', 'A']]))
    expect(opArgs(q, 'or')[0][0]).toBe('name.ilike."%ab c%",reference_no.ilike."%ab c%",admission_no.ilike."%ab c%",roll_no.ilike."%ab c%"')
    expect(opArgs(q, 'range')[0]).toEqual([10, 19])
    expect(r).toMatchObject({ page: 2, total: 31, totalPages: 4, counts: { active: 18, archived: 2, pending: 3, approved: 14, rejected: 1 } })
    expect(r.items[0]).toMatchObject({ id: UUID, approvalStatus: 'pending', schoolName: 'S', schoolActive: true })
  })

  it('students: rejects an unknown review filter before any request', async () => {
    const { repos, calls } = setup()
    expect(isRepositoryError(await rejection(repos.studentRepository.list({ approval: 'maybe' as never })), 'invalid_filter')).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('students: review goes through admin_review_student', async () => {
    const { repos, calls } = setup((c) => (c.kind === 'rpc' ? { data: [{ id: UUID, approval_status: 'approved', reviewed_at: 'now' }] } : { data: { ...STUDENT_ROW, approval_status: 'approved', reviewed_at: 'now' } }))
    expect((await repos.studentRepository.review(UUID, 'approved')).approvalStatus).toBe('approved')
    expect(calls[0]).toMatchObject({ kind: 'rpc', target: 'admin_review_student', args: { p_student_id: UUID, p_decision: 'approved' } })
    expect(isRepositoryError(await rejection(repos.studentRepository.review(UUID, 'maybe' as never)), 'invalid_status')).toBe(true)
    expect(isRepositoryError(await rejection(repos.studentRepository.review('', 'approved')), 'invalid_id')).toBe(true)
  })

  // A fake PostgREST: `total` matching rows, pages capped at `maxRows` (the hosted max_rows), exact count on request.
  const exportServer = (total: number, maxRows = 1000, { failAt, countOn = true }: { failAt?: number; countOn?: boolean } = {}) => (c: RecordedCall) => {
    const [from, to] = opArgs(c, 'range')[0] as [number, number]
    if (failAt !== undefined && from >= failAt) return { error: { code: '', message: 'TypeError: Failed to fetch' } }
    const end = Math.min(to + 1, from + maxRows, total)
    const data = Array.from({ length: Math.max(0, end - from) }, (_, i) => ({ ...STUDENT_ROW, id: `00000000-0000-4000-8000-${String(from + i).padStart(12, '0')}` }))
    return { data, count: countOn && opArgs(c, 'select')[0][1] ? total : null }
  }

  it('students: export pages through every match up to the cap, without the page filter', async () => {
    const { repos, calls } = setup(exportServer(2500))
    const r = await repos.studentRepository.exportRows({ page: 3, pageSize: 10 })
    expect(r.rows).toHaveLength(2500)
    expect(r.truncated).toBe(false)
    expect(calls.map((c) => opArgs(c, 'range')[0])).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
    expect(opArgs(calls[0], 'select')[0][1]).toEqual({ count: 'exact' }) // the exact count is asked for once
  })

  it('students: a server page limit below 1000 never truncates the export silently (F-20 regression)', async () => {
    // Hosted max_rows = 300: every page is "short". The old loop stopped after the first page with truncated:false.
    const r = await setup(exportServer(1234, 300)).repos.studentRepository.exportRows({})
    expect(r.rows).toHaveLength(1234)
    expect(new Set(r.rows.map((x) => x.id)).size).toBe(1234)
    expect(r.truncated).toBe(false)
    // Same without an exact count: it keeps going until an empty page.
    const noCount = setup(exportServer(700, 300, { countOn: false }))
    const r2 = await noCount.repos.studentRepository.exportRows({})
    expect(r2.rows).toHaveLength(700)
    expect(noCount.calls.map((c) => opArgs(c, 'range')[0][0])).toEqual([0, 300, 600, 700])
  })

  it('students: exact page boundaries and empty results', async () => {
    const exact = setup(exportServer(2000))
    expect((await exact.repos.studentRepository.exportRows({})).rows).toHaveLength(2000)
    expect(exact.calls).toHaveLength(2) // the count says it is complete: no extra request
    const none = setup(exportServer(0))
    expect(await none.repos.studentRepository.exportRows({})).toEqual({ rows: [], truncated: false })
    expect(none.calls).toHaveLength(1)
  })

  it('students: the 5000-row cap is reported, never hidden, whatever the page size', async () => {
    for (const maxRows of [1000, 400]) {
      const r = await setup(exportServer(7000, maxRows)).repos.studentRepository.exportRows({})
      expect(r.rows).toHaveLength(5000)
      expect(r.truncated).toBe(true)
    }
    const atCap = await setup(exportServer(5000)).repos.studentRepository.exportRows({})
    expect([atCap.rows.length, atCap.truncated]).toEqual([5000, false])
    const oneOver = await setup(exportServer(5001, 300)).repos.studentRepository.exportRows({})
    expect([oneOver.rows.length, oneOver.truncated]).toEqual([5000, true])
  })

  it('students: an error on a later page fails the export instead of returning part of it', async () => {
    const e = await rejection(setup(exportServer(2500, 1000, { failAt: 1000 })).repos.studentRepository.exportRows({}))
    expect(isRepositoryError(e, 'network')).toBe(true)
  })

  it('students: an archived/approval update maps a duplicate admission number', async () => {
    const { repos } = setup(() => ({ error: { code: '23505' } }))
    expect(isRepositoryError(await rejection(repos.studentRepository.setArchived(UUID, false)), 'duplicate_admission_no')).toBe(true)
  })

  it('orders: never select the tracking hash; search covers number and customer', async () => {
    const { repos, calls } = setup((c) => (c.kind === 'rpc' ? { data: SUMMARY } : { data: [], count: 0 }))
    const r = await repos.orderRepository.list({ search: 'job 2026', status: 'Printing', from: '2026-10-01' })
    const q = calls.find((c) => c.kind === 'from')!
    expect(opArgs(q, 'select')[0][0]).not.toMatch(/tracking|\*/)
    expect(opArgs(q, 'eq')).toContainEqual(['status', 'Printing'])
    expect(opArgs(q, 'gte')).toContainEqual(['order_date', '2026-10-01'])
    expect(opArgs(q, 'or')[0][0]).toContain('customer_name.ilike."%job 2026%"')
    expect(opArgs(q, 'or')[0][0]).toContain('order_no.ilike."%JOB-2026%"')
    expect(r.counts!.byStatus.Printing).toBe(1)
  })

  it('orders: create and rotate go through the administrator functions and return the code once', async () => {
    const order = { id: UUID, order_no: 'JOB-2026-0010', school_id: null, customer_name: 'C', service: 'ID', quantity: 1, status: 'Order Received', order_date: '2026-10-01', expected_delivery: '2026-10-02', internal_notes: null, updated_at: 'now', school: null }
    const { repos, calls } = setup((c) => {
      if (c.kind === 'rpc' && c.target === 'admin_create_order') return { data: [{ order_id: UUID, order_no: 'JOB-2026-0010', tracking_code: 'abcdefghjklmnpqrstuvwxyz2' }] }
      if (c.kind === 'rpc' && c.target === 'admin_rotate_tracking_code') return { data: 'ZZZZZYYYYYXXXXXWWWWWVVVVV' }
      if (c.target === 'orders') return { data: order }
      return { data: [] }
    })
    const created = await repos.orderRepository.create({ customer: 'C', service: 'ID', quantity: 1, orderDate: '2026-10-01', expectedDelivery: '2026-10-02' })
    expect(created.trackingCode).toBe('ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2')
    expect(JSON.stringify(created.order)).not.toMatch(/ABCDE|tracking/i)
    expect(calls[0]).toMatchObject({ target: 'admin_create_order', args: { p_school_id: null, p_customer_name: 'C', p_quantity: 1 } })
    expect(await repos.orderRepository.rotateTrackingCode(UUID)).toBe('ZZZZZ-YYYYY-XXXXX-WWWWW-VVVVV')
    const invalid = await rejection(repos.orderRepository.create({ service: '', quantity: 0, orderDate: 'x', expectedDelivery: 'y' }))
    expect(isRepositoryError(invalid, 'invalid_input')).toBe(true)
  })

  it('orders: a status change uses admin_set_order_status and maps no_change', async () => {
    const { repos } = setup((c) => (c.kind === 'rpc' ? { error: { code: 'P0001', message: 'no_change' } } : undefined))
    expect(isRepositoryError(await rejection(repos.orderRepository.updateStatus(UUID, 'Printing')), 'no_change')).toBe(true)
    expect(isRepositoryError(await rejection(repos.orderRepository.updateStatus(UUID, 'Cancelled' as never)), 'invalid_status')).toBe(true)
  })

  it('a non-uuid id is "not found" without a request', async () => {
    const { repos, calls } = setup()
    expect(isRepositoryError(await rejection(repos.orderRepository.getDetail('ord-1')), 'not_found')).toBe(true)
    expect(isRepositoryError(await rejection(repos.studentRepository.getDetail('stu-1')), 'not_found')).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('an expired session surfaces as permission_denied, not as an empty list', async () => {
    const { repos } = setup(() => ({ error: { code: '42501', message: 'permission denied for table orders' } }))
    expect(isRepositoryError(await rejection(repos.orderRepository.list()), 'permission_denied')).toBe(true)
  })
})

describe('files: school data submissions in private storage', () => {
  const SUBMISSION = {
    schoolId: UUID2, contactPerson: ' Asha Teacher ', contactDetails: '+91 98765 43210', category: 'student_data' as const,
    description: 'Student list for the 2026-27 session, Class 10, for ID card printing.',
  }
  const csv = (name = 'Class 9.csv') => new File(['a,b'], name, { type: '' })
  const happy: Responder = (c) => (c.kind === 'invoke' ? { data: { referenceNo: 'FILE-2026-00009', originalName: 'Class 9.csv', type: 'csv', sizeBytes: 3, uploadedAt: 'now', schoolName: 'S' } } : undefined)

  it('sends the checked details and the file to the gateway with the ticket; the browser never uploads or registers', async () => {
    const progress: number[] = []
    const { repos, calls } = setup(happy)
    expect(await repos.fileRepository.submit({ ...SUBMISSION, file: csv(), instructions: '  ', ticket: 'T' }, { onProgress: (p) => progress.push(p) })).toEqual({
      referenceNo: 'FILE-2026-00009', originalName: 'Class 9.csv', type: 'csv', sizeBytes: 3, uploadedAt: 'now', schoolName: 'S',
    })
    expect(calls.map((c) => `${c.kind}:${c.target}`)).toEqual(['invoke:submissions'])
    const f = fields(calls[0])
    expect(f).toMatchObject({
      action: 'school-file', ticket: 'T', schoolId: UUID2, contactPerson: 'Asha Teacher', contactDetails: '9876543210', category: 'student_data',
      description: SUBMISSION.description, instructions: '',
    })
    expect((f.file as File).name).toBe('Class 9.csv')
    expect(Object.keys(f).some((k) => /status|review|notes|bucket|path/.test(k))).toBe(false) // the browser cannot choose the review state or a path
    expect(progress.at(-1)).toBe(100)
  })

  it('refuses invalid fields or a disallowed file before any request', async () => {
    const { repos, calls } = setup(happy)
    const exe = new File(['MZ'], 'virus.exe', { type: 'application/x-msdownload' })
    let e = await rejection(repos.fileRepository.submit({ ...SUBMISSION, file: exe, ticket: 'T' }, { onProgress: () => {} }))
    expect(isRepositoryError(e, 'invalid_input')).toBe(true)
    expect((e as RepositoryError).fieldErrors).toHaveProperty('file')
    e = await rejection(repos.fileRepository.submit({ ...SUBMISSION, contactDetails: 'nope', file: csv(), ticket: 'T' }, { onProgress: () => {} }))
    expect((e as RepositoryError).fieldErrors).toHaveProperty('contactDetails')
    e = await rejection(repos.fileRepository.submit({ ...SUBMISSION, file: new File(['not a zip'], 'fake.xlsx'), ticket: 'T' }, { onProgress: () => {} }))
    expect((e as RepositoryError).fieldErrors).toHaveProperty('file')
    expect(isRepositoryError(await rejection(repos.fileRepository.submit({ ...SUBMISSION, file: csv() }, { onProgress: () => {} })), 'verification_failed')).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('a lost response is an error (never success); a retry with the same file and details reuses the request id', async () => {
    let fail = true
    const { repos, calls } = setup((c) => (fail ? offline : happy(c)))
    const file = csv()
    expect(isRepositoryError(await rejection(repos.fileRepository.submit({ ...SUBMISSION, file, ticket: 'T' }, { onProgress: () => {} })), 'network')).toBe(true)
    fail = false
    await repos.fileRepository.submit({ ...SUBMISSION, file, ticket: 'T' }, { onProgress: () => {} })
    expect(fields(calls[0]).requestId).toBe(fields(calls[1]).requestId)
  })

  it('maps gateway refusals: closed school, invalid file (on the file field), refused check, rate limit', async () => {
    for (const [answer, code] of [
      [gatewayError('school_unavailable', 422), 'school_unavailable'],
      [gatewayError('invalid_input', 400, { field: 'file' }), 'invalid_input'],
      [gatewayError('verification_failed', 403), 'verification_failed'],
      [gatewayError('rate_limited', 429), 'rate_limited'],
    ] as const) {
      const { repos } = setup(() => answer)
      const e = await rejection(repos.fileRepository.submit({ ...SUBMISSION, file: csv(), ticket: 'T' }, { onProgress: () => {} }))
      expect(isRepositoryError(e, code), code).toBe(true)
      if (code === 'invalid_input') expect((e as RepositoryError).fieldErrors).toEqual({ file: 'invalid_input: gateway wording' })
    }
  })

  it('the admin list selects explicit columns (never the storage path) and filters by review status', async () => {
    const { repos, calls } = setup((c) => (c.kind === 'rpc' ? { data: SUMMARY } : { data: [], count: 0 }))
    const r = await repos.fileRepository.list({ reviewStatus: 'pending', search: 'asha' })
    const q = calls.find((c) => c.kind === 'from')!
    expect(q.target).toBe('uploaded_files')
    expect(opArgs(q, 'select')[0][0]).not.toMatch(/storage_path|storage_bucket|\*/)
    expect(opArgs(q, 'select')[0][0]).toContain('review_status')
    expect(opArgs(q, 'eq')).toContainEqual(['review_status', 'pending'])
    expect(opArgs(q, 'or')[0][0]).toContain('contact_person.ilike')
    expect(r.counts!.byReview).toEqual(SUMMARY.files.byReview)
    expect(isRepositoryError(await rejection(repos.fileRepository.list({ reviewStatus: 'maybe' as never })), 'invalid_filter')).toBe(true)
  })

  it('review goes through admin_review_file, and returns the detail with its history', async () => {
    const row = {
      id: UUID, reference_no: 'FILE-2026-00009', original_name: 'a.csv', file_type: 'csv', size_bytes: 3, storage_state: 'stored', school_id: UUID2, customer_name: null,
      uploaded_at: 'then', contact_person: 'Asha', contact_details: '9876543210', category: 'student_data', description: 'd'.repeat(20), instructions: null,
      review_status: 'approved', review_notes: 'ok', reviewed_at: 'now', school: { name: 'S' },
    }
    const { repos, calls } = setup((c) => {
      if (c.target === 'admin_review_file') return { data: [{ file_id: UUID, review_status: 'approved', reviewed_at: 'now' }] }
      if (c.target === 'uploaded_files') return { data: row }
      if (c.target === 'uploaded_file_reviews') return { data: [{ review_status: 'approved', review_notes: 'ok', reviewed_at: 'now' }] }
      return undefined
    })
    const d = await repos.fileRepository.review(UUID, 'approved', '  ok  ')
    expect(calls[0]).toMatchObject({ kind: 'rpc', target: 'admin_review_file', args: { p_file_id: UUID, p_status: 'approved', p_notes: 'ok' } })
    expect(d).toMatchObject({ reviewStatus: 'approved', reviewNotes: 'ok', contactDetails: '9876543210', reviewHistory: [{ status: 'approved', notes: 'ok', at: 'now' }] })
    expect(JSON.stringify(d)).not.toContain('incoming/')
  })

  it('review refuses bad input before any request, and maps the database answers', async () => {
    const { repos, calls } = setup()
    expect(isRepositoryError(await rejection(repos.fileRepository.review(UUID, 'maybe' as never)), 'invalid_status')).toBe(true)
    expect(isRepositoryError(await rejection(repos.fileRepository.review(UUID, 'approved', 'x'.repeat(1001))), 'invalid_input')).toBe(true)
    expect(isRepositoryError(await rejection(repos.fileRepository.review('', 'approved')), 'invalid_id')).toBe(true)
    expect(calls).toHaveLength(0)
    for (const [error, code] of [
      [{ code: 'P0001', message: 'no_change' }, 'no_change'],
      [{ code: 'P0002', message: 'not_found' }, 'not_found'],
      [{ code: '42501', message: 'not_authorized' }, 'permission_denied'],
      [{ code: 'PGRST301', message: 'JWT expired' }, 'permission_denied'],
    ] as const) {
      const { repos: r2 } = setup(() => ({ error }))
      expect(isRepositoryError(await rejection(r2.fileRepository.review(UUID, 'approved')), code), code).toBe(true)
    }
  })

  it('a download link is short-lived and an attachment, and a metadata-only record has none', async () => {
    const stored = setup((c) => (c.kind === 'signedUrl' ? { data: { signedUrl: 'https://example.invalid/s' } } : { data: { storage_state: 'stored', storage_bucket: 'school-uploads', storage_path: 'incoming/x.csv', original_name: 'a.csv' } }))
    expect(await stored.repos.fileRepository.getDownloadUrl(UUID)).toBe('https://example.invalid/s')
    const signed = stored.calls.find((c) => c.kind === 'signedUrl')!.args as { expiresIn: number; options: { download: string } }
    expect(signed.expiresIn).toBeLessThanOrEqual(60)
    expect(signed.options.download).toBe('a.csv')
    const meta = setup(() => ({ data: { storage_state: 'metadata_only', storage_bucket: null, storage_path: null, original_name: 'a.csv' } }))
    expect(isRepositoryError(await rejection(meta.repos.fileRepository.getDownloadUrl(UUID)), 'not_stored')).toBe(true)
    expect(meta.calls.some((c) => c.kind === 'signedUrl')).toBe(false)
  })
})

describe('dashboard', () => {
  it('derives the counts from admin_summary', async () => {
    const { repos, calls } = setup(() => ({ data: SUMMARY }))
    expect(await repos.dashboardRepository.getCounts()).toEqual({
      totalSchools: 5, activeSchools: 4, totalStudents: 18, pendingStudentReviews: 3, pendingOrders: 3, uploadedFiles: 4, pendingFileReviews: 2, awaitingCompletion: 8, pendingFeedback: 2,
      unregisteredUploads: { total: 0, studentPhotos: null, schoolFiles: null, schoolImages: null }, // an older database reports the total only
    })
    expect(calls.map((c) => c.target)).toEqual(['admin_summary'])
  })

  it('reports unregistered uploads per bucket, including school images (F-08)', async () => {
    const storage = { unregisteredUploads: 6, byBucket: { 'student-photos': 1, 'school-uploads': 2, 'school-images': 3 } }
    const { repos } = setup(() => ({ data: { ...SUMMARY, storage } }))
    expect((await repos.dashboardRepository.getCounts()).unregisteredUploads).toEqual({ total: 6, studentPhotos: 1, schoolFiles: 2, schoolImages: 3 })
  })

  it('each widget fails on its own', async () => {
    const { repos } = setup((c) => (c.kind === 'rpc' ? { error: { code: '', message: 'Failed to fetch' } } : { data: [] }))
    expect(isRepositoryError(await rejection(repos.dashboardRepository.getCounts()), 'network')).toBe(true)
    expect(await repos.dashboardRepository.getRecentOrders()).toEqual([])
  })
})

describe('admin content writes', () => {
  it('services: create assigns the slug and order after the existing ones; duplicate names are refused', async () => {
    const existing = [{ id: UUID, slug: 'id-cards', title: 'ID Cards', tagline: 'T', category: 'id-cards', description: 'Long enough text', image_url: null, icon: 'id-card', enabled: true, display_order: 4 }]
    const { repos, calls } = setup((c) => (ops(c).includes('insert') ? { data: { ...existing[0], id: UUID2, slug: 'lanyards', title: 'Lanyards', display_order: 5 } } : { data: existing }))
    await repos.serviceRepository.create({ title: 'Lanyards', tagline: 'Tags', category: 'id-cards', description: 'Printed lanyards for schools', icon: 'ribbon', enabled: true })
    const insert = calls.find((c) => ops(c).includes('insert'))!
    expect(opArgs(insert, 'insert')[0][0]).toMatchObject({ slug: 'lanyards', display_order: 5, image_url: null })
    expect(isRepositoryError(await rejection(repos.serviceRepository.create({ title: ' id cards ', tagline: 'Tags', category: 'id-cards', description: 'Printed lanyards for schools', icon: 'ribbon', enabled: true })), 'duplicate_title')).toBe(true)
  })

  it('feedback moderation updates only the status column', async () => {
    const row = { id: UUID, name: 'A', organization: null, rating: 5, message: 'Very good work', status: 'pending', created_at: 'now' }
    const { repos, calls } = setup((c) => ({ data: ops(c).includes('update') ? { ...row, status: 'approved' } : row }))
    expect((await repos.feedbackRepository.setStatus(UUID, 'approved')).status).toBe('approved')
    expect(opArgs(calls.find((c) => ops(c).includes('update'))!, 'update')[0][0]).toEqual({ status: 'approved' })
  })
})
