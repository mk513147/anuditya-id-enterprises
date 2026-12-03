import type { UploadedImage } from '@/types'
import type { ImageCheck } from '@/validations/schoolImage'

/**
 * Demo "storage" for uploaded service and feedback images: the cleaned bytes, kept in memory only (like `db`), keyed by
 * the record id. Never written to browser storage; gone on reload.
 */
const blobs = new Map<string, Blob>()

export const MOCK_CONTENT_FAILURE_TOKEN = 'FAIL' // an image whose name contains this fails like a dropped connection

export function storeMockImage(key: string, file: File, check: Extract<ImageCheck, { ok: true }>): UploadedImage {
  if (file.name.toUpperCase().includes(MOCK_CONTENT_FAILURE_TOKEN)) throw new Error('Mock upload failure')
  blobs.set(key, check.data)
  return {
    url: typeof URL.createObjectURL === 'function' ? URL.createObjectURL(check.data) : `blob:mock/${key}`,
    originalName: file.name,
    mimeType: check.type.mime,
    sizeBytes: check.data.size,
    uploadedAt: new Date().toISOString(),
  }
}

export function removeMockImage(key: string, image: UploadedImage | undefined) {
  blobs.delete(key)
  if (image?.url.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(image.url)
}

export const mockImageBytes = (key: string): Blob | null => blobs.get(key) ?? null
