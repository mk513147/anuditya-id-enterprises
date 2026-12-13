import { describe, expect, it } from 'vitest'
import { readImageZip, ZIP_LIMITS } from '@/lib/zipImport'
import { jpegFile, pngFile, webpFile } from '@/test/imageFixtures'
import { buildZip, zipFile } from '@/test/zipFixtures'
import { admissionFromFileName, inspectZipStudentPhoto, STUDENT_PHOTO_ZIP_EXT, STUDENT_PHOTO_ZIP_LIMITS, STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES } from './studentPhotoBatch'

describe('admission number from a photo file name', () => {
  it('takes the name without its extension, ignoring surrounding spaces and folders', () => {
    expect(admissionFromFileName('2024-0153.jpg')).toBe('2024-0153')
    expect(admissionFromFileName('ADM101.JPEG')).toBe('ADM101')
    expect(admissionFromFileName(' 77 .png')).toBe('77')
    expect(admissionFromFileName('class-6/2024-0153.jpg')).toBe('2024-0153')
  })

  it('"_" stands for "/", which a file name cannot contain', () => {
    expect(admissionFromFileName('ADM_2024_153.jpg')).toBe('ADM/2024/153')
  })

  it('refuses names that are not admission numbers', () => {
    for (const name of ['Asha Verma.jpg', 'IMG 0001.jpg', 'photo(1).png', '_153.jpg', '153_.jpg', `${'1'.repeat(21)}.jpg`, '.jpg', 'प्रिया.jpg']) {
      expect(admissionFromFileName(name), name).toBeNull()
    }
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
