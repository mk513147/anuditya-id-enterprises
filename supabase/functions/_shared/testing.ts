/**
 * Assertion and fixture helpers for the Deno tests only (never imported by the function itself, so the encoders below
 * are not part of the deployed bundle). Real images are produced with the jSquash encoders (JPEG, WebP) and a small PNG
 * writer, and metadata blocks are spliced in to test that the gateway removes them.
 */
// Test-only encoders, imported by full specifier so they are not in the function's import map (and never in its bundle).
// deno-lint-ignore no-import-prefix
import encodeJpeg from 'npm:@jsquash/jpeg@1.6.0/encode.js'
// deno-lint-ignore no-import-prefix
import encodeWebp from 'npm:@jsquash/webp@1.5.0/encode.js'

export function assert(cond: unknown, msg = 'assertion failed'): asserts cond {
  if (!cond) throw new Error(msg)
}
export function assertEquals<T>(actual: T, expected: T, msg = '') {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${msg}\n  expected: ${e}\n  actual:   ${a}`)
}

const te = new TextEncoder()
export const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) { out.set(p, i); i += p.length }
  return out
}
const be32 = (n: number) => Uint8Array.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
const le32 = (n: number) => Uint8Array.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff])

/** A TIFF block: Orientation = `orientation` and a GPS IFD with a latitude reference ("N"). */
export function tiffWithGps(orientation = 6): Uint8Array {
  const b: number[] = []
  const p16 = (v: number) => b.push(v & 0xff, (v >> 8) & 0xff)
  const p32 = (v: number) => b.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff)
  b.push(0x49, 0x49); p16(42); p32(8)
  p16(2)
  p16(0x0112); p16(3); p32(1); p16(orientation); p16(0)
  p16(0x8825); p16(4); p32(1); p32(8 + 2 + 2 * 12 + 4)
  p32(0)
  p16(1)
  p16(0x0001); p16(2); p32(2); b.push(0x4e, 0, 0, 0)
  p32(0)
  return Uint8Array.from(b)
}

/** Pixels: a smooth gradient with noise, so files have realistic entropy. */
export function pixels(width: number, height: number, alpha = 255) {
  const data = new Uint8ClampedArray(width * height * 4)
  let s = 12345
  for (let i = 0, p = 0; p < width * height; p++, i += 4) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    const x = p % width, y = (p / width) | 0
    data[i] = ((x * 255) / width + (s & 15)) | 0
    data[i + 1] = ((y * 255) / height + ((s >> 4) & 15)) | 0
    data[i + 2] = (x + y) & 255
    data[i + 3] = alpha
  }
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData
}

// ------------------------------------------------------------------------------------------- PNG writer (tests only)
const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 }
  return t
})()
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const td = concat(te.encode(type), data)
  let c = 0xffffffff
  for (const x of td) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8)
  return concat(be32(data.length), td, be32((c ^ 0xffffffff) >>> 0))
}
export async function deflate(raw: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
}
/** An RGBA PNG; `before` chunks go between IHDR and IDAT, `after` between IDAT and IEND. */
export async function makePng(width: number, height: number, extra: { before?: Uint8Array[]; after?: Uint8Array[] } = {}): Promise<Uint8Array> {
  const px = pixels(width, height).data
  const raw = new Uint8Array(height * (width * 4 + 1))
  for (let y = 0; y < height; y++) raw.set(px.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  const ihdr = concat(be32(width), be32(height), Uint8Array.from([8, 6, 0, 0, 0]))
  return concat(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), ...(extra.before ?? []),
    pngChunk('IDAT', await deflate(raw)), ...(extra.after ?? []), pngChunk('IEND', new Uint8Array()))
}

// ------------------------------------------------------------------------------------------- JPEG / WebP
const jpegSegment = (marker: number, payload: Uint8Array) => concat(Uint8Array.from([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload)

/** A real JPEG; optionally with an EXIF block (orientation + GPS), a comment and an IPTC block after SOI. */
export async function makeJpeg(width: number, height: number, opts: { exif?: number; comment?: string; iptc?: string; quality?: number } = {}): Promise<Uint8Array> {
  const plain = new Uint8Array(await encodeJpeg(pixels(width, height), { quality: opts.quality ?? 85 }))
  const extra: Uint8Array[] = []
  if (opts.exif) extra.push(jpegSegment(0xe1, concat(te.encode('Exif\0\0'), tiffWithGps(opts.exif))))
  if (opts.comment) extra.push(jpegSegment(0xfe, te.encode(opts.comment)))
  if (opts.iptc) extra.push(jpegSegment(0xed, te.encode(`Photoshop 3.0\0${opts.iptc}`)))
  return concat(plain.subarray(0, 2), ...extra, plain.subarray(2))
}

const webpChunk = (fourcc: string, data: Uint8Array) => concat(te.encode(fourcc), le32(data.length), data, data.length & 1 ? new Uint8Array(1) : new Uint8Array())
/** A real WebP; optionally extended with EXIF (orientation + GPS) and XMP chunks. */
export async function makeWebp(width: number, height: number, opts: { exif?: number; xmp?: string; lossless?: boolean } = {}): Promise<Uint8Array> {
  const plain = new Uint8Array(await encodeWebp(pixels(width, height), { quality: 80, lossless: opts.lossless ? 1 : 0 }))
  if (!opts.exif && !opts.xmp) return plain
  // Rebuild as an extended file: VP8X + image + EXIF / XMP.
  const image = plain.subarray(12)
  const flags = (opts.exif ? 0x08 : 0) | (opts.xmp ? 0x04 : 0)
  const w1 = width - 1, h1 = height - 1
  const vp8x = webpChunk('VP8X', Uint8Array.from([flags, 0, 0, 0, w1 & 0xff, (w1 >> 8) & 0xff, (w1 >> 16) & 0xff, h1 & 0xff, (h1 >> 8) & 0xff, (h1 >> 16) & 0xff]))
  const tail = concat(opts.exif ? webpChunk('EXIF', tiffWithGps(opts.exif)) : new Uint8Array(), opts.xmp ? webpChunk('XMP ', te.encode(opts.xmp)) : new Uint8Array())
  const body = concat(vp8x, image, tail)
  return concat(te.encode('RIFF'), le32(body.length + 4), te.encode('WEBP'), body)
}

export async function makeImage(format: 'jpeg' | 'png' | 'webp', width = 40, height = 20): Promise<Uint8Array> {
  return format === 'jpeg' ? await makeJpeg(width, height) : format === 'png' ? await makePng(width, height) : await makeWebp(width, height)
}

export const bytesInclude = (hay: Uint8Array, needle: string) => {
  const n = te.encode(needle)
  outer: for (let i = 0; i + n.length <= hay.length; i++) {
    for (let j = 0; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer
    return true
  }
  return false
}
