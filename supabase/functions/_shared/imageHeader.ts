/**
 * Structural checks on an image file BEFORE it is decoded (pure TypeScript, no I/O, runs in Deno and Node).
 *
 * - The format comes from the bytes only (never the name or the declared type): JPEG, PNG or WebP. Anything else
 *   (SVG, HTML, PDF, executables, GIF, …) is refused.
 * - Width and height are read from the header, so an image with absurd dimensions (a "decompression bomb": a few
 *   kilobytes that expand to gigabytes) is refused without ever being decoded.
 * - The file must be complete: a JPEG must reach its end-of-image marker after its image data, every PNG chunk must
 *   be inside the file with a valid CRC up to IEND, and a WebP's RIFF size must match the file. A decoder alone is not
 *   enough: it happily "decodes" a truncated JPEG by filling the missing part with grey.
 * - Animated PNG / WebP are refused (only still images are expected), and so are CMYK JPEGs (print-shop colour files;
 *   save them as RGB): the decoder used to verify images does not convert CMYK.
 */
export type ImageFormat = 'jpeg' | 'png' | 'webp'

export type StructureResult =
  | { ok: true; format: ImageFormat; width: number; height: number }
  | { ok: false; reason: 'not_an_image' | 'damaged' | 'animated' | 'no_dimensions' | 'unsupported' }

const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((ch, i) => b[at + i] === ch.charCodeAt(0))

export function sniffFormat(b: Uint8Array): ImageFormat | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'png'
  if (b.length >= 12 && ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'webp'
  return null
}

export function inspectStructure(b: Uint8Array): StructureResult {
  const format = sniffFormat(b)
  if (!format) return { ok: false, reason: 'not_an_image' }
  if (format === 'jpeg') return jpeg(b)
  if (format === 'png') return png(b)
  return webp(b)
}

// ---------------------------------------------------------------------------------------------------- JPEG
function jpeg(b: Uint8Array): StructureResult {
  let width = 0, height = 0
  let i = 2
  let sawScan = false
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) return { ok: false, reason: 'damaged' }
    const m = b[i + 1]
    if (m === 0xff) { i++; continue } // fill byte
    if (m === 0xd9) return sawScan && width > 0 ? { ok: true, format: 'jpeg', width, height } : { ok: false, reason: width ? 'damaged' : 'no_dimensions' }
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue } // standalone markers
    if (i + 4 > b.length) return { ok: false, reason: 'damaged' }
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2 || i + 2 + len > b.length) return { ok: false, reason: 'damaged' }
    // SOFn (start of frame) carries the dimensions; C4 (DHT), C8 (JPG) and CC (DAC) are not frames.
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (len < 8) return { ok: false, reason: 'damaged' }
      height = (b[i + 5] << 8) | b[i + 6]
      width = (b[i + 7] << 8) | b[i + 8]
      if (b[i + 9] === 4) return { ok: false, reason: 'unsupported' } // CMYK / YCCK
    }
    i += 2 + len
    if (m === 0xda) {
      // Entropy-coded data: runs until the next marker that is not a stuffed byte (FF00) or a restart marker (FFD0-D7).
      sawScan = true
      while (i + 1 < b.length) {
        if (b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7) && b[i + 1] !== 0xff) break
        i++
      }
      if (i + 1 >= b.length) return { ok: false, reason: 'damaged' } // truncated inside the image data
    }
  }
  return { ok: false, reason: 'damaged' } // never reached the end-of-image marker
}

// ---------------------------------------------------------------------------------------------------- PNG
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(b: Uint8Array, from: number, to: number): number {
  let c = 0xffffffff
  for (let i = from; i < to; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0

function png(b: Uint8Array): StructureResult {
  let i = 8
  let width = 0, height = 0
  let first = true
  while (i + 12 <= b.length) {
    const len = u32be(b, i)
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
    const end = i + 12 + len
    if (len > 0x7fffffff || end > b.length) return { ok: false, reason: 'damaged' }
    if (crc32(b, i + 4, i + 8 + len) !== u32be(b, i + 8 + len)) return { ok: false, reason: 'damaged' }
    if (first) {
      if (type !== 'IHDR' || len !== 13) return { ok: false, reason: 'damaged' }
      width = u32be(b, i + 8)
      height = u32be(b, i + 12)
      first = false
    }
    if (type === 'acTL') return { ok: false, reason: 'animated' }
    if (type === 'IEND') return width && height ? { ok: true, format: 'png', width, height } : { ok: false, reason: 'no_dimensions' }
    i = end
  }
  return { ok: false, reason: 'damaged' } // no IEND: truncated
}

// ---------------------------------------------------------------------------------------------------- WebP
function webp(b: Uint8Array): StructureResult {
  const riff = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0
  if (riff + 8 !== b.length && riff + 9 !== b.length) return { ok: false, reason: 'damaged' }
  let i = 12
  let width = 0, height = 0
  let sawImage = false
  while (i + 8 <= b.length) {
    const fourcc = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
    const len = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0
    const data = i + 8
    if (data + len > b.length) return { ok: false, reason: 'damaged' }
    if (fourcc === 'VP8X') {
      if (len < 10) return { ok: false, reason: 'damaged' }
      if (b[data] & 0x02) return { ok: false, reason: 'animated' }
      width = 1 + (b[data + 4] | (b[data + 5] << 8) | (b[data + 6] << 16))
      height = 1 + (b[data + 7] | (b[data + 8] << 8) | (b[data + 9] << 16))
    } else if (fourcc === 'ANIM' || fourcc === 'ANMF') {
      return { ok: false, reason: 'animated' }
    } else if (fourcc === 'VP8 ') {
      if (len < 10 || b[data + 3] !== 0x9d || b[data + 4] !== 0x01 || b[data + 5] !== 0x2a) return { ok: false, reason: 'damaged' }
      if (!width) {
        width = (b[data + 6] | (b[data + 7] << 8)) & 0x3fff
        height = (b[data + 8] | (b[data + 9] << 8)) & 0x3fff
      }
      sawImage = true
    } else if (fourcc === 'VP8L') {
      if (len < 5 || b[data] !== 0x2f) return { ok: false, reason: 'damaged' }
      if (!width) {
        const bits = (b[data + 1] | (b[data + 2] << 8) | (b[data + 3] << 16) | (b[data + 4] << 24)) >>> 0
        width = (bits & 0x3fff) + 1
        height = ((bits >>> 14) & 0x3fff) + 1
      }
      sawImage = true
    }
    i = data + len + (len & 1)
  }
  if (!sawImage) return { ok: false, reason: 'damaged' }
  return width && height ? { ok: true, format: 'webp', width, height } : { ok: false, reason: 'no_dimensions' }
}
