import { describe, expect, it } from 'vitest'
import { jpegFile, pngChunk, pngFile, SOS, webpChunk, webpFile } from '@/test/imageFixtures'
import { inspectImage } from '@/validations/schoolImage'
import { inspectPhoto } from '@/validations/student'
import { stripImageMetadata } from './imageMetadata'

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s))

/** An APP1 EXIF segment with Orientation, a camera Make and a fake GPS marker string, little-endian TIFF. */
function exifSegment(orientation: number) {
  const make = ascii('PhoneCam X\0')
  const tiff = [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II, IFD0 at 8
    0x02, 0x00, // two entries
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00, // Orientation
    0x0f, 0x01, 0x02, 0x00, make.length, 0x00, 0x00, 0x00, 0x26, 0x00, 0x00, 0x00, // Make at offset 38
    0x00, 0x00, 0x00, 0x00, ...make, ...ascii('GPSLatitude 28.61N')]
  const payload = [...ascii('Exif\0\0'), ...tiff]
  const len = payload.length + 2
  return [0xff, 0xe1, len >> 8, len & 0xff, ...payload]
}
const comment = (text: string) => { const p = ascii(text); return [0xff, 0xfe, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p] }

describe('photo metadata removal (F-07)', () => {
  it('JPEG: removes EXIF (location, device) and comments, keeps the orientation and the image data byte for byte', () => {
    const scan = [1, 2, 3, 4, 5, 0xff, 0x00, 6]
    const input = jpegFile(scan, [exifSegment(6), comment('taken at home')])
    expect(has(input, 'GPSLatitude') && has(input, 'PhoneCam')).toBe(true)
    const out = stripImageMetadata(input, 'jpg')!
    expect(has(out, 'GPSLatitude') || has(out, 'PhoneCam') || has(out, 'taken at home')).toBe(false)
    // The minimal EXIF block holds only Orientation = 6 (rotate 90°), so the photo still shows upright.
    const app1 = out.indexOf(0xe1, 2)
    expect(out[app1 - 1]).toBe(0xff)
    expect(out.subarray(app1 + 3, app1 + 9)).toEqual(Uint8Array.from(ascii('Exif\0\0')))
    expect(out[app1 + 3 + 6 + 8 + 2 + 9]).toBe(6)
    // Everything from the start of scan (SOS) is unchanged: the picture itself is not re-encoded.
    const tail = (b: Uint8Array) => b.subarray(Buffer.from(b).indexOf(Buffer.from(SOS)))
    expect(tail(out)).toEqual(tail(input))
  })

  it('JPEG: orientation 1 (upright) needs no EXIF at all; a clean file comes back identical', () => {
    expect(has(stripImageMetadata(jpegFile('x', [exifSegment(1)]), 'jpg')!, 'Exif')).toBe(false)
    const clean = jpegFile('abc')
    expect(stripImageMetadata(clean, 'jpg')).toEqual(clean)
  })

  it('PNG: removes eXIf and text chunks, keeps image chunks', () => {
    const input = pngFile('pixels', [pngChunk('tEXt', ascii('Author\0Asha')), pngChunk('eXIf', ascii('GPS')), pngChunk('tIME', [7, 230, 10, 1, 0, 0, 0])])
    const out = stripImageMetadata(input, 'png')!
    expect(has(out, 'Author') || has(out, 'eXIf') || has(out, 'tIME')).toBe(false)
    expect(out).toEqual(pngFile('pixels'))
  })

  it('WebP: removes EXIF and XMP chunks, clears their flags and fixes the RIFF size', () => {
    const vp8x = webpChunk('VP8X', [0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    const input = webpFile('px', [vp8x, webpChunk('EXIF', ascii('GPS here')), webpChunk('XMP ', ascii('<x:xmpmeta/>'))])
    const out = stripImageMetadata(input, 'webp')!
    expect(has(out, 'GPS here') || has(out, 'xmpmeta')).toBe(false)
    expect(out[20] & 0x0c).toBe(0) // VP8X flags byte
    const riffSize = out[4] | (out[5] << 8) | (out[6] << 16) | (out[7] << 24)
    expect(riffSize).toBe(out.length - 8)
  })

  it('refuses files whose structure is broken (instead of uploading or exporting them as-is)', () => {
    expect(stripImageMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), 'jpg')).toBeNull() // truncated
    expect(stripImageMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]), 'jpg')).toBeNull() // no image data
    expect(stripImageMetadata(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 9, 9]), 'png')).toBeNull()
    expect(stripImageMetadata(Uint8Array.from(ascii('RIFF....WEBPVP8L\xff\xff\xff\x7f')), 'webp')).toBeNull()
  })

  it('uploads use the cleaned copy: school-image checksum is of the cleaned bytes; student photos are cleaned', async () => {
    const dirty = new File([jpegFile('same', [exifSegment(1), comment('where')]) as BlobPart], 'gate.jpg', { type: 'image/jpeg' })
    const clean = new File([jpegFile('same') as BlobPart], 'gate.jpg', { type: 'image/jpeg' })
    const a = await inspectImage(dirty), b = await inspectImage(clean)
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.sha256).toBe(b.sha256) // the same picture is recognised as a duplicate with or without its metadata
    expect(has(new Uint8Array(await a.data.arrayBuffer()), 'where')).toBe(false)
    const photo = await inspectPhoto(new File([jpegFile('kid', [exifSegment(3)]) as BlobPart], 'kid.jpg', { type: 'image/jpeg' }))
    expect(photo.ok).toBe(true)
    if (photo.ok) expect(has(new Uint8Array(await photo.data.arrayBuffer()), 'GPSLatitude')).toBe(false)
  })
})
