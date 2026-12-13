import { z } from 'zod'
import type { StudentEditInput } from '@/types'
import { stripImageMetadata } from '@/lib/imageMetadata'
import { shrinkForUpload } from '@/lib/imageResize'
import { CMYK_MESSAGE, isCmykJpeg, sniffImage } from './imageSignature'

/** Largest photo that is UPLOADED (after compression in the browser); the server and the bucket enforce the same 2 MB. */
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024
/** Largest photo a visitor may CHOOSE: bigger phone photos are accepted and compressed below PHOTO_MAX_BYTES. */
export const PHOTO_MAX_INPUT_BYTES = 10 * 1024 * 1024
export const PHOTO_ACCEPT = 'image/jpeg,image/png,.jpg,.jpeg,.png'
const PHOTO_TYPES = ['image/jpeg', 'image/png']
const PHOTO_EXT = /\.(jpe?g|png)$/i

export const CLASS_OPTIONS = [
  'Nursery', 'LKG', 'UKG',
  ...Array.from({ length: 12 }, (_, i) => `Class ${i + 1}`),
  'Other',
] as const

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const

/** Today as YYYY-MM-DD (local time). Used as the max for the date input. */
export const todayISO = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Returns an error message, or null when the file is acceptable. Shared by the schema and the upload UI. */
export function validatePhotoFile(file: File, maxInputBytes = PHOTO_MAX_INPUT_BYTES): string | null {
  const typeOk = PHOTO_TYPES.includes(file.type) && PHOTO_EXT.test(file.name)
  if (!typeOk) return 'Please upload a JPG, JPEG or PNG image.'
  if (file.size > maxInputBytes) return `Photo must be smaller than ${maxInputBytes / (1024 * 1024)} MB.`
  if (file.size === 0) return 'This file looks empty. Please choose another photo.'
  return null
}

/**
 * Full photo check before upload: the quick checks above, then the file's first bytes must really be a JPEG or PNG
 * (a renamed file is refused), and the browser must be able to open it (a damaged file is refused). The stored type
 * and extension are taken from the bytes, never from the name.
 */
export async function inspectPhoto(
  file: File,
  { maxInputBytes = PHOTO_MAX_INPUT_BYTES }: { maxInputBytes?: number } = {},
): Promise<{ ok: true; mime: 'image/jpeg' | 'image/png'; ext: 'jpg' | 'png'; data: Blob } | { ok: false; message: string }> {
  const quick = validatePhotoFile(file, maxInputBytes)
  if (quick) return { ok: false, message: quick }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return { ok: false, message: 'This photo could not be read. Please choose it again.' }
  }
  const type = sniffImage(bytes.subarray(0, 16))
  if (!type || type.ext === 'webp') return { ok: false, message: 'This file is not a real JPG or PNG photo. Please choose another photo.' }
  if (type.ext === 'jpg' && isCmykJpeg(bytes)) return { ok: false, message: CMYK_MESSAGE }
  // Location, device and other metadata are removed before upload (the picture itself is not changed). F-07.
  const clean = stripImageMetadata(bytes, type.ext)
  if (!clean) return { ok: false, message: 'This photo is damaged and cannot be opened. Please choose another photo.' }
  let data = new Blob([clean as BlobPart], { type: type.mime })
  let finalType = type
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap
    try {
      bitmap = await createImageBitmap(data)
    } catch {
      return { ok: false, message: 'This photo is damaged and cannot be opened. Please choose another photo.' }
    }
    try {
      if (bitmap.width === 0 || bitmap.height === 0) return { ok: false, message: 'This photo is empty or damaged. Please choose another photo.' }
      // Photos are compressed: at most 1600 px on the long side, heavy JPEGs re-saved (src/lib/imageResize.ts).
      const smaller = await shrinkForUpload(bitmap, type.mime as 'image/jpeg' | 'image/png', PHOTO_MAX_BYTES, data.size)
      if (smaller) {
        const out = new Uint8Array(await smaller.arrayBuffer())
        const outType = sniffImage(out.subarray(0, 16))
        if (outType && outType.ext !== 'webp') {
          finalType = outType
          data = new Blob([out as BlobPart], { type: outType.mime })
        }
      }
    } finally {
      bitmap.close()
    }
  }
  // Compression could not bring it within the upload limit (or this browser cannot compress): refused before sending.
  if (data.size > PHOTO_MAX_BYTES) return { ok: false, message: `This photo is too large to send (over ${PHOTO_MAX_BYTES / (1024 * 1024)} MB even after reducing it). Please choose a smaller photo.` }
  return { ok: true, mime: finalType.mime as 'image/jpeg' | 'image/png', ext: finalType.ext as 'jpg' | 'png', data }
}

