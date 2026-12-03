/**
 * Server-side metadata removal WITHOUT re-encoding (audit finding SR-03). The stored file is REBUILT from an allowlist of
 * structures; everything else is dropped:
 *
 *  JPEG  kept: SOI, quantisation / Huffman / restart / arithmetic tables, the frame header, every scan with its image
 *        data, EOI; APP0 "JFIF", APP14 "Adobe" (colour transform), a validated ICC colour profile (APP2).
 *        dropped: EXIF / XMP (APP1), IPTC / Photoshop (APP13), every other APPn, comments, anything after EOI.
 *  PNG   kept: IHDR, PLTE, tRNS, IDAT, IEND and the colour / rendering chunks (gAMA, cHRM, sRGB, iCCP when valid, sBIT,
 *        cICP, mDCV, cLLI, pHYs, bKGD). dropped: text chunks, eXIf, tIME, every other ancillary chunk. An unknown
 *        CRITICAL chunk is refused.
 *  WebP  kept: the image bitstream (VP8 / VP8L), ALPH, a validated ICCP; VP8X is rebuilt with matching flags.
 *        dropped: EXIF, XMP, unknown chunks, trailing data.
 *
 * The EXIF orientation, when it is not "normal", is written back as a fresh minimal EXIF block that holds ONLY that tag
 * (no location, device, dates), so photos taken sideways still show upright. Pixel data is copied byte for byte: no
 * quality is lost and no CPU is spent on encoding. The result is then fully DECODED by the caller (image.ts).
 */
import type { ImageFormat } from './imageHeader.ts'

export type SanitizeResult = { ok: true; data: Uint8Array; orientation: number; iccKept: boolean } | { ok: false; reason: 'damaged' | 'unsupported' }

const ICC_MAX = 1024 * 1024
const enc = new TextEncoder()
const ascii = (b: Uint8Array, at: number, s: string) => at + s.length <= b.length && [...s].every((ch, i) => b[at + i] === ch.charCodeAt(0))
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]

/** A well-formed ICC profile: declared size equals the actual size, the "acsp" signature, a sane size. */
export function validIcc(p: Uint8Array): boolean {
  return p.length >= 132 && p.length <= ICC_MAX && u32be(p, 0) === p.length && ascii(p, 36, 'acsp')
}

/** EXIF orientation (1–8) from a TIFF block (optionally prefixed with "Exif\0\0"), or 1. */
export function exifOrientation(block: Uint8Array): number {
  const t = ascii(block, 0, 'Exif\0\0') ? 6 : 0
  if (block.length < t + 8) return 1
  const le = block[t] === 0x49 && block[t + 1] === 0x49
  if (!le && !(block[t] === 0x4d && block[t + 1] === 0x4d)) return 1
  const u16 = (o: number) => (le ? block[o] | (block[o + 1] << 8) : (block[o] << 8) | block[o + 1])
  const u32 = (o: number) => (le ? u32le(block, o) : u32be(block, o))
  const ifd = t + u32(t + 4)
  if (ifd + 2 > block.length) return 1
  const n = u16(ifd)
  for (let i = 0; i < n && i < 512; i++) {
    const e = ifd + 2 + i * 12
    if (e + 12 > block.length) return 1
    if (u16(e) === 0x0112) {
      const v = u16(e + 8)
      return v >= 1 && v <= 8 ? v : 1
    }
  }
  return 1
}

/** A minimal big-endian TIFF block holding only IFD0 / Orientation. */
const orientationTiff = (o: number) =>
  Uint8Array.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0])

export async function sanitizeImage(format: ImageFormat, b: Uint8Array): Promise<SanitizeResult> {
  try {
    if (format === 'jpeg') return sanitizeJpeg(b)
    if (format === 'png') return await sanitizePng(b)
    return sanitizeWebp(b)
  } catch {
    return { ok: false, reason: 'damaged' }
  }
}

// ---------------------------------------------------------------------------------------------------- JPEG
const segment = (marker: number, payload: Uint8Array) => {
  const len = payload.length + 2
  return concat([Uint8Array.from([0xff, marker, len >> 8, len & 0xff]), payload])
}
const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc
const TABLES = new Set([0xdb, 0xc4, 0xdd, 0xcc]) // DQT, DHT, DRI, DAC

