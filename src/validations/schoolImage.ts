import { z } from 'zod'
import { schoolFileFieldsSchema } from './fileSubmission'
import { stripImageMetadata } from '@/lib/imageMetadata'
import { shrinkForUpload } from '@/lib/imageResize'
import { CMYK_MESSAGE, IMAGE_TYPE_BY_EXT, isCmykJpeg, sniffImage, type SchoolImageType } from './imageSignature'

/**
 * Rules for school images, shared by the uploader UI and both repositories (the database and the `school-images` bucket
 * enforce the same limits again: JPEG / PNG / WebP, at most 5 MB). SVG is deliberately not accepted.
 */
export const SCHOOL_IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const SCHOOL_IMAGE_MAX_BATCH = 20
export const SCHOOL_IMAGE_ACCEPT = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp'

export { sniffImage, type SchoolImageType } from './imageSignature'

const BY_EXT = IMAGE_TYPE_BY_EXT

/** Quick checks that need no reading: extension, declared type and size. Returns an error message or null. */
export function checkImageFile(file: File): string | null {
  const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase() : ''
  if (!BY_EXT[ext]) return 'Only JPEG, PNG or WebP images can be uploaded.'
  if (file.type && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type.toLowerCase())) return 'Only JPEG, PNG or WebP images can be uploaded.'
  if (file.size === 0) return 'This file is empty.'
  if (file.size > SCHOOL_IMAGE_MAX_BYTES) return `Each image must be ${SCHOOL_IMAGE_MAX_BYTES / (1024 * 1024)} MB or smaller.`
  if (file.name.length > 255 || /[/\\<>]/.test(file.name)) return 'Please rename this file (the name is too long or has unusual characters).'
  return null
}

/** `data` is the copy to upload: the same picture with location, device and other metadata removed (F-07). The checksum is of `data`. */
export type ImageCheck = { ok: true; type: SchoolImageType; sha256: string; data: Blob } | { ok: false; message: string }

/**
 * Full check: the quick checks, the file signature (it must be the format its extension says), a real decode where the
 * browser can do it (catches corrupted files), and the SHA-256 used to refuse the same image twice for a school.
 */
export async function inspectImage(file: File): Promise<ImageCheck> {
  const quick = checkImageFile(file)
  if (quick) return { ok: false, message: quick }
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    return { ok: false, message: 'This file could not be read.' }
  }
  const type = sniffImage(new Uint8Array(bytes, 0, Math.min(16, bytes.byteLength)))
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
  if (!type || type.ext !== BY_EXT[ext].ext) return { ok: false, message: 'This file is not a valid JPEG, PNG or WebP image (its content does not match its name).' }
  if (type.ext === 'jpg' && isCmykJpeg(new Uint8Array(bytes))) return { ok: false, message: CMYK_MESSAGE }
  let clean = stripImageMetadata(new Uint8Array(bytes), type.ext)
  if (!clean) return { ok: false, message: 'This image is damaged and cannot be opened.' }
  let data = new Blob([clean as BlobPart], { type: type.mime })
  let finalType = type
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap
    try {
      bitmap = await createImageBitmap(data)
    } catch {
      return { ok: false, message: 'This image is damaged and cannot be opened.' }
    }
    try {
      if (bitmap.width === 0 || bitmap.height === 0) return { ok: false, message: 'This image is empty or damaged.' }
      // Photos are compressed: at most 1600 px on the long side, heavy JPEGs re-saved (src/lib/imageResize.ts).
      const smaller = await shrinkForUpload(bitmap, type.mime, SCHOOL_IMAGE_MAX_BYTES, data.size)
      if (smaller) {
        const out = new Uint8Array(await smaller.arrayBuffer())
        const outType = sniffImage(out.subarray(0, 16))
        if (outType) {
          clean = out
          finalType = outType
          data = new Blob([out as BlobPart], { type: outType.mime })
        }
      }
    } finally {
      bitmap.close()
    }
  }
  if (data.size > SCHOOL_IMAGE_MAX_BYTES) return { ok: false, message: `Each image must be ${SCHOOL_IMAGE_MAX_BYTES / (1024 * 1024)} MB or smaller.` }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', clean as BufferSource))
  return { ok: true, type: finalType, sha256: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join(''), data }
}

export const IMAGE_NOTE_MAX = 500

/**
 * The text fields of the public "Submit School Images" form. School, contact person and contact details use exactly the
 * rules of the school data file form; the note is optional.
 */
export const schoolImageSubmissionSchema = schoolFileFieldsSchema
  .pick({ schoolId: true, contactPerson: true, contactDetails: true })
  .extend({ note: z.string().trim().max(IMAGE_NOTE_MAX, `The description must be ${IMAGE_NOTE_MAX} characters or fewer.`) })

export type SchoolImageSubmissionValues = z.input<typeof schoolImageSubmissionSchema>
