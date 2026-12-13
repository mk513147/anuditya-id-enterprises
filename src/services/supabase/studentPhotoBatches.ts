import { RepositoryError } from '../errors'
import type { StudentPhotoBatch, StudentPhotoBatchItem, StudentPhotoBatchRepository, StudentPhotoSubmitResult } from '../types'
import { normalizeContact } from '@/validations/fileSubmission'
import { ADMISSION_NO, studentPhotoBatchSchema } from '@/validations/studentPhotoBatch'
import { parseInput } from '../validate'
import { callGateway, requireTicket } from './gateway'
import { guarded, requireClient, requireId, unwrap, type Client } from './shared'

const PHOTO_BUCKET = 'student-photos'
/** Preview links for the review screen: short, they are pictures of minors. */
const PREVIEW_SECONDS = 600

interface BatchRow {
  id: string
  school_id: string
  contact_person: string
  contact_details: string
  note: string | null
  status: StudentPhotoBatch['status']
  created_at: string
  reviewed_at: string | null
  uploads: { count: number }[] | null
}

interface ItemRow {
  id: string
  student_id: string
  storage_path: string
  original_name: string
  size_bytes: number
  applied_at: string | null
  student: { name: string; reference_no: string; admission_no: string; class_name: string; section: string; photo_path: string | null } | null
}

const toBatch = (r: BatchRow): StudentPhotoBatch => ({
  id: r.id,
  schoolId: r.school_id,
  contactPerson: r.contact_person,
  contactDetails: r.contact_details,
  note: r.note ?? undefined,
  status: r.status,
  createdAt: r.created_at,
  reviewedAt: r.reviewed_at ?? undefined,
  photoCount: Number(r.uploads?.[0]?.count ?? 0),
})

export function createSupabaseStudentPhotoBatchRepository(client: Client | null): StudentPhotoBatchRepository {
  return {
    async submit(input, file) {
      const v = parseInput(studentPhotoBatchSchema, { ...input, note: input.note ?? '' }, 'Please check the form.')
      const ticket = requireTicket(input.ticket)
      // Already taken from the file name by the form (admissionFromFileName); the gateway checks it again.
      const admissionNo = input.admissionNo.trim()
      if (!ADMISSION_NO.test(admissionNo)) throw new RepositoryError('invalid_input', 'The file name must be the student\'s admission number.')
      // The photo was checked and compressed by the caller (inspectZipStudentPhoto); the gateway validates it again.
      const r = await callGateway<{ status?: string }>(client, {
        action: 'student-photo', ticket, batchId: requireId(input.batchId, 'batch'), schoolId: v.schoolId, contactPerson: v.contactPerson,
        contactDetails: normalizeContact(v.contactDetails) ?? '', note: v.note || '', admissionNo, file,
      })
      const status = r?.status as StudentPhotoSubmitResult | undefined
      if (status !== 'submitted' && status !== 'already_in_batch' && status !== 'not_matched' && status !== 'ambiguous') {
        throw new RepositoryError('unknown', 'The photo could not be confirmed. Please try again.')
      }
      return status
    },

    async listBatches(schoolId) {
      const c = requireClient(client)
      const rows = unwrap(
        await guarded(() =>
          Promise.resolve(
            c.from('student_photo_batches')
              .select('id, school_id, contact_person, contact_details, note, status, created_at, reviewed_at, uploads:student_photo_uploads(count)')
              .eq('school_id', requireId(schoolId, 'school'))
              .order('created_at', { ascending: false })
              .limit(200),
          ),
        ),
      ) as BatchRow[]
      return rows.map(toBatch)
    },

    async pendingBatchCounts() {
      const c = requireClient(client)
      const rows = unwrap(
        await guarded(() => Promise.resolve(c.from('student_photo_batches').select('school_id, school:schools(name)').eq('status', 'pending').limit(2000))),
      ) as { school_id: string; school: { name: string } | null }[]
      const by = new Map<string, { schoolId: string; schoolName: string; count: number }>()
      for (const r of rows) {
        const e = by.get(r.school_id) ?? { schoolId: r.school_id, schoolName: r.school?.name ?? 'Unknown school', count: 0 }
        e.count++
        by.set(r.school_id, e)
      }
      return [...by.values()].sort((a, b) => b.count - a.count || a.schoolName.localeCompare(b.schoolName))
    },

    async listItems(batchId) {
      const c = requireClient(client)
      const rows = unwrap(
        await guarded(() =>
          Promise.resolve(
            c.from('student_photo_uploads')
              .select('id, student_id, storage_path, original_name, size_bytes, applied_at, student:students(name, reference_no, admission_no, class_name, section, photo_path)')
              .eq('batch_id', requireId(batchId, 'batch'))
              .order('created_at', { ascending: true })
              .limit(1000),
          ),
        ),
      ) as ItemRow[]
      // One request for every preview link (new and current photos); a failed link just shows "Preview unavailable".
      const paths = [...new Set(rows.flatMap((r) => [r.storage_path, r.student?.photo_path].filter((p): p is string => !!p)))]
      const links = new Map<string, string>()
      if (paths.length) {
        const signed = await guarded(() => c.storage.from(PHOTO_BUCKET).createSignedUrls(paths, PREVIEW_SECONDS)).catch(() => null)
        for (const s of signed?.data ?? []) if (s.path && s.signedUrl) links.set(s.path, s.signedUrl)
      }
      return rows.map((r): StudentPhotoBatchItem => ({
        id: r.id,
        studentId: r.student_id,
        studentName: r.student?.name ?? 'Unknown student',
        referenceNo: r.student?.reference_no ?? '',
        admissionNo: r.student?.admission_no ?? '',
        className: r.student?.class_name ?? '',
        section: r.student?.section ?? '',
        originalName: r.original_name,
        sizeBytes: Number(r.size_bytes),
        newPhotoUrl: links.get(r.storage_path),
        // Once applied, the new photo IS the current one: no separate "current" preview.
        currentPhotoUrl: r.student?.photo_path && r.student.photo_path !== r.storage_path ? links.get(r.student.photo_path) : undefined,
        appliedAt: r.applied_at ?? undefined,
      }))
    },

    async removeItem(itemId) {
      // Through the gateway: the database removes the record (administrator's token), the gateway deletes the object.
      await callGateway(client, { action: 'admin-photo-batch', op: 'remove', id: requireId(itemId, 'photo') })
    },

    async review(batchId, decision) {
      if (decision !== 'approved' && decision !== 'rejected') throw new RepositoryError('invalid_status', 'That is not a supported decision.')
      // Through the gateway, which deletes the replaced (approve) or rejected photos with the service role afterwards.
      const r = await callGateway<{ applied?: number; skipped?: number }>(client, { action: 'admin-photo-batch', op: 'review', id: requireId(batchId, 'batch'), decision })
      if (typeof r?.applied !== 'number') throw new RepositoryError('unknown', 'The review could not be confirmed. Please refresh the page.')
      return { applied: r.applied, skipped: Number(r.skipped) || 0 }
    },

    async downloadItem(itemId, signal) {
      const c = requireClient(client)
      const rows = unwrap(
        await guarded(() => Promise.resolve(c.from('student_photo_uploads').select('storage_path').eq('id', requireId(itemId, 'photo')).limit(1))),
      ) as { storage_path: string }[]
      const path = rows[0]?.storage_path
      if (!path) return null
      if (signal?.aborted) throw new DOMException('Download cancelled', 'AbortError')
      const res = await guarded(() => c.storage.from(PHOTO_BUCKET).download(path)).catch(() => null)
      return res?.data ?? null
    },
  }
}
