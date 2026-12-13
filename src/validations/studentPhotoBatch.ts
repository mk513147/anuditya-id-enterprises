import { inspectPhoto } from './student'
import { schoolImageSubmissionSchema, type SchoolImageSubmissionValues } from './schoolImage'

/**
 * "Submit Student Photos (ZIP)" (client decision, December 2026): a school sends up to 500 photos in one ZIP, each at
 * most 3 MB, named with a 4-5 digit number (for example 0412.jpg). Photos are NOT matched to students: the administrator
 * downloads the batch as a ZIP. Other names are listed and sent only when the sender chooses to include them. The ZIP
 * is read in the browser and never uploaded; each photo is compressed and sent on its own.
 */
export const STUDENT_PHOTO_ZIP_MAX_IMAGES = 500
export const STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES = 3 * 1024 * 1024
/** 500 photos of 3 MB plus the ZIP's own overhead. Standard ZIPs (not ZIP64) go up to 4 GB, so this always fits. */
export const STUDENT_PHOTO_ZIP_MAX_ARCHIVE_BYTES = 1600 * 1024 * 1024

/** Merged with the reader's defaults (src/lib/zipImport.ts), which load only when a ZIP is chosen. */
export const STUDENT_PHOTO_ZIP_LIMITS = {
  maxArchiveBytes: STUDENT_PHOTO_ZIP_MAX_ARCHIVE_BYTES,
  maxImages: STUDENT_PHOTO_ZIP_MAX_IMAGES,
  maxImageBytes: STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES,
  maxTotalBytes: STUDENT_PHOTO_ZIP_MAX_IMAGES * STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES,
  maxEntries: 2000,
}

/** Student photos are JPG or PNG only (the server and the student-photos bucket accept nothing else). */
export const STUDENT_PHOTO_ZIP_EXT = /\.(jpe?g|png)$/i

/** The naming rule the client asked for: 4 or 5 digits, for example 0412.jpg or 23451.png. */
export const PHOTO_NUMBER = /^[0-9]{4,5}$/

export const FILE_NAME_HINT = 'Name each photo with a 4 or 5 digit number, for example 0412.jpg or 23451.jpg. Photos with other names are listed, and you can choose to send them too.'

/**
 * The name a photo keeps in the administrator's download: its file name without folder or extension, with the characters
 * Windows cannot use in a file name (: * ? " |) written as "_", at most 120 characters; '' when nothing is left. The same
 * rule as the server (photoNameOf in supabase/functions/submissions/handler.ts), so duplicates are found here first.
 */
export function photoNameOf(fileName: string): string {
  const base = (fileName.split(/[\\/]/).pop() ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/g, '')
    .trim()
  const stem = base.replace(/\.(?:jpe?g|png)$/i, '').replace(/[:*?"|]/g, '_').trim()
  const limited = [...stem].slice(0, 120).join('').trim()
  return limited === '.' || limited === '..' ? '' : limited
}

/** True when the name follows the 4-5 digit rule. */
export const isNumberedName = (photoName: string) => PHOTO_NUMBER.test(photoName)

/** Same fields and rules as the other school forms: school, contact person, contact details, optional note. */
export const studentPhotoBatchSchema = schoolImageSubmissionSchema
export type StudentPhotoBatchValues = SchoolImageSubmissionValues

/**
 * The check for each photo in the ZIP: a real JPG or PNG that opens, metadata removed, compressed (at most 1600 px on the
 * long side, heavy JPEGs re-saved) and at most 2 MB after compression. The checksum spots the same picture twice.
 */
export async function inspectZipStudentPhoto(file: File): Promise<{ ok: true; data: Blob; mime: string; sha256: string } | { ok: false; message: string }> {
  // The ZIP reader names entries by file name only; the declared type must look like a photo for the quick checks.
  const typed = file.type ? file : new File([file], file.name, { type: /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg' })
  const r = await inspectPhoto(typed, { maxInputBytes: STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES })
  if (!r.ok) return r
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await r.data.arrayBuffer()))
  return { ok: true, data: r.data, mime: r.mime, sha256: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') }
}
