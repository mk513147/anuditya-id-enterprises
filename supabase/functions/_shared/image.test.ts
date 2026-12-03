import { MAX_INPUT_BYTES, MAX_PIXELS, MAX_SIDE, processImage, sha256Hex, type ImagePolicy } from './image.ts'
import { inspectStructure } from './imageHeader.ts'
import { exifOrientation } from './imageSanitize.ts'
import { DECODER_WASM } from './decoders/wasm.generated.ts'
import { decoderModule } from './decoders/decode.ts'
import { assert, assertEquals, bytesInclude, concat, deflate, makeImage, makeJpeg, makePng, makeWebp, pngChunk } from './testing.ts'

const ANY: ImagePolicy = { formats: ['jpeg', 'png', 'webp'], maxOutputBytes: 5 * 1024 * 1024 }
const te = new TextEncoder()
const enc = (s: string) => te.encode(s)
const be32 = (n: number) => Uint8Array.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])

/** A minimal well-formed ICC profile (header + empty tag table) carrying a marker string. */
function icc(marker = 'test-profile'): Uint8Array {
  const p = new Uint8Array(132 + marker.length)
  p.set(be32(p.length), 0)
  p.set(enc('acsp'), 36)
  p.set(enc(marker), 132)
  return p
}
const jpegSeg = (m: number, payload: Uint8Array) => concat(Uint8Array.from([0xff, m, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload)
const afterSoi = (jpeg: Uint8Array, ...segs: Uint8Array[]) => concat(jpeg.subarray(0, 2), ...segs, jpeg.subarray(2))
/** The scan data (SOS … EOI) of a JPEG: must be copied unchanged (lossless). */
const scanOf = (jpeg: Uint8Array) => {
  for (let i = 2; i < jpeg.length - 1; i++) if (jpeg[i] === 0xff && jpeg[i + 1] === 0xda) return jpeg.subarray(i)
  throw new Error('no SOS')
}
const includesBytes = (hay: Uint8Array, needle: Uint8Array) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    return true
  }
  return false
}

Deno.test('decoders: embedded wasm matches the pinned SHA-256 and compiles', async () => {
  for (const f of ['jpeg', 'png', 'webp'] as const) {
    assert(/^[0-9a-f]{64}$/.test(DECODER_WASM[f].sha256))
    assert((await decoderModule(f)) instanceof WebAssembly.Module, f)
  }
})

