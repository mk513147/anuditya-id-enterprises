/**
 * Removes personal metadata (EXIF incl. GPS location and device details, XMP, comments, text chunks) from JPEG, PNG and
 * WebP files WITHOUT re-encoding: the image data is copied byte for byte, so quality and dimensions are unchanged.
 * A JPEG's EXIF orientation is kept (as a minimal EXIF block holding only that tag) so photos taken sideways still show
 * upright. Runs in the browser before upload and when photos are exported; it does not make the server trust the file
 * (see docs/audit, F-05).
 *
 * Returns null when the bytes are not a well-formed file of the given type (the caller then refuses the file).
 */
export type MetadataImageType = 'jpg' | 'png' | 'webp'

export function stripImageMetadata(bytes: Uint8Array, type: MetadataImageType): Uint8Array | null {
  if (type === 'jpg') return stripJpeg(bytes)
  if (type === 'png') return stripPng(bytes)
  return stripWebp(bytes)
}

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((ch, i) => b[at + i] === ch.charCodeAt(0))

// ---------------------------------------------------------------------------------------------------- JPEG
/** EXIF orientation (1–8) from an APP1 "Exif" payload, or null. */
function exifOrientation(seg: Uint8Array): number | null {
  // seg = "Exif\0\0" + TIFF
  if (seg.length < 14 || !ascii(seg, 0, 'Exif\0\0')) return null
  const t = 6
  const le = seg[t] === 0x49 && seg[t + 1] === 0x49
  if (!le && !(seg[t] === 0x4d && seg[t + 1] === 0x4d)) return null
  const u16 = (o: number) => (le ? seg[o] | (seg[o + 1] << 8) : (seg[o] << 8) | seg[o + 1])
  const u32 = (o: number) => (le ? (seg[o] | (seg[o + 1] << 8) | (seg[o + 2] << 16) | (seg[o + 3] << 24)) >>> 0 : ((seg[o] << 24) | (seg[o + 1] << 16) | (seg[o + 2] << 8) | seg[o + 3]) >>> 0)
  const ifd = t + u32(t + 4)
  if (ifd + 2 > seg.length) return null
  const n = u16(ifd)
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12
    if (e + 12 > seg.length) return null
    if (u16(e) === 0x0112) {
      const v = u16(e + 8)
      return v >= 1 && v <= 8 ? v : null
    }
  }
  return null
}

/** A minimal APP1 segment: EXIF with a single IFD0 entry, Orientation. Nothing else (no GPS, device, dates). */
function orientationSegment(orientation: number): Uint8Array {
  const payload = [
    ...'Exif\0\0'.split('').map((c) => c.charCodeAt(0)),
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, IFD0 at offset 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // Orientation, SHORT, count 1
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]
  const len = payload.length + 2
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...payload])
}

function stripJpeg(b: Uint8Array): Uint8Array | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  const keep: Uint8Array[] = [b.subarray(0, 2)]
  let orientation: number | null = null
  let insertAt = 1 // after SOI, or after APP0 (JFIF) when present
  let i = 2
  while (i < b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]
    if (marker === 0xff) { i++; continue } // fill byte
    if (marker === 0xd9) { keep.push(b.subarray(i, i + 2)); return finishJpeg(keep, orientation, insertAt) }
    if (marker >= 0xd0 && marker <= 0xd7) { keep.push(b.subarray(i, i + 2)); i += 2; continue }
    if (i + 4 > b.length) return null
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2 || i + 2 + len > b.length) return null
    const seg = b.subarray(i, i + 2 + len)
    const payload = b.subarray(i + 4, i + 2 + len)
    if (marker === 0xda) { keep.push(b.subarray(i)); return finishJpeg(keep, orientation, insertAt) } // SOS: the rest is image data
    const isApp = marker >= 0xe0 && marker <= 0xef
    if (marker === 0xe1) {
      orientation ??= exifOrientation(payload) // EXIF / XMP: dropped (location, device, dates…); orientation is remembered
    } else if (marker === 0xfe) {
      // COM: free text, dropped
    } else if (isApp && marker !== 0xe0 && marker !== 0xee && !(marker === 0xe2 && ascii(payload, 0, 'ICC_PROFILE\0'))) {
      // other APPn (e.g. APP13 Photoshop/IPTC with captions or author): dropped. Kept: APP0 JFIF, APP2 ICC colour profile, APP14 Adobe.
    } else {
      keep.push(seg)
      if (marker === 0xe0 && keep.length === 2) insertAt = 2
    }
    i += 2 + len
  }
  return null // no SOS: not a complete JPEG
}

function finishJpeg(keep: Uint8Array[], orientation: number | null, insertAt: number) {
  if (orientation && orientation !== 1) keep.splice(insertAt, 0, orientationSegment(orientation))
  return concat(keep)
}

// ---------------------------------------------------------------------------------------------------- PNG
const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'])

function stripPng(b: Uint8Array): Uint8Array | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (b.length < 8 || !sig.every((v, i) => b[i] === v)) return null
  const keep: Uint8Array[] = [b.subarray(0, 8)]
  let i = 8
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
    const end = i + 12 + len
    if (end > b.length) return null
    if (!PNG_DROP.has(type)) keep.push(b.subarray(i, end)) // each chunk carries its own CRC: removing others is safe
    i = end
    if (type === 'IEND') return concat(keep)
  }
  return null
}

// ---------------------------------------------------------------------------------------------------- WebP
function stripWebp(b: Uint8Array): Uint8Array | null {
  if (b.length < 12 || !ascii(b, 0, 'RIFF') || !ascii(b, 8, 'WEBP')) return null
  const chunks: Uint8Array[] = []
  let i = 12
  while (i + 8 <= b.length) {
    const len = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0
    const end = i + 8 + len + (len & 1)
    if (i + 8 + len > b.length) return null
    const fourcc = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const chunk = b.slice(i, Math.min(end, b.length))
      if (fourcc === 'VP8X' && chunk.length > 8) chunk[8] &= ~0x0c // clear the "has EXIF" (0x08) and "has XMP" (0x04) flags
      chunks.push(chunk)
    }
    i = end
  }
  const body = concat(chunks)
  const size = body.length + 4
  const head = new Uint8Array([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50])
  return concat([head, body])
}