function sanitizeJpeg(b: Uint8Array): SanitizeResult {
  if (b[0] !== 0xff || b[1] !== 0xd8) return { ok: false, reason: 'damaged' }
  let jfif: Uint8Array | null = null
  let adobe: Uint8Array | null = null
  let orientation = 1
  const iccParts = new Map<number, Uint8Array>()
  let iccCount = 0
  const body: Uint8Array[] = []
  let sawFrame = false
  let i = 2
  // ---- header segments, up to the first scan
  for (;;) {
    if (i + 4 > b.length || b[i] !== 0xff) return { ok: false, reason: 'damaged' }
    const m = b[i + 1]
    if (m === 0xff) { i++; continue }
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2 || i + 2 + len > b.length) return { ok: false, reason: 'damaged' }
    const payload = b.subarray(i + 4, i + 2 + len)
    const whole = b.subarray(i, i + 2 + len)
    if (m === 0xda) break
    if (m === 0xe0) { if (!jfif && ascii(payload, 0, 'JFIF\0')) jfif = whole }
    else if (m === 0xe1) { if (orientation === 1 && ascii(payload, 0, 'Exif\0\0')) orientation = exifOrientation(payload) }
    else if (m === 0xe2) {
      if (ascii(payload, 0, 'ICC_PROFILE\0') && payload.length > 14) {
        iccParts.set(payload[12], payload.subarray(14))
        iccCount = payload[13]
      }
    } else if (m === 0xee) { if (!adobe && ascii(payload, 0, 'Adobe') && len === 14) adobe = whole }
    else if ((m >= 0xe3 && m <= 0xef) || m === 0xfe) { /* other application data and comments: dropped */ }
    else if (TABLES.has(m)) body.push(whole)
    else if (isSof(m)) {
      if (sawFrame) return { ok: false, reason: 'damaged' }
      sawFrame = true
      body.push(whole)
    } else return { ok: false, reason: 'unsupported' } // unknown / reserved marker
    i += 2 + len
  }
  if (!sawFrame) return { ok: false, reason: 'damaged' }
  // ---- scans: SOS + entropy-coded data, tables between progressive scans, until EOI. Nothing after EOI is kept.
  for (;;) {
    const m = b[i + 1]
    if (b[i] !== 0xff) return { ok: false, reason: 'damaged' }
    if (m === 0xd9) { body.push(Uint8Array.from([0xff, 0xd9])); break }
    if (m === 0xff) { i++; continue }
    if (i + 4 > b.length) return { ok: false, reason: 'damaged' }
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2 || i + 2 + len > b.length) return { ok: false, reason: 'damaged' }
    if (m === 0xda) {
      const start = i
      i += 2 + len
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
      if (i + 1 >= b.length) return { ok: false, reason: 'damaged' }
      body.push(b.subarray(start, i))
      continue
    }
    if (TABLES.has(m) || m === 0xdc) body.push(b.subarray(i, i + 2 + len))
    else if (!((m >= 0xe0 && m <= 0xef) || m === 0xfe)) return { ok: false, reason: 'unsupported' }
    i += 2 + len
  }
  // ---- ICC: all parts present (1..count), reassembled and valid; otherwise dropped
  let icc: Uint8Array | null = null
  if (iccCount > 0 && iccParts.size === iccCount && [...Array(iccCount)].every((_, k) => iccParts.has(k + 1))) {
    const whole = concat([...Array(iccCount)].map((_, k) => iccParts.get(k + 1)!))
    if (validIcc(whole)) icc = whole
  }
  const head: Uint8Array[] = [Uint8Array.from([0xff, 0xd8])]
  if (jfif) head.push(jfif)
  if (orientation !== 1) head.push(segment(0xe1, concat([enc.encode('Exif\0\0'), orientationTiff(orientation)])))
  if (icc) {
    const CHUNK = 65519 - 14
    const n = Math.ceil(icc.length / CHUNK)
    for (let k = 0; k < n; k++) {
      head.push(segment(0xe2, concat([enc.encode('ICC_PROFILE\0'), Uint8Array.from([k + 1, n]), icc.subarray(k * CHUNK, (k + 1) * CHUNK)])))
    }
  }
  if (adobe) head.push(adobe)
  return { ok: true, data: concat([...head, ...body]), orientation, iccKept: !!icc }
}

// ---------------------------------------------------------------------------------------------------- PNG
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'cICP', 'mDCV', 'cLLI', 'pHYs', 'bKGD'])
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const td = concat([enc.encode(type), data])
  let c = 0xffffffff
  for (const x of td) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8)
  return concat([Uint8Array.from(be32(data.length)), td, Uint8Array.from(be32((c ^ 0xffffffff) >>> 0))])
}

/** Inflates zlib data, refusing to produce more than `max` bytes. */
async function inflateBounded(data: Uint8Array, max: number): Promise<Uint8Array | null> {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > max) { await reader.cancel(); return null }
      parts.push(value)
    }
  } catch {
    return null
  }
  return concat(parts)
}

