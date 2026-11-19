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
