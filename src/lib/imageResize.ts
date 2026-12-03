/**
 * Shrinks large photos in the browser before upload, so the server's image check (supabase/functions/_shared/image.ts,
 * at most 4096 px per side and 5 megapixels) stays well inside its CPU and memory budget. This is a convenience, NOT a
 * security control: the server enforces its own limits and validates every byte it receives.
 *
 * Images within UPLOAD_MAX_SIDE and UPLOAD_MAX_PIXELS are left exactly as they are (no quality loss). Larger ones are
 * redrawn to fit with the same format where the browser can encode it. Drawing applies the EXIF orientation and the
 * result carries no metadata.
 */
export const UPLOAD_MAX_SIDE = 2560
/** Below the server's 5 MP cap, so a resized image is always accepted (2560 × 1920 = 4.9 MP). */
export const UPLOAD_MAX_PIXELS = 4_915_200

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
 * Returns a smaller copy of the image, or null when no resize is needed or possible (no canvas support, or the
 * browser cannot encode). For JPEG the quality is lowered step by step until the copy fits `maxBytes`.
 * The returned blob's type is what the browser actually produced (e.g. Safari may produce PNG when asked for WebP);
 * callers must sniff the bytes rather than trust it.
 */
export async function shrinkForUpload(bitmap: ImageBitmap, mime: Mime, maxBytes: number): Promise<Blob | null> {
  const size = scaledSize(bitmap.width, bitmap.height)
  if (!size) return null
  try {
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
