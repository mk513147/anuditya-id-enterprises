import type { UploadedImage } from '@/types'
import { checkedContentImage } from '../contentImageCheck'
import { guarded, toRepositoryError, type Client } from './shared'

/**
 * Service and feedback images in the private `content-images` bucket (migration 20261021090001). Shared by the service
 * and feedback repositories so both check, name, sign and remove images the same way.
 */
export { checkedContentImage }

export const CONTENT_BUCKET = 'content-images'
/** Links for showing images: long enough for a page visit, short enough not to be worth keeping or sharing. */
export const CONTENT_URL_SECONDS = 600

export const CONTENT_IMAGE_ERRORS = {
  byMessage: { invalid_image: 'invalid_input', image_not_uploaded: 'unknown' },
} as const

/**
 * Short-lived links for many objects in one request. The Storage read policy decides: the administrator may read any
 * object; the public only objects of enabled services / approved feedback. An object that cannot be signed simply has no
 * link (the UI then shows the link image or the placeholder), so one bad object never breaks a page.
 */
export async function signContentImages(c: Client, paths: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(paths.filter((p): p is string => !!p))]
  if (wanted.length === 0) return new Map()
  const signed = await guarded(() => c.storage.from(CONTENT_BUCKET).createSignedUrls(wanted, CONTENT_URL_SECONDS)).catch(() => null)
  if (!signed || signed.error) return new Map()
  return new Map((signed.data ?? []).flatMap((d) => (d.signedUrl && !d.error && d.path ? [[d.path, d.signedUrl] as [string, string]] : [])))
}

/** Best-effort removal of an object no record uses any more (the delete policy refuses anything still referenced). */
export async function removeContentImage(c: Client, path: string | null | undefined): Promise<void> {
  if (!path) return
  await guarded(() => c.storage.from(CONTENT_BUCKET).remove([path])).catch(() => undefined)
}

/** The image's bytes with the administrator's session (read policy), or null when the object no longer exists. */
export async function downloadContentImage(c: Client, path: string | null, signal?: AbortSignal): Promise<Blob | null> {
  if (!path) return null
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  const res = await guarded(() => c.storage.from(CONTENT_BUCKET).download(path))
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  if (res.error) {
    const e = res.error as { statusCode?: string | number; message?: string }
    if (String(e.statusCode) === '404' || /not.?found/i.test(String(e.message ?? ''))) return null
    throw toRepositoryError(res.error)
  }
  return res.data ?? null
}

export interface ImageColumns {
  image_path?: string | null
  image_original_name?: string | null
  image_mime_type?: string | null
  image_size_bytes?: number | null
  image_uploaded_at?: string | null
}

export function toUploadedImage(r: ImageColumns, urls: Map<string, string>): UploadedImage | undefined {
  const url = r.image_path ? urls.get(r.image_path) : undefined
  if (!url) return undefined
  return {
    url,
    originalName: r.image_original_name ?? undefined,
    mimeType: (r.image_mime_type ?? undefined) as UploadedImage['mimeType'],
    sizeBytes: r.image_size_bytes ?? undefined,
    uploadedAt: r.image_uploaded_at ?? undefined,
  }
}