/** Strips spaces/dashes and a leading +91 / 91 / 0, leaving the bare number for validation and submission. */
export function normalizeMobile(raw: string): string {
  const v = raw.replace(/[\s-]/g, '')
  if (/^\+91\d{10}$/.test(v)) return v.slice(3)
  if (/^91\d{10}$/.test(v)) return v.slice(2)
  if (/^0\d{10}$/.test(v)) return v.slice(1)
  return v
}

/** Optional free text: empty is fine; otherwise limited length and no exotic characters. */
const optionalText = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer.`)
    .regex(/^[\p{L}\p{N} .,'/()#&-]*$/u, `${label} contains characters that are not allowed.`)

const nameField = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(60, `${label} must be 60 characters or fewer.`)
    .regex(/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u, `${label} can contain only letters and spaces.`)

const idField = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(max, `${label} must be ${max} characters or fewer.`)
    .regex(/^[A-Za-z0-9/-]+$/, `${label} can contain only letters, numbers, / and -.`)

export const studentSchema = z.object({
  schoolId: z.string().min(1, 'Please select your school.'),
  name: nameField('Student name'),
  fatherName: nameField("Father's name"),
  motherName: nameField("Mother's name"),
  dob: z
    .string()
    .min(1, 'Date of birth is required.')
    .refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)), 'Please enter a valid date of birth.')
    .refine((v) => v <= todayISO(), 'Date of birth cannot be in the future.')
    .refine((v) => v >= '1980-01-01', 'Please check the date of birth.'),
  className: z
    .string()
    .min(1, 'Please select a class.')
    .refine((v) => (CLASS_OPTIONS as readonly string[]).includes(v), 'Please select a class from the list.'),
  section: z
    .string()
    .trim()
    .min(1, 'Section is required.')
    .max(5, 'Section must be 5 characters or fewer.')
    .regex(/^[A-Za-z0-9 ]+$/, 'Section can contain only letters and numbers.'),
  rollNo: idField('Roll number', 10),
  admissionNo: idField('Admission number', 20),
  address: z.string().trim().min(10, 'Please enter the full address (at least 10 characters).').max(250, 'Address must be 250 characters or fewer.'),
  mobile: z
    .string()
    .trim()
    .min(1, 'Mobile number is required.')
    .refine((v) => /^[6-9]\d{9}$/.test(normalizeMobile(v)), 'Please enter a valid 10-digit mobile number.'),
  // Optional until the client confirms which of these are mandatory.
  bloodGroup: z
    .string()
    .refine((v) => v === '' || (BLOOD_GROUPS as readonly string[]).includes(v), 'Please choose a blood group from the list.'),
  houseName: optionalText('House name', 40),
  houseColour: optionalText('House colour', 30),
  busRoute: optionalText('Bus route', 40),
  busStoppage: optionalText('Bus stoppage', 60),
  photo: z
    .custom<File>((v) => v instanceof File, { message: 'Please upload the student photo.' })
    .superRefine((file, ctx) => {
      const message = validatePhotoFile(file)
      if (message) ctx.addIssue({ code: 'custom', message })
    }),
})

export type StudentFormValues = z.infer<typeof studentSchema>

/** Admin edit form: every public-form rule except the photo and the school (neither is editable here). */
export const studentEditSchema = studentSchema.omit({ photo: true, schoolId: true })
export type StudentEditFormValues = z.infer<typeof studentEditSchema>

/**
 * Turns validated form values into repository input: upper-cases the section, strips +91/0 from the
 * mobile and maps empty optional fields to undefined. Shared by the public form and the admin editor
 * so the two can never normalise differently.
 */
export function toStudentFields(v: StudentEditFormValues): StudentEditInput {
  return {
    name: v.name,
    fatherName: v.fatherName,
    motherName: v.motherName,
    dob: v.dob,
    className: v.className,
    section: v.section.toUpperCase(),
    rollNo: v.rollNo,
    admissionNo: v.admissionNo,
    address: v.address,
    mobile: normalizeMobile(v.mobile),
    bloodGroup: v.bloodGroup || undefined,
    houseName: v.houseName || undefined,
    houseColour: v.houseColour || undefined,
    busRoute: v.busRoute || undefined,
    busStoppage: v.busStoppage || undefined,
  }
}
