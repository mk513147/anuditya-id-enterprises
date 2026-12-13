import { delay } from '@/lib/delay'
import { normalizeContact } from '@/validations/fileSubmission'
import { isNumberedName, photoNameOf, studentPhotoBatchSchema } from '@/validations/studentPhotoBatch'
import { RepositoryError } from '../errors'
import type { StudentPhotoBatchRepository } from '../types'
import { parseInput } from '../validate'
import { db } from './db'

/** A photo whose file name contains this fails like a dropped connection (to try "Retry" in the demo). */
export const MOCK_PHOTO_FAILURE_TOKEN = 'FAIL'

const objectUrl = (blob: Blob) => (typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : undefined)

/**
 * Demo version of the student-photo ZIP flow, with the same rules as the database (migration 20261025090001): photos
 * are not matched to students, one photo per name per batch (case ignored), the administrator downloads and deletes the
 * batch. Photos stay in this page session only.
 */
export const mockStudentPhotoBatchRepository: StudentPhotoBatchRepository = {
  async submit(input, file) {
    await delay(120)
    const v = parseInput(studentPhotoBatchSchema, { ...input, note: input.note ?? '' }, 'Please check the form.')
    const school = db.schools.find((s) => s.id === v.schoolId)
    if (!school || !school.isActive) throw new RepositoryError('school_unavailable', 'This school is not accepting submissions.')
    const photoName = photoNameOf(file.name)
    if (!photoName) throw new RepositoryError('invalid_input', 'This photo has no usable file name.')
    if (file.name.includes(MOCK_PHOTO_FAILURE_TOKEN)) throw new RepositoryError('network', 'The connection was interrupted. Please try again.')
    let batch = db.photoBatches.find((b) => b.id === input.batchId)
    if (!batch) {
      batch = { id: input.batchId, schoolId: v.schoolId, contactPerson: v.contactPerson, contactDetails: normalizeContact(v.contactDetails) ?? v.contactDetails, note: v.note || undefined, createdAt: new Date().toISOString() }
      db.photoBatches.push(batch)
    }
    if (batch.schoolId !== v.schoolId) throw new RepositoryError('invalid_input', 'Please check the form.')
    const key = photoName.toLowerCase()
    if (db.photoUploads.some((u) => u.batchId === batch.id && u.photoName.toLowerCase() === key)) return 'already_in_batch'
    db.photoUploads.push({
      id: crypto.randomUUID(), batchId: batch.id, photoName, originalName: file.name.split(/[\\/]/).pop() ?? file.name,
      ext: file.type === 'image/png' ? 'png' : 'jpg', sizeBytes: file.size, blob: file, url: objectUrl(file), createdAt: new Date().toISOString(),
    })
    return 'submitted'
  },

  async listBatches(schoolId) {
    await delay(200)
    return db.photoBatches
      .filter((b) => b.schoolId === schoolId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((b) => ({ ...b, photoCount: db.photoUploads.filter((u) => u.batchId === b.id).length }))
  },

  async batchCounts() {
    await delay(150)
    const by = new Map<string, { schoolId: string; schoolName: string; count: number }>()
    for (const b of db.photoBatches) {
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
      .map((u) => ({ id: u.id, photoName: u.photoName, numbered: isNumberedName(u.photoName), originalName: u.originalName, ext: u.ext, sizeBytes: u.sizeBytes, photoUrl: u.url }))
  },

  async deleteBatch(batchId) {
    await delay(250)
    const i = db.photoBatches.findIndex((b) => b.id === batchId)
    if (i < 0) throw new RepositoryError('not_found', 'This upload was not found.')
    db.photoBatches.splice(i, 1)
    for (const u of db.photoUploads.filter((x) => x.batchId === batchId)) if (u.url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(u.url)
    db.photoUploads = db.photoUploads.filter((u) => u.batchId !== batchId)
  },

  async downloadItem(itemId) {
    await delay(50)
    return db.photoUploads.find((u) => u.id === itemId)?.blob ?? null
  },
}
