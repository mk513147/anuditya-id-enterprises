import { describe, expect, it } from 'vitest'
import { jpegFile, pngFile } from '@/test/imageFixtures'
import { isRepositoryError } from '../errors'
import { createFakeClient, type RecordedCall, type Responder } from './fakeClient'
import { createSupabaseRepositories } from './index'

const SERVICE = '5e000000-0000-4000-8000-000000000001'
const FEEDBACK = 'fe000000-0000-4000-8000-000000000001'
const REQUEST = 'f1111111-1111-4111-8111-111111111111'
const rejection = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e)
const setup = (responder?: Responder) => {
  const fake = createFakeClient(responder)
  return { ...fake, repos: createSupabaseRepositories(fake.client) }
}
const gpsSegment = () => {
  const p = [...'Exif\0\0II*\0\x08\0\0\0\0\0GPSLatitude 28.6'].map((c) => c.charCodeAt(0))
  return [0xff, 0xe1, 0, p.length + 2, ...p]
}
const photo = (name = 'School Banner.jpg', payload = 'x') => new File([jpegFile(payload, [gpsSegment()]) as BlobPart], name, { type: 'image/jpeg' })
const SERVICE_ROW = {
  id: SERVICE, slug: 's', title: 'ID Cards', tagline: 'Tag', category: 'id-cards', description: 'Student identity cards.', image_url: null, icon: 'id-card',
  enabled: true, display_order: 1, image_path: null, image_original_name: null, image_mime_type: null, image_size_bytes: null, image_uploaded_at: null,
}
const signedFor = (c: RecordedCall) => ({ data: (c.args as { paths: string[] }).paths.map((p) => ({ path: p, signedUrl: `https://signed.invalid/${p.length}`, error: null })) })

