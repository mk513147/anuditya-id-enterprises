import { describe, expect, it } from 'vitest'
import { jpegFile, pngFile } from '@/test/imageFixtures'
import { CMYK_MESSAGE, isCmykJpeg } from './imageSignature'
import { inspectImage } from './schoolImage'
import { inspectPhoto } from './student'

/** A frame header (SOF0) with `components` colour components. */
const sof = (components: number) => [0xff, 0xc0, 0x00, 8 + 3 * components, 8, 0, 16, 0, 16, components, ...Array.from({ length: components }, (_, i) => [i + 1, 0x11, 0]).flat()]
const file = (bytes: Uint8Array, name: string, type: string) => new File([bytes as BlobPart], name, { type })

describe('CMYK JPEGs are refused early in the browser, with RGB guidance; nothing is converted', () => {
  it('detects 4-component (CMYK / YCCK) frames only', () => {
    expect(isCmykJpeg(jpegFile('x', [sof(4)]))).toBe(true)
    expect(isCmykJpeg(jpegFile('x', [sof(3)]))).toBe(false)
    expect(isCmykJpeg(jpegFile('x', [sof(1)]))).toBe(false) // greyscale is fine
    expect(isCmykJpeg(jpegFile('x'))).toBe(false) // no frame header before the scan
    expect(isCmykJpeg(pngFile('x'))).toBe(false)
    expect(isCmykJpeg(new Uint8Array([0xff, 0xd8]))).toBe(false)
  })

  it('school / service / feedback images and student photos give the same clear message', async () => {
    const cmyk = jpegFile('x', [sof(4)])
    expect(await inspectImage(file(cmyk, 'logo.jpg', 'image/jpeg'))).toEqual({ ok: false, message: CMYK_MESSAGE })
    expect(await inspectPhoto(file(cmyk, 'photo.jpg', 'image/jpeg'))).toEqual({ ok: false, message: CMYK_MESSAGE })
    expect(CMYK_MESSAGE).toMatch(/RGB/)
    expect(CMYK_MESSAGE).toMatch(/original file is not changed/)
  })

  it('ordinary RGB and greyscale JPEGs and PNGs still pass', async () => {
    for (const bytes of [jpegFile('x', [sof(3)]), jpegFile('x', [sof(1)])]) {
      expect((await inspectImage(file(bytes, 'a.jpg', 'image/jpeg'))).ok).toBe(true)
      expect((await inspectPhoto(file(bytes, 'a.jpg', 'image/jpeg'))).ok).toBe(true)
    }
    expect((await inspectImage(file(pngFile('x'), 'a.png', 'image/png'))).ok).toBe(true)
  })
})
