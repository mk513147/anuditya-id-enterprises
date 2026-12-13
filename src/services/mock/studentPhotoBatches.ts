import { delay } from '@/lib/delay'
import { normalizeContact } from '@/validations/fileSubmission'
import { ADMISSION_NO, studentPhotoBatchSchema } from '@/validations/studentPhotoBatch'
import { RepositoryError } from '../errors'
import type { StudentPhotoBatchRepository } from '../types'
import { parseInput } from '../validate'
import { db } from './db'

/** A photo whose file name contains this fails like a dropped connection (to try "Retry" in the demo). */
export const MOCK_PHOTO_FAILURE_TOKEN = 'FAIL'

const objectUrl = (blob: Blob) => (typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : undefined)

/**
 * Demo version of the student-photo ZIP flow, with the same rules as the database (migration 20261024090001): matched
 * by admission number within the school (case and spaces ignored, archived and rejected records do not count), one photo
 * per student per batch, nothing applied until the batch is approved. Photos stay in this page session only.
 */
export const mockStudentPhotoBatchRepository: StudentPhotoBatchRepository = {
  async submit(input, file) {
    await delay(120)
    const v = parseInput(studentPhotoBatchSchema, { ...input, note: input.note ?? '' }, 'Please check the form.')
    const school = db.schools.find((s) => s.id === v.schoolId)
    if (!school || !school.isActive) throw new RepositoryError('school_unavailable', 'This school is not accepting submissions.')
    const admissionNo = input.admissionNo.trim()
    if (!ADMISSION_NO.test(admissionNo)) throw new RepositoryError('invalid_input', 'The file name must be the student\'s admission number.')
    if (file.name.includes(MOCK_PHOTO_FAILURE_TOKEN)) throw new RepositoryError('network', 'The connection was interrupted. Please try again.')
    const key = admissionNo.trim().toLowerCase()
    const matches = db.students.filter((s) => s.schoolId === v.schoolId && !s.isArchived && s.approvalStatus !== 'rejected' && s.admissionNo.trim().toLowerCase() === key)
    if (matches.length === 0) return 'not_matched'
    if (matches.length > 1) return 'ambiguous'
    let batch = db.photoBatches.find((b) => b.id === input.batchId)
    if (!batch) {
      batch = { id: input.batchId, schoolId: v.schoolId, contactPerson: v.contactPerson, contactDetails: normalizeContact(v.contactDetails) ?? v.contactDetails, note: v.note || undefined, status: 'pending', createdAt: new Date().toISOString() }
      db.photoBatches.push(batch)
    }
    if (batch.schoolId !== v.schoolId) throw new RepositoryError('invalid_input', 'Please check the form.')
    if (batch.status !== 'pending') throw new RepositoryError('invalid_input', 'This upload has already been reviewed by our team. Please start a new upload for any remaining photos.')
    const student = matches[0]
    if (db.photoUploads.some((u) => u.batchId === batch.id && u.studentId === student.id)) return 'already_in_batch'
    db.photoUploads.push({ id: crypto.randomUUID(), batchId: batch.id, studentId: student.id, originalName: file.name, sizeBytes: file.size, blob: file, url: objectUrl(file), createdAt: new Date().toISOString() })
    return 'submitted'
  },

  async listBatches(schoolId) {
    await delay(200)
    return db.photoBatches
      .filter((b) => b.schoolId === schoolId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((b) => ({ ...b, photoCount: db.photoUploads.filter((u) => u.batchId === b.id).length }))
  },

  async pendingBatchCounts() {
    await delay(150)
    const by = new Map<string, { schoolId: string; schoolName: string; count: number }>()
    for (const b of db.photoBatches.filter((x) => x.status === 'pending')) {
      const e = by.get(b.schoolId) ?? { schoolId: b.schoolId, schoolName: db.schools.find((s) => s.id === b.schoolId)?.name ?? 'Unknown school', count: 0 }
      e.count++
      by.set(b.schoolId, e)
    }
    return [...by.values()].sort((a, b) => b.count - a.count || a.schoolName.localeCompare(b.schoolName))
  },

  async listItems(batchId) {
    await delay(200)
    if (!db.photoBatches.some((b) => b.id === batchId)) throw new RepositoryError('not_found', 'This upload was not found.')
    return db.photoUploads
      .filter((u) => u.batchId === batchId)
      .map((u) => {
        const s = db.students.find((x) => x.id === u.studentId)
        return {
          id: u.id,
          studentId: u.studentId,
          studentName: s?.name ?? 'Unknown student',
          referenceNo: s?.referenceNo ?? '',
          admissionNo: s?.admissionNo ?? '',
          className: s?.className ?? '',
          section: s?.section ?? '',
          originalName: u.originalName,
          sizeBytes: u.sizeBytes,
          newPhotoUrl: u.url,
          currentPhotoUrl: u.appliedAt ? undefined : s?.photoUrl,
          appliedAt: u.appliedAt,
        }
      })
  },

  async removeItem(itemId) {
    await delay(150)
    const u = db.photoUploads.find((x) => x.id === itemId)
    if (!u) throw new RepositoryError('not_found', 'This photo was not found.')
    if (db.photoBatches.find((b) => b.id === u.batchId)?.status !== 'pending') throw new RepositoryError('invalid_status', 'Photos can only be removed before the upload is reviewed.')
    db.photoUploads.splice(db.photoUploads.indexOf(u), 1)
  },

  async review(batchId, decision) {
    await delay(300)
    const batch = db.photoBatches.find((b) => b.id === batchId)
    if (!batch) throw new RepositoryError('not_found', 'This upload was not found.')
    if (batch.status !== 'pending') throw new RepositoryError('no_change', `This upload is already ${batch.status}.`)
    let applied = 0
    let skipped = 0
    if (decision === 'approved') {
      for (const u of db.photoUploads.filter((x) => x.batchId === batchId)) {
        const s = db.students.find((x) => x.id === u.studentId)
        if (!s || s.isArchived) {
          skipped++
          continue
        }
        s.photoUrl = u.url
        s.photoOriginalName = u.originalName
        u.appliedAt = new Date().toISOString()
        applied++
      }
    } else {
      db.photoUploads = db.photoUploads.filter((u) => u.batchId !== batchId)
    }
    batch.status = decision
    batch.reviewedAt = new Date().toISOString()
    return { applied, skipped }
  },

  async downloadItem(itemId) {
    await delay(50)
    return db.photoUploads.find((u) => u.id === itemId)?.blob ?? null
  },
}
