/** Image formats recognised by their first bytes (shared by student photos and school images; no other imports). */
export type SchoolImageType = { mime: 'image/jpeg'; ext: 'jpg' } | { mime: 'image/png'; ext: 'png' } | { mime: 'image/webp'; ext: 'webp' }

export const IMAGE_TYPE_BY_EXT: Record<string, SchoolImageType> = {
  jpg: { mime: 'image/jpeg', ext: 'jpg' },
  jpeg: { mime: 'image/jpeg', ext: 'jpg' },
  png: { mime: 'image/png', ext: 'png' },
  webp: { mime: 'image/webp', ext: 'webp' },
}

/** The format the first bytes actually show (never the file name or the browser's guess). */
export function sniffImage(head: Uint8Array): SchoolImageType | null {
  const at = (sig: number[], offset = 0) => sig.every((v, i) => head[offset + i] === v)
  if (at([0xff, 0xd8, 0xff])) return IMAGE_TYPE_BY_EXT.jpg
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return IMAGE_TYPE_BY_EXT.png
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return IMAGE_TYPE_BY_EXT.webp
  return null
}

/** Shown when a JPEG uses CMYK colours (print-ready files). The same rule is enforced on the server. */
export const CMYK_MESSAGE = 'This JPG uses CMYK colours (a print-ready file), which cannot be accepted. Please save or export it as an RGB (sRGB) JPG or PNG and upload that copy; your original file is not changed.'

/**
 * True when a JPEG's frame header declares 4 colour components (CMYK / YCCK). Only the header is read: the file is
 * neither changed nor converted. Returns false for anything that is not a parseable JPEG (other checks handle those).
 */
export function isCmykJpeg(b: Uint8Array): boolean {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return false
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return false
    const m = b[i + 1]
    if (m === 0xff) { i++; continue }
    if (m === 0xd9 || m === 0xda) return false // reached the image data without a 4-component frame
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue }
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2) return false
    const isFrame = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc
    if (isFrame) return b[i + 9] === 4
    i += 2 + len
  }
  return false
}