async function sanitizePng(b: Uint8Array): Promise<SanitizeResult> {
  const out: Uint8Array[] = [b.subarray(0, 8)]
  let orientation = 1
  let iccKept = false
  let exifInserted = false
  let i = 8
  while (i + 12 <= b.length) {
    const len = u32be(b, i)
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
    const end = i + 12 + len
    if (end > b.length) return { ok: false, reason: 'damaged' }
    const data = b.subarray(i + 8, i + 8 + len)
    if (type === 'eXIf') orientation = exifOrientation(data)
    if (type === 'IDAT' && !exifInserted) {
      if (orientation !== 1) out.push(pngChunk('eXIf', orientationTiff(orientation)))
      exifInserted = true
    }
    if (type === 'iCCP') {
      const nul = data.indexOf(0)
      if (nul >= 1 && nul <= 79 && data[nul + 1] === 0) {
        const profile = await inflateBounded(data.subarray(nul + 2), ICC_MAX)
        if (profile && validIcc(profile)) { out.push(b.subarray(i, end)); iccKept = true }
      }
    } else if (PNG_KEEP.has(type)) out.push(b.subarray(i, end))
    else if ((b[i + 4] & 0x20) === 0) return { ok: false, reason: 'unsupported' } // unknown CRITICAL chunk
    i = end
    if (type === 'IEND') return { ok: true, data: concat(out), orientation, iccKept }
  }
  return { ok: false, reason: 'damaged' }
}

// ---------------------------------------------------------------------------------------------------- WebP
const webpChunk = (fourcc: string, data: Uint8Array) => concat([enc.encode(fourcc), Uint8Array.from(le32(data.length)), data, data.length & 1 ? new Uint8Array(1) : new Uint8Array()])

function sanitizeWebp(b: Uint8Array): SanitizeResult {
  let vp8x: Uint8Array | null = null
  let icc: Uint8Array | null = null
  let alph: Uint8Array | null = null
  let image: { fourcc: string; data: Uint8Array } | null = null
  let orientation = 1
  let i = 12
  while (i + 8 <= b.length) {
    const fourcc = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
    const len = u32le(b, i + 4)
    if (i + 8 + len > b.length) return { ok: false, reason: 'damaged' }
    const data = b.subarray(i + 8, i + 8 + len)
    if (fourcc === 'VP8X') vp8x = data
    else if (fourcc === 'ICCP') { if (validIcc(data)) icc = data }
    else if (fourcc === 'ALPH') alph = data
    else if (fourcc === 'EXIF') orientation = exifOrientation(data)
    else if ((fourcc === 'VP8 ' || fourcc === 'VP8L') && !image) image = { fourcc, data }
    else if (fourcc === 'ANIM' || fourcc === 'ANMF') return { ok: false, reason: 'unsupported' }
    i += 8 + len + (len & 1)
  }
  if (!image) return { ok: false, reason: 'damaged' }
  const chunks: Uint8Array[] = []
  const extended = !!vp8x || !!icc || orientation !== 1 || !!alph
  if (extended) {
    // Canvas size: from the original VP8X, else from the bitstream (the structure check already validated both).
    let w1: number, h1: number
    if (vp8x && vp8x.length >= 10) {
      w1 = vp8x[4] | (vp8x[5] << 8) | (vp8x[6] << 16)
      h1 = vp8x[7] | (vp8x[8] << 8) | (vp8x[9] << 16)
    } else if (image.fourcc === 'VP8L') {
      const bits = u32le(image.data, 1)
      w1 = bits & 0x3fff
      h1 = (bits >>> 14) & 0x3fff
    } else {
      w1 = ((image.data[6] | (image.data[7] << 8)) & 0x3fff) - 1
      h1 = ((image.data[8] | (image.data[9] << 8)) & 0x3fff) - 1
    }
    const lossless = image.fourcc === 'VP8L'
    const hasAlpha = (vp8x ? (vp8x[0] & 0x10) !== 0 : false) || !!alph || (lossless && ((u32le(image.data, 1) >>> 28) & 1) === 1)
    const flags = (icc ? 0x20 : 0) | (hasAlpha ? 0x10 : 0) | (orientation !== 1 ? 0x08 : 0)
    chunks.push(webpChunk('VP8X', Uint8Array.from([flags, 0, 0, 0, w1 & 0xff, (w1 >> 8) & 0xff, (w1 >> 16) & 0xff, h1 & 0xff, (h1 >> 8) & 0xff, (h1 >> 16) & 0xff])))
    if (icc) chunks.push(webpChunk('ICCP', icc))
    if (alph && !lossless) chunks.push(webpChunk('ALPH', alph))
  }
  chunks.push(webpChunk(image.fourcc, image.data))
  if (orientation !== 1) chunks.push(webpChunk('EXIF', orientationTiff(orientation)))
  const body = concat(chunks)
  return { ok: true, data: concat([enc.encode('RIFF'), Uint8Array.from(le32(body.length + 4)), enc.encode('WEBP'), body]), orientation, iccKept: !!icc }
}