describe('service images (Supabase)', () => {

  it('sends the cleaned copy to the gateway (never to Storage directly) with the target service; the record is re-read', async () => {
    let sent = false
    const { repos, calls } = setup((c) => {
      if (c.kind === 'invoke') { sent = true; return { data: { ok: true } } }
      if (c.kind === 'from') return { data: sent ? { ...SERVICE_ROW, image_path: `services/${SERVICE}/11111111-1111-4111-8111-111111111111.jpg`, image_original_name: 'School Banner.jpg', image_mime_type: 'image/jpeg', image_size_bytes: 120, image_uploaded_at: 'now' } : SERVICE_ROW }
      if (c.kind === 'signedUrls') return signedFor(c)
      return undefined
    })
    const s = await repos.serviceRepository.setUploadedImage(SERVICE, photo())
    const call = calls.find((c) => c.kind === 'invoke')!
    expect(call.target).toBe('submissions')
    const fields = (call.args as { fields: Record<string, unknown> }).fields
    expect(fields).toMatchObject({ action: 'admin-image', target: 'service', id: SERVICE })
    const file = fields.file as File
    expect(file.name).toBe('School Banner.jpg')
    expect(Buffer.from(await file.arrayBuffer()).includes(Buffer.from('GPSLatitude'))).toBe(false) // metadata removed before sending
    expect(calls.some((c) => c.kind === 'upload' || c.kind === 'rpc' || c.kind === 'remove')).toBe(false) // the gateway does those
    expect(s.uploadedImage).toMatchObject({ originalName: 'School Banner.jpg', mimeType: 'image/jpeg', sizeBytes: 120 })
  })

  it('a refusal from the gateway is reported on the image field, with the gateway wording', async () => {
    const { repos } = setup((c) => {
      if (c.kind === 'invoke') return { error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error: 'invalid_input', message: 'The image file is damaged or incomplete. Please choose another file.', field: 'file' }), { status: 400 }) } }
      if (c.kind === 'from') return { data: SERVICE_ROW }
      return undefined
    })
    const e = await rejection(repos.serviceRepository.setUploadedImage(SERVICE, photo()))
    expect(isRepositoryError(e, 'invalid_input') && e.fieldErrors?.image).toBe('The image file is damaged or incomplete. Please choose another file.')
  })

  it('an invalid file, an unsafe name or an unknown service sends nothing', async () => {
    const { repos, calls } = setup((c) => (c.kind === 'from' ? { data: null } : undefined))
    for (const f of [new File(['<svg onload=alert(1)>'], 'logo.jpg', { type: 'image/jpeg' }), new File([jpegFile() as BlobPart], 'a\u0007.jpg'), new File([jpegFile() as BlobPart], 'x.gif')]) {
      const e = await rejection(repos.serviceRepository.setUploadedImage(SERVICE, f))
      expect(isRepositoryError(e, 'invalid_input') && !!e.fieldErrors?.image, f.name).toBe(true)
    }
    expect(isRepositoryError(await rejection(repos.serviceRepository.setUploadedImage(SERVICE, photo())), 'not_found')).toBe(true)
    expect(calls.some((c) => c.kind === 'invoke' || c.kind === 'upload' || c.kind === 'rpc')).toBe(false)
  })

  it('an expired administrator session maps to permission_denied; an unreachable gateway to network', async () => {
    const denied = setup((c) => (c.kind === 'invoke' ? { error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error: 'permission_denied', message: 'Please sign in again.' }), { status: 403 }) } } : c.kind === 'from' ? { data: SERVICE_ROW } : undefined))
    expect(isRepositoryError(await rejection(denied.repos.serviceRepository.setUploadedImage(SERVICE, photo())), 'permission_denied')).toBe(true)
    const offline = setup((c) => (c.kind === 'invoke' ? { error: { name: 'FunctionsFetchError', context: new Error('Failed to fetch') } } : c.kind === 'from' ? { data: SERVICE_ROW } : undefined))
    expect(isRepositoryError(await rejection(offline.repos.serviceRepository.setUploadedImage(SERVICE, photo())), 'network')).toBe(true)
  })

  it('removing the image clears the record first, then deletes the file', async () => {
    const path = `services/${SERVICE}/11111111-1111-4111-8111-111111111111.webp`
    const { repos, calls } = setup((c) => (c.kind === 'rpc' ? { data: [{ previous_path: path }] } : c.kind === 'from' ? { data: SERVICE_ROW } : undefined))
    const s = await repos.serviceRepository.removeUploadedImage(SERVICE)
    expect(calls.map((c) => c.kind).slice(0, 2)).toEqual(['rpc', 'remove'])
    expect(calls[0]).toMatchObject({ target: 'admin_clear_service_image', args: { p_service_id: SERVICE } })
    expect(s.uploadedImage).toBeUndefined()
  })

  it('public list: uploaded images get short-lived links, link-only and image-less services are unchanged', async () => {
    const { repos, calls } = setup((c) => {
      if (c.kind === 'rpc') return { data: [
        { ...SERVICE_ROW, enabled: undefined, image_path: `services/${SERVICE}/11111111-1111-4111-8111-111111111111.jpg` },
        { ...SERVICE_ROW, id: 'link', image_url: 'https://example.invalid/old.jpg' },
        { ...SERVICE_ROW, id: 'none' },
      ] }
      if (c.kind === 'signedUrls') return signedFor(c)
      return undefined
    })
    const list = await repos.serviceRepository.listPublic()
    expect(list[0].uploadedImage?.url).toMatch(/^https:\/\/signed\.invalid\//)
    expect(list[1]).toMatchObject({ image: 'https://example.invalid/old.jpg' })
    expect(list[1].uploadedImage).toBeUndefined()
    expect(list[2].image ?? list[2].uploadedImage).toBeUndefined()
    const signed = calls.find((c) => c.kind === 'signedUrls')!
    expect(signed.target).toBe('content-images')
    expect((signed.args as { expiresIn: number }).expiresIn).toBeLessThanOrEqual(600)
    expect(JSON.stringify(list)).not.toContain('services/') // the object key is not handed to the page
  })

  it('a link that cannot be signed does not break the page (the service simply has no uploaded image)', async () => {
    const { repos } = setup((c) => (c.kind === 'rpc' ? { data: [{ ...SERVICE_ROW, image_path: 'services/x/y.jpg' }] } : c.kind === 'signedUrls' ? { error: { message: 'Object not found' } } : undefined))
    expect((await repos.serviceRepository.listPublic())[0].uploadedImage).toBeUndefined()
  })

  it('download: the bytes with the administrator session, or null when the object is gone', async () => {
    const path = `services/${SERVICE}/11111111-1111-4111-8111-111111111111.jpg`
    const ok = setup((c) => (c.kind === 'from' ? { data: { ...SERVICE_ROW, image_path: path } } : c.kind === 'download' ? { data: new Blob(['x']) } : undefined))
    expect(await ok.repos.serviceRepository.downloadUploadedImage(SERVICE)).toBeInstanceOf(Blob)
    expect(ok.calls.some((c) => c.kind === 'signedUrl' || c.kind === 'signedUrls')).toBe(false) // no shareable link is created for a download
    const gone = setup((c) => (c.kind === 'from' ? { data: { ...SERVICE_ROW, image_path: path } } : c.kind === 'download' ? { error: { statusCode: '404', message: 'Object not found' } } : undefined))
    expect(await gone.repos.serviceRepository.downloadUploadedImage(SERVICE)).toBeNull()
    const none = setup((c) => (c.kind === 'from' ? { data: SERVICE_ROW } : undefined))
    expect(await none.repos.serviceRepository.downloadUploadedImage(SERVICE)).toBeNull()
    const denied = setup((c) => (c.kind === 'from' ? { data: { ...SERVICE_ROW, image_path: path } } : c.kind === 'download' ? { error: { statusCode: '403', message: 'permission denied' } } : undefined))
    expect(isRepositoryError(await rejection(denied.repos.serviceRepository.downloadUploadedImage(SERVICE)), 'permission_denied')).toBe(true)
  })
})

