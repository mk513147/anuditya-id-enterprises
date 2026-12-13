/**
 * Compresses photos in the browser before upload (client decision, December 2026: "shrink photos before upload"). Smaller
 * uploads are faster on weak connections, use a tenth of the storage, and keep the server's image check
 * (supabase/functions/_shared/image.ts, at most 4096 px per side and 5 megapixels) well inside its CPU budget. This is a
 * convenience, NOT a security control: the server enforces its own limits and validates every byte it receives.
 *
 * - Larger than UPLOAD_MAX_SIDE / UPLOAD_MAX_PIXELS: redrawn to fit, same format where the browser can encode it.
 *   1600 px on the long side is about four times the detail an ID-card photo (about 3 x 4 cm at 300 dpi) needs.
 * - Already small enough but a heavy JPEG (over RECOMPRESS_ABOVE_BYTES): saved again at the same size, quality 0.9,
 *   and used only when that makes it clearly smaller.
 * - Everything else is left exactly as it is (no quality loss).
 * Drawing applies the EXIF orientation and the result carries no metadata.
 */
export const UPLOAD_MAX_SIDE = 1600
/** 1600 x 1600: well below the server's 5 MP cap, so a compressed image is always accepted. */
export const UPLOAD_MAX_PIXELS = 2_560_000
/** A JPEG within the size limits but heavier than this is re-saved at quality 0.9 (typical result: 250-500 KB). */
export const RECOMPRESS_ABOVE_BYTES = 512 * 1024

/** The size to draw at, or null when the image is small enough already. */
export function scaledSize(width: number, height: number, maxSide = UPLOAD_MAX_SIDE, maxPixels = UPLOAD_MAX_PIXELS): { width: number; height: number } | null {
  if (!(width > 0 && height > 0)) return null
  const k = Math.min(1, maxSide / Math.max(width, height), Math.sqrt(maxPixels / (width * height)))
  if (k >= 1) return null
  let w = Math.max(1, Math.round(width * k))
  let h = Math.max(1, Math.round(height * k))
  if (w * h > maxPixels || Math.max(w, h) > maxSide) {
    w = Math.max(1, Math.floor(width * k))
    h = Math.max(1, Math.floor(height * k))
  }
  return { width: w, height: h }
}

type Mime = 'image/jpeg' | 'image/png' | 'image/webp'

async function draw(bitmap: ImageBitmap, size: { width: number; height: number }, mime: Mime, quality: number): Promise<Blob | null> {
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(size.width, size.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, size.width, size.height)
    return await canvas.convertToBlob({ type: mime, quality })
  }
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, size.width, size.height)
  return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality))
}

/**
 * Returns a smaller copy of the image, or null when no change is needed or possible (no canvas support, or the
 * browser cannot encode). `sourceBytes` is the size of the file the bitmap came from: a heavy JPEG that needs no resize
 * is re-saved only when that saves at least 10%. When resizing, JPEG quality is lowered step by step until the copy
 * fits `maxBytes`. The returned blob's type is what the browser actually produced (e.g. Safari may produce PNG when
 * asked for WebP); callers must sniff the bytes rather than trust it.
 */
export async function shrinkForUpload(bitmap: ImageBitmap, mime: Mime, maxBytes: number, sourceBytes = 0): Promise<Blob | null> {
  const resized = scaledSize(bitmap.width, bitmap.height)
  const recompress = !resized && mime === 'image/jpeg' && sourceBytes > RECOMPRESS_ABOVE_BYTES
  const size = resized ?? (recompress ? { width: bitmap.width, height: bitmap.height } : null)
  if (!size) return null
  try {
    if (recompress) {
      const out = await draw(bitmap, size, mime, 0.9)
      return out && out.size > 0 && out.size < sourceBytes * 0.9 ? out : null
    }
    for (const quality of mime === 'image/png' ? [1] : [0.9, 0.82, 0.74]) {
      const out = await draw(bitmap, size, mime, quality)
      if (!out || out.size === 0) return null
      if (out.size <= maxBytes || quality === 0.74 || mime === 'image/png') return out
    }
  } catch {
    return null
  }
  return null
}
