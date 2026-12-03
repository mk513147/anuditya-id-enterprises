import { describe, expect, it } from 'vitest'
import { jpegFile } from '@/test/imageFixtures'
import { isRepositoryError } from '../errors'
import type { StudentPhotoResult } from '../types'
import { createFakeClient, type RecordedCall, type Responder } from './fakeClient'
import { createSupabaseRepositories } from './index'

const SCHOOL = 'd0000000-0000-4000-8000-000000000001'
const IMAGE = 'e0000000-0000-4000-8000-000000000001'
const jpeg = (name = 'Front gate.jpg', extra = 'x') => new File([jpegFile(extra) as BlobPart], name, { type: 'image/jpeg' })
const rejection = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e)
const opArgs = (c: RecordedCall, op: string) => c.ops.filter((o) => o.op === op).map((o) => o.args)
const fields = (c: RecordedCall) => (c.args as { fields: Record<string, unknown> }).fields
const gatewayError = (error: string, status: number, extra: Record<string, unknown> = {}) =>
  ({ error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error, message: `${error}: gateway wording`, ...extra }), { status }) } })
const setup = (responder?: Responder) => {
  const fake = createFakeClient(responder)
  return { ...fake, repos: createSupabaseRepositories(fake.client) }
}
const ROW = {
  id: IMAGE, school_id: SCHOOL, storage_path: `schools/${SCHOOL}/11111111-1111-4111-8111-111111111111.jpg`, original_name: 'Front gate.jpg',
  mime_type: 'image/jpeg', size_bytes: 5, alt_text: null, is_primary: true, display_order: 0, created_at: 'now',
}

describe('school images (Supabase)', () => {
  const happy: Responder = (c) => {
    if (c.kind === 'invoke') return { data: { imageId: IMAGE } }
    if (c.target === 'school_images') return { data: ROW }
    if (c.kind === 'signedUrl') return { data: { signedUrl: 'https://example.invalid/signed' } }
    return undefined
  }

  it('sends the cleaned image to the gateway (which validates, stores and registers it), then reads the new record', async () => {
    const { repos, calls } = setup(happy)
    const img = await repos.schoolRepository.uploadImage(SCHOOL, jpeg(), { altText: ' Gate ' })
    const call = calls.find((c) => c.kind === 'invoke')!
    expect(call.target).toBe('submissions')
    expect(fields(call)).toMatchObject({ action: 'admin-image', target: 'school', id: SCHOOL, altText: 'Gate' })
    expect((fields(call).file as File).name).toBe('Front gate.jpg')
    expect(Object.keys(fields(call)).some((k) => /sha|path/i.test(k))).toBe(false) // the server computes the checksum and picks the path
    expect(calls.some((c) => c.kind === 'upload' || c.kind === 'rpc' || c.kind === 'remove')).toBe(false)
    expect(img).toMatchObject({ id: IMAGE, schoolId: SCHOOL, isPrimary: true, url: 'https://example.invalid/signed' })
    expect(JSON.stringify(img)).not.toContain('schools/') // the storage path never reaches the UI
  })

  it('refuses an invalid or disguised image before anything is sent', async () => {
    const { repos, calls } = setup(happy)
    for (const f of [new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }), new File(['<svg/>'], 'logo.jpg', { type: 'image/jpeg' }), new File([], 'e.jpg')]) {
      expect(isRepositoryError(await rejection(repos.schoolRepository.uploadImage(SCHOOL, f)), 'invalid_input'), f.name).toBe(true)
    }
    expect(isRepositoryError(await rejection(repos.schoolRepository.uploadImage('not-a-uuid', jpeg())), 'not_found')).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it.each([
    [gatewayError('duplicate_image', 409), 'duplicate_image'],
    [gatewayError('invalid_input', 400, { field: 'file' }), 'invalid_input'],
    [gatewayError('permission_denied', 403), 'permission_denied'],
    [gatewayError('not_found', 404), 'not_found'],
    [{ error: { name: 'FunctionsFetchError', context: new Error('Failed to fetch') } }, 'network'],
  ] as const)('a gateway refusal (%#) is reported as %s', async (answer, code) => {
    const { repos } = setup((c) => (c.kind === 'invoke' ? answer : happy(c)))
    const e = await rejection(repos.schoolRepository.uploadImage(SCHOOL, jpeg()))
    expect(isRepositoryError(e, code)).toBe(true)
    if (code === 'invalid_input') expect((e as { fieldErrors?: unknown }).fieldErrors).toEqual({ file: 'invalid_input: gateway wording' })
  })

  it('lists images with explicit columns and short-lived preview links, and never returns storage paths', async () => {
    const { repos, calls } = setup((c) => {
      if (c.kind === 'from') return { data: [ROW, { ...ROW, id: 'x', storage_path: `schools/${SCHOOL}/22222222-2222-4222-8222-222222222222.png`, is_primary: false, display_order: 1 }] }
      if (c.kind === 'signedUrls') return { data: (c.args as { paths: string[] }).paths.map((p, i) => ({ path: p, signedUrl: `https://example.invalid/${i}` })) }
      return undefined
    })
    const list = await repos.schoolRepository.listImages(SCHOOL)
    const q = calls.find((c) => c.kind === 'from')!
    expect(q.target).toBe('school_images')
    expect(opArgs(q, 'select')[0][0]).not.toContain('*')
    expect(opArgs(q, 'eq')).toContainEqual(['school_id', SCHOOL])
    const signed = calls.find((c) => c.kind === 'signedUrls')!.args as { expiresIn: number }
    expect(signed.expiresIn).toBeLessThanOrEqual(300)
    expect(list.map((i) => i.url)).toEqual(['https://example.invalid/0', 'https://example.invalid/1'])
    expect(JSON.stringify(list)).not.toContain('schools/')
  })

  it('changes the primary image through the administrator function', async () => {
    const { repos, calls } = setup(() => ({ data: [{ image_id: IMAGE, school_id: SCHOOL }] }))
    await repos.schoolRepository.setPrimaryImage(IMAGE)
    expect(calls[0]).toMatchObject({ kind: 'rpc', target: 'admin_set_primary_school_image', args: { p_image_id: IMAGE } })
    const denied = setup(() => ({ error: { code: '42501', message: 'not_authorized' } }))
    expect(isRepositoryError(await rejection(denied.repos.schoolRepository.setPrimaryImage(IMAGE)), 'permission_denied')).toBe(true)
  })
})

