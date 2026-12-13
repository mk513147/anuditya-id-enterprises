import { ADVERTISEMENTS_DATA } from '@/data/advertisements'
import { FEEDBACK_DATA } from '@/data/feedback'
import { FILES_DATA } from '@/data/files'
import { ORDERS_DATA } from '@/data/orders'
import { SCHOOLS_DATA } from '@/data/schools'
import { SERVICES_DATA } from '@/data/services'
import { STUDENTS_DATA } from '@/data/students'
import type { Advertisement, Feedback, FileReviewEvent, ID, Order, School, SchoolImage, Service, Student, UploadedFile } from '@/types'

/**
 * The prototype's in-memory "database", shared by every mock repository so that, for example,
 * a student submitted on the public form is counted on the admin dashboard in the same session.
 *
 * It is plain module state: it is reset on page refresh and is NEVER written to localStorage
 * or any other browser storage. A real backend replaces this whole file.
 */
export const db = {
  schools: SCHOOLS_DATA.map((s): School => ({ ...s })),
  students: STUDENTS_DATA.map((s): Student => ({ ...s })),
  orders: ORDERS_DATA.map((o): Order => ({ ...o })),
  services: SERVICES_DATA.map((s): Service => ({ ...s })),
  files: FILES_DATA.map((f): UploadedFile => ({ ...f })),
  advertisements: ADVERTISEMENTS_DATA.map((a): Advertisement => ({ ...a })),
  feedback: FEEDBACK_DATA.map((f): Feedback => ({ ...f })),
  /** File review decisions (the history shown to the administrator); starts empty. */
  fileReviews: [] as (FileReviewEvent & { fileId: ID })[],
  /** School images added in this page session (demo previews are browser object URLs); starts empty. */
  schoolImages: [] as (SchoolImage & { sha256: string })[],
  /** Student-photo batches from schools' ZIPs in this page session; starts empty. */
  photoBatches: [] as StudentPhotoBatchRecord[],
  photoUploads: [] as StudentPhotoUploadRecord[],
}

export interface StudentPhotoBatchRecord {
  id: ID
  schoolId: ID
  contactPerson: string
  contactDetails: string
  note?: string
  status: 'pending' | 'approved' | 'rejected'
  createdAt: string
  reviewedAt?: string
}
export interface StudentPhotoUploadRecord {
  id: ID
  batchId: ID
  studentId: ID
  originalName: string
  sizeBytes: number
  blob: Blob
  url?: string
  createdAt: string
  appliedAt?: string
}

export const pad5 = (n: number) => String(n).padStart(5, '0')