for (const format of ['jpeg', 'png', 'webp'] as const) {
  Deno.test(`${format}: a real image is fully decoded, rebuilt and hashed on the server`, async () => {
    const src = await makeImage(format, 64, 48)
    const r = await processImage(src, ANY)
    assert(r.ok, `expected ok, got ${JSON.stringify(r)}`)
    assertEquals([r.format, r.mime, r.ext, r.width, r.height], [format, { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[format], { jpeg: 'jpg', png: 'png', webp: 'webp' }[format], 64, 48])
    assertEquals(r.sha256, await sha256Hex(r.data), 'the checksum is of the stored bytes')
    assert(inspectStructure(r.data).ok, 'the output is a complete image')
  })

  Deno.test(`${format}: a truncated file is refused`, async () => {
    const src = await makeImage(format, 64, 48)
    assertEquals(await processImage(src.subarray(0, Math.floor(src.length * 0.7)), ANY), { ok: false, reason: 'damaged' })
  })
}

Deno.test('JPEG: EXIF (GPS, device), comments and IPTC are removed; the orientation survives as a minimal tag; pixels are copied unchanged', async () => {
  const src = await makeJpeg(40, 20, { exif: 6, comment: 'secret-comment', iptc: 'Author: Jane' })
  assert(bytesInclude(src, 'Exif') && bytesInclude(src, 'secret-comment') && bytesInclude(src, 'Photoshop'), 'fixture carries metadata')
  const r = await processImage(src, ANY)
  assert(r.ok)
  assert(!bytesInclude(r.data, 'II*\0'), 'the original EXIF block (with its GPS directory) is gone')
  assert(!bytesInclude(r.data, 'secret-comment') && !bytesInclude(r.data, 'Photoshop') && !bytesInclude(r.data, 'Jane'), 'comment and IPTC gone')
  const app1 = r.data.indexOf(0xe1, 2)
  assertEquals(exifOrientation(r.data.subarray(app1 + 3)), 6, 'orientation kept')
  assert(r.data.length < 140 + (src.length - 120), 'the new EXIF block is tiny')
  assert(includesBytes(r.data, scanOf(src)), 'image data copied byte for byte (no re-encoding, no quality loss)')
})

Deno.test('JPEG: a valid ICC colour profile is kept; a malformed one is dropped', async () => {
  const base = await makeJpeg(32, 32)
  const good = afterSoi(base, jpegSeg(0xe2, concat(enc('ICC_PROFILE\0'), Uint8Array.from([1, 1]), icc('keep-me'))))
  const r1 = await processImage(good, ANY)
  assert(r1.ok && bytesInclude(r1.data, 'keep-me'), 'valid profile kept')
  const bad = icc('drop-me')
  bad.set(enc('xxxx'), 36)
  const r2 = await processImage(afterSoi(base, jpegSeg(0xe2, concat(enc('ICC_PROFILE\0'), Uint8Array.from([1, 1]), bad))), ANY)
  assert(r2.ok && !bytesInclude(r2.data, 'drop-me'), 'malformed profile dropped')
  const partial = await processImage(afterSoi(base, jpegSeg(0xe2, concat(enc('ICC_PROFILE\0'), Uint8Array.from([1, 2]), icc('half')))), ANY)
  assert(partial.ok && !bytesInclude(partial.data, 'half'), 'an incomplete multi-part profile is dropped')
})

Deno.test('PNG: text chunks, eXIf (GPS), tIME and private chunks are removed; orientation and colour chunks kept; unknown critical chunk refused', async () => {
  const tiff = (await import('./testing.ts')).tiffWithGps(8)
  const iccp = concat(enc('icc\0'), Uint8Array.from([0]), await deflate(icc('png-profile')))
  const src = await makePng(30, 20, {
    before: [pngChunk('iCCP', iccp), pngChunk('gAMA', be32(45455)), pngChunk('eXIf', tiff), pngChunk('tEXt', enc('Author\0Jane')), pngChunk('tIME', new Uint8Array(7)), pngChunk('prVt', enc('private'))],
    after: [pngChunk('zTXt', concat(enc('Comment\0'), Uint8Array.from([0]), await deflate(enc('gps=51.5,-0.1'))))],
  })
  const r = await processImage(src, ANY)
  assert(r.ok, JSON.stringify(r))
  for (const gone of ['tEXt', 'zTXt', 'tIME', 'prVt', 'Jane', 'private', 'II*']) assert(!bytesInclude(r.data, gone), `${gone} removed`)
  assert(bytesInclude(r.data, 'iCCP') && bytesInclude(r.data, 'gAMA'), 'colour chunks kept')
  const at = new TextDecoder('latin1').decode(r.data).indexOf('eXIf')
  assert(at > 0 && exifOrientation(r.data.subarray(at + 4, at + 4 + 26)) === 8, 'orientation kept as a minimal eXIf')
  const critical = await makePng(8, 8, { before: [pngChunk('ZZZZ', enc('x'))] })
  assertEquals(await processImage(critical, ANY), { ok: false, reason: 'unsupported' })
})

Deno.test('WebP: EXIF (GPS) and XMP are removed; orientation kept; the bitstream is copied unchanged', async () => {
  const src = await makeWebp(40, 30, { exif: 3, xmp: '<x:xmpmeta>author Jane</x:xmpmeta>' })
  const r = await processImage(src, ANY)
  assert(r.ok, JSON.stringify(r))
  assert(!bytesInclude(r.data, 'XMP ') && !bytesInclude(r.data, 'Jane') && !bytesInclude(r.data, 'II*'), 'XMP and the original EXIF removed')
  const exifAt = (() => { for (let i = 12; i < r.data.length - 4; i++) if (bytesInclude(r.data.subarray(i, i + 4), 'EXIF')) return i; return -1 })()
  assert(exifAt > 0 && exifOrientation(r.data.subarray(exifAt + 8)) === 3, 'minimal orientation EXIF')
  const lossless = await makeWebp(20, 20, { lossless: true })
  const l = await processImage(lossless, ANY)
  assert(l.ok && includesBytes(l.data, lossless.subarray(12)), 'a simple lossless file keeps its bitstream')
})

Deno.test('non-images are refused whatever they are called: HTML, SVG, PDF, EXE, GIF, ZIP, empty', async () => {
  for (const bytes of [
    enc('<!doctype html><script>alert(1)</script>'),
    enc('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    enc('%PDF-1.7\n1 0 obj'),
    concat(enc('MZ'), new Uint8Array(200)),
    enc('GIF89a\x01\x00\x01\x00'),
    concat(Uint8Array.from([0x50, 0x4b, 3, 4]), new Uint8Array(100)),
  ]) {
    assertEquals(await processImage(bytes, ANY), { ok: false, reason: 'not_an_image' })
  }
  assertEquals(await processImage(new Uint8Array(), ANY), { ok: false, reason: 'empty' })
})

Deno.test('polyglots: data after the end of the image does not survive; a hidden comment payload is dropped', async () => {
  const jpeg = await makeJpeg(32, 32)
  const tail = enc('<html><script>alert(document.cookie)</script></html>PK\x03\x04')
  const r = await processImage(concat(jpeg, tail), ANY)
  assert(r.ok)
  assert(!bytesInclude(r.data, '<script>') && !bytesInclude(r.data, 'PK\x03\x04'), 'appended payload dropped')
  const png = await makePng(16, 16)
  const p = await processImage(concat(png, tail), ANY)
  assert(p.ok && !bytesInclude(p.data, '<script>'), 'data after IEND dropped')
  const c = await processImage(await makeJpeg(32, 32, { comment: '<script>alert(1)</script>' }), ANY)
  assert(c.ok && !bytesInclude(c.data, '<script>'), 'comment payload dropped')
})

Deno.test('the full decode catches corrupt pixel data even when the container structure (CRCs) is valid', async () => {
  // A PNG whose IDAT is not valid zlib data, with a correct CRC: the structure check passes, the decoder must refuse it.
  const good = await makePng(16, 16)
  const ihdrEnd = 8 + 12 + 13
  const fake = concat(good.subarray(0, ihdrEnd), pngChunk('IDAT', enc('this is not deflate data at all')), pngChunk('IEND', new Uint8Array()))
  assert(inspectStructure(fake).ok, 'structure alone looks fine')
  assertEquals(await processImage(fake, ANY), { ok: false, reason: 'damaged' })
  // A WebP whose VP8 bitstream is garbage behind a valid header.
  const webp = (await makeWebp(64, 64)).slice()
  for (let i = 40; i < webp.length; i++) webp[i] = (i * 7) & 0xff
  assertEquals(await processImage(webp, ANY), { ok: false, reason: 'damaged' })
})

/** Rewrites a PNG's IHDR width/height and fixes its CRC (a valid-looking header that claims another size). */
function pngClaiming(png: Uint8Array, w: number, h: number): Uint8Array {
  const b = png.slice()
  const dv = new DataView(b.buffer)
  dv.setUint32(16, w)
  dv.setUint32(20, h)
  let c = 0xffffffff
  for (let i = 12; i < 29; i++) {
    c ^= b[i]
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  dv.setUint32(29, (c ^ 0xffffffff) >>> 0)
  return b
}

Deno.test('caps: a header claiming a huge image is refused before decoding; a type not allowed here is refused', async () => {
  const png = await makePng(16, 16)
  assertEquals(await processImage(pngClaiming(png, MAX_SIDE + 1, 10), ANY), { ok: false, reason: 'too_many_pixels' })
  const side = Math.ceil(Math.sqrt(MAX_PIXELS + 1))
  assertEquals(await processImage(pngClaiming(png, side, side), ANY), { ok: false, reason: 'too_many_pixels' })
  assertEquals(await processImage(pngClaiming(png, 20000, 20000), ANY), { ok: false, reason: 'too_many_pixels' })
  assertEquals(await processImage(await makeImage('webp', 16, 16), { formats: ['jpeg', 'png'], maxOutputBytes: 2 * 1024 * 1024 }), { ok: false, reason: 'format_not_allowed' })
})

Deno.test('a header whose size disagrees with the pixel data is refused by the full decode', async () => {
  assertEquals(await processImage(pngClaiming(await makePng(16, 16), 17, 16), ANY), { ok: false, reason: 'damaged' })
})

Deno.test('a corrupted PNG chunk (bad CRC), an animated PNG and a CMYK JPEG are refused', async () => {
  const png = (await makePng(16, 16)).slice()
  png[40] ^= 0xff
  assertEquals(await processImage(png, ANY), { ok: false, reason: 'damaged' })
  const clean = await makePng(16, 16)
  const actl = pngChunk('acTL', Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 0]))
  assertEquals(await processImage(concat(clean.subarray(0, 33), actl, clean.subarray(33)), ANY), { ok: false, reason: 'animated' })
  const jpeg = (await makeJpeg(16, 16)).slice()
  for (let i = 2; i < jpeg.length - 10; i++) {
    if (jpeg[i] === 0xff && jpeg[i + 1] >= 0xc0 && jpeg[i + 1] <= 0xc2) { jpeg[i + 9] = 4; break }
  }
  assertEquals(await processImage(jpeg, ANY), { ok: false, reason: 'unsupported' })
})

Deno.test('size limits: over 5 MB is refused without parsing; a result over the bucket limit is refused', async () => {
  assertEquals(await processImage(new Uint8Array(MAX_INPUT_BYTES + 1).fill(0xff), ANY), { ok: false, reason: 'too_large' })
  assertEquals(await processImage(await makePng(64, 64), { formats: ['png'], maxOutputBytes: 50 }), { ok: false, reason: 'output_too_large' })
})

// ------------------------------------------------------------------------------------------- compatibility (Phase 2D)
async function pngOfType(width: number, height: number, colorType: number, bitDepth: number, extra: Uint8Array[] = []): Promise<Uint8Array> {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]!
  const bpp = (channels * bitDepth) / 8
  const raw = new Uint8Array(height * (width * bpp + 1))
  for (let y = 0; y < height; y++) for (let x = 0; x < width * bpp; x++) raw[y * (width * bpp + 1) + 1 + x] = colorType === 3 ? (x + y) % 4 : (x * 7 + y * 3) & 255
  const ihdr = concat(be32(width), be32(height), Uint8Array.from([bitDepth, colorType, 0, 0, 0]))
  return concat(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), ...extra, pngChunk('IDAT', await deflate(raw)), pngChunk('IEND', new Uint8Array()))
}