describe('public school image submissions (Supabase)', () => {
  const FIELDS = { schoolId: SCHOOL, contactPerson: 'Asha Teacher', contactDetails: '+91 98765 43210', note: ' Front gate ' }
  const open: Responder = (c) => (c.kind === 'invoke' ? { data: { status: 'submitted' } } : undefined)

  it('sends each image with the batch ticket to the gateway; the browser never uploads, pre-checks or registers', async () => {
    const { repos, calls } = setup(open)
    expect(await repos.schoolRepository.submitImage({ ...FIELDS, ticket: 'BATCH' }, jpeg())).toBe('submitted')
    expect(calls.map((c) => `${c.kind}:${c.target}`)).toEqual(['invoke:submissions'])
    expect(fields(calls[0])).toMatchObject({ action: 'school-image', ticket: 'BATCH', schoolId: SCHOOL, contactPerson: 'Asha Teacher', contactDetails: '9876543210', note: 'Front gate' })
    expect((fields(calls[0]).file as File).name).toBe('Front gate.jpg')
    expect(Object.keys(fields(calls[0])).some((k) => /sha|path|status/i.test(k))).toBe(false) // the checksum and path are the server's
  })

  it('an image the school already has is reported as already present', async () => {
    const { repos } = setup((c) => (c.kind === 'invoke' ? { data: { status: 'already_present' } } : undefined))
    expect(await repos.schoolRepository.submitImage({ ...FIELDS, ticket: 'BATCH' }, jpeg())).toBe('already_present')
  })

  it.each([
    [gatewayError('invalid_input', 400, { field: 'file' }), 'invalid_input'],
    [gatewayError('school_unavailable', 422), 'school_unavailable'],
    [gatewayError('verification_failed', 403), 'verification_failed'],
    [gatewayError('rate_limited', 429), 'rate_limited'],
    [{ error: { name: 'FunctionsFetchError', context: new Error('Failed to fetch') } }, 'network'],
    [{ data: { status: 'something else' } }, 'unknown'],
  ] as const)('a gateway answer (%#) is reported as %s, with no internals in the message', async (answer, code) => {
    const { repos } = setup(() => answer)
    const e = await rejection(repos.schoolRepository.submitImage({ ...FIELDS, ticket: 'BATCH' }, jpeg()))
    expect(isRepositoryError(e, code)).toBe(true)
    expect(String((e as Error).message)).not.toMatch(/submissions\/|[0-9a-f]{64}|P0001|22023/)
  })

  it('refuses invalid fields, invalid images and a missing ticket before anything is sent', async () => {
    for (const [input, file] of [
      [{ ...FIELDS, contactDetails: '123', ticket: 'T' }, jpeg()],
      [{ ...FIELDS, note: 'x'.repeat(501), ticket: 'T' }, jpeg()],
      [{ ...FIELDS, ticket: 'T' }, new File(['<svg/>'], 'logo.jpg', { type: 'image/jpeg' })],
    ] as const) {
      const { repos, calls } = setup(open)
      expect(isRepositoryError(await rejection(repos.schoolRepository.submitImage(input, file)), 'invalid_input')).toBe(true)
      expect(calls).toHaveLength(0)
    }
    const { repos, calls } = setup(open)
    expect(isRepositoryError(await rejection(repos.schoolRepository.submitImage(FIELDS, jpeg())), 'verification_failed')).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('the administrator reviews through admin_review_school_image; primary needs approval; pending counts are grouped', async () => {
    const { repos, calls } = setup(() => ({ data: [{ image_id: IMAGE, review_status: 'approved' }] }))
    await repos.schoolRepository.reviewImage(IMAGE, 'approved')
    expect(calls[0]).toMatchObject({ kind: 'rpc', target: 'admin_review_school_image', args: { p_image_id: IMAGE, p_decision: 'approved' } })
    const notApproved = setup(() => ({ error: { code: 'P0001', message: 'not_approved' } }))
    expect(isRepositoryError(await rejection(notApproved.repos.schoolRepository.setPrimaryImage(IMAGE)), 'invalid_status')).toBe(true)
    const counts = setup(() => ({ data: [{ school_id: 'a', school: { name: 'B school' } }, { school_id: 'c', school: { name: 'A school' } }, { school_id: 'c', school: { name: 'A school' } }] }))
    expect(await counts.repos.schoolRepository.pendingImageCounts()).toEqual([
      { schoolId: 'c', schoolName: 'A school', count: 2 },
      { schoolId: 'a', schoolName: 'B school', count: 1 },
    ])
    expect(opArgs(counts.calls[0], 'eq')).toContainEqual(['review_status', 'pending'])
  })
})

describe('student photos for the export (Supabase)', () => {
  const A = '11111111-1111-4111-8111-111111111111'
  const B = '22222222-2222-4222-8222-222222222222'
  const C = '33333333-3333-4333-8333-333333333333'
  const D = '44444444-4444-4444-8444-444444444444'
  const PATHS: Record<string, string | null> = { [A]: 'submissions/aaa.jpg', [B]: 'submissions/bbb.png', [C]: null, [D]: 'submissions/ddd.jpg' }

  it('reads each student\'s own photo path, downloads with the session (no signed URL), and reports every student', async () => {
    const { repos, calls } = setup((c) => {
      if (c.kind === 'from') return { data: (opArgs(c, 'in')[0][1] as string[]).map((id) => ({ id, photo_path: PATHS[id] ?? null })) }
      if (c.kind === 'download') {
        const path = (c.args as { path: string }).path
        if (path === 'submissions/ddd.jpg') return { error: { statusCode: '404', message: 'Object not found' } }
        return { data: new Blob([path]) }
      }
      return undefined
    })
    const got = new Map<string, StudentPhotoResult>()
    await repos.studentRepository.downloadPhotos([A, B, C, D, 'not-a-uuid'], { concurrency: 2, onPhoto: (id, r) => got.set(id, r) })
    expect(await (got.get(A) as { blob: Blob }).blob.text()).toBe('submissions/aaa.jpg') // A got A's object
    expect(await (got.get(B) as { blob: Blob }).blob.text()).toBe('submissions/bbb.png')
    expect(got.get(C)).toEqual({ status: 'missing' }) // no photo on record
    expect(got.get(D)).toEqual({ status: 'missing' }) // object gone from storage
    expect(got.get('not-a-uuid')).toEqual({ status: 'missing' })
    const q = calls.find((c) => c.kind === 'from')!
    expect(opArgs(q, 'select')[0][0]).toBe('id, photo_path')
    expect(calls.filter((c) => c.kind === 'download').every((c) => c.target === 'student-photos')).toBe(true)
    expect(calls.some((c) => c.kind === 'signedUrl' || c.kind === 'signedUrls')).toBe(false)
  })

  it('a failed download is "failed" (the student stays in the export), and record reads are chunked', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`)
    const { repos, calls } = setup((c) => {
      if (c.kind === 'from') return { data: (opArgs(c, 'in')[0][1] as string[]).map((id) => ({ id, photo_path: `submissions/${id}.jpg` })) }
      if (c.kind === 'download') return { error: { statusCode: '500', message: 'Internal error' } }
      return undefined
    })
    const got = new Map<string, StudentPhotoResult>()
    await repos.studentRepository.downloadPhotos(ids, { concurrency: 4, onPhoto: (id, r) => got.set(id, r) })
    expect(calls.filter((c) => c.kind === 'from').map((c) => (opArgs(c, 'in')[0][1] as string[]).length)).toEqual([100, 100, 50])
    expect(got.size).toBe(250)
    expect([...got.values()].every((r) => r.status === 'failed')).toBe(true)
  })

  it('an unauthorised caller gets an error, not an empty export', async () => {
    const { repos } = setup(() => ({ error: { code: '42501', message: 'permission denied for table students' } }))
    expect(isRepositoryError(await rejection(repos.studentRepository.downloadPhotos(['11111111-1111-4111-8111-111111111111'], { concurrency: 1, onPhoto: () => {} })), 'permission_denied')).toBe(true)
  })
})

describe('admin Files ZIP: stored files and school images (Supabase)', () => {
  const FILE = 'f0000000-0000-4000-8000-000000000001'
  it('downloads a stored data file with the administrator session; null for metadata-only or a missing object', async () => {
    const stored = setup((c) => (c.kind === 'from' ? { data: { storage_state: 'stored', storage_bucket: 'school-uploads', storage_path: `incoming/${IMAGE}.csv` } } : c.kind === 'download' ? { data: new Blob(['a,b']) } : undefined))
    expect(await (await stored.repos.fileRepository.downloadFile(FILE))!.text()).toBe('a,b')
    expect(stored.calls.find((c) => c.kind === 'download')).toMatchObject({ target: 'school-uploads', args: { path: `incoming/${IMAGE}.csv` } })
    expect(stored.calls.some((c) => c.kind === 'signedUrl' || c.kind === 'signedUrls')).toBe(false) // no shareable link
    const meta = setup((c) => (c.kind === 'from' ? { data: { storage_state: 'metadata_only', storage_bucket: null, storage_path: null } } : undefined))
    expect(await meta.repos.fileRepository.downloadFile(FILE)).toBeNull()
    expect(meta.calls.some((c) => c.kind === 'download')).toBe(false)
    const gone = setup((c) => (c.kind === 'from' ? { data: { storage_state: 'stored', storage_bucket: 'school-uploads', storage_path: 'incoming/x.csv' } } : c.kind === 'download' ? { error: { statusCode: '404', message: 'Object not found' } } : undefined))
    expect(await gone.repos.fileRepository.downloadFile(FILE)).toBeNull()
    const none = setup(() => ({ data: null }))
    expect(isRepositoryError(await rejection(none.repos.fileRepository.downloadFile(FILE)), 'not_found')).toBe(true)
  })

  it('lists school images for the export with explicit columns, the school and date filters, and a cap; downloads by id', async () => {
    const { repos, calls } = setup((c) => (c.kind === 'from' && c.target === 'school_images' && opArgs(c, 'select')[0][0] !== 'storage_path'
      ? { data: [{ id: IMAGE, original_name: 'Front gate.jpg', created_at: 'now', school: { name: 'Image School' } }] }
      : c.kind === 'from' ? { data: { storage_path: `schools/${SCHOOL}/x.jpg` } } : c.kind === 'download' ? { data: new Blob(['img']) } : undefined))
    expect(await repos.schoolRepository.listImagesForExport({ schoolId: SCHOOL, from: '2026-11-01', to: '2026-11-30' })).toEqual([{ id: IMAGE, originalName: 'Front gate.jpg', schoolName: 'Image School' }])
    const q = calls.find((c) => c.kind === 'from')!
    expect(opArgs(q, 'select')[0][0]).not.toContain('*')
    expect(opArgs(q, 'eq')).toContainEqual(['school_id', SCHOOL])
    expect(q.ops.map((o) => o.op)).toEqual(expect.arrayContaining(['gte', 'lt', 'limit']))
    expect(await (await repos.schoolRepository.downloadImage(IMAGE))!.text()).toBe('img')
    expect(calls.find((c) => c.kind === 'download')).toMatchObject({ target: 'school-images' })
    expect(await setup().repos.schoolRepository.listImagesForExport({ schoolId: 'none' })).toEqual([])
    expect(isRepositoryError(await rejection(setup().repos.schoolRepository.listImagesForExport({ from: '2026-12-31', to: '2026-01-01' })), 'invalid_filter')).toBe(true)
  })
})