describe('feedback images (Supabase)', () => {
  const base = { name: 'Asha Teacher', rating: 5 as const, message: 'Very good ID cards, thank you.' }
  const ok: Responder = (c) => (c.kind === 'invoke' ? { data: { id: FEEDBACK, status: 'pending' } } : undefined)

  it('feedback goes through the gateway with the ticket and request id; a photo is sent cleaned; there is no link field', async () => {
    const { repos, calls } = setup(ok)
    await repos.feedbackRepository.submit({ ...base, requestId: REQUEST, image: photo('Annual Function 2026.jpg'), ticket: 'T' })
    expect(calls).toHaveLength(1)
    const call = calls[0]
    expect(call).toMatchObject({ kind: 'invoke', target: 'submissions' })
    const fields = (call.args as { fields: Record<string, unknown> }).fields
    expect(fields).toMatchObject({ action: 'feedback', ticket: 'T', requestId: REQUEST, name: base.name, rating: '5', message: base.message })
    expect(Object.keys(fields).some((k) => /url|link|path|status/i.test(k))).toBe(false) // nothing a visitor could use to store a link or pick a path
    const file = fields.photo as File
    expect(file.name).toBe('Annual Function 2026.jpg')
    expect(Buffer.from(await file.arrayBuffer()).includes(Buffer.from('GPSLatitude'))).toBe(false)
  })

  it('a retry after a lost response reuses the same request id (the gateway and database answer with the original result)', async () => {
    let n = 0
    const { repos, calls } = setup((c) => (c.kind !== 'invoke' ? undefined : ++n === 1 ? { error: { name: 'FunctionsFetchError', context: new Error('Failed to fetch') } } : { data: { id: FEEDBACK, status: 'pending' } }))
    const image = photo()
    expect(isRepositoryError(await rejection(repos.feedbackRepository.submit({ ...base, image, ticket: 'T' })), 'network')).toBe(true)
    await repos.feedbackRepository.submit({ ...base, image, ticket: 'T' })
    const ids = calls.map((c) => (c.args as { fields: { requestId: string } }).fields.requestId)
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(ids[1]).toBe(ids[0])
  })

  it('without a ticket nothing is sent; rate limits and refused checks come back as their own errors', async () => {
    const none = setup(ok)
    expect(isRepositoryError(await rejection(none.repos.feedbackRepository.submit({ ...base })), 'verification_failed')).toBe(true)
    expect(none.calls).toHaveLength(0)
    const body = (error: string, status: number) => ({ error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error, message: `${error} message` }), { status }) } })
    const limited = setup((c) => (c.kind === 'invoke' ? body('rate_limited', 429) : undefined))
    const e = await rejection(limited.repos.feedbackRepository.submit({ ...base, ticket: 'T' }))
    expect(isRepositoryError(e, 'rate_limited') && e.message).toBe('rate_limited message')
    const refused = setup((c) => (c.kind === 'invoke' ? body('verification_failed', 403) : undefined))
    expect(isRepositoryError(await rejection(refused.repos.feedbackRepository.submit({ ...base, ticket: 'T' })), 'verification_failed')).toBe(true)
    const odd = setup((c) => (c.kind === 'invoke' ? { error: { name: 'FunctionsHttpError', context: new Response('<html>proxy error: secret detail</html>', { status: 502 }) } } : undefined))
    const u = await rejection(odd.repos.feedbackRepository.submit({ ...base, ticket: 'T' }))
    expect(isRepositoryError(u, 'unknown') && !u.message.includes('secret')).toBe(true)
  })

  it('a disguised file is refused before anything is sent', async () => {
    const { repos, calls } = setup(ok)
    const e = await rejection(repos.feedbackRepository.submit({ ...base, requestId: REQUEST, ticket: 'T', image: new File(['MZ\x90'], 'cards.jpg', { type: 'image/jpeg' }) }))
    expect(isRepositoryError(e, 'invalid_input') && !!e.fieldErrors?.image).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('the approved list and the admin list sign uploaded images; old links are never public; image-less rows are unchanged', async () => {
    const path = `feedback/${REQUEST}/11111111-1111-4111-8111-111111111111.png`
    const rows = [
      { id: '1', name: 'A', organization: null, rating: 5, message: 'Lovely work on the cards.', created_at: 'now', image_url: null, image_path: path },
      { id: '2', name: 'B', organization: null, rating: 4, message: 'Good lanyards and quick work.', created_at: 'now', image_url: 'https://example.invalid/b.jpg', image_path: null },
      { id: '3', name: 'C', organization: null, rating: 4, message: 'No picture, just words here.', created_at: 'now' },
    ]
    const { repos } = setup((c) => (c.kind === 'rpc' ? { data: rows } : c.kind === 'signedUrls' ? signedFor(c) : undefined))
    const list = await repos.feedbackRepository.listApproved()
    expect(list[0].uploadedImage?.url).toMatch(/^https:\/\/signed\.invalid\//)
    expect(list[1].legacyImageLink).toBeUndefined() // an old external link never reaches the public page (SR-04)
    expect(JSON.stringify(list)).not.toContain('example.invalid')
    expect(list[2].legacyImageLink ?? list[2].uploadedImage).toBeUndefined()
    expect(JSON.stringify(list)).not.toContain('feedback/')
    const admin = setup((c) => (c.kind === 'from' ? { data: [{ ...rows[0], status: 'pending', image_original_name: 'cards.png', image_mime_type: 'image/png', image_size_bytes: 9, image_uploaded_at: 'now' }], count: 1 } : c.kind === 'signedUrls' ? signedFor(c) : { error: { message: 'no summary' } }))
    const page = await admin.repos.feedbackRepository.list({})
    expect(page.items[0].uploadedImage).toMatchObject({ originalName: 'cards.png', mimeType: 'image/png' })
  })

  it('download for the administrator, any status; null when there is no image', async () => {
    const path = `feedback/${REQUEST}/11111111-1111-4111-8111-111111111111.png`
    const { repos } = setup((c) => (c.kind === 'from' ? { data: { id: FEEDBACK, image_path: path, status: 'rejected' } } : c.kind === 'download' ? { data: new Blob([pngFile() as BlobPart]) } : undefined))
    expect(await repos.feedbackRepository.downloadUploadedImage(FEEDBACK)).toBeInstanceOf(Blob)
    const none = setup((c) => (c.kind === 'from' ? { data: { id: FEEDBACK, image_path: null } } : undefined))
    expect(await none.repos.feedbackRepository.downloadUploadedImage(FEEDBACK)).toBeNull()
  })
})
