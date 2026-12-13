import { RepositoryError } from '../errors'
import type { StudentPhotoBatch, StudentPhotoBatchItem, StudentPhotoBatchRepository, StudentPhotoSubmitResult } from '../types'
import { normalizeContact } from '@/validations/fileSubmission'
import { photoNameOf, studentPhotoBatchSchema } from '@/validations/studentPhotoBatch'
import { parseInput } from '../validate'
import { callGateway, requireTicket } from './gateway'
import { guarded, requireClient, requireId, unwrap, type Client } from './shared'

const PHOTO_BUCKET = 'student-photos'
/** Preview links for the admin screen: short, they are pictures of minors. */
const PREVIEW_SECONDS = 600

interface BatchRow {
  id: string
  school_id: string
  contact_person: string
  contact_details: string
  note: string | null
  created_at: string
  uploads: { count: number }[] | null
}

interface ItemRow {
  id: string
  photo_name: string
  numbered: boolean
  storage_path: string
  original_name: string
  mime_type: string
  size_bytes: number
}

const toBatch = (r: BatchRow): StudentPhotoBatch => ({
  id: r.id,
  schoolId: r.school_id,
  contactPerson: r.contact_person,
  contactDetails: r.contact_details,
  note: r.note ?? undefined,
  createdAt: r.created_at,
  photoCount: Number(r.uploads?.[0]?.count ?? 0),
})

export function createSupabaseStudentPhotoBatchRepository(client: Client | null): StudentPhotoBatchRepository {
  return {
    async submit(input, file) {
      const v = parseInput(studentPhotoBatchSchema, { ...input, note: input.note ?? '' }, 'Please check the form.')
      const ticket = requireTicket(input.ticket)
      // The gateway names the photo after the file name (same rule as photoNameOf) and checks everything again.
      if (!photoNameOf(file.name)) throw new RepositoryError('invalid_input', 'This photo has no usable file name.')
      // The photo was checked and compressed by the caller (inspectZipStudentPhoto); the gateway validates it again.
      const r = await callGateway<{ status?: string }>(client, {
        action: 'student-photo', ticket, batchId: requireId(input.batchId, 'batch'), schoolId: v.schoolId, contactPerson: v.contactPerson,
        contactDetails: normalizeContact(v.contactDetails) ?? '', note: v.note || '', file,
      })
      const status = r?.status as StudentPhotoSubmitResult | undefined
      if (status !== 'submitted' && status !== 'already_in_batch') throw new RepositoryError('unknown', 'The photo could not be confirmed. Please try again.')
      return status
    },

    async listBatches(schoolId) {
      const c = requireClient(client)
      const rows = unwrap(
        await guarded(() =>
          Promise.resolve(
            c.from('student_photo_batches')
              .select('id, school_id, contact_person, contact_details, note, created_at, uploads:student_photo_uploads(count)')
              .eq('school_id', requireId(schoolId, 'school'))
              .order('created_at', { ascending: false })
              .limit(200),
          ),
        ),
      ) as BatchRow[]
      return rows.map(toBatch)
    },

    async batchCounts() {
      const c = requireClient(client)
      const rows = unwrap(
        await guarded(() => Promise.resolve(c.from('student_photo_batches').select('school_id, school:schools(name)').limit(2000))),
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
              .select('id, photo_name, numbered, storage_path, original_name, mime_type, size_bytes')
              .eq('batch_id', requireId(batchId, 'batch'))
              .order('created_at', { ascending: true })
              .limit(1000),
          ),
        ),
      ) as ItemRow[]
      // One request for every preview link; a failed link just shows "Preview unavailable".
      const links = new Map<string, string>()
      if (rows.length) {
        const signed = await guarded(() => c.storage.from(PHOTO_BUCKET).createSignedUrls(rows.map((r) => r.storage_path), PREVIEW_SECONDS)).catch(() => null)
        for (const s of signed?.data ?? []) if (s.path && s.signedUrl) links.set(s.path, s.signedUrl)
      }
      return rows.map((r): StudentPhotoBatchItem => ({
        id: r.id,
        photoName: r.photo_name,
        numbered: !!r.numbered,
        originalName: r.original_name,
        ext: r.mime_type === 'image/png' ? 'png' : 'jpg',
        sizeBytes: Number(r.size_bytes),
        photoUrl: links.get(r.storage_path),
      }))
    },

    async deleteBatch(batchId) {
      // Through the gateway: the database deletes the records (administrator's token), the gateway deletes the objects.
      await callGateway(client, { action: 'admin-photo-batch', op: 'delete', id: requireId(batchId, 'batch') })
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
