import { describe, expect, it } from 'vitest'
import { readImageZip, ZIP_LIMITS } from '@/lib/zipImport'
import { jpegFile, pngFile, webpFile } from '@/test/imageFixtures'
import { buildZip, zipFile } from '@/test/zipFixtures'
import { inspectZipStudentPhoto, isNumberedName, photoNameOf, STUDENT_PHOTO_ZIP_EXT, STUDENT_PHOTO_ZIP_LIMITS, STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES } from './studentPhotoBatch'

describe('the name a photo keeps (photoNameOf) and the 4-5 digit rule', () => {
  it('takes the file name without folder or extension, spaces trimmed', () => {
    expect(photoNameOf('0412.jpg')).toBe('0412')
    expect(photoNameOf('class-6/23451.JPEG')).toBe('23451')
    expect(photoNameOf(' 7788 .png')).toBe('7788')
    expect(photoNameOf('wall (9).jpg')).toBe('wall (9)')
    expect(photoNameOf('प्रिया.jpg')).toBe('प्रिया')
  })

  it('writes characters Windows cannot use as "_", drops control characters, and has nothing for an empty name', () => {
    expect(photoNameOf('Rahul: front?.jpg')).toBe('Rahul_ front_')
    expect(photoNameOf('a\u0007b.jpg')).toBe('ab')
    expect(photoNameOf('.jpg')).toBe('')
    expect(photoNameOf(`${'x'.repeat(200)}.jpg`)).toHaveLength(120)
  })

  it('numbered means exactly 4 or 5 digits', () => {
    for (const n of ['0412', '1234', '23451']) expect(isNumberedName(n), n).toBe(true)
    for (const n of ['123', '123456', '12a4', 'image00015_3', '04 12', '']) expect(isNumberedName(n), n).toBe(false)
  })
})

describe('reading a ZIP of student photos', () => {
  const read = (bytes: Uint8Array) =>
    readImageZip(zipFile(bytes, 'class-6.zip'), {
      limits: { ...ZIP_LIMITS, ...STUDENT_PHOTO_ZIP_LIMITS },
      inspect: inspectZipStudentPhoto,
      imageExt: STUDENT_PHOTO_ZIP_EXT,
      imageKinds: 'JPG or PNG photos',
    })

  it('allows 500 photos of up to 3 MB each; only JPG and PNG', async () => {
    expect(STUDENT_PHOTO_ZIP_LIMITS.maxImages).toBe(500)
    expect(STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES).toBe(3 * 1024 * 1024)
    const r = await read(await buildZip([
      { name: '2024-0001.jpg', data: jpegFile('a'), method: 'deflate' },
      { name: '2024-0002.png', data: pngFile('b') },
      { name: '2024-0003.webp', data: webpFile('c') },
      { name: 'list.xlsx', data: 'not a photo' },
    ]))
    expect(r.images.map((i) => i.name)).toEqual(['2024-0001.jpg', '2024-0002.png'])
    expect(r.images.map((i) => i.file.type)).toEqual(['image/jpeg', 'image/png'])
    expect(r.skipped.find((s) => s.name === '2024-0003.webp')?.reason).toBe('Not an image (only JPG or PNG photos)')
  })

  it('a photo over 3 MB is skipped and listed, the rest are read', async () => {
    // Refused by its declared size before it is opened (the fixture cannot build a real 3 MB entry cheaply).
    const r = await read(await buildZip([{ name: 'BIG-1.jpg', data: jpegFile('big'), declaredSize: STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES + 10 }, { name: 'OK-1.jpg', data: jpegFile('ok') }]))
    expect(r.images.map((i) => i.name)).toEqual(['OK-1.jpg'])
    expect(r.skipped).toEqual([{ name: 'BIG-1.jpg', reason: 'Larger than 3 MB' }])
  })

  it('a renamed or damaged file is refused like a single photo upload', async () => {
    const r = await read(await buildZip([{ name: 'FAKE-1.jpg', data: webpFile('x') }, { name: 'BROKEN-1.png', data: 'not an image' }]))
    expect(r.images).toEqual([])
    expect(r.skipped[0].reason).toMatch(/not a real JPG or PNG photo/i)
  })

  it('more than 500 photos are refused as a whole', async () => {
    const entries = Array.from({ length: 501 }, (_, i) => ({ name: `S-${i}.jpg`, data: jpegFile(String(i)) }))
    await expect(read(await buildZip(entries))).rejects.toThrow('at most 500')
  })
})
