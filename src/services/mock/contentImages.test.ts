import { describe, expect, it, vi } from 'vitest'
import { pngFile, jpegFile } from '@/test/imageFixtures'
import { serviceImageSrc, feedbackImageSrc } from '@/types'
import { isRepositoryError } from '../errors'
import { db } from './db'
import { mockFeedbackRepository as feedback } from './feedback'
import { mockServiceRepository as services } from './index'

vi.mock('@/lib/delay', () => ({ delay: () => Promise.resolve() }))
const rejection = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e)
const file = (name: string, bytes: Uint8Array = jpegFile(name)) => new File([bytes as BlobPart], name, { type: '' })

describe('demo repository: service images', () => {
  it('an uploaded image replaces the link and keeps the original name; replacing and removing work; old link-only services are untouched', async () => {
    const [svc, linkOnly] = db.services
    const before = { ...linkOnly }
    const a = await services.setUploadedImage(svc.id, file('School Banner.jpg'))
    expect(a.image).toBeUndefined()
    expect(a.uploadedImage).toMatchObject({ originalName: 'School Banner.jpg', mimeType: 'image/jpeg' })
    expect(serviceImageSrc(a)).toBe(a.uploadedImage!.url)
    const b = await services.setUploadedImage(svc.id, file('Banner v2.png', pngFile('v2')))
    expect(b.uploadedImage).toMatchObject({ originalName: 'Banner v2.png', mimeType: 'image/png' })
    expect(await (await services.downloadUploadedImage(svc.id))!.arrayBuffer()).toEqual((pngFile('v2') as Uint8Array).buffer)
    const c = await services.removeUploadedImage(svc.id)
    expect(c.uploadedImage).toBeUndefined()
    expect(await services.downloadUploadedImage(svc.id)).toBeNull()
    expect(isRepositoryError(await rejection(services.removeUploadedImage(svc.id)), 'no_change')).toBe(true)
    expect(db.services.find((s) => s.id === linkOnly.id)).toEqual(before)
  })

  it('refuses invalid files (with a message for the image field) and leaves the service unchanged', async () => {
    const svc = db.services[2]
    const before = { ...svc }
    for (const f of [new File(['<svg/>'], 'logo.jpg'), file('photo.gif'), new File(['MZ'], 'setup.png')]) {
      const e = await rejection(services.setUploadedImage(svc.id, f))
      expect(isRepositoryError(e, 'invalid_input') && !!e.fieldErrors?.image, f.name).toBe(true)
    }
    expect({ ...db.services[2] }).toEqual(before)
  })

  it('a disabled service is not listed publicly (nor its image)', async () => {
    const svc = db.services[3]
    await services.setUploadedImage(svc.id, file('hidden.jpg'))
    if (svc.enabled) await services.setEnabled(svc.id, false)
    expect((await services.listPublic()).some((s) => s.id === svc.id)).toBe(false)
  })
})

describe('demo repository: feedback images', () => {
  const base = { name: 'Asha Teacher', rating: 5 as const, message: 'Very good ID cards, thank you.' }

  it('an uploaded image stays private until approved, and private again when rejected', async () => {
    const { id } = await feedback.submit({ ...base, image: file('Annual Function 2026.jpg') })
    const stored = await feedback.getDetail(id)
    expect(stored).toMatchObject({ status: 'pending', uploadedImage: { originalName: 'Annual Function 2026.jpg' } })
    expect((await feedback.listApproved()).some((f) => f.id === id)).toBe(false)
    await feedback.setStatus(id, 'approved')
    const pub = (await feedback.listApproved()).find((f) => f.id === id)!
    expect(feedbackImageSrc(pub)).toBe(stored.uploadedImage!.url)
    await feedback.setStatus(id, 'rejected')
    expect((await feedback.listApproved()).some((f) => f.id === id)).toBe(false)
    expect(await feedback.downloadUploadedImage(id)).toBeInstanceOf(Blob) // the administrator can still export it
  })

  it('an image link is not a field any more (SR-04); a disguised file is refused; image-less feedback works as before', async () => {
    const withLink = { ...base, imageUrl: 'https://example.invalid/cards.jpg' } as unknown as Parameters<typeof feedback.submit>[0]
    const linked = await feedback.getDetail((await feedback.submit(withLink)).id)
    expect(JSON.stringify(linked)).not.toContain('example.invalid')
    expect(isRepositoryError(await rejection(feedback.submit({ ...base, image: new File(['MZ'], 'a.jpg') })), 'invalid_input')).toBe(true)
    const plain = await feedback.getDetail((await feedback.submit({ ...base })).id)
    expect(plain.legacyImageLink ?? plain.uploadedImage).toBeUndefined()
    expect(await feedback.downloadUploadedImage(plain.id)).toBeNull()
  })
})