Deno.test('ordinary variants are accepted: grayscale and progressive JPEG, palette / grayscale / 16-bit PNG, lossless WebP with alpha', async () => {
  // deno-lint-ignore no-import-prefix
  const encodeJpeg = (await import('npm:@jsquash/jpeg@1.6.0/encode.js')).default
  const { pixels } = await import('./testing.ts')
  const gray = new Uint8Array(await encodeJpeg(pixels(48, 32), { quality: 80, color_space: 1 })) // JCS_GRAYSCALE
  const baseline = new Uint8Array(await encodeJpeg(pixels(48, 32), { quality: 80, progressive: false, baseline: true }))
  const cases: [string, Uint8Array][] = [
    ['grayscale JPEG', gray],
    ['baseline JPEG', baseline],
    ['progressive JPEG', await makeJpeg(48, 32)],
    ['palette PNG', await pngOfType(20, 10, 3, 8, [pngChunk('PLTE', Uint8Array.from([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]))])],
    ['grayscale PNG', await pngOfType(20, 10, 0, 8)],
    ['16-bit RGB PNG', await pngOfType(20, 10, 2, 16)],
    ['grey + alpha PNG', await pngOfType(20, 10, 4, 8)],
    ['lossless WebP', await makeWebp(24, 24, { lossless: true })],
  ]
  for (const [label, bytes] of cases) {
    const r = await processImage(bytes, ANY)
    assert(r.ok, `${label}: ${JSON.stringify(r)}`)
  }
})

