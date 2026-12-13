import { inspectPhoto } from './student'
import { schoolImageSubmissionSchema, type SchoolImageSubmissionValues } from './schoolImage'

/**
 * "Submit Student Photos (ZIP)" (client decision, December 2026): a school sends up to 500 photos in one ZIP, each at
 * most 3 MB, each named with the student's admission number (for example 2024-0153.jpg). The ZIP is read in the browser
 * and never uploaded; each photo is compressed and sent on its own, then matched to the student on the server.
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

/** As the students table allows them: letters, digits, "-" and "/" (migration 20261011150004), at most 20 characters. */
export const ADMISSION_NO = /^[A-Za-z0-9/-]{1,20}$/

export const FILE_NAME_HINT = 'Name each photo with the student\'s admission number, for example 2024-0153.jpg. File names cannot contain "/", so write "_" instead: ADM/153 becomes ADM_153.jpg.'

/**
 * The admission number a photo's file name stands for, or null when the name is not one. The extension and surrounding
 * spaces are ignored; "_" stands for "/" (which a file name cannot contain). Case is kept: the server ignores it.
 */
export function admissionFromFileName(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  const stem = (dot > 0 ? base.slice(0, dot) : base).trim().replace(/_/g, '/')
  return ADMISSION_NO.test(stem) && !stem.startsWith('/') && !stem.endsWith('/') ? stem : null
}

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