Deno.test('malformed or unsupported variants are refused with a clear reason, never stored', async () => {
  const jpeg = await makeJpeg(16, 16)
  // An unknown / reserved marker before the scan (e.g. JPG extension 0xF0) is not guessed at.
  const odd = concat(jpeg.subarray(0, 2), Uint8Array.from([0xff, 0xf0, 0x00, 0x04, 0x01, 0x02]), jpeg.subarray(2))
  assertEquals(await processImage(odd, ANY), { ok: false, reason: 'unsupported' })
  // YCCK / CMYK (4 components) → unsupported, with the RGB guidance message.
  const cmyk = jpeg.slice()
  for (let i = 2; i < cmyk.length - 10; i++) if (cmyk[i] === 0xff && cmyk[i + 1] >= 0xc0 && cmyk[i + 1] <= 0xc2) { cmyk[i + 9] = 4; break }
  const r = await processImage(cmyk, ANY)
  assertEquals(r, { ok: false, reason: 'unsupported' })
  // A palette PNG whose palette is missing, a zero-size header, a JPEG with no frame header.
  assertEquals((await processImage(await pngOfType(20, 10, 3, 8), ANY)).ok, false)
  assertEquals((await processImage(pngClaiming(await makePng(8, 8), 0, 8), ANY)).ok, false)
  const noFrame = concat(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]), Uint8Array.from([1, 2, 3, 0xff, 0xd9]))
  assertEquals((await processImage(noFrame, ANY)).ok, false)
})
